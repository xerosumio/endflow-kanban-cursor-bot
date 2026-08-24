import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import { StreamJsonParser } from './streamJson.js';

const execFileAsync = promisify(execFile);

export interface RunCursorAgentOptions {
  prompt: string;
  cwd: string;
  apiKey?: string;
  onOutput: (chunk: string) => void;
}

export interface RunCursorAgentResult {
  code: number;
  output: string;
  streamSuccess?: boolean | null;
}

/** Focus the Cursor app on the target workspace folder (macOS). */
export async function openCursorWorkspace(workspacePath: string): Promise<void> {
  const resolved = path.resolve(workspacePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Workspace not found: ${resolved}`);
  }

  if (process.platform === 'darwin') {
    await execFileAsync('open', ['-a', 'Cursor', resolved]);
    return;
  }

  // Linux / other: try cursor CLI if installed
  try {
    await execFileAsync('cursor', [resolved]);
  } catch {
    console.warn(`[endflow] Could not open Cursor GUI for ${resolved} — agent will still run in ${resolved}`);
  }
}

export function resolveWorkspace(
  taskPath: string | undefined,
  boardPath: string | undefined,
  fallback: string,
): string {
  const candidate = taskPath || boardPath || fallback;
  const resolved = path.resolve(candidate);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Workspace not found: ${resolved}`);
  }
  return resolved;
}

export function detectSuccess(
  output: string,
  exitCode: number,
  streamSuccess?: boolean | null,
): boolean {
  if (/usage limit|ActionRequiredError/i.test(output)) return false;
  if (streamSuccess === true) return true;
  if (streamSuccess === false) return false;
  if (exitCode !== 0) return false;
  const lower = output.toLowerCase();
  const errorSignals = ['error:', 'failed', 'exception', 'cannot find', 'syntax error', 'exit code 1'];
  return !errorSignals.some((s) => lower.includes(s));
}

/** Start a fresh Cursor Agent session (CLI) — equivalent to a new agent chat. */
export async function runCursorAgent(opts: RunCursorAgentOptions): Promise<RunCursorAgentResult> {
  const { prompt, cwd, apiKey, onOutput } = opts;
  const displayChunks: string[] = [];

  const emit = (chunk: string) => {
    displayChunks.push(chunk);
    onOutput(chunk);
  };

  const env = { ...process.env };
  if (apiKey) env.CURSOR_API_KEY = apiKey;

  return new Promise((resolve) => {
    const parser = new StreamJsonParser();
    const args = [
      'agent',
      '-p',
      '--force',
      '--trust',
      '--output-format',
      'stream-json',
      '--stream-partial-output',
      prompt,
    ];

    let proc: ChildProcessWithoutNullStreams;
    try {
      proc = spawn('agent', args, { cwd, env, shell: false });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const s = `\nFailed to start Cursor agent: ${msg}\nInstall CLI: curl https://cursor.com/install -fsS | bash\n`;
      emit(s);
      resolve({ code: 1, output: s, streamSuccess: false });
      return;
    }

    proc.stdout.on('data', (d: Buffer) => parser.feed(d.toString(), emit));
    proc.stderr.on('data', (d: Buffer) => {
      const s = d.toString();
      if (s.trim()) {
        if (/usage limit|ActionRequiredError/i.test(s)) {
          emit('\n⚠ Cursor Agent usage limit reached. Upgrade to Cursor Pro or wait for your quota to reset.\n');
        }
        emit(`[stderr] ${s}`);
      }
    });
    proc.on('error', (err) => {
      const s = `\nFailed to start Cursor agent: ${err.message}\n`;
      emit(s);
      resolve({ code: 1, output: displayChunks.join(''), streamSuccess: false });
    });
    proc.on('close', (code) => {
      parser.flush(emit);
      const parsed = parser.getResult();
      resolve({
        code: code ?? 1,
        output: parsed.output || displayChunks.join(''),
        streamSuccess: parsed.success,
      });
    });
  });
}
