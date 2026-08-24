/**
 * Parses Cursor CLI NDJSON (--output-format stream-json) into human-readable lines.
 */

export interface StreamJsonParseResult {
  output: string;
  success: boolean | null;
}

interface CursorEvent {
  type?: string;
  subtype?: string;
  timestamp_ms?: number;
  model_call_id?: string;
  model?: string;
  cwd?: string;
  duration_ms?: number;
  is_error?: boolean;
  result?: string;
  message?: {
    content?: Array<{ type?: string; text?: string }>;
  };
  tool_call?: Record<string, unknown>;
}

export class StreamJsonParser {
  private lineBuffer = '';
  private displayParts: string[] = [];
  private assistantText = '';
  private finalResult = '';
  private success: boolean | null = null;

  feed(raw: string, onDisplay: (chunk: string) => void): void {
    this.lineBuffer += raw;
    const lines = this.lineBuffer.split('\n');
    this.lineBuffer = lines.pop() ?? '';

    for (const line of lines) {
      const chunk = this.parseLine(line.trim());
      if (chunk) onDisplay(chunk);
    }
  }

  flush(onDisplay: (chunk: string) => void): void {
    const tail = this.lineBuffer.trim();
    if (!tail) return;
    const chunk = this.parseLine(tail);
    if (chunk) onDisplay(chunk);
    this.lineBuffer = '';
  }

  getResult(): StreamJsonParseResult {
    const output = this.finalResult || this.assistantText || this.displayParts.join('');
    return { output, success: this.success };
  }

  private parseLine(line: string): string | null {
    if (!line) return null;

    let event: CursorEvent;
    try {
      event = JSON.parse(line) as CursorEvent;
    } catch {
      return null;
    }

    switch (event.type) {
      case 'system':
        if (event.subtype === 'init') {
          const model = event.model ? ` (${event.model})` : '';
          const cwd = event.cwd ? `\n  cwd: ${event.cwd}` : '';
          return this.emit(`▶ New Cursor agent session${model}${cwd}\n`);
        }
        return null;

      case 'assistant': {
        const text = extractAssistantText(event);
        if (!text) return null;
        if (event.timestamp_ms != null && event.model_call_id != null) return null;
        if (event.timestamp_ms == null && event.model_call_id == null && this.assistantText.includes(text)) {
          return null;
        }
        this.assistantText += text;
        return text;
      }

      case 'tool_call':
        if (event.subtype === 'started') return this.emit(formatToolStarted(event.tool_call));
        if (event.subtype === 'completed') return this.emit(formatToolCompleted(event.tool_call));
        return null;

      case 'result':
        this.finalResult = event.result ?? this.assistantText;
        this.success = event.is_error === true ? false : event.subtype === 'success';
        if (event.duration_ms != null) {
          const secs = (event.duration_ms / 1000).toFixed(1);
          const status = this.success ? 'Completed' : 'Failed';
          return this.emit(`\n✓ ${status} in ${secs}s\n`);
        }
        return null;

      default:
        return null;
    }
  }

  private emit(chunk: string): string | null {
    if (!chunk) return null;
    this.displayParts.push(chunk);
    return chunk;
  }
}

function extractAssistantText(event: CursorEvent): string {
  const parts = event.message?.content ?? [];
  return parts
    .filter((p) => p.type === 'text' && p.text)
    .map((p) => p.text!)
    .join('');
}

function formatToolStarted(toolCall?: Record<string, unknown>): string {
  if (!toolCall) return '→ tool\n';
  if ('readToolCall' in toolCall) {
    const path = getNestedArgs(toolCall.readToolCall)?.path;
    return `→ Read ${path ?? 'file'}\n`;
  }
  if ('writeToolCall' in toolCall) {
    const path = getNestedArgs(toolCall.writeToolCall)?.path;
    return `→ Write ${path ?? 'file'}\n`;
  }
  if ('shellToolCall' in toolCall || 'bashToolCall' in toolCall) {
    const tc = (toolCall.shellToolCall ?? toolCall.bashToolCall) as Record<string, unknown> | undefined;
    const cmd = getNestedArgs(tc)?.command ?? getNestedArgs(tc)?.cmd;
    return `→ Shell ${truncate(String(cmd ?? 'command'), 80)}\n`;
  }
  const key = Object.keys(toolCall)[0]?.replace(/ToolCall$/i, '') ?? 'tool';
  return `→ ${key}\n`;
}

function formatToolCompleted(toolCall?: Record<string, unknown>): string {
  if (!toolCall) return '';
  if ('readToolCall' in toolCall || 'writeToolCall' in toolCall || 'shellToolCall' in toolCall) {
    return '  ✓ Done\n';
  }
  return '';
}

function getNestedArgs(node: unknown): Record<string, unknown> | undefined {
  if (!node || typeof node !== 'object') return undefined;
  const args = (node as { args?: Record<string, unknown> }).args;
  return args && typeof args === 'object' ? args : undefined;
}

function truncate(text: string, max: number): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length <= max ? oneLine : `${oneLine.slice(0, max - 1)}…`;
}
