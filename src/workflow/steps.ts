import type { WorkflowStep, WorkflowStepId } from '../types.js';

/** Canonical 24-step workflow catalog for Open Kanban agent dispatch. */
export const WORKFLOW_STEPS: WorkflowStep[] = [
  { id: '01_dispatch_created', order: 1, name: 'Dispatch Created', description: 'Task created via UI, REST, MCP, or script.', phase: 'Dispatch' },
  { id: '02_task_pending', order: 2, name: 'Task Pending', description: 'AgentTask pending; card assignee updated.', phase: 'Dispatch' },
  { id: '03_runner_poll_visible', order: 3, name: 'Visible to Runner Poll', description: 'Task in GET /api/agents/tasks/pending queue.', phase: 'Pickup' },
  { id: '04_task_claimed', order: 4, name: 'Task Claimed', description: 'Runner PATCH /tasks/:id/claim.', phase: 'Pickup' },
  { id: '05_task_running', order: 5, name: 'Task Running', description: 'Runner PATCH /tasks/:id/status → running.', phase: 'Execution' },
  { id: '06_workspace_resolved', order: 6, name: 'Workspace Resolved', description: 'Workspace path resolved from task/board/env.', phase: 'Execution' },
  { id: '07_terminal_ws_connecting', order: 7, name: 'Terminal WS Connecting', description: 'Opening /ws/terminal/:taskId.', phase: 'Execution' },
  { id: '08_terminal_ws_connected', order: 8, name: 'Terminal WS Connected', description: 'Terminal relay authenticated.', phase: 'Execution' },
  { id: '09_git_branch_prepared', order: 9, name: 'Git Branch Prepared', description: 'Optional kanban branch created.', phase: 'Execution' },
  { id: '10_agent_spawned', order: 10, name: 'Agent Spawned', description: 'Cursor/Claude/Codex CLI started.', phase: 'Execution' },
  { id: '11_agent_output_streaming', order: 11, name: 'Agent Output Streaming', description: 'Live stdout via terminal relay.', phase: 'Execution' },
  { id: '12_agent_finished', order: 12, name: 'Agent Finished', description: 'Agent process exited.', phase: 'Execution' },
  { id: '13_verification_started', order: 13, name: 'Verification Started', description: 'verifyOnFirstDispatch checks run.', phase: 'Verification' },
  { id: '14_verification_passed', order: 14, name: 'Verification Passed', description: 'All checks passed.', phase: 'Verification' },
  { id: '15_verification_failed', order: 15, name: 'Verification Failed', description: 'Checks failed; auto-retry may follow.', phase: 'Verification' },
  { id: '16_git_push_attempted', order: 16, name: 'Git Push Attempted', description: 'Optional branch push.', phase: 'Post-Processing' },
  { id: '17_result_posted', order: 17, name: 'Result Posted', description: 'PATCH /tasks/:id/result.', phase: 'Post-Processing' },
  { id: '18_auto_retry_evaluated', order: 18, name: 'Auto-Retry Evaluated', description: 'Retry logic checked.', phase: 'Retry' },
  { id: '19_retry_task_created', order: 19, name: 'Retry Task Created', description: 'New task with fix-errors prompt.', phase: 'Retry' },
  { id: '20_card_comment_added', order: 20, name: 'Card Comment Added', description: 'Agent summary on card.', phase: 'Post-Processing' },
  { id: '21_notification_sent', order: 21, name: 'Notification Sent', description: 'agent_done notification.', phase: 'Post-Processing' },
  { id: '22_task_completed', order: 22, name: 'Task Completed', description: 'Workflow succeeded.', phase: 'Terminal' },
  { id: '23_task_failed', order: 23, name: 'Task Failed', description: 'Workflow failed.', phase: 'Terminal' },
  { id: '24_task_cancelled', order: 24, name: 'Task Cancelled', description: 'User cancelled pending task.', phase: 'Terminal' },
];

export const STEP_BY_ID = new Map(WORKFLOW_STEPS.map((s) => [s.id, s]));

export function stepMeta(id: WorkflowStepId) {
  const step = STEP_BY_ID.get(id);
  if (!step) throw new Error(`Unknown step: ${id}`);
  return step;
}
