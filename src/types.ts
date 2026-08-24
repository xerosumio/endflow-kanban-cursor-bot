export type WorkflowStepId =
  | '01_dispatch_created'
  | '02_task_pending'
  | '03_runner_poll_visible'
  | '04_task_claimed'
  | '05_task_running'
  | '06_workspace_resolved'
  | '07_terminal_ws_connecting'
  | '08_terminal_ws_connected'
  | '09_git_branch_prepared'
  | '10_agent_spawned'
  | '11_agent_output_streaming'
  | '12_agent_finished'
  | '13_verification_started'
  | '14_verification_passed'
  | '15_verification_failed'
  | '16_git_push_attempted'
  | '17_result_posted'
  | '18_auto_retry_evaluated'
  | '19_retry_task_created'
  | '20_card_comment_added'
  | '21_notification_sent'
  | '22_task_completed'
  | '23_task_failed'
  | '24_task_cancelled';

export type TaskStatus = 'pending' | 'claimed' | 'running' | 'completed' | 'failed';

export interface WorkflowStep {
  id: WorkflowStepId;
  order: number;
  name: string;
  description: string;
  phase: string;
}

export interface AgentTask {
  _id: string;
  cardId: string;
  boardId: string;
  agent: string;
  prompt: string;
  workspacePath: string;
  status: TaskStatus;
  output: string;
  claimedBy?: string;
  targetRunner?: string;
  previewCommand?: string;
  terminalLog?: string;
  createdAt: string;
  updatedAt: string;
  claimedAt?: string;
  startedAt?: string;
  completedAt?: string;
}

export interface CardSummary {
  _id: string;
  title: string;
  boardId: string;
  listId?: string;
}

export interface KanbanList {
  _id: string;
  title: string;
  boardId: string;
  position: number;
  isDone: boolean;
}

export interface ProjectConfig {
  defaultAgent?: string;
  workspacePath?: string;
  githubRepo?: string;
  githubBaseBranch?: string;
  autoRetryOnFailure?: boolean;
  maxAutoRetries?: number;
  verifyOnFirstDispatch?: boolean;
  verifyCommands?: string[];
}

export interface BoardInfo {
  _id: string;
  name: string;
  projectConfig?: ProjectConfig;
  lists?: KanbanList[];
}

export interface StepEvent {
  ts: string;
  taskId: string;
  cardId: string;
  boardId: string;
  stepId: WorkflowStepId;
  stepName: string;
  phase: string;
  status: TaskStatus;
  detail?: string;
  durationMs?: number;
  catchUp?: boolean;
}

export interface WorkflowRun {
  taskId: string;
  cardId: string;
  boardId: string;
  cardTitle?: string;
  agent: string;
  startedAt: string;
  lastUpdatedAt: string;
  currentStep: WorkflowStepId;
  completedSteps: WorkflowStepId[];
  status: TaskStatus;
  events: StepEvent[];
}

export interface MattermostNotifyConfig {
  url: string;
  token: string;
  notifyUsername: string;
}

export interface EndflowConfig {
  kanbanServer: string;
  apiKey: string;
  boardIds: string[];
  pollMs: number;
  eventLogPath: string;
  mattermostWebhook: string;
  mattermost: MattermostNotifyConfig;
  stuckThresholdMin: number;
  /** How many recently finished jobs to replay on startup (steps + stored logs). */
  recentTasksLimit: number;
  /** monitor = observe only; orchestrate = claim dispatches, run Cursor, move cards */
  mode: 'monitor' | 'orchestrate';
  runnerId: string;
  workspaceFallback: string;
  moveToDone: boolean;
  openCursorApp: boolean;
  cursorApiKey: string;
  dashboardEnabled: boolean;
  dashboardPort: number;
}
