import fs from 'fs';
import type { AgentTask, EndflowConfig, StepEvent, TaskStatus, WorkflowRun, WorkflowStepId } from '../types.js';
import { stepMeta } from '../workflow/steps.js';
import { ensureDataDir } from '../kanban/client.js';

interface TaskSnapshot {
  status: TaskStatus;
  outputLen: number;
  terminalLogLen: number;
  hasClaimedAt: boolean;
  updatedAt: string;
}

export class WorkflowTracker {
  private runs = new Map<string, WorkflowRun>();
  private snapshots = new Map<string, TaskSnapshot>();
  private cardTitles = new Map<string, string>();
  private onEvent?: (event: StepEvent, run: WorkflowRun) => void;

  constructor(private cfg: EndflowConfig, onEvent?: (event: StepEvent, run: WorkflowRun) => void) {
    this.onEvent = onEvent;
    ensureDataDir(cfg.eventLogPath);
  }

  setCardTitle(cardId: string, title: string): void {
    this.cardTitles.set(cardId, title);
    const run = [...this.runs.values()].find((r) => r.cardId === cardId);
    if (run) run.cardTitle = title;
  }

  getRun(taskId: string): WorkflowRun | undefined { return this.runs.get(taskId); }

  getActiveRuns(): WorkflowRun[] {
    return [...this.runs.values()].filter((r) => !['completed', 'failed'].includes(r.status));
  }

  observe(task: AgentTask): void {
    let run = this.runs.get(task._id);
    const prev = this.snapshots.get(task._id);
    const now = new Date().toISOString();

    if (!run) {
      run = {
        taskId: task._id, cardId: task.cardId, boardId: task.boardId,
        cardTitle: this.cardTitles.get(task.cardId), agent: task.agent,
        startedAt: task.createdAt, lastUpdatedAt: now,
        currentStep: '01_dispatch_created', completedSteps: [], status: task.status, events: [],
      };
      this.runs.set(task._id, run);
      this.emit(task, '01_dispatch_created', 'Task created');
      this.emit(task, '02_task_pending', 'Awaiting runner pickup');
    }

    run.status = task.status;
    run.lastUpdatedAt = now;

    if (task.status === 'pending' && !prev) this.emit(task, '03_runner_poll_visible', 'In poll queue');
    if (task.claimedAt && (!prev || !prev.hasClaimedAt)) this.emit(task, '04_task_claimed', `Claimed by ${task.claimedBy || 'runner'}`);

    if (task.status === 'running' && (!prev || prev.status !== 'running')) {
      this.emit(task, '05_task_running', 'Execution started');
      if (task.workspacePath) this.emit(task, '06_workspace_resolved', task.workspacePath);
      this.emit(task, '07_terminal_ws_connecting', 'Connecting terminal relay');
      this.emit(task, '08_terminal_ws_connected', 'Relay ready');
      this.emit(task, '10_agent_spawned', `Agent: ${task.agent}`);
    }

    const outputLen = (task.output || '').length;
    const terminalLogLen = (task.terminalLog || '').length;

    if (task.status === 'running' && outputLen > 0 && (!prev || outputLen > prev.outputLen)) {
      if (!run.completedSteps.includes('11_agent_output_streaming')) this.emit(task, '11_agent_output_streaming', `${outputLen} chars`);
    }

    if (prev?.status === 'running' && ['completed', 'failed'].includes(task.status)) {
      this.emit(task, '12_agent_finished', `Exit → ${task.status}`);
      const out = task.output || '';
      if (out.includes('Verification')) {
        this.emit(task, '13_verification_started', 'Verify-on-first-dispatch');
        if (out.includes('failed') || out.includes('Programming errors')) this.emit(task, '15_verification_failed', 'Checks failed');
        else if (out.includes('passed')) this.emit(task, '14_verification_passed', 'Checks passed');
      }
      if (out.includes('Branch:')) this.emit(task, '09_git_branch_prepared', 'Git branch in output');
      if (out.includes('git push')) this.emit(task, '16_git_push_attempted', 'Git push in output');
      if (out.includes('Auto-retry')) this.emit(task, '18_auto_retry_evaluated', 'Retry evaluated');
    }

    if (outputLen > 0 && (!prev || prev.outputLen === 0) && ['completed', 'failed'].includes(task.status)) {
      this.emit(task, '17_result_posted', 'Result stored');
      if (task.status === 'completed') {
        this.emit(task, '20_card_comment_added', 'Comment on card');
        this.emit(task, '21_notification_sent', 'Notification sent');
        this.emit(task, '22_task_completed', 'Done');
      } else if ((task.output || '').includes('Cancelled')) {
        this.emit(task, '24_task_cancelled', 'Cancelled');
      } else {
        this.emit(task, '23_task_failed', 'Failed');
      }
    }

    this.snapshots.set(task._id, { status: task.status, outputLen, terminalLogLen, hasClaimedAt: Boolean(task.claimedAt), updatedAt: task.updatedAt });
  }

  observeRetry(parentTaskId: string, newTask: AgentTask): void {
    if (this.runs.get(parentTaskId)) this.emit(newTask, '19_retry_task_created', `Retry after ${parentTaskId}`);
    this.observe(newTask);
  }

  checkStuckTasks(): StepEvent[] {
    const alerts: StepEvent[] = [];
    const thresholdMs = this.cfg.stuckThresholdMin * 60_000;
    for (const run of this.getActiveRuns()) {
      if (run.status !== 'running') continue;
      if (Date.now() - new Date(run.lastUpdatedAt).getTime() > thresholdMs) {
        alerts.push({ ts: new Date().toISOString(), taskId: run.taskId, cardId: run.cardId, boardId: run.boardId, stepId: '12_agent_finished', stepName: 'Stuck Task Alert', phase: 'Alert', status: 'running', detail: `Running > ${this.cfg.stuckThresholdMin} min` });
      }
    }
    return alerts;
  }

  private emit(task: AgentTask, stepId: WorkflowStepId, detail?: string): void {
    const run = this.runs.get(task._id);
    if (!run || run.completedSteps.includes(stepId)) return;
    const meta = stepMeta(stepId);
    const prevEvent = run.events[run.events.length - 1];
    const event: StepEvent = {
      ts: new Date().toISOString(), taskId: task._id, cardId: task.cardId, boardId: task.boardId,
      stepId, stepName: meta.name, phase: meta.phase, status: task.status, detail,
      durationMs: prevEvent ? Date.now() - new Date(prevEvent.ts).getTime() : undefined,
    };
    run.events.push(event);
    run.completedSteps.push(stepId);
    run.currentStep = stepId;
    fs.appendFileSync(this.cfg.eventLogPath, JSON.stringify(event) + '\n', 'utf8');
    this.onEvent?.(event, run);
  }
}
