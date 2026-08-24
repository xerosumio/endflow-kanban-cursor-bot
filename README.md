# Endflow — Kanban Agent Orchestrator & Monitor

**Endflow** connects Open Kanban to **Cursor**. In **orchestrate** mode (default), it watches for agent dispatches, opens Cursor on the project workspace, starts a fresh Cursor Agent session, implements the card, and moves the Kanban card to **Done** when finished.

In **monitor** mode, Endflow passively observes every step of the agent dispatch workflow and records timestamped events.

Built for the Naton/Loom team to automate Kanban → Cursor → Done workflows.

---

## Orchestrator workflow

```
Kanban card + dispatch_agent
        ↓
Endflow claims task (runner ID: endflow)
        ↓
Card → In Progress · Cursor.app opens on workspace
        ↓
New Cursor Agent session runs the card prompt
        ↓
Results posted to Kanban · Card → Done
```

### Setup

1. Copy `.env.example` → `.env` and set `KANBAN_API_KEY`, `ENDFLOW_BOARD_IDS`, `ENDFLOW_WORKSPACE_FALLBACK`
2. Set `ENDFLOW_MODE=orchestrate` (default)
3. On Kanban dispatches, set `targetRunner` to `endflow` (or leave empty)
4. **Stop the open-kanban agent-runner** for the same boards — Endflow replaces it
5. Run: `npm run dev`

Ensure the Cursor CLI is installed: `curl https://cursor.com/install -fsS | bash`

---

## Table of Contents

