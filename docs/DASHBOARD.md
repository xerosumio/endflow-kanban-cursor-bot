# Endflow Live Dashboard

Real-time web UI for tracking Endflow orchestration — modeled after the Loom MCP Portal dark dashboard design.

## Quick start

1. Start Endflow as usual:

```bash
npm run dev
```

2. Open the dashboard:

```
http://localhost:3847
```

The dashboard starts automatically when `ENDFLOW_DASHBOARD_ENABLED=true` (default).

## What you see

| Section | Description |
|---------|-------------|
| **Stats row** | Active runs, completed/failed counts, poll interval, busy/idle state |
| **Active & Recent Runs** | Clickable cards with progress bar through the 24-step workflow |
| **Workflow Timeline** | Full step-by-step timeline grouped by phase (Getting started → Finished) |
| **Live Agent Terminal** | Streaming Cursor agent stdout for the selected task |
| **Configuration** | Kanban server, board IDs, workspace, Mattermost status |
| **Activity Log** | Poll cycles, warnings, errors, and step transitions |

## Architecture

```
Endflow process
├── Orchestrator / Monitor
│   └── DashboardEmitter → emits steps, terminal chunks, activity
├── DashboardState (in-memory)
│   ├── WorkflowRun[]
│   ├── StepEvent[] ring buffer
│   └── Terminal buffers per task
└── Dashboard HTTP server (:3847)
    ├── GET /api/status
    ├── GET /api/runs
    ├── GET /api/runs/:taskId
    ├── GET /api/events
    ├── GET /api/activity
    ├── GET /api/steps
    ├── GET /api/terminal/:taskId
    ├── WS  /api/stream   ← real-time push to browser
    └── GET /             ← dashboard/public/index.html
```

### Backend modules

| File | Role |
|------|------|
| `src/dashboard/eventBus.ts` | Typed pub/sub for dashboard messages |
| `src/dashboard/state.ts` | In-memory runs, events, terminal buffers, status |
| `src/dashboard/emitter.ts` | Helper used by orchestrator to emit workflow steps |
| `src/dashboard/server.ts` | HTTP + WebSocket server, serves static UI |

### Frontend

| File | Role |
|------|------|
| `dashboard/public/index.html` | Single-page Loom-style dashboard (CSS + vanilla JS) |

The UI uses the same design tokens as Loom:

- Background `#0f1117`, surface `#1a1d27`, accent `#6366f1`
- Inter typography, Fira Code for monospace
- Stat cards, status badges, session cards, activity table
- Pulsing live indicator, gradient hero banner, phase-grouped timeline

## Configuration

```env
ENDFLOW_DASHBOARD_ENABLED=true
ENDFLOW_DASHBOARD_PORT=3847
```

Set `ENDFLOW_DASHBOARD_ENABLED=false` to disable the web server.

## Real-time protocol

WebSocket `ws://localhost:3847/api/stream` sends JSON messages:

| type | payload |
|------|---------|
| `snapshot` | Full state on connect (status, runs, events, activity, steps) |
| `status` | System status update |
| `step` | New workflow step + updated run |
| `run_update` | Run metadata changed |
| `terminal` | Agent stdout chunk |
| `activity` | Log entry (info/warn/error/success) |
| `connected` | WS client count changed |

## Orchestrator integration

In **orchestrate** mode, `DashboardEmitter` fires events at each stage:

1. Poll visible → task picked up
2. Task claimed → runner ownership
3. Workspace resolved → Cursor folder
4. Terminal relay connected
5. Agent spawned → Cursor CLI started
6. Output streaming → live terminal
7. Agent finished → exit code
8. Result posted → Kanban updated
9. Task completed / failed → final status

In **monitor** mode, the existing `WorkflowTracker` feeds the same dashboard via its `onEvent` callback.

## Development

The dashboard UI is static HTML — edit `dashboard/public/index.html` and refresh the browser. No build step required for UI changes.

Backend changes require restarting `npm run dev` (tsx watch reloads automatically).
