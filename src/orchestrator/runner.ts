import type { EndflowConfig, AgentTask } from '../types.js';
import { KanbanClient, resolveRunnerIds } from '../kanban/client.js';
import {
  detectSuccess,
  openCursorWorkspace,
  resolveWorkspace,
  runCursorAgent,
} from '../cursor/agent.js';
import { TerminalRelay } from '../cursor/terminalRelay.js';
import { sendDirectMessage, isMattermostConfigured } from '../mattermost/client.js';
import {
  detectPartialCompletion,
  formatCompletionReport,
} from '../mattermost/report.js';

export class EndflowOrchestrator {
  private client: KanbanClient;
  private busy = false;

  constructor(private cfg: EndflowConfig) {
    this.client = new KanbanClient(cfg);
  }

  async pollOnce(): Promise<void> {
    if (this.busy) return;

    for (const runnerId of resolveRunnerIds(this.cfg)) {
      const pending = await this.client.getPendingTasks(runnerId);
      const task = pending.find((t) => t.agent === 'cursor');
      if (!task) continue;

      this.busy = true;
      try {
        await this.executeTask(task, runnerId);
      } finally {
        this.busy = false;
      }
      return;
    }

    // Log skips for non-cursor pending tasks (once per poll cycle)
    for (const runnerId of resolveRunnerIds(this.cfg)) {
      const pending = await this.client.getPendingTasks(runnerId);
      for (const task of pending) {
        if (task.agent !== 'cursor') {
          console.warn(
            `[endflow] Skipping task ${task._id.slice(-6)} — agent "${task.agent}" (Endflow only runs Cursor)`,
          );
        }
      }
    }
  }

  private async executeTask(task: AgentTask, runnerId: string): Promise<void> {
    const startedAt = Date.now();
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

    await this.client.claimTask(task._id, runnerId);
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

    const hardSuccess = detectSuccess(result.output, result.code, result.streamSuccess);
    const partial = hardSuccess && detectPartialCompletion(result.output);
    const success = hardSuccess && !partial;
    const status = success ? 'completed' : 'failed';

    relay.close(result.code);
    await this.client.postTaskResult(task._id, result.output, status, relay.getLog());

    let listMovedTo = inProgressList?.title || 'In Progress';

    if (success && this.cfg.moveToDone) {
      const doneList = this.client.findDoneList(lists);
      if (doneList) {
        await this.client.moveCard(task.cardId, doneList._id);
        listMovedTo = doneList.title;
        console.log(`[endflow] Moved "${card.title}" → ${doneList.title}`);
      } else {
        console.warn('[endflow] No Done list found on board — card left in place');
      }
    } else if (partial) {
      console.log(`[endflow] Partial completion — "${card.title}" stays in ${listMovedTo}`);
    } else if (!hardSuccess) {
      console.log(`[endflow] Task failed — "${card.title}" stays in ${listMovedTo}`);
    }

    const reportStatus = success ? 'completed' : partial ? 'partial' : 'failed';
    await this.notifyCompletion({
      cardTitle: card.title,
      boardName: board.name,
      status: reportStatus,
      listMovedTo,
      workspace,
      agentOutput: result.output,
      durationMs: Date.now() - startedAt,
      taskId: task._id,
      cardId: task.cardId,
    });

    console.log(`[endflow] Task ${task._id.slice(-6)} ${reportStatus}`);
  }

  private async notifyCompletion(report: Parameters<typeof formatCompletionReport>[0]): Promise<void> {
    if (!isMattermostConfigured(this.cfg.mattermost)) return;

    try {
      await sendDirectMessage(this.cfg.mattermost, formatCompletionReport(report));
      console.log(`[endflow] Mattermost DM sent to @${this.cfg.mattermost.notifyUsername}`);
    } catch (err) {
      console.error(
        `[endflow] Mattermost DM failed: ${err instanceof Error ? err.message : err}`,
      );
    }
  }
}

export async function runOrchestrator(cfg: EndflowConfig): Promise<void> {
  const orchestrator = new EndflowOrchestrator(cfg);
  const runnerIds = resolveRunnerIds(cfg);

  console.log('[endflow] Endflow orchestrator — Kanban → Cursor → Done → Mattermost');
  console.log(`[endflow] Kanban server: ${cfg.kanbanServer}`);
  console.log(`[endflow] Runner ID(s): ${runnerIds.join(', ')}`);
  console.log(`[endflow] Workspace fallback: ${cfg.workspaceFallback}`);
  console.log(
    `[endflow] Poll every ${cfg.pollMs / 1000}s · open Cursor: ${cfg.openCursorApp} · move to Done: ${cfg.moveToDone}`,
  );
  if (isMattermostConfigured(cfg.mattermost)) {
    console.log(`[endflow] Mattermost DM → @${cfg.mattermost.notifyUsername}`);
  }

  let authErrorLogged = false;

  const tick = async () => {
    try {
      await orchestrator.pollOnce();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('401 Unauthorized')) {
        if (!authErrorLogged) {
          console.error(`[endflow] ${msg}`);
          authErrorLogged = true;
        }
        return;
      }
      console.error('[endflow] Orchestrator error:', msg);
    }
  };

  await tick();
  setInterval(tick, cfg.pollMs);
}
