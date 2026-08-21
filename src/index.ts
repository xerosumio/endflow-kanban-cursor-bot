import 'dotenv/config';
import { KanbanClient, loadConfig } from './kanban/client.js';
import { WorkflowTracker } from './workflow/tracker.js';
import { TerminalObserver, formatConsoleEvent, postMattermostAlert } from './observers/terminal.js';
import { WORKFLOW_STEPS } from './workflow/steps.js';
import type { AgentTask } from './types.js';

async function main(): Promise<void> {
  const cfg = loadConfig();
  const client = new KanbanClient(cfg);

  console.log('[endflow] Endflow bot — Kanban agent workflow monitor');
  console.log(`[endflow] Server: ${cfg.kanbanServer}`);
  console.log(`[endflow] Poll: ${cfg.pollMs}ms | Steps tracked: ${WORKFLOW_STEPS.length}`);

  const tracker = new WorkflowTracker(cfg, (event, run) => {
    console.log(formatConsoleEvent(event, run));
    if (event.stepId === '23_task_failed' || event.stepId === '15_verification_failed') {
      void postMattermostAlert(cfg.mattermostWebhook, run, event);
    }
  });

  const terminal = new TerminalObserver(cfg, (taskId, chunk) => {
    const run = tracker.getRun(taskId);
    if (run && chunk.length > 0) {
      console.log(`[endflow] Live output (task ${taskId.slice(-6)}): ${chunk.slice(0, 120).replace(/\n/g, ' ')}…`);
    }
  });

  const knownTaskIds = new Set<string>();
  const cardTitleFetched = new Set<string>();

  async function poll(): Promise<void> {
    try {
      const allTasks: AgentTask[] = [];
      if (cfg.boardIds.length) {
        for (const boardId of cfg.boardIds) {
          allTasks.push(...(await client.getTasks(boardId)));
        }
      } else {
        allTasks.push(...(await client.getTasks()));
      }

      for (const task of allTasks) {
        if (!cardTitleFetched.has(task.cardId)) {
          try {
            const card = await client.getCard(task.cardId);
            tracker.setCardTitle(task.cardId, card.title);
            cardTitleFetched.add(task.cardId);
          } catch { /* optional */ }
        }

        const isNew = !knownTaskIds.has(task._id);
        knownTaskIds.add(task._id);
        tracker.observe(task);

        if (['pending', 'claimed', 'running'].includes(task.status)) terminal.watch(task._id);
        else terminal.unwatch(task._id);

        if (isNew && task.prompt.startsWith('# Fix errors for:')) {
          const siblings = allTasks.filter((t) => t.cardId === task.cardId && t._id !== task._id && t.createdAt < task.createdAt);
          const parent = siblings.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
          if (parent) tracker.observeRetry(parent._id, task);
        }
      }

      for (const alert of tracker.checkStuckTasks()) {
        const run = tracker.getRun(alert.taskId);
        if (run) {
          console.warn(formatConsoleEvent(alert, run));
          void postMattermostAlert(cfg.mattermostWebhook, run, alert);
        }
      }
    } catch (err) {
      console.error('[endflow] Poll error:', err instanceof Error ? err.message : err);
    }
  }

  await poll();
  setInterval(poll, cfg.pollMs);
  process.on('SIGINT', () => { terminal.closeAll(); process.exit(0); });
}

main().catch((err) => { console.error('[endflow] Fatal:', err); process.exit(1); });
