import type { EndflowConfig, AgentTask } from '../types.js';
import { KanbanClient } from '../kanban/client.js';
import {
  detectSuccess,
  openCursorWorkspace,
  resolveWorkspace,
  runCursorAgent,
} from '../cursor/agent.js';
import { TerminalRelay } from '../cursor/terminalRelay.js';

export class EndflowOrchestrator {
  private client: KanbanClient;
  private busy = false;

  constructor(private cfg: EndflowConfig) {
    this.client = new KanbanClient(cfg);
  }

  async pollOnce(): Promise<void> {
    if (this.busy) return;

    let pending = await this.client.getPendingTasks(this.cfg.runnerId);
    if (this.cfg.boardIds.length) {
      const allowed = new Set(this.cfg.boardIds);
      pending = pending.filter((t) => allowed.has(t.boardId));
    }

    const task = pending[0];
    if (!task) return;

    if (task.agent !== 'cursor') {
      console.warn(
        `[endflow] Skipping task ${task._id.slice(-6)} — agent "${task.agent}" (Endflow orchestrator only runs Cursor)`,
      );
      return;
    }

    this.busy = true;
    try {
      await this.executeTask(task);
    } finally {
      this.busy = false;
    }
  }

  private async executeTask(task: AgentTask): Promise<void> {
    console.log(`[endflow] Orchestrating task ${task._id.slice(-6)} for card ${task.cardId.slice(-6)}`);

    const board = await this.client.getBoard(task.boardId);
    const card = await this.client.getCard(task.cardId);
    const lists = board.lists ?? [];
    const workspace = resolveWorkspace(
      task.workspacePath,
      board.projectConfig?.workspacePath,
      this.cfg.workspaceFallback,
    );

    const inProgressList = this.client.findInProgressList(lists);
    if (inProgressList && card.listId !== inProgressList._id) {
      await this.client.moveCard(task.cardId, inProgressList._id);
      console.log(`[endflow] Moved "${card.title}" → ${inProgressList.title}`);
    }

    await this.client.claimTask(task._id, this.cfg.runnerId);
    await this.client.setTaskStatus(task._id, 'running');

    if (this.cfg.openCursorApp) {
      console.log(`[endflow] Opening Cursor on ${workspace}`);
      try {
        await openCursorWorkspace(workspace);
      } catch (err) {
        console.warn(
          `[endflow] Could not focus Cursor app: ${err instanceof Error ? err.message : err}`,
        );
      }
    }

    const relay = new TerminalRelay();
    const wsBase = this.client.wsBase(this.cfg.kanbanServer);
    try {
      await relay.connect(wsBase, task._id, this.cfg.apiKey);
    } catch (err) {
      console.warn(`[endflow] Terminal relay unavailable: ${err instanceof Error ? err.message : err}`);
    }

    const fullPrompt = [
      `# Kanban card: ${card.title}`,
      `Card ID: ${task.cardId}`,
      board.projectConfig?.githubRepo ? `GitHub repo: ${board.projectConfig.githubRepo}` : '',
      '',
      'Implement this task fully in the workspace. When finished, summarize what you changed.',
      '',
      task.prompt,
    ]
      .filter(Boolean)
      .join('\n');

    relay.sendOutput('Endflow started a new Cursor agent session for this card…\n');
    console.log(`[endflow] Starting Cursor agent in ${workspace}`);

    const result = await runCursorAgent({
      prompt: fullPrompt,
      cwd: workspace,
      apiKey: this.cfg.cursorApiKey || undefined,
      onOutput: (chunk) => {
        relay.sendOutput(chunk);
        process.stdout.write(chunk);
      },
    });

    const success = detectSuccess(result.output, result.code, result.streamSuccess);
    const status = success ? 'completed' : 'failed';

    relay.close(result.code);
    await this.client.postTaskResult(task._id, result.output, status, relay.getLog());

    if (success && this.cfg.moveToDone) {
      const doneList = this.client.findDoneList(lists);
      if (doneList) {
        await this.client.moveCard(task.cardId, doneList._id);
        console.log(`[endflow] Moved "${card.title}" → ${doneList.title}`);
      } else {
        console.warn('[endflow] No Done list found on board — card left in place');
      }
    }

    console.log(`[endflow] Task ${task._id.slice(-6)} ${status}`);
  }
}

export async function runOrchestrator(cfg: EndflowConfig): Promise<void> {
  const orchestrator = new EndflowOrchestrator(cfg);

  console.log('[endflow] Endflow orchestrator — Kanban → Cursor → Done');
  console.log(`[endflow] Kanban server: ${cfg.kanbanServer}`);
  console.log(`[endflow] Runner ID: ${cfg.runnerId}`);
  console.log(`[endflow] Poll every ${cfg.pollMs / 1000}s · open Cursor: ${cfg.openCursorApp} · move to Done: ${cfg.moveToDone}`);
  if (cfg.boardIds.length) {
    console.log(`[endflow] Boards: ${cfg.boardIds.join(', ')}`);
  }

  const tick = async () => {
    try {
      await orchestrator.pollOnce();
    } catch (err) {
      console.error('[endflow] Orchestrator error:', err instanceof Error ? err.message : err);
    }
  };

  await tick();
  setInterval(tick, cfg.pollMs);
}
