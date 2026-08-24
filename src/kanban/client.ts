import fs from 'fs';
import path from 'path';
import type {
  AgentTask,
  BoardInfo,
  CardSummary,
  EndflowConfig,
  KanbanList,
} from '../types.js';

export class KanbanClient {
  private base: string;
  private auth: Record<string, string>;

  constructor(private cfg: EndflowConfig) {
    this.base = cfg.kanbanServer.replace(/\/$/, '') + '/api';
    this.auth = {
      Authorization: `Bearer ${cfg.apiKey}`,
      'Content-Type': 'application/json',
    };
  }

  private async request(path: string, init?: RequestInit): Promise<Response> {
    const res = await fetch(`${this.base}${path}`, { ...init, headers: { ...this.auth, ...init?.headers } });
    if (res.status === 401) {
      throw new Error(
        'Kanban API returned 401 Unauthorized. Set a real KANBAN_API_KEY in .env — copy it from Open Kanban → Settings → MCP Connection (not the .env.example placeholder).',
      );
    }
    return res;
  }

  async getTasks(boardId?: string): Promise<AgentTask[]> {
    const qs = boardId ? `?boardId=${boardId}` : '';
    const res = await this.request(`/agents/tasks${qs}`);
    if (!res.ok) throw new Error(`GET tasks failed: ${res.status}`);
    return res.json() as Promise<AgentTask[]>;
  }

  async getPendingTasks(runnerId: string): Promise<AgentTask[]> {
    const res = await this.request(
      `/agents/tasks/pending?runnerId=${encodeURIComponent(runnerId)}`,
    );
    if (!res.ok) throw new Error(`GET pending tasks failed: ${res.status}`);
    return res.json() as Promise<AgentTask[]>;
  }

  async getTask(taskId: string): Promise<AgentTask> {
    const res = await this.request(`/agents/tasks/${taskId}`);
    if (!res.ok) throw new Error(`GET task ${taskId} failed: ${res.status}`);
    return res.json() as Promise<AgentTask>;
  }

  async claimTask(taskId: string, runnerId: string): Promise<AgentTask> {
    const res = await this.request(`/agents/tasks/${taskId}/claim`, {
      method: 'PATCH',
      body: JSON.stringify({ claimedBy: runnerId }),
    });
    if (!res.ok) throw new Error(`Claim task failed: ${res.status}`);
    return res.json() as Promise<AgentTask>;
  }