1. [What Endflow Does](#what-endflow-does)
2. [Architecture](#architecture)
3. [Complete Workflow (Start to Finish)](#complete-workflow-start-to-finish)
4. [Workflow Steps Reference](#workflow-steps-reference)
5. [Quick Start](#quick-start)
6. [Configuration](#configuration)
7. [Event Log Format](#event-log-format)
8. [Integration Points](#integration-points)
9. [Deployment](#deployment)
10. [Troubleshooting](#troubleshooting)

---

## What Endflow Does

When an agent is dispatched from Open Kanban (via UI, REST API, MCP `dispatch_agent`, or automation scripts), a multi-phase workflow begins across three systems:

| System | Role |
|--------|------|
| **Open Kanban Server** | Creates tasks, stores state, relays terminal output |
| **Agent Runner** | Polls for tasks, spawns CLI agents, runs verification, posts results |
| **Endflow** | Watches all of the above and emits a timestamped event for **every workflow step** |

Endflow does **not** modify the workflow — it observes and records it. This makes it safe to run alongside production Kanban + runner stacks.

### Capabilities

- Polls Kanban API every 2 seconds (configurable) for task state changes
- Tracks **24 canonical workflow steps** across 7 phases
- Connects to `/ws/terminal/:taskId` for live agent output confirmation
- Persists all step events to JSONL (`data/endflow-events.jsonl`)
- Alerts on failures and stuck tasks (optional Mattermost webhook)
- Detects auto-retry chains (`# Fix errors for:` prompts)

---

## Architecture

```mermaid
flowchart TB
  subgraph Dispatch["Phase 1–2: Dispatch & Pickup"]
    UI[Kanban UI / MCP / Scripts]
    API[Open Kanban API :3002]
    UI -->|POST /api/agents/tasks| API
    API -->|AgentTask pending| DB[(MongoDB)]
  end

  subgraph Execution["Phase 3–5: Execution & Verification"]
    Runner[Agent Runner]
    WS[Terminal WS /ws/terminal/:taskId]
    Agent[Cursor / Claude CLI]
    Runner -->|poll GET /tasks/pending| API
    Runner -->|claim + run| Agent
    Runner -->|stream output| WS
    Agent -->|stdout| Runner
    Runner -->|verify lint/build| Verify[verify.ts]
  end

  subgraph Monitor["Endflow Monitor"]
    Poller[Kanban Poller]
    Tracker[Workflow Tracker]
    TermObs[Terminal Observer]
    Log[JSONL Event Log]
    MM[Mattermost Webhook]
    Poller -->|GET /agents/tasks| API
    TermObs -->|WS subscribe| WS
    Poller --> Tracker
    TermObs --> Tracker
    Tracker --> Log
    Tracker -->|failures/stuck| MM
  end

  subgraph PostProcess["Phase 6–7: Post-Processing"]
    API -->|comment + notify| Card[Kanban Card]
    API -->|agent_done| Notify[Board WS Notifications]
    Runner -->|POST result| API
    Runner -->|auto-retry| API
  end

  DB --> Poller
  API --> Poller
```

### Component Map

| Endflow Module | File | Purpose |
|----------------|------|---------|
| Entry point | `src/index.ts` | Starts poller + terminal observer loop |
| Workflow catalog | `src/workflow/steps.ts` | Defines all 24 monitored steps |
| State tracker | `src/workflow/tracker.ts` | Infers step transitions from task snapshots |
| Kanban client | `src/kanban/client.ts` | REST API wrapper + config loader |
| Terminal observer | `src/observers/terminal.ts` | Live WS output + Mattermost alerts |

### External Dependencies

| Service | Required | Purpose |
|---------|----------|---------|
| Open Kanban API | Yes | Task/card polling |
| MCP API Key | Yes | Bearer auth (same key as agent-runner) |
| Agent Runner | No (observed) | Endflow watches runner activity, doesn't run it |
| Mattermost Webhook | No | Failure/stuck alerts |

---

## Complete Workflow (Start to Finish)

This section documents the **full process** Endflow monitors — matching the Open Kanban codebase (`open-kanban` repo).

> See also [docs/WORKFLOW.md](docs/WORKFLOW.md) for a concise phase-by-phase reference.

### 1. Dispatch (User / MCP / Script)

**Trigger:** User clicks **Dispatch** in Card Modal, MCP tool `dispatch_agent`, or script (`POST /api/agents/tasks`).

**What happens:**
1. Server validates card + board exist (`AgentTaskService.createAgentTask`)
2. Agent type resolved: input → `board.projectConfig.defaultAgent` → `claude-code`
3. `AgentTask` created with `status: pending`
4. Card assignee set to dispatched agent
5. Activity logged: `dispatched_agent`

**Endflow steps:** `01_dispatch_created` → `02_task_pending`

**Key files (Open Kanban):**
- `server/src/services/AgentTaskService.ts`
- `server/src/routes/agents.ts`
- `server/src/mcp/server.ts` (`dispatch_agent` tool)
- `client/src/components/CardModal.tsx`

---

### 2. Runner Pickup

**Trigger:** Agent runner polls `GET /api/agents/tasks/pending?runnerId={boardId}` every 3 seconds.

**What happens:**
1. Server returns at most **one pending task per board** (no concurrent execution)
2. Runner calls `executeTask()` for the first task
3. Runner claims: `PATCH /tasks/:id/claim` → status `claimed`
4. Runner sets running: `PATCH /tasks/:id/status` → status `running`

**Endflow steps:** `03_runner_poll_visible` → `04_task_claimed` → `05_task_running`

**Key files:**
- `agent-runner/src/index.ts` (poll loop)
- `agent-runner/src/executor.ts` (`pollLoop`, `executeTask`)

---

### 3. Execution Setup

**Trigger:** Runner begins `executeTaskInner()`.

**What happens:**
1. Fetch board + card metadata
2. Resolve workspace: `task.workspacePath` → `board.projectConfig.workspacePath` → `WORKSPACE` env
3. Connect terminal WebSocket: `/ws/terminal/:taskId` (auth via API key)
4. Optional git branch: `kanban/{cardId-suffix}-{slugified-title}` if `githubRepo` configured
5. Build prompt: card title + ID + user prompt

**Endflow steps:** `06_workspace_resolved` → `07_terminal_ws_connecting` → `08_terminal_ws_connected` → `09_git_branch_prepared`

**Key files:**
- `agent-runner/src/git.ts` (`resolveWorkspace`, `prepareGitBranch`)
- `agent-runner/src/terminal.ts` (`TerminalRelay`)
- `server/src/ws/terminal.ts`

---

### 4. Agent Execution

**Trigger:** Runner spawns agent CLI.

**What happens:**

| Agent | Command | Output format |
|-------|---------|---------------|
| **Cursor** | `agent -p --force --trust --output-format stream-json` | NDJSON stream |
| **Claude Code** | `claude -p --dangerously-skip-permissions` | Plain text |
| **Codex** | Not configured | Returns failure |

1. Agent stdout streamed to terminal relay → viewers see live output
2. Success detected via Cursor `stream-json` result event or exit code + heuristics
3. On failure: output scanned for `error:`, `failed`, `exception`, etc.

**Endflow steps:** `10_agent_spawned` → `11_agent_output_streaming` → `12_agent_finished`

**Key files:**
- `agent-runner/src/git.ts` (`runAgent`, `spawnCursorAgent`, `detectSuccess`)
- `agent-runner/src/streamJson.ts`

---

### 5. Verification (verifyOnFirstDispatch)

**Trigger:** Agent reports success AND `board.projectConfig.verifyOnFirstDispatch !== false` AND task is in first-dispatch chain.

**What happens:**
1. Discover commands: custom `verifyCommands` → npm scripts (`lint`, `typecheck`, `build`, `test`) → `node --check` on `.js` files
2. Run each command (120s timeout)
3. On failure: task marked failed, output includes `## Programming errors`

**Endflow steps:** `13_verification_started` → `14_verification_passed` OR `15_verification_failed`

**Key files:**
- `agent-runner/src/verify.ts`
- `server/src/models/Board.ts` (`verifyOnFirstDispatch`, `verifyCommands`)
- `client/src/components/BoardSettings.tsx`

---

### 6. Post-Processing

**Trigger:** Execution + verification complete.

**What happens:**
1. Optional git push (if `githubRepo` + `--no-git-push` not set)
2. Runner posts result: `PATCH /tasks/:id/result` with output + terminalLog
3. Server appends agent summary/error comment to card
4. `agent_done` notification sent to assignees via board WebSocket

**Endflow steps:** `16_git_push_attempted` → `17_result_posted` → `20_card_comment_added` → `21_notification_sent`

**Key files:**
- `server/src/routes/agents.ts` (result handler)
- `server/src/services/NotificationService.ts`

---

### 7. Auto-Retry (Optional)

**Trigger:** Task failed AND (`autoRetryOnFailure` OR verify failure in first-dispatch chain).

**What happens:**
1. Check failed task count < `maxAutoRetries` (default 3)
2. Check no other pending/running task for same card
3. Create new task with prompt prefix: `# Fix errors for: {card title}`

**Endflow steps:** `18_auto_retry_evaluated` → `19_retry_task_created` (loops back to step 2)

**Key files:**
- `agent-runner/src/executor.ts` (`maybeAutoRetry`, `isInFirstDispatchChain`)
- `agent-runner/src/git.ts` (`buildRetryPrompt`)

---

### 8. Terminal States

| Final Status | Endflow Step | Meaning |
|--------------|--------------|---------|
| `completed` | `22_task_completed` | Agent + verify succeeded |
| `failed` | `23_task_failed` | Agent, verify, or unhandled error |
| `failed` (cancelled) | `24_task_cancelled` | User cancelled pending task |

---

### Task State Machine

```
pending → claimed → running → completed
                           ↘ failed
pending → failed  (cancel)
```

**Queue rule:** At most one runnable task per board at a time.

---

## Workflow Steps Reference

| # | Step ID | Phase | Description |
|---|---------|-------|-------------|
| 01 | `dispatch_created` | Dispatch | Task record created |
| 02 | `task_pending` | Dispatch | Status pending, awaiting runner |
| 03 | `runner_poll_visible` | Pickup | Visible in runner poll queue |
| 04 | `task_claimed` | Pickup | Runner claimed task |
| 05 | `task_running` | Execution | Execution started |
| 06 | `workspace_resolved` | Execution | Workspace path determined |
| 07 | `terminal_ws_connecting` | Execution | Opening terminal relay |
| 08 | `terminal_ws_connected` | Execution | Relay authenticated |
| 09 | `git_branch_prepared` | Execution | Git branch created (optional) |
| 10 | `agent_spawned` | Execution | CLI agent process started |
| 11 | `agent_output_streaming` | Execution | Live stdout streaming |
| 12 | `agent_finished` | Execution | Agent process exited |
| 13 | `verification_started` | Verification | Lint/build checks running |
| 14 | `verification_passed` | Verification | All checks passed |
| 15 | `verification_failed` | Verification | Checks failed |
| 16 | `git_push_attempted` | Post-Processing | Branch pushed (optional) |
| 17 | `result_posted` | Post-Processing | Result stored on task |
| 18 | `auto_retry_evaluated` | Retry | Retry logic checked |
| 19 | `retry_task_created` | Retry | New retry task queued |
| 20 | `card_comment_added` | Post-Processing | Comment on card |
| 21 | `notification_sent` | Post-Processing | Push notification sent |
| 22 | `task_completed` | Terminal | Success |
| 23 | `task_failed` | Terminal | Failure |
| 24 | `task_cancelled` | Terminal | User cancelled |

---

## Quick Start

### Prerequisites

- Node.js 18+
- Running Open Kanban server (`http://localhost:3002` or production URL)
- MCP API key (same as agent-runner — create in Kanban Settings → MCP Connection)

### Install

```bash
git clone https://github.com/xerosumio/Endflow-bot-Kanban-Agent-Monitoring.git
cd Endflow-bot-Kanban-Agent-Monitoring
npm install
cp .env.example .env
# Edit .env with your KANBAN_API_KEY
```

### Run

```bash
npm run dev
```

Endflow starts polling immediately. Dispatch an agent from any Kanban card and watch step events stream to the console:

```
[endflow] [Dispatch] Dispatch Created "Add backend API" (task 6b99b1)
[endflow] [Dispatch] Task Pending "Add backend API" (task 6b99b1) (+12ms)
[endflow] [Pickup] Task Claimed "Add backend API" (task 6b99b1) (+3012ms)
[endflow] [Execution] Task Running "Add backend API" (task 6b99b1) (+45ms)
...
[endflow] [Terminal] Task Completed "Add backend API" (task 6b99b1) (+842000ms)
```

### Run alongside Agent Runner

Endflow and agent-runner are independent processes. Typical local dev stack:

```bash
# Terminal 1 — Kanban API (open-kanban/server)
npm run dev

# Terminal 2 — Agent Runner (open-kanban/agent-runner)
npm run dev

# Terminal 3 — Endflow (this repo)
npm run dev
```

---

## Configuration

| Variable | Default | Description |
|----------|---------|-------------|
| `KANBAN_SERVER` | `http://localhost:3002` | Open Kanban API base URL |
| `KANBAN_API_KEY` | *(required)* | MCP API key (Bearer token) |
| `ENDFLOW_BOARD_IDS` | *(empty = all)* | Comma-separated board IDs to monitor |
| `ENDFLOW_POLL_MS` | `2000` | Poll interval in milliseconds |
| `ENDFLOW_EVENT_LOG` | `./data/endflow-events.jsonl` | Step event persistence path |
| `ENDFLOW_MATTERMOST_WEBHOOK` | *(empty)* | Optional webhook for failure alerts |
| `ENDFLOW_STUCK_THRESHOLD_MIN` | `20` | Alert if task running longer than N minutes |

---

## Event Log Format

Each line in `data/endflow-events.jsonl` is a JSON object:

```json
{
  "ts": "2026-08-21T07:36:53.339Z",
  "taskId": "6a880013562fa6a8f66b99b1",
  "cardId": "6a880013562fa6a8f66b99ab",
  "boardId": "6a87fca50aa896b1b0ddf126",
  "stepId": "05_task_running",
  "stepName": "Task Running",
  "phase": "Execution",
  "status": "running",
  "detail": "Runner started execution",
  "durationMs": 45
}
```

Use this log for dashboards, audit trails, or replay analysis.

---

## Integration Points

### Open Kanban

Endflow reads from the same API surface as the agent-runner:

| Endpoint | Used for |
|----------|----------|
| `GET /api/agents/tasks` | List all tasks (filter by board) |
| `GET /api/agents/tasks/:id` | Single task detail |
| `GET /api/cards/:id` | Card title for readable logs |
| `WS /ws/terminal/:taskId` | Live agent output (auth: API key) |

### Mattermost (Optional)

Set `ENDFLOW_MATTERMOST_WEBHOOK` to receive alerts on:
- Task failures (`23_task_failed`)
- Verification failures (`15_verification_failed`)
- Stuck tasks (running > threshold)

Future integration: register Endflow as a `general_member` bot via Loom Bot Server for richer Mattermost reporting.

### Loom MCP Portal

Endflow complements Loom's existing observability (`GET /status`, tool call logger) by focusing specifically on the **Kanban → Agent Runner → CLI** pipeline rather than general MCP tool calls.

---

## Deployment

### Production checklist

1. Set `KANBAN_SERVER` to production Kanban URL
2. Generate a dedicated MCP API key for Endflow (read-only scope sufficient)
3. Set `ENDFLOW_BOARD_IDS` to boards you want monitored
4. Configure Mattermost webhook for alerts
5. Run with process manager:

```bash
npm run build
npm start
```

### Docker (example)

```dockerfile
FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY dist ./dist
CMD ["node", "dist/index.js"]
```

---

## Troubleshooting

| Symptom | Likely cause | Fix |
|---------|--------------|-----|
| `KANBAN_API_KEY is required` | Missing `.env` | Copy `.env.example`, set key |
| No events after dispatch | Wrong server URL or board filter | Check `KANBAN_SERVER`, `ENDFLOW_BOARD_IDS` |
| Task stuck at `running` | Agent CLI hung | Endflow alerts after threshold; kill agent process |
| 401 on API calls | Stale API key | Regenerate in Kanban Settings → MCP Connection |
| Missing verification steps | verifyOnFirstDispatch disabled on board | Enable in Board Settings |

---

## Repository Structure

```
Endflow-bot-Kanban-Agent-Monitoring/
├── README.md                 ← This file
├── package.json
├── tsconfig.json
├── .env.example
├── .gitignore
└── src/
    ├── index.ts              ← Main entry (poller + observer loop)
    ├── types.ts              ← Shared types
    ├── kanban/
    │   └── client.ts         ← REST client + config
    ├── workflow/
    │   ├── steps.ts          ← 24-step workflow catalog
    │   └── tracker.ts        ← State machine + event emission
    └── observers/
        └── terminal.ts       ← WS observer + Mattermost alerts
```

---

## Related Repositories

| Repo | Role |
|------|------|
| [open-kanban](https://github.com/xerosumio/open-kanban) | Kanban board + agent-runner (workflow source) |
| [Loom](https://github.com/xerosumio/Loom) | MCP portal + bot registration |

---

## License

Internal use — Naton / Xerosum.io
