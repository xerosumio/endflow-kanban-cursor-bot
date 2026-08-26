<!-- NCoder flow demo 2026-08-26 -->
# Endflow — Naton Kanban → Cursor → Done Bot

**Endflow** is a local agent runner for **Naton company Kanban** ([kanban.naton.io](https://kanban.naton.io)). When someone dispatches a card, Endflow picks it up via the Kanban REST API, opens your Cursor workspace, runs a Cursor Agent session, moves the card on the board, and sends you a **personal Mattermost DM** with a completion report.

> **Not local Open Kanban.** Company Kanban is accessed day-to-day via **Loom MCP** in Cursor. Endflow connects separately to the **Kanban API backend** (wellplay.io) using an `mcp_sec_` key — the same pattern as an external agent runner.

## How company Kanban dispatch works

```
Card on kanban.naton.io (To Do)
       ↓
Dispatch in UI or via Loom MCP dispatch_agent
       ↓
AgentTask created on company Kanban API (status: pending)
       ↓
Endflow (on your Mac) polls & claims the task
       ↓
Card → In Progress · Cursor.app opens on workspace
       ↓
Cursor Agent CLI implements the task
       ↓
Card → Done (or stays In Progress if partial / failed)
       ↓
Personal Mattermost DM with completion report
```

**Loom does not run agents.** It only proxies MCP tool calls. Nothing in the cloud picks up pending tasks — Endflow must be running on a machine with Cursor installed.

---

## Step-by-step setup (your checklist)

### Step 1 — Install Endflow on your Mac

```bash
git clone https://github.com/xerosumio/endflow-kanban-cursor-bot.git
cd endflow-kanban-cursor-bot
npm install
cp .env.example .env
```

Or use your existing clone at `~/Endflow-bot-Kanban-Agent-Monitoring`.

### Step 2 — Install Cursor CLI

```bash
curl https://cursor.com/install -fsS | bash
agent --version   # should print a version
```

### Step 3 — Get Kanban API credentials (kanban.naton.io)

1. Open **https://kanban.naton.io** and sign in with Authentik.
2. Open your board (e.g. **Test MCP Monitoring System**).
3. Click **Board Settings** (gear icon).
4. Scroll to **Runner Connection Info** and copy:
   - **Server** → paste as `KANBAN_SERVER` in `.env` (no trailing slash)
   - **Runner ID** → should match your board ID; Endflow uses `ENDFLOW_BOARD_IDS` for this
5. Go to **Kanban Settings → MCP Connection** (account/settings, not board).
6. Copy the **Client Secret** (`mcp_sec_…`) → paste as `KANBAN_API_KEY` in `.env`.

> Do **not** use your Loom AI JWT here. Endflow needs the Kanban `mcp_sec_` key.

### Step 4 — Fill in `.env`

Edit `~/Endflow-bot-Kanban-Agent-Monitoring/.env`:

| Variable | Where to get it |
|----------|-----------------|
| `KANBAN_SERVER` | Board Settings → Runner Connection Info → **Server** |
| `KANBAN_API_KEY` | Kanban Settings → MCP Connection → **Client Secret** |
| `ENDFLOW_BOARD_IDS` | Board Settings → Runner Connection Info → **Runner ID** |
| `ENDFLOW_WORKSPACE_FALLBACK` | Path to your Cursor project, e.g. `/Users/you/Downloads/Cursor/Loom` |
| `MATTERMOST_URL` | `https://chat.prod.wellplay.io` |
| `MATTERMOST_TOKEN` | Mattermost → Profile → Security → Personal Access Tokens |
| `MATTERMOST_NOTIFY_USER` | Your Mattermost **username** (not display name) |

Example for the Test MCP Monitoring System board:

```bash
KANBAN_SERVER=<paste Server from Board Settings>
KANBAN_API_KEY=mcp_sec_<paste from MCP Connection>
ENDFLOW_BOARD_IDS=6a8525e936dd0334868ba84c
ENDFLOW_WORKSPACE_FALLBACK=/Users/hishammunawar/Downloads/Cursor/Loom
MATTERMOST_URL=https://chat.prod.wellplay.io
MATTERMOST_TOKEN=<paste PAT>
MATTERMOST_NOTIFY_USER=hisham.munawar
```

### Step 5 — Verify configuration

```bash
cd ~/Endflow-bot-Kanban-Agent-Monitoring
npm run verify
```

Fix anything marked ✗ before continuing. A successful verify confirms Endflow can reach your board on company Kanban.

### Step 6 — Start Endflow

```bash
npm run dev
```

Leave this terminal open. You should see:

```
[endflow] Endflow orchestrator — Kanban → Cursor → Done → Mattermost
[endflow] Kanban server: https://…
[endflow] Runner ID(s): 6a8525e936dd0334868ba84c
[endflow] Dashboard → http://localhost:3847
```

Open **http://localhost:3847** in your browser for the live dashboard — real-time workflow steps, agent terminal output, and activity log. UI is modeled after the Loom MCP Portal. See [docs/DASHBOARD.md](docs/DASHBOARD.md).

### Step 7 — Dispatch a test card

1. On **kanban.naton.io**, open a card in **To Do** (e.g. *Build simple MCP status page website*).
2. Assign agent **cursor** (Endflow only runs Cursor tasks).
3. Click **Dispatch** (or use Loom MCP `dispatch_agent` with `"agent": "cursor"`).
4. Watch the Endflow terminal — it should claim the task within a few seconds.
5. Cursor should open on your Loom workspace and start working.
6. When done, the card moves to **Done** and you receive a Mattermost DM.

### Step 8 — Keep Endflow running

Endflow must stay running on the Mac where Cursor is installed whenever you want dispatches to execute. If Endflow is stopped, tasks stay **pending** forever (this is why your earlier dispatches were stuck).

---

## Configuration reference

| Variable | Purpose |
|----------|---------|
| `KANBAN_SERVER` | Company Kanban API base URL (from Board Settings) |
| `KANBAN_API_KEY` | `mcp_sec_…` client secret |
| `ENDFLOW_BOARD_IDS` | Comma-separated board IDs to watch (each ID = runner ID) |
| `ENDFLOW_MODE` | `orchestrate` (run agents) or `monitor` (observe only) |
| `ENDFLOW_WORKSPACE_FALLBACK` | Local folder Cursor opens for agent work |
| `ENDFLOW_OPEN_CURSOR` | Open Cursor.app before agent run (macOS) |
| `ENDFLOW_MOVE_TO_DONE` | Move card to Done on success |
| `MATTERMOST_*` | Personal DM notifications on completion |
| `ENDFLOW_DASHBOARD_ENABLED` | Enable live web dashboard (default `true`) |
| `ENDFLOW_DASHBOARD_PORT` | Dashboard URL port (default `3847`) |

## Architecture

| Component | Role |
|-----------|------|
| **kanban.naton.io** | Web UI for company boards |
| **Kanban API (wellplay.io)** | Stores cards, AgentTasks, runner polling |
| **Loom MCP** | How Cursor dispatches cards (`dispatch_agent`) — does **not** execute them |
| **Endflow** | Local runner: poll → claim → Cursor → move card → Mattermost DM |
| **Endflow Dashboard** | Live web UI at `:3847` — workflow timeline, terminal stream, activity log |
| **Cursor CLI** | `agent -p --force --trust` in your workspace |

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| Task stuck at **pending** | Endflow not running, wrong `KANBAN_SERVER`, or `ENDFLOW_BOARD_IDS` ≠ board Runner ID |
| **401** on Kanban API | Regenerate `mcp_sec_` key on kanban.naton.io; ensure `KANBAN_SERVER` matches Board Settings |
| Endflow skips task | Agent must be **cursor** (not claude-code/codex) |
| Cursor doesn't open | Check `ENDFLOW_WORKSPACE_FALLBACK` exists on disk |
| No Mattermost DM | Check `MATTERMOST_TOKEN` and `MATTERMOST_NOTIFY_USER` (username, not display name) |
| Used wrong Kanban | Company boards are on kanban.naton.io + Loom — not localhost Open Kanban |

## Related

- [Loom MCP portal](https://loom.prod.wellplay.io) — dispatch cards from Cursor
- [Endflow repo](https://github.com/xerosumio/endflow-kanban-cursor-bot)

## License

Internal use — Naton / Xerosum.io
