import type { WorkflowStep, WorkflowStepId } from '../types.js';

/**
 * Canonical workflow steps for Open Kanban agent dispatch.
 * Endflow emits one event per step for every task it observes.
 */
export const WORKFLOW_STEPS: WorkflowStep[] = [
  {
    id: '01_dispatch_created',
    order: 1,
    name: 'A new agent job was created',
    description: 'Task record created via UI, REST API, MCP dispatch_agent, or script.',
    phase: 'Getting started',
  },
  {
    id: '02_task_pending',
    order: 2,
    name: 'Waiting in the queue',
    description: 'AgentTask persisted with status pending; card assignee updated.',
    phase: 'Getting started',
  },
  {
    id: '03_runner_poll_visible',
    order: 3,
    name: 'The background runner can see this job',
    description: 'Task appears in GET /api/agents/tasks/pending for target runner.',
    phase: 'Picking up the job',
  },
  {
    id: '04_task_claimed',
    order: 4,
    name: 'The runner accepted the job',
    description: 'Runner PATCH /tasks/:id/claim — status claimed, claimedBy set.',
    phase: 'Picking up the job',
  },
  {
    id: '05_task_running',
    order: 5,
    name: 'Work has started',
    description: 'Runner PATCH /tasks/:id/status — execution started.',
    phase: 'Working',
  },
  {
    id: '06_workspace_resolved',
    order: 6,
    name: 'Project folder located',
    description: 'Workspace path resolved from task → board.projectConfig → env fallback.',
    phase: 'Working',
  },
  {
    id: '07_terminal_ws_connecting',
    order: 7,
    name: 'Setting up live progress updates',
    description: 'Runner opens WebSocket to /ws/terminal/:taskId for live output relay.',
    phase: 'Working',
  },
  {
    id: '08_terminal_ws_connected',
    order: 8,
    name: 'Live progress updates are active',
    description: 'Terminal relay authenticated; viewers can subscribe to live output.',
    phase: 'Working',
  },
  {
    id: '09_git_branch_prepared',
    order: 9,
    name: 'A Git branch was prepared',
    description: 'Optional kanban/{cardId}-{slug} branch created when githubRepo configured.',
    phase: 'Working',
  },
  {
    id: '10_agent_spawned',
    order: 10,
    name: 'The AI agent was launched',
    description: 'Cursor / Claude Code / Codex CLI process started with card prompt.',
    phase: 'Working',
  },
  {
    id: '11_agent_output_streaming',
    order: 11,
    name: 'The AI is actively working',
    description: 'Agent stdout streamed to terminal relay (NDJSON for Cursor).',
    phase: 'Working',
  },
  {
    id: '12_agent_finished',
    order: 12,
    name: 'The AI agent finished',
    description: 'Agent process exited; success detected via stream-json or heuristics.',
    phase: 'Working',
  },
  {
    id: '13_verification_started',
    order: 13,
    name: 'Running automatic code checks',
    description: 'verifyOnFirstDispatch: lint/typecheck/build or node --check runs.',
    phase: 'Checking the code',
  },
  {
    id: '14_verification_passed',
    order: 14,
    name: 'Code checks passed',
    description: 'All programming checks passed.',
    phase: 'Checking the code',
  },
  {
    id: '15_verification_failed',
    order: 15,
    name: 'Code checks failed',
    description: 'Programming checks failed; task marked failed, auto-retry may follow.',
    phase: 'Checking the code',
  },
  {
    id: '16_git_push_attempted',
    order: 16,
    name: 'Changes were pushed to GitHub',
    description: 'Optional branch push when gitPush enabled and task succeeded.',
    phase: 'Wrapping up',
  },
  {
    id: '17_result_posted',
    order: 17,
    name: 'Results were saved',
    description: 'Runner PATCH /tasks/:id/result with output and terminalLog.',
    phase: 'Wrapping up',
  },
  {
    id: '18_auto_retry_evaluated',
    order: 18,
    name: 'Checking whether to try again',
    description: 'Runner checks maxAutoRetries and first-dispatch chain for retry.',
    phase: 'Trying again',
  },
  {
    id: '19_retry_task_created',
    order: 19,
    name: 'A retry job was created automatically',
    description: 'New pending task created with # Fix errors for: prompt prefix.',
    phase: 'Trying again',
  },
  {
    id: '20_card_comment_added',
    order: 20,
    name: 'A summary was posted on the Kanban card',
    description: 'Server appends agent summary or error block to card comments.',
    phase: 'Wrapping up',
  },
  {
    id: '21_notification_sent',
    order: 21,
    name: 'The team was notified',
    description: 'agent_done notification pushed to assignees via board WebSocket.',
    phase: 'Wrapping up',
  },
  {
    id: '22_task_completed',
    order: 22,
    name: 'All done — job completed successfully',
    description: 'Final status completed; workflow run finished successfully.',
    phase: 'Finished',
  },
  {
    id: '23_task_failed',
    order: 23,
    name: 'Finished with errors',
    description: 'Final status failed (agent, verify, or cancel).',
    phase: 'Finished',
  },
  {
    id: '24_task_cancelled',
    order: 24,
    name: 'Cancelled by someone on the team',
    description: 'User cancelled pending task via POST /tasks/:id/cancel.',
    phase: 'Finished',
  },
];

export const STEP_BY_ID = new Map(WORKFLOW_STEPS.map((s) => [s.id, s]));

export function stepMeta(id: WorkflowStepId) {
  const step = STEP_BY_ID.get(id);
  if (!step) throw new Error(`Unknown step: ${id}`);
  return step;
}
