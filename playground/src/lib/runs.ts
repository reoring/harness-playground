import { useEffect, useSyncExternalStore } from 'react';
import { langHeader } from './i18n';
import { onServerEvent, type GatewayMode } from './trace';
import type { HarnessId } from './harness';

export type RunLine = { seq: number; ts: number; stream: 'stdout' | 'stderr'; text: string };
export type RunSummary = {
  id: string;
  harness: HarnessId;
  args: string[];
  label: string;
  scenario?: string;
  mode?: GatewayMode;
  startedAt: number;
  status: 'running' | 'exited' | 'failed';
  exit?: { code: number | null; signal: string | null };
  error?: string;
  lineCount: number;
};

let runs: RunSummary[] = [];
const lines = new Map<string, RunLine[]>();
const listeners = new Set<() => void>();
let started = false;
let version = 0;

function emit() {
  version++;
  listeners.forEach((l) => l());
}

function upsert(r: RunSummary) {
  runs = [r, ...runs.filter((x) => x.id !== r.id)].sort((a, b) => b.startedAt - a.startedAt);
  emit();
}

function start() {
  if (started) return;
  started = true;
  onServerEvent('runs', (list) => {
    runs = list as RunSummary[];
    emit();
  });
  onServerEvent('run', (r) => upsert(r as RunSummary));
  onServerEvent('run-line', (d) => {
    const { runId, line } = d as { runId: string; line: RunLine };
    const list = lines.get(runId);
    if (list && !list.some((l) => l.seq === line.seq)) {
      lines.set(runId, [...list, line]);
      emit();
    } else if (!list) {
      lines.set(runId, [line]);
      emit();
    }
  });
}

function subscribe(cb: () => void) {
  start();
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function useRuns(): RunSummary[] {
  return useSyncExternalStore(subscribe, () => runs);
}

export function useRun(id: string | null | undefined): RunSummary | undefined {
  const all = useRuns();
  return id ? all.find((r) => r.id === id) : undefined;
}

/** stdout / stderr of a run, loaded once and then appended live */
export function useRunLines(id: string | null | undefined): RunLine[] {
  useSyncExternalStore(subscribe, () => version);
  useEffect(() => {
    if (!id) return;
    void fetch(`/api/runs/${id}`)
      .then((r) => (r.ok ? (r.json() as Promise<{ lines: RunLine[] }>) : null))
      .then((full) => {
        if (!full) return;
        const live = lines.get(id) ?? [];
        const merged = new Map<number, RunLine>();
        for (const l of [...full.lines, ...live]) merged.set(l.seq, l);
        lines.set(
          id,
          [...merged.values()].sort((a, b) => a.seq - b.seq),
        );
        emit();
      });
  }, [id]);
  return id ? (lines.get(id) ?? []) : [];
}

export async function startRun(input: { harness: HarnessId; args: string[]; label?: string; scenario?: string; mode?: GatewayMode }): Promise<RunSummary> {
  const res = await fetch('/api/runs', { method: 'POST', headers: { 'content-type': 'application/json', ...langHeader() }, body: JSON.stringify(input) });
  const body = (await res.json()) as RunSummary & { error?: string };
  if (!body.id) throw new Error(body.error ?? `HTTP ${res.status}`);
  lines.set(body.id, lines.get(body.id) ?? []);
  upsert({ ...body, lineCount: 0 });
  return body;
}

export async function stopRun(id: string) {
  await fetch(`/api/runs/${id}`, { method: 'DELETE' });
}

/** parse the JSONL a harness printed (claude stream-json / codex exec --json / pi --mode json) */
export function jsonEvents(list: RunLine[]): Array<{ line: RunLine; event: Record<string, unknown> }> {
  const out: Array<{ line: RunLine; event: Record<string, unknown> }> = [];
  for (const line of list) {
    if (line.stream !== 'stdout' || !line.text.startsWith('{')) continue;
    try {
      out.push({ line, event: JSON.parse(line.text) as Record<string, unknown> });
    } catch {
      // not JSON
    }
  }
  return out;
}
