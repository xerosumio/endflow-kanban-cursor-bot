import type { EndflowConfig, StepEvent, TaskStatus, WorkflowRun, WorkflowStepId } from '../types.js';
import { WORKFLOW_STEPS } from '../workflow/steps.js';
import { dashboardBus, type ActivityEntry } from './eventBus.js';

const MAX_EVENTS = 1000;
const MAX_ACTIVITY = 200;
const MAX_TERMINAL = 120_000;

export interface DashboardStatus {
  startedAt: string;
  uptimeSec: number;
  mode: string;
  kanbanServer: string;
  boardIds: string[];
  pollMs: number;
  workspaceFallback: string;
  openCursor: boolean;
  moveToDone: boolean;
  busy: boolean;
  lastPollAt: string | null;
  activeRuns: number;
  completedRuns: number;
  failedRuns: number;
  totalEvents: number;
  wsClients: number;
  mattermostConfigured: boolean;
}

export class DashboardState {
  private runs = new Map<string, WorkflowRun>();
  private terminal = new Map<string, string>();
  private events: StepEvent[] = [];
  private activity: ActivityEntry[] = [];
  private startedAt = new Date().toISOString();
  private busy = false;
  private lastPollAt: string | null = null;
  private wsClients = 0;

  constructor(private cfg: EndflowConfig) {}

  bootstrap(): void {
    dashboardBus.subscribe((msg) => {
      if (msg.type === 'connected') this.wsClients = msg.clientCount;
    });
    this.logActivity('info', `Endflow dashboard online on port ${this.cfg.dashboardPort}`);
    this.publishStatus();
  }

  setBusy(busy: boolean): void {
    this.busy = busy;
    this.publishStatus();
  }

  markPoll(): void {
    this.lastPollAt = new Date().toISOString();
    this.publishStatus();
  }

  setWsClients(count: number): void {
    this.wsClients = count;
    this.publishStatus();
  }

  getRun(taskId: string): WorkflowRun | undefined {
    return this.runs.get(taskId);
  }

  getRuns(): WorkflowRun[] {
    return [...this.runs.values()].sort(
      (a, b) => new Date(b.lastUpdatedAt).getTime() - new Date(a.lastUpdatedAt).getTime(),
    );
  }

  getActiveRuns(): WorkflowRun[] {
    return this.getRuns().filter((r) => !['completed', 'failed'].includes(r.status));
  }

  getRecentEvents(limit = 100): StepEvent[] {
    return this.events.slice(-limit);
  }

  getActivity(limit = 80): ActivityEntry[] {
    return this.activity.slice(-limit);
  }

  getTerminal(taskId: string): string {
    return this.terminal.get(taskId) || '';
  }

  ensureRun(input: {
    taskId: string;
    cardId: string;
    boardId: string;
    cardTitle?: string;
    agent: string;
    status: TaskStatus;
  }): WorkflowRun {
    let run = this.runs.get(input.taskId);
    if (run) {
      run.status = input.status;
      run.lastUpdatedAt = new Date().toISOString();
      if (input.cardTitle) run.cardTitle = input.cardTitle;
      dashboardBus.publish({ type: 'run_update', run: { ...run } });
      return run;
    }

    run = {
      taskId: input.taskId,
      cardId: input.cardId,
      boardId: input.boardId,
      cardTitle: input.cardTitle,
      agent: input.agent,
      startedAt: new Date().toISOString(),
      lastUpdatedAt: new Date().toISOString(),
      currentStep: '01_dispatch_created',
      completedSteps: [],
      status: input.status,
      events: [],
    };
    this.runs.set(input.taskId, run);
    dashboardBus.publish({ type: 'run_update', run: { ...run } });
    return run;
  }

  recordStep(event: StepEvent, run: WorkflowRun): void {
    this.events.push(event);
    if (this.events.length > MAX_EVENTS) this.events.splice(0, this.events.length - MAX_EVENTS);
    this.runs.set(run.taskId, run);
    dashboardBus.publish({ type: 'step', event, run: { ...run } });
    this.publishStatus();
  }

  appendTerminal(taskId: string, chunk: string): void {
    const prev = this.terminal.get(taskId) || '';
    const next = (prev + chunk).slice(-MAX_TERMINAL);
    this.terminal.set(taskId, next);
    dashboardBus.publish({ type: 'terminal', taskId, chunk });
  }

  logActivity(
    level: ActivityEntry['level'],
    message: string,
    extra?: { taskId?: string; cardTitle?: string },
  ): void {
    const entry: ActivityEntry = {
      ts: new Date().toISOString(),
      level,
      message,
      taskId: extra?.taskId,
      cardTitle: extra?.cardTitle,
    };
    this.activity.push(entry);
    if (this.activity.length > MAX_ACTIVITY) this.activity.splice(0, this.activity.length - MAX_ACTIVITY);
    dashboardBus.publish({ type: 'activity', entry });
  }

  getStatus(): DashboardStatus {
    const runs = this.getRuns();
    return {
      startedAt: this.startedAt,
      uptimeSec: Math.floor((Date.now() - new Date(this.startedAt).getTime()) / 1000),
      mode: this.cfg.mode,
      kanbanServer: this.cfg.kanbanServer,
      boardIds: this.cfg.boardIds,
      pollMs: this.cfg.pollMs,
      workspaceFallback: this.cfg.workspaceFallback,
      openCursor: this.cfg.openCursorApp,
      moveToDone: this.cfg.moveToDone,
      busy: this.busy,
      lastPollAt: this.lastPollAt,
      activeRuns: runs.filter((r) => !['completed', 'failed'].includes(r.status)).length,
      completedRuns: runs.filter((r) => r.status === 'completed').length,
      failedRuns: runs.filter((r) => r.status === 'failed').length,
      totalEvents: this.events.length,
      wsClients: this.wsClients,
      mattermostConfigured: Boolean(
        this.cfg.mattermost.url && this.cfg.mattermost.token && this.cfg.mattermost.notifyUsername,
      ),
    };
  }

  getSteps() {
    return WORKFLOW_STEPS;
  }

  updateRunStatus(taskId: string, status: TaskStatus): void {
    const run = this.runs.get(taskId);
    if (!run) return;
    run.status = status;
    run.lastUpdatedAt = new Date().toISOString();
    dashboardBus.publish({ type: 'run_update', run: { ...run } });
    this.publishStatus();
  }

  publishStatus(): void {
    dashboardBus.publish({ type: 'status', status: this.getStatus() as unknown as Record<string, unknown> });
  }

  currentStepIndex(stepId: WorkflowStepId): number {
    return WORKFLOW_STEPS.findIndex((s) => s.id === stepId);
  }
}

let globalState: DashboardState | null = null;

export function initDashboardState(cfg: EndflowConfig): DashboardState {
  globalState = new DashboardState(cfg);
  globalState.bootstrap();
  return globalState;
}

export function getDashboardState(): DashboardState | null {
  return globalState;
}
