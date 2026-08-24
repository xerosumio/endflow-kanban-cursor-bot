import type { StepEvent, WorkflowRun } from '../types.js';

export type DashboardMessage =
  | { type: 'step'; event: StepEvent; run: WorkflowRun }
  | { type: 'terminal'; taskId: string; chunk: string }
  | { type: 'run_update'; run: WorkflowRun }
  | { type: 'status'; status: Record<string, unknown> }
  | { type: 'activity'; entry: ActivityEntry }
  | { type: 'connected'; clientCount: number };

export interface ActivityEntry {
  ts: string;
  level: 'info' | 'warn' | 'error' | 'success';
  message: string;
  taskId?: string;
  cardTitle?: string;
}

type Listener = (msg: DashboardMessage) => void;

class DashboardEventBus {
  private listeners = new Set<Listener>();

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  publish(msg: DashboardMessage): void {
    for (const listener of this.listeners) listener(msg);
  }
}

export const dashboardBus = new DashboardEventBus();
