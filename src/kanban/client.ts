import fs from 'fs';
import path from 'path';
import type { AgentTask, CardSummary, EndflowConfig } from '../types.js';

export class KanbanClient {
  private base: string;
  private auth: Record<string, string>;

  constructor(cfg: EndflowConfig) {
    this.base = cfg.kanbanServer.replace(/\/$/, '') + '/api';
    this.auth = {
      Authorization: `Bearer ${cfg.apiKey}`,
      'Content-Type': 'application/json',
    };
  }

  async getTasks(boardId?: string): Promise<AgentTask[]> {
    const qs = boardId ? `?boardId=${boardId}` : '';
    const res = await fetch(`${this.base}/agents/tasks${qs}`, { headers: this.auth });
    if (!res.ok) throw new Error(`GET tasks failed: ${res.status}`);
    return res.json() as Promise<AgentTask[]>;
  }

  async getTask(taskId: string): Promise<AgentTask> {
    const res = await fetch(`${this.base}/agents/tasks/${taskId}`, { headers: this.auth });
    if (!res.ok) throw new Error(`GET task ${taskId} failed: ${res.status}`);
    return res.json() as Promise<AgentTask>;
  }

  async getCard(cardId: string): Promise<CardSummary> {
    const res = await fetch(`${this.base}/cards/${cardId}`, { headers: this.auth });
    if (!res.ok) throw new Error(`GET card ${cardId} failed: ${res.status}`);
    return res.json() as Promise<CardSummary>;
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
  if (!apiKey) {
    throw new Error('KANBAN_API_KEY is required. Copy .env.example to .env and set your MCP API key.');
  }

  const boardIds = (process.env.ENDFLOW_BOARD_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  return {
    kanbanServer,
    apiKey,
    boardIds,
    pollMs: Number(process.env.ENDFLOW_POLL_MS || 2000),
    eventLogPath: process.env.ENDFLOW_EVENT_LOG || './data/endflow-events.jsonl',
    mattermostWebhook: process.env.ENDFLOW_MATTERMOST_WEBHOOK || '',
    stuckThresholdMin: Number(process.env.ENDFLOW_STUCK_THRESHOLD_MIN || 20),
  };
}

export function ensureDataDir(filePath: string): void {
  const dir = path.dirname(path.resolve(filePath));
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}
