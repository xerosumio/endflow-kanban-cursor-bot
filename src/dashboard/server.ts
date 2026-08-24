import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer } from 'ws';
import type { EndflowConfig } from '../types.js';
import { dashboardBus, type DashboardMessage } from './eventBus.js';
import { getDashboardState, initDashboardState } from './state.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../../dashboard/public');

function json(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function serveStatic(req: http.IncomingMessage, res: http.ServerResponse): boolean {
  const urlPath = req.url?.split('?')[0] || '/';
  const filePath = urlPath === '/' ? '/index.html' : urlPath;
  const resolved = path.normalize(path.join(PUBLIC_DIR, filePath));

  if (!resolved.startsWith(PUBLIC_DIR)) {
    json(res, 403, { error: 'Forbidden' });
    return true;
  }

  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    return false;
  }

  const ext = path.extname(resolved).toLowerCase();
  const types: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
  };

  res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream' });
  fs.createReadStream(resolved).pipe(res);
  return true;
}

export function startDashboardServer(cfg: EndflowConfig): void {
  if (!cfg.dashboardEnabled) return;

  const state = initDashboardState(cfg);
  const clients = new Set<import('ws').WebSocket>();

  const broadcast = (msg: DashboardMessage) => {
    const payload = JSON.stringify(msg);
    for (const ws of clients) {
      if (ws.readyState === ws.OPEN) ws.send(payload);
    }
  };

  dashboardBus.subscribe(broadcast);

  const server = http.createServer((req, res) => {
    const url = req.url?.split('?')[0] || '/';

    if (req.method === 'GET' && url === '/api/status') {
      return json(res, 200, state.getStatus());
    }
    if (req.method === 'GET' && url === '/api/runs') {
      return json(res, 200, state.getRuns());
    }
    if (req.method === 'GET' && url.startsWith('/api/runs/')) {
      const taskId = url.slice('/api/runs/'.length);
      const run = state.getRun(taskId);
      if (!run) return json(res, 404, { error: 'Run not found' });
      return json(res, 200, {
        run,
        terminal: state.getTerminal(taskId),
        events: run.events,
      });
    }
    if (req.method === 'GET' && url === '/api/events') {
      const limit = Number(new URL(req.url || '', 'http://x').searchParams.get('limit') || 100);
      return json(res, 200, state.getRecentEvents(limit));
    }
    if (req.method === 'GET' && url === '/api/activity') {
      return json(res, 200, state.getActivity());
    }
    if (req.method === 'GET' && url === '/api/steps') {
      return json(res, 200, state.getSteps());
    }
    if (req.method === 'GET' && url.startsWith('/api/terminal/')) {
      const taskId = url.slice('/api/terminal/'.length);
      return json(res, 200, { taskId, output: state.getTerminal(taskId) });
    }

    if (req.method === 'GET' && serveStatic(req, res)) return;
    json(res, 404, { error: 'Not found' });
  });

  const wss = new WebSocketServer({ server, path: '/api/stream' });

  wss.on('connection', (ws) => {
    clients.add(ws);
    state.setWsClients(clients.size);
    dashboardBus.publish({ type: 'connected', clientCount: clients.size });

    ws.send(
      JSON.stringify({
        type: 'snapshot',
        status: state.getStatus(),
        runs: state.getRuns(),
        events: state.getRecentEvents(120),
        activity: state.getActivity(),
        steps: state.getSteps(),
      }),
    );

    ws.on('close', () => {
      clients.delete(ws);
      state.setWsClients(clients.size);
      dashboardBus.publish({ type: 'connected', clientCount: clients.size });
    });
  });

  server.listen(cfg.dashboardPort, () => {
    console.log(`[endflow] Dashboard → http://localhost:${cfg.dashboardPort}`);
  });
}
