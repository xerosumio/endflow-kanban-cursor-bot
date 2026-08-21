import WebSocket from 'ws';
import type { EndflowConfig, StepEvent, WorkflowRun } from '../types.js';
import { KanbanClient } from '../kanban/client.js';

export class TerminalObserver {
  private sockets = new Map<string, WebSocket>();
  private client: KanbanClient;

  constructor(
    private cfg: EndflowConfig,
    private onOutput: (taskId: string, chunk: string) => void,
  ) {
    this.client = new KanbanClient(cfg);
  }

  watch(taskId: string): void {
    if (this.sockets.has(taskId)) return;
    const wsUrl = `${this.client.wsBase(this.cfg.kanbanServer)}/ws/terminal/${taskId}`;
    const ws = new WebSocket(wsUrl);
    ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', apiKey: this.cfg.apiKey })));
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as { type: string; data?: string };
        if (msg.type === 'output' && msg.data) this.onOutput(taskId, msg.data);
      } catch { /* ignore */ }
    });
    ws.on('close', () => this.sockets.delete(taskId));
    ws.on('error', () => this.sockets.delete(taskId));
    this.sockets.set(taskId, ws);
  }

  unwatch(taskId: string): void {
    this.sockets.get(taskId)?.close();
    this.sockets.delete(taskId);
  }

  closeAll(): void {
    for (const id of this.sockets.keys()) this.unwatch(id);
  }
}

export async function postMattermostAlert(webhook: string, run: WorkflowRun, event: StepEvent): Promise<void> {
  if (!webhook) return;
  const text = [
    `**Endflow Alert** — ${event.stepName}`,
    `Card: ${run.cardTitle || run.cardId}`,
    `Task: \`${run.taskId}\``,
    `Agent: ${run.agent}`,
    event.detail ? `Detail: ${event.detail}` : '',
  ].filter(Boolean).join('\n');
  await fetch(webhook, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  });
}

export function formatConsoleEvent(event: StepEvent, run: WorkflowRun): string {
  const title = run.cardTitle ? ` "${run.cardTitle}"` : '';
  const dur = event.durationMs != null ? ` (+${event.durationMs}ms)` : '';
  const detail = event.detail ? ` — ${event.detail}` : '';
  return `[endflow] [${event.phase}] ${event.stepName}${title} (task ${event.taskId.slice(-6)})${dur}${detail}`;
}
