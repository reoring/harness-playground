import { randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import type { Bilingual } from './i18n.ts';

export type TraceRequest = {
  method: string;
  /** URL as the sender used it (for the harnesses: http://playground:4000/...) */
  url: string;
  /** URL the playground actually connected to, when different */
  actualUrl?: string;
  headers: Record<string, string>;
  body?: string;
};

export type TraceResponse = {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: string;
};

/** Extra facts about an LLM call, filled in by the gateway */
export type LlmMeta = {
  wire: 'anthropic' | 'responses' | 'chat';
  mode: 'script' | 'manual' | 'passthrough';
  /** main conversation, a Claude Code sub-agent, a summarization (compaction) request, a side request without tools (e.g. a title for the session), or a hand-made request from the UI */
  conversation: 'main' | 'subagent' | 'compaction' | 'side' | 'manual-request';
  /** 0-based index of this request within its conversation in this run */
  turn: number;
  /** What the model answered, in one line (tool_use Read, text, error 429 …) */
  reply?: string;
  stopReason?: string;
  usage?: { input_tokens: number; output_tokens: number };
  /** passthrough: where the request was relayed */
  upstream?: string;
};

export type TraceEntry = {
  id: string;
  /** start time (epoch ms, sub-millisecond) */
  ts: number;
  runId?: string;
  from: string;
  to: string;
  /** http: a request the playground sent / incoming: a request a harness sent to the gateway / note: something seen on a harness's stdout or a run start / end */
  kind: 'http' | 'incoming' | 'note';
  label: string;
  /** both languages of a label the server made (the UI picks the current one) */
  labelI18n?: Bilingual;
  request?: TraceRequest;
  response?: TraceResponse;
  durationMs?: number;
  error?: string;
  /** a response still being streamed (or waiting for you in manual mode) */
  streaming?: boolean;
  llm?: LlmMeta;
  /** note: the raw event the note was made from */
  object?: unknown;
};

export type NewTraceEntry = Omit<TraceEntry, 'id' | 'ts'> & { ts?: number };

const MAX_ENTRIES = 600;
const MAX_BODY = 512 * 1024;
const entries: TraceEntry[] = [];
const subscribers = new Set<ServerResponse>();

/** Push an event to every open UI (trace entries, run output, pending manual requests, gateway settings) */
export function broadcast(event: string, data: unknown) {
  const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of subscribers) res.write(frame);
}

export const truncate = (text: string) => (text.length > MAX_BODY ? text.slice(0, MAX_BODY) + '\n…(truncated)' : text);

export const now = () => performance.timeOrigin + performance.now();

export function addEntry(input: NewTraceEntry): TraceEntry {
  const entry: TraceEntry = { ...input, id: randomUUID(), ts: input.ts ?? now() };
  entries.push(entry);
  if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES);
  broadcast('entry', entry);
  return entry;
}

/** Rewrite an entry already recorded (a stream that finished, a label that became known). The UI replaces it by id */
export function updateEntry(id: string, patch: Partial<TraceEntry>): TraceEntry | undefined {
  const entry = entries.find((e) => e.id === id);
  if (!entry) return undefined;
  Object.assign(entry, patch);
  broadcast('entry', entry);
  return entry;
}

export function listEntries(): TraceEntry[] {
  return entries;
}

export function clearEntries() {
  entries.length = 0;
  broadcast('clear', {});
}

export function subscribe(res: ServerResponse, initial: Array<{ event: string; data: unknown }> = []) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
  });
  res.write(': connected\n\n');
  for (const f of initial) res.write(`event: ${f.event}\ndata: ${JSON.stringify(f.data)}\n\n`);
  subscribers.add(res);
  const ping = setInterval(() => res.write(': ping\n\n'), 15000);
  res.on('close', () => {
    clearInterval(ping);
    subscribers.delete(res);
  });
}

export function headersOf(h: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  h.forEach((v, k) => (out[k] = v));
  return out;
}

export type TracedFetchInput = {
  from: string;
  to: string;
  label: string;
  labelI18n?: Bilingual;
  runId?: string;
  method: string;
  url: string;
  /** where to actually connect (when the displayed URL is not reachable from this process) */
  actualUrl?: string;
  headers?: Record<string, string>;
  body?: string;
};

export type TracedResult = { entry: TraceEntry; status: number; text: string; json: unknown };

/** Send one HTTP request and record request + response in the trace */
export async function tracedFetch(input: TracedFetchInput): Promise<TracedResult> {
  const headers = input.headers ?? {};
  const hasBody = input.method !== 'GET' && input.method !== 'HEAD' && input.body !== undefined;
  const request: TraceRequest = {
    method: input.method,
    url: input.url,
    ...(input.actualUrl && input.actualUrl !== input.url ? { actualUrl: input.actualUrl } : {}),
    headers,
    ...(hasBody ? { body: input.body } : {}),
  };
  const t0 = performance.now();
  const started = performance.timeOrigin + t0;
  try {
    const res = await fetch(input.actualUrl ?? input.url, { method: input.method, headers, body: hasBody ? input.body : undefined, redirect: 'manual' });
    const text = await res.text();
    const response: TraceResponse = { status: res.status, statusText: res.statusText, headers: headersOf(res.headers), body: truncate(text) };
    const entry = addEntry({ ts: started, runId: input.runId, from: input.from, to: input.to, kind: 'http', label: input.label, labelI18n: input.labelI18n, request, response, durationMs: performance.now() - t0 });
    let json: unknown = undefined;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    return { entry, status: res.status, text, json };
  } catch (err) {
    const message = err instanceof Error ? `${err.message}${err.cause ? ` (${String(err.cause)})` : ''}` : String(err);
    const entry = addEntry({ ts: started, runId: input.runId, from: input.from, to: input.to, kind: 'http', label: input.label, labelI18n: input.labelI18n, request, durationMs: performance.now() - t0, error: message });
    return { entry, status: 0, text: '', json: undefined };
  }
}
