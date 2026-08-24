import fs from 'fs';
import type {
  AgentTask,
  EndflowConfig,
  StepEvent,
  TaskStatus,
  WorkflowRun,
  WorkflowStepId,
} from '../types.js';
import { stepMeta } from '../workflow/steps.js';
import { ensureDataDir } from '../kanban/client.js';
import { friendlyAgentName } from '../observers/terminal.js';

interface TaskSnapshot {
  status: TaskStatus;
  outputLen: number;
  terminalLogLen: number;
  hasClaimedAt: boolean;
  hasStartedAt: boolean;
  updatedAt: string;
}

interface StepEmit {
  stepId: WorkflowStepId;
  detail?: string;
}

const ACTIVE_STATUSES: TaskStatus[] = ['pending', 'claimed', 'running'];

export function isActiveTask(status: TaskStatus): boolean {
  return ACTIVE_STATUSES.includes(status);
}

export class WorkflowTracker {
  private runs = new Map<string, WorkflowRun>();
  private snapshots = new Map<string, TaskSnapshot>();
  private cardTitles = new Map<string, string>();
  private onEvent?: (event: StepEvent, run: WorkflowRun) => void;

  constructor(
    private cfg: EndflowConfig,
    onEvent?: (event: StepEvent, run: WorkflowRun) => void,
  ) {
    this.onEvent = onEvent;
    ensureDataDir(cfg.eventLogPath);
  }

  setCardTitle(cardId: string, title: string): void {
    this.cardTitles.set(cardId, title);
    const run = [...this.runs.values()].find((r) => r.cardId === cardId);
    if (run) run.cardTitle = title;
  }

  getRun(taskId: string): WorkflowRun | undefined {
    return this.runs.get(taskId);
  }

  getActiveRuns(): WorkflowRun[] {
    return [...this.runs.values()].filter((r) => !['completed', 'failed'].includes(r.status));
  }

  /** How many steps will be replayed when joining mid-task or after completion. */
  countCatchUpSteps(task: AgentTask): number {
    return this.inferCompletedSteps(task).length;
  }

  /** Replay steps already completed when Endflow joins mid-task or after a job finishes. */
  observeCatchUp(task: AgentTask): WorkflowRun {
    const steps = this.inferCompletedSteps(task);
    const now = new Date().toISOString();

    const run: WorkflowRun = {
      taskId: task._id,
      cardId: task.cardId,
      boardId: task.boardId,
      cardTitle: this.cardTitles.get(task.cardId),
      agent: task.agent,
      startedAt: task.createdAt,
      lastUpdatedAt: task.updatedAt || now,
      currentStep: steps[steps.length - 1]?.stepId ?? '01_dispatch_created',
      completedSteps: [],
      status: task.status,
      events: [],
    };
    this.runs.set(task._id, run);

    for (const step of steps) {
      this.emit(task, step.stepId, step.detail, true);
    }

    this.snapshots.set(task._id, this.buildSnapshot(task));
    run.status = task.status;
    run.lastUpdatedAt = task.updatedAt || now;
    return run;
  }

