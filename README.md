# Endflow — Kanban Agent Workflow Monitor

**Endflow** observes **every step** of the Open Kanban agent dispatch workflow — from task creation through completion, failure, or auto-retry.

Built for Naton/Loom (Jeff) to monitor Cursor, Claude Code, and Codex agents dispatched from Kanban cards.

## What Endflow Does

| System | Role |
|--------|------|
| Open Kanban Server | Creates tasks, relays terminal output |
| Agent Runner | Polls, spawns CLI agents, verifies, posts results |
| **Endflow** | Emits a timestamped event for **every workflow step** |

- Tracks **24 workflow steps** across 7 phases
- Polls Kanban API every 2s (configurable)
- Live terminal WebSocket observer
- JSONL event log + optional Mattermost alerts

## Architecture

```
Kanban UI/MCP → POST /api/agents/tasks → MongoDB
Agent Runner → poll/claim/run → Cursor/Claude CLI
Endflow → GET /agents/tasks + WS /ws/terminal/:taskId → JSONL log
```

See [docs/WORKFLOW.md](docs/WORKFLOW.md) for the complete 8-phase workflow with Open Kanban file references.

## Workflow Steps (24)

| Phase | Steps |
|-------|-------|
| Dispatch | 01–02: created, pending |
| Pickup | 03–05: poll visible, claimed, running |
| Execution | 06–12: workspace, terminal WS, git, agent spawn/output/finish |
| Verification | 13–15: lint/build checks |
| Post-Processing | 16–17, 20–21: git push, result, comment, notify |
| Retry | 18–19: auto-retry evaluation + new task |
| Terminal | 22–24: completed, failed, cancelled |

## Quick Start

```bash
git clone https://github.com/xerosumio/Endflow-bot-Kanban-Agent-Monitoring.git
cd Endflow-bot-Kanban-Agent-Monitoring
npm install && cp .env.example .env
# Set KANBAN_API_KEY from Kanban Settings → MCP Connection
npm run dev
```

Run alongside open-kanban server + agent-runner in separate terminals.

## Configuration

| Variable | Default | Description |
|----------|---------|-------------|
| KANBAN_SERVER | http://localhost:3002 | API URL |
| KANBAN_API_KEY | required | MCP Bearer token |
| ENDFLOW_BOARD_IDS | all | Comma-separated board IDs |
| ENDFLOW_POLL_MS | 2000 | Poll interval |
| ENDFLOW_EVENT_LOG | ./data/endflow-events.jsonl | Event log |
| ENDFLOW_MATTERMOST_WEBHOOK | | Failure alerts |
| ENDFLOW_STUCK_THRESHOLD_MIN | 20 | Stuck task alert (min) |

## Repository Structure

```
src/index.ts          — poller + observer loop
src/workflow/steps.ts — 24-step catalog
src/workflow/tracker.ts — state machine
src/kanban/client.ts  — REST client
src/observers/terminal.ts — WS + alerts
```

## Related Repos

- [open-kanban](https://github.com/xerosumio/open-kanban) — Kanban + agent-runner
- [Loom](https://github.com/xerosumio/Loom) — MCP portal

Internal use — Naton / Xerosum.io
