import type { AgentTask, StepEvent, TaskStatus, WorkflowStepId } from '../types.js';
import { stepMeta } from '../workflow/steps.js';
import { getDashboardState } from './state.js';

export class DashboardEmitter {
  private get state() {
    return getDashboardState();
  }

  taskSeen(task: AgentTask, cardTitle?: string): void {
    if (!this.state) return;
    this.state.ensureRun({
      taskId: task._id,
      cardId: task.cardId,
      boardId: task.boardId,
      cardTitle,
      agent: task.agent,
      status: task.status,
    });
  }

  emitStep(
    task: AgentTask,
    stepId: WorkflowStepId,
    detail?: string,
    cardTitle?: string,
  ): void {
    const state = this.state;
    if (!state) return;

    const run = state.ensureRun({
      taskId: task._id,
      cardId: task.cardId,
      boardId: task.boardId,
      cardTitle,
      agent: task.agent,
      status: task.status,
    });

    if (run.completedSteps.includes(stepId)) return;

    const meta = stepMeta(stepId);
    const prevEvent = run.events[run.events.length - 1];
    const durationMs = prevEvent ? Date.now() - new Date(prevEvent.ts).getTime() : undefined;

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
    };

    run.events.push(event);
    run.completedSteps.push(stepId);
    run.currentStep = stepId;
    run.status = task.status;
    run.lastUpdatedAt = event.ts;
    if (cardTitle) run.cardTitle = cardTitle;

    state.recordStep(event, run);
    state.logActivity('info', `${meta.phase}: ${meta.name}`, {
      taskId: task._id,
      cardTitle: run.cardTitle,
    });
  }

  updateStatus(taskId: string, status: TaskStatus): void {
    this.state?.updateRunStatus(taskId, status);
  }

  terminal(taskId: string, chunk: string): void {
    this.state?.appendTerminal(taskId, chunk);
  }

  poll(message: string): void {
    this.state?.markPoll();
    this.state?.logActivity('info', message);
  }

  warn(message: string, extra?: { taskId?: string; cardTitle?: string }): void {
    this.state?.logActivity('warn', message, extra);
  }

  error(message: string, extra?: { taskId?: string; cardTitle?: string }): void {
    this.state?.logActivity('error', message, extra);
  }

  success(message: string, extra?: { taskId?: string; cardTitle?: string }): void {
    this.state?.logActivity('success', message, extra);
  }

  busy(busy: boolean): void {
    this.state?.setBusy(busy);
  }
}

export const dashboardEmitter = new DashboardEmitter();
