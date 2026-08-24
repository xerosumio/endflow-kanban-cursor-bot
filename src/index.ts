import 'dotenv/config';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

// Prefer .env file over stale shell exports (e.g. old agent-runner keys)
const __envDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__envDir, '../.env'), override: true });

import { loadConfig } from './kanban/client.js';
import { runMonitor } from './monitor/index.js';
import { runOrchestrator } from './orchestrator/runner.js';

async function main(): Promise<void> {
  const cfg = loadConfig();

  if (cfg.mode === 'orchestrate') {
    await runOrchestrator(cfg);
  } else {
    await runMonitor(cfg);
  }
}

main().catch((err) => {
  console.error('[endflow] Fatal:', err);
  process.exit(1);
});
