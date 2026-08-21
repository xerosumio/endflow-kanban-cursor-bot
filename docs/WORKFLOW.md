# Complete Workflow (Start to Finish)

This documents the **full process** Endflow monitors — matching the Open Kanban codebase.

## 1. Dispatch (User / MCP / Script)

**Trigger:** User clicks **Dispatch** in Card Modal, MCP `dispatch_agent`, or `POST /api/agents/tasks`.

**What happens:**
1. Server validates card + board (`AgentTaskService.createAgentTask`)
2. Agent resolved: input → `board.projectConfig.defaultAgent` → `claude-code`
3. `AgentTask` created with `status: pending`
4. Card assignee set to dispatched agent
5. Activity logged: `dispatched_agent`

**Endflow steps:** `01_dispatch_created` → `02_task_pending`

## 2. Runner Pickup

**Trigger:** Runner polls `GET /api/agents/tasks/pending?runnerId={boardId}` every 3s.

1. At most **one pending task per board**
2. `executeTask()` called
3. `PATCH /tasks/:id/claim` → `claimed`
4. `PATCH /tasks/:id/status` → `running`

**Endflow steps:** `03_runner_poll_visible` → `04_task_claimed` → `05_task_running`

## 3. Execution Setup

1. Fetch board + card metadata
2. Resolve workspace path
3. Connect terminal WebSocket `/ws/terminal/:taskId`
4. Optional git branch `kanban/{cardId}-{slug}`
5. Build prompt with card title + user prompt

**Endflow steps:** `06` through `09`, `10_agent_spawned`

## 4. Agent Execution

| Agent | Command |
|-------|---------|
| Cursor | `agent -p --force --trust --output-format stream-json` |
| Claude Code | `claude -p --dangerously-skip-permissions` |

**Endflow steps:** `11_agent_output_streaming` → `12_agent_finished`

## 5. Verification

When `verifyOnFirstDispatch` is enabled: lint/typecheck/build or `node --check`.

**Endflow steps:** `13` → `14` or `15`

## 6. Post-Processing

Result posted, card comment added, `agent_done` notification.

**Endflow steps:** `16` → `17` → `20` → `21`

## 7. Auto-Retry

On failure: new task with `# Fix errors for:` prompt (up to `maxAutoRetries`).

**Endflow steps:** `18` → `19` (loops to step 2)

## 8. Terminal States

| Status | Step |
|--------|------|
| completed | `22_task_completed` |
| failed | `23_task_failed` |
| cancelled | `24_task_cancelled` |

```
pending → claimed → running → completed
                           ↘ failed
```
