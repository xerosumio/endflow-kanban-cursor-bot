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
import { dashboardEmitter } from '../dashboard/emitter.js';

export class EndflowOrchestrator {
  private client: KanbanClient;
  private busy = false;

  constructor(private cfg: EndflowConfig) {
    this.client = new KanbanClient(cfg);
  }

  async pollOnce(): Promise<void> {
    if (this.busy) return;

    dashboardEmitter.poll('Polling Kanban for pending Cursor tasks');

    for (const runnerId of resolveRunnerIds(this.cfg)) {
      const pending = await this.client.getPendingTasks(runnerId);
      const task = pending.find((t) => t.agent === 'cursor');
      if (!task) continue;

      this.busy = true;
      dashboardEmitter.busy(true);
      try {
        await this.executeTask(task, runnerId);
      } finally {
        this.busy = false;
        dashboardEmitter.busy(false);
      }
      return;
    }

    // Log skips for non-cursor pending tasks (once per poll cycle)
    for (const runnerId of resolveRunnerIds(this.cfg)) {
      const pending = await this.client.getPendingTasks(runnerId);
      for (const task of pending) {
        if (task.agent !== 'cursor') {
          dashboardEmitter.warn(
            `Skipping task ${task._id.slice(-6)} — agent "${task.agent}" (Endflow only runs Cursor)`,
          );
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

    dashboardEmitter.taskSeen(task);
    dashboardEmitter.emitStep(task, '03_runner_poll_visible', 'Endflow picked up this job from the pending queue');

    const board = await this.client.getBoard(task.boardId);
    const { card, cardApiAvailable } = await this.client.resolveCard(task);
    dashboardEmitter.taskSeen(task, card.title);
    if (!cardApiAvailable) {
      dashboardEmitter.warn(
        'MCP key cannot access /cards — card title from task prompt; move card manually on kanban.naton.io',
        { taskId: task._id, cardTitle: card.title },
      );
    }
    const lists = board.lists ?? [];
    const workspace = resolveWorkspace(
      task.workspacePath,
      board.projectConfig?.workspacePath,
      this.cfg.workspaceFallback,
    );

    const inProgressList = this.client.findInProgressList(lists);
    if (cardApiAvailable && inProgressList && card.listId !== inProgressList._id) {
      const moved = await this.client.tryMoveCard(task.cardId, inProgressList._id);
      if (moved) {
        console.log(`[endflow] Moved "${card.title}" → ${inProgressList.title}`);
        dashboardEmitter.emitStep(
          { ...task, status: 'running' },
          '05_task_running',
          `Moved card to ${inProgressList.title}`,
          card.title,
        );
      }
    }

    await this.client.claimTask(task._id, runnerId);
    dashboardEmitter.emitStep(
      { ...task, status: 'claimed' },
      '04_task_claimed',
      `Claimed by runner ${runnerId.slice(-6)}`,
      card.title,
    );

    await this.client.setTaskStatus(task._id, 'running');
    dashboardEmitter.emitStep(
      { ...task, status: 'running' },
      '05_task_running',
      'Execution started',
      card.title,
    );
    dashboardEmitter.emitStep(
      { ...task, status: 'running' },
      '06_workspace_resolved',
      `Working in ${workspace}`,
      card.title,
    );

    if (this.cfg.openCursorApp) {
      console.log(`[endflow] Opening Cursor on ${workspace}`);
      dashboardEmitter.emitStep(
        { ...task, status: 'running' },
        '07_terminal_ws_connecting',
        `Opening Cursor on ${workspace}`,
        card.title,
      );
      try {
        await openCursorWorkspace(workspace);
        dashboardEmitter.emitStep(
          { ...task, status: 'running' },
          '08_terminal_ws_connected',
          'Cursor workspace focused',
          card.title,
        );
      } catch (err) {
        dashboardEmitter.warn(
          `Could not focus Cursor app: ${err instanceof Error ? err.message : err}`,
          { taskId: task._id, cardTitle: card.title },
        );
        console.warn(
          `[endflow] Could not focus Cursor app: ${err instanceof Error ? err.message : err}`,
        );
      }
    }

    const relay = new TerminalRelay();
    const wsBase = this.client.wsBase(this.cfg.kanbanServer);
    try {
      await relay.connect(wsBase, task._id, this.cfg.apiKey);
      dashboardEmitter.emitStep(
        { ...task, status: 'running' },
        '08_terminal_ws_connected',
        'Terminal relay connected to Kanban',
        card.title,
      );
    } catch (err) {
      dashboardEmitter.warn(
        `Terminal relay unavailable: ${err instanceof Error ? err.message : err}`,
        { taskId: task._id, cardTitle: card.title },
      );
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
    dashboardEmitter.terminal(task._id, 'Endflow started a new Cursor agent session for this card…\n');
    console.log(`[endflow] Starting Cursor agent in ${workspace}`);
    dashboardEmitter.emitStep(
      { ...task, status: 'running' },
      '10_agent_spawned',
      'Cursor Agent CLI launched',
      card.title,
    );

    let streamingEmitted = false;
    const result = await runCursorAgent({
      prompt: fullPrompt,
      cwd: workspace,
      apiKey: this.cfg.cursorApiKey || undefined,
      onOutput: (chunk) => {
        relay.sendOutput(chunk);
        dashboardEmitter.terminal(task._id, chunk);
        if (!streamingEmitted) {
          streamingEmitted = true;
          dashboardEmitter.emitStep(
            { ...task, status: 'running' },
            '11_agent_output_streaming',
            'Agent output streaming',
            card.title,
          );
        }
        process.stdout.write(chunk);
      },
    });

    dashboardEmitter.emitStep(
      { ...task, status: 'running' },
      '12_agent_finished',
      result.code === 0 ? 'Agent process exited cleanly' : `Agent exited with code ${result.code}`,
      card.title,
    );

    const hardSuccess = detectSuccess(result.output, result.code, result.streamSuccess);
    const partial = hardSuccess && detectPartialCompletion(result.output);
    const success = hardSuccess && !partial;
    const status = success ? 'completed' : 'failed';

    relay.close(result.code);
    await this.client.postTaskResult(task._id, result.output, status, relay.getLog());
    dashboardEmitter.emitStep(
      { ...task, status },
      '17_result_posted',
      'Results saved back to Kanban',
      card.title,
    );

    let listMovedTo = inProgressList?.title || 'In Progress';

    if (success && this.cfg.moveToDone) {
      const doneList = this.client.findDoneList(lists);
      if (doneList && cardApiAvailable) {
        const moved = await this.client.tryMoveCard(task.cardId, doneList._id);
        if (moved) {
          listMovedTo = doneList.title;
          console.log(`[endflow] Moved "${card.title}" → ${doneList.title}`);
          dashboardEmitter.emitStep(
            { ...task, status: 'completed' },
            '20_card_comment_added',
            `Card moved to ${doneList.title}`,
            card.title,
          );
        } else {
          dashboardEmitter.warn('Could not move card to Done — MCP key lacks card write access', {
            taskId: task._id,
            cardTitle: card.title,
          });
        }
      } else if (!doneList) {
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

    if (success) {
      dashboardEmitter.emitStep(
        { ...task, status: 'completed' },
        '21_notification_sent',
        isMattermostConfigured(this.cfg.mattermost)
          ? `Mattermost DM sent to @${this.cfg.mattermost.notifyUsername}`
          : 'Mattermost not configured — skipped DM',
        card.title,
      );
      dashboardEmitter.emitStep(
        { ...task, status: 'completed' },
        '22_task_completed',
        `Finished in ${Math.round((Date.now() - startedAt) / 1000)}s`,
        card.title,
      );
      dashboardEmitter.success(`Task completed — "${card.title}"`, {
        taskId: task._id,
        cardTitle: card.title,
      });
    } else if (partial) {
      dashboardEmitter.emitStep(
        { ...task, status: 'failed' },
        '23_task_failed',
        'Partial completion — card stays in progress',
        card.title,
      );
      dashboardEmitter.warn(`Partial completion — "${card.title}"`, {
        taskId: task._id,
        cardTitle: card.title,
      });
    } else {
      dashboardEmitter.emitStep(
        { ...task, status: 'failed' },
        '23_task_failed',
        'Task failed',
        card.title,
      );
      dashboardEmitter.error(`Task failed — "${card.title}"`, {
        taskId: task._id,
        cardTitle: card.title,
      });
    }

    dashboardEmitter.updateStatus(task._id, status);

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
