// Runs: the UI asks for "claude -p … / codex exec … / pi …" with exact arguments; the runner in the harness
// container starts the process, and its stdout / stderr stream back here and on to the UI. Tool executions
// the harness reports on stdout become notes in the trace, between the LLM requests they belong to.
import { randomUUID } from 'node:crypto';
import { config, PATHS } from './config.ts';
import { setRunOptions, type Mode } from './gateway.ts';
import { traceLabel } from './i18n.ts';
import { addEntry, broadcast } from './trace.ts';

export type Harness = 'claude' | 'codex' | 'pi';
export const LANE: Record<Harness, string> = { claude: 'claude-code', codex: 'codex', pi: 'pi' };

export type RunLine = { seq: number; ts: number; stream: 'stdout' | 'stderr'; text: string };
export type RunRecord = {
  id: string;
  harness: Harness;
  args: string[];
  label: string;
  scenario?: string;
  mode?: Mode;
  startedAt: number;
  status: 'running' | 'exited' | 'failed';
  exit?: { code: number | null; signal: string | null };
  error?: string;
  runnerId?: string;
  lines: RunLine[];
};

const MAX_RUNS = 40;
const MAX_LINES = 3000;
const runs = new Map<string, RunRecord>();

export type RunSummary = Omit<RunRecord, 'lines'> & { lineCount: number };
const summary = ({ lines, ...r }: RunRecord): RunSummary => ({ ...r, lineCount: lines.length });

export function listRuns(): RunSummary[] {
  return [...runs.values()].map(summary).sort((a, b) => b.startedAt - a.startedAt);
}

export function getRun(id: string): RunRecord | undefined {
  return runs.get(id);
}

type Json = Record<string, unknown>;
const brief = (v: unknown, n = 60) => {
  const s = typeof v === 'string' ? v : JSON.stringify(v ?? '');
  return s.length > n ? s.slice(0, n) + '…' : s;
};
const firstText = (content: unknown): string => {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((b) => (b && typeof b === 'object' && 'text' in b ? String(b.text) : '')).join(' ');
  return '';
};

/** Turn one stdout line into a trace note when it reports a tool execution */
function noteFor(run: RunRecord, toolUses: Map<string, { name: string; input: unknown }>, text: string): void {
  if (!text.startsWith('{')) return;
  let ev: Json;
  try {
    ev = JSON.parse(text) as Json;
  } catch {
    return;
  }
  const lane = LANE[run.harness];
  const note = (ja: string, en: string, ok: boolean) =>
    addEntry({ runId: run.id, from: lane, to: 'tools', kind: 'note', ...traceLabel(`${ok ? '' : '✗ '}${ja}`, `${ok ? '' : '✗ '}${en}`), object: ev });

  if (run.harness === 'claude') {
    const message = ev.message as Json | undefined;
    const content = Array.isArray(message?.content) ? (message!.content as Json[]) : [];
    if (ev.type === 'assistant') for (const b of content) if (b.type === 'tool_use') toolUses.set(String(b.id), { name: String(b.name), input: b.input });
    if (ev.type === 'user') {
      for (const b of content) {
        if (b.type !== 'tool_result') continue;
        const use = toolUses.get(String(b.tool_use_id));
        const name = use?.name ?? 'tool';
        const result = brief(firstText(b.content).replace(/\s+/g, ' '), 70);
        const arg = brief(use?.input, 50);
        note(`${name} ${arg} → ${result}`, `${name} ${arg} → ${result}`, b.is_error !== true);
      }
    }
    return;
  }
  if (run.harness === 'codex') {
    if (ev.type !== 'item.completed') return;
    const item = ev.item as Json | undefined;
    if (!item) return;
    if (item.type === 'command_execution') {
      const out = brief(String(item.aggregated_output ?? '').replace(/\s+/g, ' '), 60);
      note(`exec ${brief(item.command, 50)} → exit ${String(item.exit_code)} ${out}`, `exec ${brief(item.command, 50)} → exit ${String(item.exit_code)} ${out}`, item.exit_code === 0);
    } else if (item.type === 'file_change') {
      const paths = Array.isArray(item.changes) ? (item.changes as Json[]).map((c) => `${String(c.kind)} ${String(c.path).replace(PATHS.workspace + '/', '')}`).join(', ') : '';
      note(`apply_patch ${paths} → ${String(item.status)}`, `apply_patch ${paths} → ${String(item.status)}`, item.status === 'completed');
    } else if (item.type === 'mcp_tool_call') {
      note(`MCP ${String(item.server)}.${String(item.tool)} → ${String(item.status)}`, `MCP ${String(item.server)}.${String(item.tool)} → ${String(item.status)}`, item.status === 'completed');
    }
    return;
  }
  // pi
  if (ev.type === 'tool_execution_start') toolUses.set(String(ev.toolCallId), { name: String(ev.toolName), input: ev.args });
  if (ev.type === 'tool_execution_end') {
    const use = toolUses.get(String(ev.toolCallId));
    const result = ev.result as Json | undefined;
    const out = brief(firstText(result?.content).replace(/\s+/g, ' '), 70);
    const arg = brief(use?.input, 50);
    note(`${String(ev.toolName)} ${arg} → ${out}`, `${String(ev.toolName)} ${arg} → ${out}`, ev.isError !== true);
  }
}