  observe(task: AgentTask): void {
    let run = this.runs.get(task._id);
    const prev = this.snapshots.get(task._id);
    const now = new Date().toISOString();

    if (!run) {
      run = {
        taskId: task._id,
        cardId: task.cardId,
        boardId: task.boardId,
        cardTitle: this.cardTitles.get(task.cardId),
        agent: task.agent,
        startedAt: task.createdAt,
        lastUpdatedAt: now,
        currentStep: '01_dispatch_created',
        completedSteps: [],
        status: task.status,
        events: [],
      };
      this.runs.set(task._id, run);
      this.emit(task, '01_dispatch_created', 'Someone dispatched an agent from Kanban');
      this.emit(task, '02_task_pending', 'The job is waiting for the background runner');
    }

    run.status = task.status;
    run.lastUpdatedAt = task.updatedAt || now;

    if (task.status === 'pending' && !prev) {
      this.emit(task, '03_runner_poll_visible', 'It should be picked up on the next check');
    }

    if (task.claimedAt && (!prev || !prev.hasClaimedAt)) {
      this.emit(task, '04_task_claimed', 'The agent runner is taking ownership of this job');
    }

    if (task.status === 'running' && (!prev || prev.status !== 'running')) {
      this.emit(task, '05_task_running', 'The agent is starting up');
      if (task.workspacePath) {
        this.emit(task, '06_workspace_resolved', `Working in ${task.workspacePath}`);
      }
      this.emit(task, '07_terminal_ws_connecting', 'Connecting so you can see live updates');
      this.emit(task, '08_terminal_ws_connected', 'You can now follow progress in real time');
      this.emit(task, '10_agent_spawned', `Using ${friendlyAgentName(task.agent)}`);
    }

    const outputLen = (task.output || '').length;
    const terminalLogLen = (task.terminalLog || '').length;

    if (task.status === 'running' && outputLen > 0 && (!prev || outputLen > prev.outputLen)) {
      if (!run.completedSteps.includes('11_agent_output_streaming')) {
        this.emit(task, '11_agent_output_streaming', 'Output is coming in from the AI');
      }
    }

    if (prev && prev.status === 'running' && ['completed', 'failed'].includes(task.status)) {
      this.emitCompletionSteps(task);
    }

    if (outputLen > 0 && (!prev || prev.outputLen === 0) && ['completed', 'failed'].includes(task.status)) {
      this.emitPostProcessingSteps(task);
    }

    if (terminalLogLen > 0 && (!prev || terminalLogLen > prev.terminalLogLen)) {
      if (!run.completedSteps.includes('11_agent_output_streaming')) {
        this.emit(task, '11_agent_output_streaming', 'Output is coming in from the AI');
      }
    }

    this.snapshots.set(task._id, this.buildSnapshot(task));
  }

  observeRetry(parentTaskId: string, newTask: AgentTask): void {
    const parent = this.runs.get(parentTaskId);
    if (parent) {
      this.emit(newTask, '19_retry_task_created', 'A fresh attempt was queued because the last one failed');
    }
    this.observe(newTask);
  }

  checkStuckTasks(): StepEvent[] {
    const alerts: StepEvent[] = [];
    const thresholdMs = this.cfg.stuckThresholdMin * 60_000;
    const now = Date.now();

    for (const run of this.getActiveRuns()) {
      if (run.status !== 'running') continue;
      const snap = this.snapshots.get(run.taskId);
      const anchor = snap?.updatedAt ?? run.lastUpdatedAt;
      const started = new Date(anchor).getTime();
      if (now - started > thresholdMs) {
        const event: StepEvent = {
          ts: new Date().toISOString(),
          taskId: run.taskId,
          cardId: run.cardId,
          boardId: run.boardId,
          stepId: '12_agent_finished',
          stepName: 'This job may be stuck',
          phase: 'Warning',
          status: 'running',
          detail: `Still running after ${this.cfg.stuckThresholdMin} minutes with no sign of finishing`,
        };
        alerts.push(event);
      }
    }
    return alerts;
  }

  private inferCompletedSteps(task: AgentTask): StepEmit[] {
    const steps: StepEmit[] = [
      { stepId: '01_dispatch_created', detail: 'Someone dispatched an agent from Kanban' },
      { stepId: '02_task_pending', detail: 'The job is waiting for the background runner' },
      { stepId: '03_runner_poll_visible', detail: 'It should be picked up on the next check' },
    ];

    if (task.claimedAt || task.status === 'claimed' || task.status === 'running' || task.status === 'completed' || task.status === 'failed') {
      steps.push({ stepId: '04_task_claimed', detail: 'The agent runner is taking ownership of this job' });
    }

    const reachedExecution =
      task.status === 'running' || task.status === 'completed' || task.status === 'failed';

    if (reachedExecution) {
      steps.push({ stepId: '05_task_running', detail: 'The agent is starting up' });
      if (task.workspacePath) {
        steps.push({ stepId: '06_workspace_resolved', detail: `Working in ${task.workspacePath}` });
      }
      steps.push(
        { stepId: '07_terminal_ws_connecting', detail: 'Connecting so you can see live updates' },
        { stepId: '08_terminal_ws_connected', detail: 'You can now follow progress in real time' },
        { stepId: '10_agent_spawned', detail: `Using ${friendlyAgentName(task.agent)}` },
      );

      const outputLen = (task.output || '').length;
      const terminalLogLen = (task.terminalLog || '').length;
      if (outputLen > 0 || terminalLogLen > 0) {
        steps.push({ stepId: '11_agent_output_streaming', detail: 'Output is coming in from the AI' });
      }
    }

    if (task.status === 'completed' || task.status === 'failed') {
      steps.push(...this.inferCompletionSteps(task));
      if ((task.output || '').length > 0 || (task.terminalLog || '').length > 0) {
        steps.push(...this.inferPostProcessingSteps(task));
      }
    }

    return steps;
  }

