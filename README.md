# Endflow — Kanban → Cursor → Done Bot

**Endflow** is an automated Kanban agent runner that connects Naton Labs Open Kanban to **Cursor IDE**. When someone dispatches a card, Endflow picks it up, opens your Cursor workspace, runs a fresh Cursor Agent session, moves the card on the board, and sends you a **personal Mattermost DM** with a completion report.

Built for the Naton/Loom team.

## Flow

```
To-Do card created
       ↓
Someone clicks Dispatch (or MCP dispatch_agent)
       ↓
AgentTask created (status: pending)
       ↓
Endflow polls & claims the task
       ↓
Card → In Progress · Cursor.app opens on workspace
       ↓
Cursor Agent CLI implements the task
       ↓
Card → Done (or stays In Progress if partial / failed)
       ↓
Personal Mattermost DM with completion report
```

## Quick start

### 1. Prerequisites

- Node.js 18+
- [Cursor CLI](https://cursor.com/install) (`agent` command)
- Kanban MCP API key (Kanban → Settings → MCP Connection)
- Mattermost Personal Access Token with DM permission

### 2. Install

```bash
git clone https://github.com/hishammunawar-prog/endflow-kanban-cursor-bot.git
cd endflow-kanban-cursor-bot
npm install
cp .env.example .env
# Edit .env — see Configuration below
```

### 3. Configure `.env`

| Variable | Example | Purpose |
|----------|---------|---------|
| `KANBAN_SERVER` | `https://loom.prod.wellplay.io` | Kanban API base URL |
| `KANBAN_API_KEY` | `mcp_sec_…` | MCP client secret |
| `ENDFLOW_BOARD_IDS` | `6a8525e936dd0334868ba84c` | Board(s) to watch |
| `ENDFLOW_WORKSPACE_FALLBACK` | `/Users/you/projects/Loom` | Cursor workspace path |
| `MATTERMOST_URL` | `https://mattermost.naton.io` | Mattermost server |
| `MATTERMOST_TOKEN` | `…` | PAT or bot token |
| `MATTERMOST_NOTIFY_USER` | `hisham` | Username for completion DMs |

> **Important:** Kanban sets `targetRunner` to the **board ID** when dispatch does not specify one. Set `ENDFLOW_BOARD_IDS` to your board ID(s) so Endflow polls with the correct runner ID.

### 4. Run

```bash
npm run dev
```

Leave this running on the machine where Cursor is installed. When a card is dispatched on a watched board, Endflow will:

1. Move the card to **In Progress**
2. Open **Cursor** on `ENDFLOW_WORKSPACE_FALLBACK`
3. Start a **new Cursor Agent** session with the card prompt
4. On success → move card to **Done**
5. On partial scope → leave in **In Progress**
6. Send a **Mattermost DM** with status and summary

### 5. Dispatch a card

In Kanban UI or via MCP:

```json
{
  "cardId": "<card-id>",
  "agent": "cursor",
  "prompt": "Implement the task as described on the card."
}
```

Ensure the card assignee agent is **cursor** (Endflow only runs Cursor tasks).

## Architecture

| Component | Role |
|-----------|------|
| **Open Kanban** | Creates AgentTasks, stores card state |
| **Endflow** | Polls pending tasks, orchestrates Cursor, moves cards, sends Mattermost DMs |
| **Cursor CLI** | `agent -p --force --trust` — implements the task in the workspace |
| **Mattermost API** | Personal DM completion reports |

## Modes

| Mode | Command env | Behavior |
|------|-------------|----------|
| `orchestrate` | `ENDFLOW_MODE=orchestrate` | Full bot — claim, run Cursor, move cards, notify |
| `monitor` | `ENDFLOW_MODE=monitor` | Observe-only — JSONL event log, no execution |

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| Task stuck at **pending** | Endflow not running, wrong `KANBAN_SERVER`, or `ENDFLOW_BOARD_IDS` doesn't match board |
| 401 on Kanban API | Regenerate MCP client secret in Kanban Settings |
| Cursor doesn't open | Set `ENDFLOW_WORKSPACE_FALLBACK` to an existing directory |
| No Mattermost DM | Check `MATTERMOST_URL`, `MATTERMOST_TOKEN`, `MATTERMOST_NOTIFY_USER` |
| Card stays In Progress after "success" | Agent output flagged partial completion (scope limits) |

## Related repos

- [open-kanban](https://github.com/xerosumio/open-kanban) — Kanban board + agent task API
- [Loom](https://github.com/xerosumio/Loom) — MCP portal (Naton Labs)

## License

Internal use — Naton / Xerosum.io