async function follow(run: RunRecord) {
  const toolUses = new Map<string, { name: string; input: unknown }>();
  const lane = LANE[run.harness];
  try {
    const res = await fetch(`${config.runnerUrl}/runs/${run.runnerId}/events`);
    if (!res.body) throw new Error('no event stream from the runner');
    const decoder = new TextDecoder();
    let buf = '';
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buf += decoder.decode(chunk, { stream: true });
      let i: number;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const frame = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const event = frame.match(/^event: (.+)$/m)?.[1];
        const data = frame.match(/^data: (.+)$/m)?.[1];
        if (!event || !data) continue;
        if (event === 'line') {
          const line = JSON.parse(data) as RunLine;
          run.lines.push(line);
          if (run.lines.length > MAX_LINES) run.lines.shift();
          broadcast('run-line', { runId: run.id, line });
          if (line.stream === 'stdout') noteFor(run, toolUses, line.text);
        } else if (event === 'exit') {
          run.exit = JSON.parse(data) as RunRecord['exit'];
          run.status = 'exited';
        }
      }
    }
  } catch (err) {
    run.status = 'failed';
    run.error = err instanceof Error ? err.message : String(err);
  }
  if (run.status === 'running') run.status = 'exited';
  const code = run.exit?.code;
  addEntry({
    runId: run.id,
    from: lane,
    to: 'you',
    kind: 'note',
    ...traceLabel(
      run.error ? `実行エラー: ${run.error}` : `終了 (exit ${code ?? run.exit?.signal ?? '?'})`,
      run.error ? `run failed: ${run.error}` : `exited (exit ${code ?? run.exit?.signal ?? '?'})`,
    ),
  });
  broadcast('run', summary(run));
}

export async function startRun(input: { harness: Harness; args: string[]; label?: string; scenario?: string; mode?: Mode; stdin?: string; keepStdinOpen?: boolean }): Promise<RunRecord> {
  if (!LANE[input.harness]) throw Object.assign(new Error(`unknown harness: ${String(input.harness)}`), { status: 400 });
  const args = (input.args ?? []).map(String);
  const run: RunRecord = {
    id: randomUUID(),
    harness: input.harness,
    args,
    label: input.label ?? `${input.harness} ${args.join(' ')}`,
    scenario: input.scenario,
    mode: input.mode,
    startedAt: Date.now(),
    status: 'running',
    lines: [],
  };
  runs.set(run.id, run);
  if (runs.size > MAX_RUNS) runs.delete(runs.keys().next().value!);
  setRunOptions(run.id, { mode: input.mode, scenario: input.scenario });
  const cmdline = [input.harness, ...args.map((a) => (/[\s"'$`\\]/.test(a) ? JSON.stringify(a) : a))].join(' ');
  addEntry({ runId: run.id, from: 'you', to: LANE[input.harness], kind: 'note', ...traceLabel(`起動: ${brief(cmdline, 120)}`, `start: ${brief(cmdline, 120)}`), object: { cmd: input.harness, args } });
  try {
    const res = await fetch(`${config.runnerUrl}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        cmd: input.harness,
        args,
        cwd: PATHS.workspace,
        stdin: input.stdin,
        keepStdinOpen: input.keepStdinOpen,
        env: { PLAYGROUND_RUN_ID: run.id, ANTHROPIC_CUSTOM_HEADERS: `x-playground-run: ${run.id}` },
      }),
    });
    const body = (await res.json()) as { id?: string; error?: string };
    if (!res.ok || !body.id) throw new Error(body.error ?? `runner: HTTP ${res.status}`);
    run.runnerId = body.id;
  } catch (err) {
    run.status = 'failed';
    run.error = err instanceof Error ? err.message : String(err);
    broadcast('run', summary(run));
    return run;
  }
  broadcast('run', summary(run));
  void follow(run);
  return run;
}

export async function stopRun(id: string) {
  const run = runs.get(id);
  if (!run?.runnerId) return false;
  await fetch(`${config.runnerUrl}/runs/${run.runnerId}`, { method: 'DELETE' });
  return true;
}

export async function writeStdin(id: string, text: string, end = false) {
  const run = runs.get(id);
  if (!run?.runnerId) return false;
  await fetch(`${config.runnerUrl}/runs/${run.runnerId}/stdin`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, end }) });
  return true;
}

/** Thin pass-through to the runner's file / exec / reset / sessions API */
export async function runnerApi(method: string, path: string, body?: unknown): Promise<{ status: number; json: unknown }> {
  const res = await fetch(`${config.runnerUrl}${path}`, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: unknown = text;
  try {
    json = JSON.parse(text);
  } catch {
    /* plain text */
  }
  return { status: res.status, json };
}
