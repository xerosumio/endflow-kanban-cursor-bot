import WebSocket from 'ws';
import type { EndflowConfig, StepEvent, WorkflowRun } from '../types.js';
import { KanbanClient } from '../kanban/client.js';

/**
 * Optional live terminal observer — connects to /ws/terminal/:taskId
 * to confirm output streaming in real time (step 11).
 */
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

    ws.on('open', () => {
      ws.send(JSON.stringify({ type: 'auth', apiKey: this.cfg.apiKey }));
    });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as { type: string; data?: string };
        if (msg.type === 'output' && msg.data) {
          this.onOutput(taskId, msg.data);
        }
      } catch {
        // ignore malformed frames
      }
    });

    ws.on('close', () => {
      this.sockets.delete(taskId);
    });

    ws.on('error', () => {
      this.sockets.delete(taskId);
    });

    this.sockets.set(taskId, ws);
  }

  unwatch(taskId: string): void {
    const ws = this.sockets.get(taskId);
    if (ws) {
      ws.close();
      this.sockets.delete(taskId);
    }
  }

  closeAll(): void {
    for (const id of this.sockets.keys()) this.unwatch(id);
  }
}

export async function postMattermostAlert(webhook: string, run: WorkflowRun, event: StepEvent): Promise<void> {
  if (!webhook) return;

  const text = [
    `**Endflow alert** — ${event.stepName}`,
    `Card: ${run.cardTitle || run.cardId}`,
    `Task: \`${run.taskId}\``,
    `Agent: ${friendlyAgentName(run.agent)}`,
    `Status: ${run.status}`,
    event.detail ? `Details: ${event.detail}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  try {
    const res = await fetch(webhook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      console.error(
        `[endflow] Mattermost webhook failed (${res.status}): ${body.slice(0, 200)}`,
      );
    }
  } catch (err) {
    console.error(
      `[endflow] Mattermost webhook failed: ${err instanceof Error ? err.message : err}`,
    );
  }
}

export function friendlyAgentName(agent: string): string {
  switch (agent) {
    case 'cursor':
      return 'Cursor';
    case 'claude-code':
      return 'Claude Code';
    case 'codex':
      return 'Codex';
    default:
      return agent;
  }
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem ? `${min}m ${rem}s` : `${min}m`;
}

function cardLabel(run: WorkflowRun): string {
  return run.cardTitle ? `"${run.cardTitle}"` : 'Untitled card';
}

export function formatConsoleEvent(event: StepEvent, run: WorkflowRun): string {
  const detail = event.detail ? ` — ${event.detail}` : '';
  if (event.catchUp) {
    return `[endflow] ${cardLabel(run)}: ✓ ${event.stepName}${detail} (already done)`;
  }
  const timing =
    event.durationMs != null ? ` (${formatDuration(event.durationMs)} since last step)` : '';
  return `[endflow] ${cardLabel(run)}: ${event.stepName}${detail}${timing}`;
}

export function formatCatchUpIntro(
  cardTitle: string | undefined,
  stepCount: number,
  opts?: { finished?: boolean },
): string {
  const card = cardTitle ? `"${cardTitle}"` : 'Untitled card';
  if (opts?.finished) {
    return `[endflow] ${card}: Replaying the last finished job — ${stepCount} step(s)`;
  }
  return `[endflow] ${card}: Catching you up — ${stepCount} step(s) already happened before you connected`;
}

const LOG_REPLAY_MAX_LINES = 40;

/** Print stored terminalLog / runner output so late joiners see what already ran. */
export function formatStoredLogReplay(run: WorkflowRun, task: { terminalLog?: string; output?: string }): string[] {
  const lines: string[] = [];
  const terminalLog = task.terminalLog?.trim();
  const output = task.output?.trim();

  if (terminalLog) {
    const allLines = terminalLog.split('\n');
    const tail = allLines.slice(-LOG_REPLAY_MAX_LINES);
    const omitted = allLines.length - tail.length;
    lines.push(
      `[endflow] ${cardLabel(run)}: Earlier AI output${omitted > 0 ? ` (last ${tail.length} of ${allLines.length} lines)` : ''} —`,
    );
    for (const line of tail) {
      if (line.trim()) lines.push(`[endflow]   ${line}`);
    }
  }

  if (output && output !== terminalLog) {
    const summary = output.length > 600 ? `${output.slice(0, 600).trim()}…` : output;
    lines.push(`[endflow] ${cardLabel(run)}: Runner summary —`);
    for (const line of summary.split('\n').slice(0, 15)) {
      if (line.trim()) lines.push(`[endflow]   ${line}`);
    }
  }

  return lines;
}

export function formatLiveOutput(run: WorkflowRun, chunk: string): string {
  const snippet = chunk.slice(0, 120).replace(/\s+/g, ' ').trim();
  return `[endflow] ${cardLabel(run)}: The AI said — ${snippet}${snippet.length >= 120 ? '…' : ''}`;
}