  async setTaskStatus(taskId: string, status: 'running' | 'completed' | 'failed'): Promise<AgentTask> {
    const res = await this.request(`/agents/tasks/${taskId}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    if (!res.ok) throw new Error(`Set task status failed: ${res.status}`);
    return res.json() as Promise<AgentTask>;
  }

  async postTaskResult(
    taskId: string,
    output: string,
    status: 'completed' | 'failed',
    terminalLog?: string,
  ): Promise<AgentTask> {
    const res = await this.request(`/agents/tasks/${taskId}/result`, {
      method: 'PATCH',
      body: JSON.stringify({ output, status, terminalLog }),
    });
    if (!res.ok) throw new Error(`Post task result failed: ${res.status}`);
    return res.json() as Promise<AgentTask>;
  }

  /** MCP client secrets cannot read /cards — fall back to task prompt metadata. */
  async getCard(cardId: string): Promise<CardSummary | null> {
    const res = await fetch(`${this.base}/cards/${cardId}`, { headers: this.auth });
    if (res.status === 401) return null;
    if (!res.ok) throw new Error(`GET card ${cardId} failed: ${res.status}`);
    return res.json() as Promise<CardSummary>;
  }

  async resolveCard(task: AgentTask): Promise<{ card: CardSummary; cardApiAvailable: boolean }> {
    const card = await this.getCard(task.cardId);
    if (card) return { card, cardApiAvailable: true };
    return { card: cardFromTask(task), cardApiAvailable: false };
  }

  async getBoard(boardId: string): Promise<BoardInfo> {
    const res = await this.request(`/boards/${boardId}`);
    if (!res.ok) throw new Error(`GET board ${boardId} failed: ${res.status}`);
    return res.json() as Promise<BoardInfo>;
  }

  /** Returns false when MCP key lacks card write access (401). */
  async tryMoveCard(cardId: string, listId: string, position?: number): Promise<boolean> {
    const res = await fetch(`${this.base}/cards/${cardId}/move`, {
      method: 'PUT',
      headers: this.auth,
      body: JSON.stringify({ listId, position }),
    });
    if (res.status === 401) return false;
    if (!res.ok) throw new Error(`Move card failed: ${res.status}`);
    return true;
  }

  findDoneList(lists: KanbanList[]): KanbanList | undefined {
    return lists.find((l) => l.isDone) ?? lists.find((l) => /done/i.test(l.title));
  }

  findInProgressList(lists: KanbanList[]): KanbanList | undefined {
    return (
      lists.find((l) => /in progress/i.test(l.title)) ??
      lists.find((l) => !l.isDone && !/to do|todo|backlog/i.test(l.title))
    );
  }

  wsBase(server: string): string {
    const url = new URL(server);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    return url.origin;
  }
}

export function loadConfig(): EndflowConfig {
  const kanbanServer = process.env.KANBAN_SERVER || 'http://localhost:3002';
  const apiKey = process.env.KANBAN_API_KEY || '';
  if (!apiKey || apiKey.includes('your_key_here')) {
    throw new Error(
      'KANBAN_API_KEY is missing or still the .env.example placeholder. Open Kanban → Settings → MCP Connection → copy Client Secret into .env',
    );
  }

  const boardIds = (process.env.ENDFLOW_BOARD_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const mode = (process.env.ENDFLOW_MODE || 'orchestrate').toLowerCase();
  if (mode !== 'monitor' && mode !== 'orchestrate') {
    throw new Error('ENDFLOW_MODE must be "monitor" or "orchestrate"');
  }

  return {
    kanbanServer,
    apiKey,
    boardIds,
    pollMs: Number(process.env.ENDFLOW_POLL_MS || 2000),
    eventLogPath: process.env.ENDFLOW_EVENT_LOG || './data/endflow-events.jsonl',
    mattermostWebhook: process.env.ENDFLOW_MATTERMOST_WEBHOOK || '',
    mattermost: {
      url: process.env.MATTERMOST_URL || '',
      token: process.env.MATTERMOST_TOKEN || '',
      notifyUsername: process.env.MATTERMOST_NOTIFY_USER || '',
    },
    stuckThresholdMin: Number(process.env.ENDFLOW_STUCK_THRESHOLD_MIN || 20),
    recentTasksLimit: Number(process.env.ENDFLOW_RECENT_TASKS || 3),
    mode: mode as 'monitor' | 'orchestrate',
    runnerId: process.env.ENDFLOW_RUNNER_ID || 'endflow',
    workspaceFallback: process.env.ENDFLOW_WORKSPACE_FALLBACK || process.cwd(),
    moveToDone: (process.env.ENDFLOW_MOVE_TO_DONE || 'true').toLowerCase() !== 'false',
    openCursorApp: (process.env.ENDFLOW_OPEN_CURSOR || 'true').toLowerCase() !== 'false',
    cursorApiKey: process.env.CURSOR_API_KEY || '',
    dashboardEnabled: (process.env.ENDFLOW_DASHBOARD_ENABLED || 'true').toLowerCase() !== 'false',
    dashboardPort: Number(process.env.ENDFLOW_DASHBOARD_PORT || 3847),
  };
}

/** Runner IDs to poll — Kanban sets targetRunner to boardId when unset on dispatch. */
export function cardFromTask(task: AgentTask): CardSummary {
  const titleMatch = task.prompt.match(/^#\s+(.+?)(?:\n|$)/);
  return {
    _id: task.cardId,
    boardId: task.boardId,
    title: titleMatch?.[1]?.trim() || `Card ${task.cardId.slice(-6)}`,
  };
}

export function resolveRunnerIds(cfg: EndflowConfig): string[] {
  if (cfg.boardIds.length) return cfg.boardIds;
  return [cfg.runnerId];
}

export function ensureDataDir(filePath: string): void {
  const dir = path.dirname(path.resolve(filePath));
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}