  private inferCompletionSteps(task: AgentTask): StepEmit[] {
    const steps: StepEmit[] = [
      {
        stepId: '12_agent_finished',
        detail:
          task.status === 'completed'
            ? 'The AI finished successfully'
            : 'The AI stopped with a problem',
      },
    ];

    const out = task.output || '';
    if (out.includes('Running programming verification') || out.includes('Verification')) {
      steps.push({ stepId: '13_verification_started', detail: 'Lint and syntax checks are running' });
      if (out.includes('Verification failed') || out.includes('Programming errors')) {
        steps.push({ stepId: '15_verification_failed', detail: 'Something in the code did not pass checks' });
      } else if (out.includes('Verification passed') || out.includes('All checks passed')) {
        steps.push({ stepId: '14_verification_passed', detail: 'Everything looked good' });
      }
    }

    if (out.includes('GitHub repo:') || out.includes('Branch:')) {
      steps.push({ stepId: '09_git_branch_prepared', detail: 'A working branch was set up for this card' });
    }
    if (out.includes('git push') || out.includes('Pushed branch')) {
      steps.push({ stepId: '16_git_push_attempted', detail: 'Code was pushed to the remote repository' });
    }
    if (out.includes('Auto-retry') || out.includes('# Fix errors for:')) {
      steps.push({ stepId: '18_auto_retry_evaluated', detail: 'The system decided whether another attempt is needed' });
    }

    return steps;
  }

  private inferPostProcessingSteps(task: AgentTask): StepEmit[] {
    const steps: StepEmit[] = [{ stepId: '17_result_posted', detail: 'The outcome was saved back to Kanban' }];

    if (task.status === 'completed') {
      steps.push(
        { stepId: '20_card_comment_added', detail: 'A success note was added to the card' },
        { stepId: '21_notification_sent', detail: 'Assignees were notified that the job is done' },
        { stepId: '22_task_completed', detail: 'This workflow is complete' },
      );
    } else if ((task.output || '').includes('Cancelled')) {
      steps.push({ stepId: '24_task_cancelled', detail: 'The job was stopped before it finished' });
    } else {
      steps.push({ stepId: '23_task_failed', detail: 'The job ended without succeeding' });
    }

    return steps;
  }

  private emitCompletionSteps(task: AgentTask): void {
    for (const step of this.inferCompletionSteps(task)) {
      this.emit(task, step.stepId, step.detail);
    }
  }

  private emitPostProcessingSteps(task: AgentTask): void {
    for (const step of this.inferPostProcessingSteps(task)) {
      this.emit(task, step.stepId, step.detail);
    }
  }

  private buildSnapshot(task: AgentTask): TaskSnapshot {
    return {
      status: task.status,
      outputLen: (task.output || '').length,
      terminalLogLen: (task.terminalLog || '').length,
      hasClaimedAt: Boolean(task.claimedAt),
      hasStartedAt: Boolean(task.startedAt),
      updatedAt: task.updatedAt,
    };
  }

  private emit(task: AgentTask, stepId: WorkflowStepId, detail?: string, catchUp = false): void {
    const run = this.runs.get(task._id);
    if (!run) return;
    if (run.completedSteps.includes(stepId)) return;

    const meta = stepMeta(stepId);
    const prevEvent = run.events[run.events.length - 1];
    const durationMs =
      catchUp || !prevEvent ? undefined : Date.now() - new Date(prevEvent.ts).getTime();

    const event: StepEvent = {
      ts: new Date().toISOString(),
      taskId: task._id,
      cardId: task.cardId,
      boardId: task.boardId,
      stepId,
      stepName: meta.name,
      phase: meta.phase,
      status: task.status,
      detail,
      durationMs,
      catchUp,
    };

    run.events.push(event);
    run.completedSteps.push(stepId);
    run.currentStep = stepId;

    this.appendLog(event);
    this.onEvent?.(event, run);
  }

  private appendLog(event: StepEvent): void {
    fs.appendFileSync(this.cfg.eventLogPath, JSON.stringify(event) + '\n', 'utf8');
  }
}
