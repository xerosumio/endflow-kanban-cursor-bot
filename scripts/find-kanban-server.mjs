#!/usr/bin/env node
/**
 * Probe candidate Kanban API bases for a known board ID (no secrets printed).
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.resolve(__dirname, '../.env');
const boardId = process.argv[2] || '6a8525e936dd0334868ba84c';

function loadKey() {
  if (!fs.existsSync(envPath)) return '';
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^KANBAN_API_KEY=(.+)$/);
    if (m) return m[1].trim();
  }
  return '';
}

const key = loadKey();
if (!key) {
  console.error('No KANBAN_API_KEY in .env');
  process.exit(1);
}

const candidates = [
  'https://z400sss04wwgcs8cwsk04k88.staging.wellplay.io',
  'http://localhost:3002',
  process.env.KANBAN_SERVER,
].filter(Boolean);

for (const base of [...new Set(candidates)]) {
  try {
    const res = await fetch(`${base.replace(/\/$/, '')}/api/boards/${boardId}`, {
      headers: { Authorization: `Bearer ${key}` },
    });
    const label = res.ok ? 'OK' : `HTTP ${res.status}`;
    console.log(`${label}\t${base}`);
  } catch (err) {
    console.log(`FAIL\t${base}\t${err instanceof Error ? err.message : err}`);
  }
}
