import { useSyncExternalStore } from 'react';
import { langHeader, tr } from './i18n';

// same shapes as server/trace.ts
export type TraceRequest = {
  method: string;
  url: string;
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

export type Wire = 'anthropic' | 'responses' | 'chat';
export type GatewayMode = 'script' | 'manual' | 'passthrough';

export type LlmMeta = {
  wire: Wire;
  mode: GatewayMode;
  conversation: 'main' | 'subagent' | 'compaction' | 'side' | 'manual-request';
  turn: number;
  reply?: string;
  stopReason?: string;
  usage?: { input_tokens: number; output_tokens: number };
  upstream?: string;
};

export type TraceEntry = {
  id: string;
  ts: number;
  runId?: string;
  from: string;
  to: string;
  /** http: sent by the playground / incoming: a harness's request to the LLM gateway / note: a tool execution seen on stdout, a run start or end */
  kind: 'http' | 'incoming' | 'note';
  label: string;
  labelI18n?: { ja: string; en: string };
  request?: TraceRequest;
  response?: TraceResponse;
  durationMs?: number;
  error?: string;
  streaming?: boolean;
  llm?: LlmMeta;
  object?: unknown;
};

/** the label in the current language (server-made labels carry both) */
export const entryLabel = (e: TraceEntry) => (e.labelI18n ? tr(e.labelI18n) : e.label);

// ── one EventSource for everything the server pushes: trace entries, run output, pending manual requests, gateway settings
type Handler = (data: unknown) => void;
const handlers = new Map<string, Set<Handler>>();
let source: EventSource | null = null;

function ensureSource() {
  if (source) return;
  source = new EventSource('/api/trace/stream');
  for (const event of ['entry', 'clear', 'settings', 'pending', 'runs', 'run', 'run-line']) {
    source.addEventListener(event, (ev) => {
      const data = JSON.parse((ev as MessageEvent<string>).data) as unknown;
      handlers.get(event)?.forEach((h) => h(data));
    });
  }
}

/** subscribe to a server-sent event; returns the unsubscribe function */
export function onServerEvent(event: string, handler: Handler): () => void {
  ensureSource();
  if (!handlers.has(event)) handlers.set(event, new Set());
  handlers.get(event)!.add(handler);
  return () => handlers.get(event)!.delete(handler);
}

let entries: TraceEntry[] = [];
const listeners = new Set<() => void>();
let started = false;
const MAX_ENTRIES = 600;

function emit() {
  listeners.forEach((l) => l());
}

function merge(incoming: TraceEntry[]) {
  const byId = new Map(entries.map((e) => [e.id, e]));
  for (const e of incoming) byId.set(e.id, e);
  entries = [...byId.values()].sort((a, b) => a.ts - b.ts).slice(-MAX_ENTRIES);
  emit();
}

function start() {
  if (started) return;
  started = true;
  onServerEvent('entry', (e) => merge([e as TraceEntry]));
  onServerEvent('clear', () => {
    entries = [];
    emit();
  });
  void fetch('/api/trace')
    .then((r) => r.json() as Promise<{ entries: TraceEntry[] }>)
    .then((d) => merge(d.entries));
}

function subscribe(cb: () => void) {
  start();
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** every trace entry, oldest first, kept up to date over SSE */
export function useTrace(): TraceEntry[] {
  return useSyncExternalStore(subscribe, () => entries);
}

/** entries of one run (a harness run, a mini-harness run, or the UI's own requests) */
export function useRunTrace(runId: string | null | undefined): TraceEntry[] {
  const all = useTrace();
  return runId ? all.filter((e) => e.runId === runId) : [];
}

/** record something that happened in the browser */
export async function addTrace(entry: Partial<TraceEntry> & { label: string }): Promise<TraceEntry> {
  const res = await fetch('/api/trace', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...langHeader() },
    body: JSON.stringify(entry),
  });
  const saved = (await res.json()) as TraceEntry;
  merge([saved]);
  return saved;
}

export async function clearTrace() {
  await fetch('/api/trace', { method: 'DELETE' });
}

export function newRunId(): string {
  return crypto.randomUUID();
}

/** LLM requests (harness → gateway) in a list of entries, in order */
export const llmCalls = (list: TraceEntry[]) => list.filter((e) => e.kind === 'incoming' && e.llm);
