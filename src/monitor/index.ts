import { KanbanClient, cardFromTask } from '../kanban/client.js';
import type { EndflowConfig } from '../types.js';
import { isActiveTask, WorkflowTracker } from '../workflow/tracker.js';
import {
  TerminalObserver,
  formatCatchUpIntro,
  formatConsoleEvent,
  formatLiveOutput,
  formatStoredLogReplay,
  postMattermostAlert,
} from '../observers/terminal.js';
import { dashboardEmitter } from '../dashboard/emitter.js';
import { getDashboardState } from '../dashboard/state.js';
import { WORKFLOW_STEPS } from '../workflow/steps.js';
import type { AgentTask } from '../types.js';

/** Most recently updated finished jobs, one task per card (latest attempt wins). */
function pickRecentFinished(tasks: AgentTask[], limit: number): AgentTask[] {
  const sorted = [...tasks].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const seenCards = new Set<string>();
  const picked: AgentTask[] = [];

  for (const task of sorted) {
    if (seenCards.has(task.cardId)) continue;
    seenCards.add(task.cardId);
    picked.push(task);
    if (picked.length >= limit) break;
  }

  return picked;
}

export async function runMonitor(cfg: EndflowConfig): Promise<void> {
  const client = new KanbanClient(cfg);

  console.log('[endflow] Endflow monitor — watching Kanban agent jobs');
  console.log(`[endflow] Kanban server: ${cfg.kanbanServer}`);
  console.log(
    `[endflow] Checking every ${cfg.pollMs / 1000}s · ${WORKFLOW_STEPS.length} steps tracked · joins in-progress jobs · replays last ${cfg.recentTasksLimit} finished`,
  );
  console.log(`[endflow] Saving a record to: ${cfg.eventLogPath}`);
  if (cfg.boardIds.length) {
    console.log(`[endflow] Watching board(s): ${cfg.boardIds.join(', ')}`);
  } else {
    console.log('[endflow] Watching all boards your account can access');
  }

  const tracker = new WorkflowTracker(cfg, (event, run) => {
    getDashboardState()?.recordStep(event, run);
    console.log(formatConsoleEvent(event, run));
    if (event.stepId === '23_task_failed' || event.stepId === '15_verification_failed') {
      void postMattermostAlert(cfg.mattermostWebhook, run, event);
    }
  });

  const terminal = new TerminalObserver(cfg, (taskId, chunk) => {
    const run = tracker.getRun(taskId);
    if (run && chunk.length > 0) {
      console.log(formatLiveOutput(run, chunk));
    }
  });

  const skippedTaskIds = new Set<string>();
  const trackedTaskIds = new Set<string>();
  const cardTitleFetched = new Set<string>();
  const cardTitles = new Map<string, string>();
  let bootstrapped = false;

  async function ensureCardTitle(task: AgentTask): Promise<string | undefined> {
    if (cardTitleFetched.has(task.cardId)) {
      return cardTitles.get(task.cardId);
    }
    try {
      const card = await client.getCard(task.cardId);
      if (!card) {
        const fallback = cardFromTask(task);
        tracker.setCardTitle(task.cardId, fallback.title);
        cardTitleFetched.add(task.cardId);
        cardTitles.set(task.cardId, fallback.title);
        return fallback.title;
      }
      tracker.setCardTitle(task.cardId, card.title);
      cardTitleFetched.add(task.cardId);
      cardTitles.set(task.cardId, card.title);
      return card.title;
    } catch {
      return undefined;
    }
  }

  async function trackTask(task: AgentTask, allTasks: AgentTask[], isNew: boolean): Promise<void> {
    await ensureCardTitle(task);
    tracker.observe(task);

    if (isActiveTask(task.status)) {
      terminal.watch(task._id);
    } else {
      terminal.unwatch(task._id);
    }

    if (isNew && task.prompt.startsWith('# Fix errors for:')) {
      const siblings = allTasks.filter(
        (t) => t.cardId === task.cardId && t._id !== task._id && t.createdAt < task.createdAt,
      );
      const parent = siblings.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
      if (parent) tracker.observeRetry(parent._id, task);
    }
  }

  function replayStoredLogs(task: AgentTask): void {
    const run = tracker.getRun(task._id);
    if (!run) return;
    for (const line of formatStoredLogReplay(run, task)) {
      console.log(line);
    }
  }

  async function joinInProgressTask(task: AgentTask, allTasks: AgentTask[]): Promise<void> {
    const cardTitle = await ensureCardTitle(task);
    const stepCount = tracker.countCatchUpSteps(task);
    console.log(formatCatchUpIntro(cardTitle, stepCount));
    tracker.observeCatchUp(task);
    replayStoredLogs(task);
    terminal.watch(task._id);

    if (task.prompt.startsWith('# Fix errors for:')) {
      const siblings = allTasks.filter(
        (t) => t.cardId === task.cardId && t._id !== task._id && t.createdAt < task.createdAt,
      );
      const parent = siblings.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
      if (parent && !tracker.getRun(parent._id)) {
        tracker.observeRetry(parent._id, task);
      }
    }
  }

  async function replayRecentFinishedTask(task: AgentTask): Promise<void> {
    const cardTitle = await ensureCardTitle(task);
    const stepCount = tracker.countCatchUpSteps(task);
    console.log(formatCatchUpIntro(cardTitle, stepCount, { finished: true }));
    tracker.observeCatchUp(task);
    replayStoredLogs(task);
    skippedTaskIds.add(task._id);
    trackedTaskIds.add(task._id);
  }

  async function poll(): Promise<void> {
    try {
      const allTasks: AgentTask[] = [];
      if (cfg.boardIds.length) {
        for (const boardId of cfg.boardIds) {
          const tasks = await client.getTasks(boardId);
          allTasks.push(...tasks);
        }
      } else {
        allTasks.push(...(await client.getTasks()));
      }

      if (!bootstrapped) {
        const inProgress = allTasks.filter((t) => isActiveTask(t.status));
        const finished = allTasks.filter((t) => !isActiveTask(t.status));
        const recentFinished = pickRecentFinished(finished, cfg.recentTasksLimit);
        const recentIds = new Set(recentFinished.map((t) => t._id));
        const olderFinished = finished.filter((t) => !recentIds.has(t._id));

        for (const task of olderFinished) {
          skippedTaskIds.add(task._id);
        }

        bootstrapped = true;

        if (inProgress.length) {
          console.log(
            `[endflow] Found ${inProgress.length} job(s) already in progress — replaying what's done so far…`,
          );
          for (const task of inProgress) {
            trackedTaskIds.add(task._id);
            await joinInProgressTask(task, allTasks);
          }
        }

        if (recentFinished.length) {
          console.log(
            `[endflow] Replaying the ${recentFinished.length} most recent finished job(s)…`,
          );
          for (const task of recentFinished) {
            await replayRecentFinishedTask(task);
          }
        }

        if (olderFinished.length) {
          console.log(
            `[endflow] Skipping ${olderFinished.length} older finished job(s) from before you connected.`,
          );
        }

        if (!inProgress.length && !recentFinished.length) {
          console.log('[endflow] No recent jobs to show. Waiting for a new dispatch…');
        }

        return;
      }

      for (const task of allTasks) {
        if (skippedTaskIds.has(task._id)) continue;

        const isNew = !trackedTaskIds.has(task._id);
        trackedTaskIds.add(task._id);
        await trackTask(task, allTasks, isNew);
      }

      for (const alert of tracker.checkStuckTasks()) {
        const run = tracker.getRun(alert.taskId);
        if (run) {
          console.warn(formatConsoleEvent(alert, run));
          void postMattermostAlert(cfg.mattermostWebhook, run, alert);
        }
      }
    } catch (err) {
      console.error('[endflow] Could not reach Kanban:', err instanceof Error ? err.message : err);
    }
  }

  await poll();
  setInterval(poll, cfg.pollMs);

  process.on('SIGINT', () => {
    terminal.closeAll();
    process.exit(0);
  });
}
