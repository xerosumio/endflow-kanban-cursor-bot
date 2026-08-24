#!/usr/bin/env node
/**
 * Verify Endflow .env before starting the bot.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envPath = path.join(root, '.env');

function loadEnv() {
  const out = {};
  if (!fs.existsSync(envPath)) return out;
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq === -1) continue;
    out[t.slice(0, eq).trim()] = t.slice(eq + 1).trim();
  }
  return out;
}

const env = loadEnv();
const boardId = (env.ENDFLOW_BOARD_IDS || '').split(',')[0]?.trim();
let ok = true;

function need(key, hint) {
  if (!env[key]) {
    console.error(`✗ Missing ${key}${hint ? ` — ${hint}` : ''}`);
    ok = false;
    return false;
  }
  console.log(`✓ ${key}`);
  return true;
}

console.log('Endflow setup check\n');

need('KANBAN_SERVER');
need('KANBAN_API_KEY', 'kanban.naton.io → Settings → MCP Connection');
need('ENDFLOW_BOARD_IDS');
need('ENDFLOW_WORKSPACE_FALLBACK');

if (env.ENDFLOW_WORKSPACE_FALLBACK && !fs.existsSync(env.ENDFLOW_WORKSPACE_FALLBACK)) {
  console.error(`✗ Workspace not found: ${env.ENDFLOW_WORKSPACE_FALLBACK}`);
  ok = false;
} else if (env.ENDFLOW_WORKSPACE_FALLBACK) {
  console.log(`✓ workspace exists`);
}

need('MATTERMOST_URL');
need('MATTERMOST_TOKEN', 'Mattermost → Profile → Security → Personal Access Tokens');
need('MATTERMOST_NOTIFY_USER');

if (ok && boardId && env.KANBAN_API_KEY) {
  const base = env.KANBAN_SERVER.replace(/\/$/, '');
  try {
    const res = await fetch(`${base}/api/boards/${boardId}`, {
      headers: { Authorization: `Bearer ${env.KANBAN_API_KEY}` },
    });
    if (res.ok) {
      const board = await res.json();
      console.log(`✓ Kanban board reachable: "${board.name}"`);
    } else {
      console.error(`✗ Kanban API ${res.status} — check KANBAN_SERVER (Board Settings) and regenerate mcp_sec_ key on kanban.naton.io`);
      ok = false;
    }
  } catch (err) {
    console.error(`✗ Kanban unreachable: ${err instanceof Error ? err.message : err}`);
    ok = false;
  }
}

console.log(ok ? '\nReady — run: npm run dev' : '\nFix the items above, then run: npm run dev');
process.exit(ok ? 0 : 1);
