import WebSocket from 'ws';

/** Relay agent stdout to Kanban terminal WebSocket so the UI shows live progress. */
export class TerminalRelay {
  private ws: WebSocket | null = null;
  private buffer = '';

  async connect(serverWsBase: string, taskId: string, apiKey: string): Promise<void> {
    const url = `${serverWsBase.replace(/\/+$/, '')}/ws/terminal/${taskId}`;
    await new Promise<void>((resolve, reject) => {
      this.ws = new WebSocket(url);
      this.ws.on('open', () => {
        this.ws!.send(JSON.stringify({ type: 'auth', apiKey }));
      });
      this.ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString()) as { type: string; error?: string };
          if (msg.type === 'auth_ok') resolve();
          if (msg.type === 'auth_error') reject(new Error(msg.error || 'Terminal auth failed'));
        } catch {
          // ignore
        }
      });
      this.ws.on('error', reject);
      setTimeout(() => reject(new Error('Terminal auth timeout')), 10000);
    });
  }

  sendOutput(data: string): void {
    this.buffer += data;
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'output', data }));
    }
  }

  close(exitCode: number): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'exit', code: exitCode }));
      this.ws.close();
    }
    this.ws = null;
  }

  getLog(): string {
    return this.buffer;
  }
}
