export interface CompletionReport {
  cardTitle: string;
  boardName: string;
  status: 'completed' | 'failed' | 'partial';
  listMovedTo: string;
  workspace: string;
  agentOutput: string;
  durationMs: number;
  taskId: string;
  cardId: string;
}

function truncate(text: string, max: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max).trim()}…`;
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem ? `${min}m ${rem}s` : `${min}m`;
}

/** Detect if the agent reported scope limits or manual follow-up needed. */
export function detectPartialCompletion(output: string): boolean {
  const lower = output.toLowerCase();
  const signals = [
    'out of scope',
    'beyond the scope',
    'manual step',
    'requires manual',
    'cannot complete',
    'needs human',
    'follow-up required',
    'blocked by',
    'unable to',
  ];
  return signals.some((s) => lower.includes(s));
}

export function formatCompletionReport(report: CompletionReport): string {
  const emoji =
    report.status === 'completed' ? '✅' : report.status === 'partial' ? '⚠️' : '❌';
  const statusLabel =
    report.status === 'completed'
      ? 'Completed'
      : report.status === 'partial'
        ? 'Partially completed (left In Progress)'
        : 'Failed';

  const summary = truncate(report.agentOutput, 1200);

  return [
    `${emoji} **Endflow — Kanban task ${statusLabel}**`,
    '',
    `**Card:** ${report.cardTitle}`,
    `**Board:** ${report.boardName}`,
    `**Moved to:** ${report.listMovedTo}`,
    `**Workspace:** \`${report.workspace}\``,
    `**Duration:** ${formatDuration(report.durationMs)}`,
    '',
    '**Summary**',
    summary || '_No agent output captured._',
    '',
    `Task \`${report.taskId.slice(-8)}\` · Card \`${report.cardId.slice(-8)}\``,
  ].join('\n');
}
