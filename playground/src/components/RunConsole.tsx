import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { MODE_INFO, useGateway } from '../lib/gateway';
import { buildArgs, DEFAULT_OPTIONS, HARNESS_IDS, HARNESSES, parseShellLine, shellLine, type HarnessId, type RunOptions } from '../lib/harness';
import { t, tr } from '../lib/i18n';
import { startRun, stopRun, useRun, useRunLines, jsonEvents, type RunLine, type RunSummary } from '../lib/runs';
import { llmCalls, useRunTrace, type GatewayMode, type TraceEntry } from '../lib/trace';
import { exec, gitDiff } from '../lib/workspace';
import { JsonView } from './JsonView';
import { LlmRequestView, LlmResponseView } from './LlmView';
import { SequenceDiagram } from './SequenceDiagram';
import { Badge, Button, Callout, inputBase, inputClass } from './ui';

type Control = 'claudePermissions' | 'codexSandbox' | 'codexModel' | 'piWire' | 'piGuard' | 'mcp' | 'resume';

const CONTROL_HARNESS: Record<Control, HarnessId | 'all'> = {
  claudePermissions: 'claude',
  codexSandbox: 'codex',
  codexModel: 'codex',
  piWire: 'pi',
  piGuard: 'pi',
  mcp: 'all',
  resume: 'all',
};

export type RunContext = { harness: HarnessId; run: RunSummary | undefined; entries: TraceEntry[]; calls: TraceEntry[]; lines: RunLine[] };

export type RunConsoleProps = {
  /** which harness tabs to offer (default: all three) */
  harnesses?: HarnessId[];
  defaultHarness?: HarnessId;
  prompt?: string;
  scenario?: string;
  /** starting options per harness (merged over the defaults) */
  options?: Partial<Record<HarnessId, RunOptions>>;
  /** which option controls to show */
  controls?: Control[];
  /** answer this run's requests in this mode regardless of the gateway setting */
  mode?: GatewayMode;
  /** run `git checkout . && git clean -fd` in the demo repository before starting (default true) */
  cleanFirst?: boolean;
  /** extra preparation after the clean-up and before the start (write CLAUDE.md, a config file …) */
  prepare?: (harness: HarnessId) => Promise<void>;
  /** page-specific explanation of the result */
  children?: (ctx: RunContext) => ReactNode;
  /** called when the harness is switched */
  onHarness?: (h: HarnessId) => void;
};

function OptionControl({ control, harness, value, onChange }: { control: Control; harness: HarnessId; value: RunOptions; onChange: (v: RunOptions) => void }) {
  const owner = CONTROL_HARNESS[control];
  if (owner !== 'all' && owner !== harness) return null;
  if (control === 'mcp' && harness === 'pi') {
    return <span className="text-[11px] text-slate-500">{t('MCP: pi は ~/.pi/agent/mcp.json を読む (このページが作成)', 'MCP: pi reads ~/.pi/agent/mcp.json (written by this page)')}</span>;
  }
  const select = (label: ReactNode, key: keyof RunOptions, options: Array<{ v: string; label: string }>) => (
    <label className="flex items-center gap-1.5 text-xs">
      <span className="text-slate-600">{label}</span>
      <select className={inputBase} value={String(value[key] ?? '')} onChange={(e) => onChange({ ...value, [key]: e.target.value || undefined })}>
        {options.map((o) => (
          <option key={o.v} value={o.v}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
  const check = (label: ReactNode, key: keyof RunOptions) => (
    <label className="flex items-center gap-1.5 text-xs text-slate-700">
      <input type="checkbox" checked={!!value[key]} onChange={(e) => onChange({ ...value, [key]: e.target.checked })} />
      {label}
    </label>
  );
  switch (control) {
    case 'claudePermissions':
      return select(t('権限', 'Permissions'), 'claudePermissions', [
        { v: 'default', label: t('default (確認が必要なものは拒否)', 'default (denies what needs approval)') },
        { v: 'acceptEdits', label: t('acceptEdits + Bash(npm test) を許可', 'acceptEdits + allow Bash(npm test)') },
        { v: 'plan', label: 'plan' },
        { v: 'skip', label: '--dangerously-skip-permissions' },
      ]);
    case 'codexSandbox':
      return select(t('サンドボックス', 'Sandbox'), 'codexSandbox', [
        { v: 'read-only', label: 'read-only' },
        { v: 'workspace-write', label: 'workspace-write' },
        { v: 'danger-full-access', label: 'danger-full-access' },
      ]);
    case 'codexModel':
      return select(t('モデル', 'Model'), 'codexModel', [
        { v: '', label: t('gpt-5.5 (config.toml)', 'gpt-5.5 (config.toml)') },
        { v: 'gpt-6.2-sol', label: t('gpt-6.2-sol (Codex の既定)', 'gpt-6.2-sol (Codex default)') },
      ]);
    case 'piWire':
      return select(t('API (ワイヤ形式)', 'API (wire format)'), 'piWire', [
        { v: 'anthropic', label: 'anthropic-messages' },
        { v: 'responses', label: 'openai-responses' },
        { v: 'chat', label: 'openai-completions' },
      ]);
    case 'piGuard':
      return check(t('ガード拡張 (-e guard-extension.ts)', 'guard extension (-e guard-extension.ts)'), 'piGuard');
    case 'mcp':
      return check(t('weather MCP サーバーを付ける', 'attach the weather MCP server'), 'mcp');
    case 'resume':
      return check(t('直前のセッションを続ける', 'continue the last session'), 'resume');
  }
}

/** one line of a harness's JSON output, in a few words */
function eventSummary(harness: HarnessId, e: Record<string, unknown>): { type: string; text: string } {
  const s = (v: unknown, n = 90) => {
    const x = typeof v === 'string' ? v : JSON.stringify(v ?? '');
    return x.length > n ? x.slice(0, n) + '…' : x;
  };
  const type = String(e.type ?? '?') + (e.subtype ? `/${String(e.subtype)}` : '');
  if (harness === 'claude') {
    const msg = e.message as { content?: Array<Record<string, unknown>> } | undefined;
    const c = msg?.content ?? [];
    if (e.type === 'assistant') return { type, text: c.map((b) => (b.type === 'tool_use' ? `tool_use ${String(b.name)} ${s(b.input, 60)}` : b.type === 'text' ? `"${s(b.text)}"` : String(b.type))).join(' + ') };
    if (e.type === 'user') return { type, text: c.map((b) => (b.type === 'tool_result' ? `tool_result${b.is_error ? ' (error)' : ''}: ${s(typeof b.content === 'string' ? b.content : JSON.stringify(b.content))}` : String(b.type))).join(' + ') };
    if (e.type === 'result') return { type, text: `${s(e.result)} · num_turns ${String(e.num_turns)} · ${String(e.duration_ms)} ms` };
    if (e.subtype === 'init') return { type, text: `${(e.tools as unknown[] | undefined)?.length ?? 0} tools · model ${String(e.model)} · permissionMode ${String(e.permissionMode)}` };
    if (e.subtype === 'permission_denied') return { type, text: `${String(e.tool_name)}: ${s(e.message)}` };
    if (e.subtype === 'api_retry') return { type, text: `attempt ${String(e.attempt)}/${String(e.max_retries)} in ${String(e.retry_delay_ms)} ms (${String(e.error_status)} ${String(e.error)})` };
    return { type, text: s(e) };
  }
  if (harness === 'codex') {
    const item = e.item as Record<string, unknown> | undefined;
    if (item) return { type: `${type} ${String(item.type)}`, text: s(item.command ?? item.text ?? item.changes ?? item, 110) };
    if (e.type === 'turn.completed') return { type, text: `usage ${s(e.usage, 140)}` };
    if (e.type === 'error') return { type, text: s(e.message, 140) };
    return { type, text: s(e.thread_id ?? '') };
  }
  if (e.type === 'tool_execution_start') return { type, text: `${String(e.toolName)} ${s(e.args, 80)}` };
  if (e.type === 'tool_execution_end') return { type, text: `${String(e.toolName)}${e.isError ? ' (error)' : ''}` };
  if (e.type === 'message_start' || e.type === 'message_end') return { type, text: String((e.message as { role?: string } | undefined)?.role ?? '') };
  if (e.type === 'auto_retry_start' || e.type?.toString().startsWith('compaction')) return { type, text: s(e, 140) };
  return { type, text: '' };
}

function EventList({ harness, lines }: { harness: HarnessId; lines: RunLine[] }) {
  const [open, setOpen] = useState<number | null>(null);
  const [deltas, setDeltas] = useState(false);
  const events = jsonEvents(lines).filter(({ event }) => deltas || event.type !== 'message_update');
  const hidden = jsonEvents(lines).length - events.length;
  const t0 = lines[0]?.ts ?? 0;
  return (
    <div className="space-y-1">
      {hidden > 0 && (
        <label className="flex items-center gap-1.5 text-[11px] text-slate-500">
          <input type="checkbox" checked={deltas} onChange={(e) => setDeltas(e.target.checked)} />
          {t(`message_update (ストリーミングの差分) ${hidden} 行も表示`, `also show ${hidden} message_update rows (streaming deltas)`)}
        </label>
      )}
      <div className="max-h-[420px] overflow-y-auto rounded border border-slate-200">
        {events.length === 0 && <div className="p-2 text-xs text-slate-500">{t('(まだ JSON の出力はありません)', '(no JSON output yet)')}</div>}
        {events.map(({ line, event }) => {
          const sum = eventSummary(harness, event);
          return (
            <div key={line.seq} className="border-b border-slate-100 text-[11px]">
              <button type="button" className="flex w-full items-baseline gap-2 px-2 py-1 text-left hover:bg-slate-50" onClick={() => setOpen(open === line.seq ? null : line.seq)}>
                <span className="w-12 shrink-0 font-mono text-slate-400">+{((line.ts - t0) / 1000).toFixed(2)}s</span>
                <code className="shrink-0 font-mono font-semibold text-indigo-700">{sum.type}</code>
                <span className="min-w-0 truncate text-slate-600">{sum.text}</span>
              </button>
              {open === line.seq && <JsonView value={event} className="mx-2 mb-2 max-h-80 overflow-y-auto !p-2 text-[11px]" />}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function CallList({ calls }: { calls: TraceEntry[] }) {
  const [open, setOpen] = useState<string | null>(null);
  if (!calls.length) return <div className="text-xs text-slate-500">{t('まだ LLM へのリクエストはありません', 'No LLM requests yet')}</div>;
  return (
    <div className="space-y-1">
      {calls.map((c, i) => {
        const bytes = c.request?.body?.length ?? 0;
        return (
          <div key={c.id} className="rounded border border-slate-200">
            <button type="button" className="flex w-full flex-wrap items-center gap-2 px-2 py-1.5 text-left text-xs hover:bg-slate-50" onClick={() => setOpen(open === c.id ? null : c.id)}>
              <span className="font-mono text-slate-400">#{i + 1}</span>
              <span className="font-medium text-slate-800">{c.labelI18n ? tr(c.labelI18n) : c.label}</span>
              {c.streaming && <Badge color="amber">{c.llm?.mode === 'manual' ? t('あなたの応答待ち', 'waiting for you') : t('受信中', 'streaming')}</Badge>}
              {c.error && <Badge color="red">{t('エラー', 'error')}</Badge>}
              <span className="ml-auto font-mono text-[11px] text-slate-500">
                {bytes.toLocaleString('en-US')} B{c.llm?.usage ? ` · in ${c.llm.usage.input_tokens.toLocaleString('en-US')} / out ${c.llm.usage.output_tokens}` : ''}
              </span>
            </button>
            {open === c.id && (
              <div className="space-y-3 border-t border-slate-100 p-2">
                <LlmRequestView entry={c} prev={calls.slice(0, i).reverse().find((p) => p.llm?.conversation === c.llm?.conversation)} />
                <div>
                  <div className="mb-1 text-xs font-semibold text-slate-600">{t('モデルの応答', 'The model’s answer')}</div>
                  <LlmResponseView entry={c} />
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function DiffView({ refreshKey }: { refreshKey: string }) {
  const [diff, setDiff] = useState<{ status: string; diff: string } | null>(null);
  useEffect(() => {
    void gitDiff().then(setDiff, () => setDiff(null));
  }, [refreshKey]);
  if (!diff) return <div className="text-xs text-slate-500">…</div>;
  if (!diff.status) return <div className="text-xs text-slate-500">{t('変更なし (git status がきれい)', 'No changes (git status is clean)')}</div>;
  return (
    <div className="space-y-1">
      <pre className="font-mono text-[11px] text-slate-700">{diff.status}</pre>
      <pre className="max-h-80 overflow-auto rounded bg-slate-900 p-2 font-mono text-[11px] leading-relaxed">
        {diff.diff.split('\n').map((l, i) => (
          <div key={i} className={l.startsWith('+') && !l.startsWith('+++') ? 'text-emerald-300' : l.startsWith('-') && !l.startsWith('---') ? 'text-rose-300' : l.startsWith('@@') ? 'text-sky-300' : 'text-slate-300'}>
            {l || ' '}
          </div>
        ))}
      </pre>
    </div>
  );
}

type ResultTab = 'sequence' | 'calls' | 'events' | 'stderr' | 'diff';

/**
 * Start a harness in headless mode and watch what happens: the exact command line (editable), the
 * sequence diagram of the run, every LLM request with its answer, the harness's JSON events and stderr,
 * and the change in the demo repository.
 */
export function RunConsole(props: RunConsoleProps) {
  const harnesses = props.harnesses ?? HARNESS_IDS;
  const gateway = useGateway();
  const [harness, setHarness] = useState<HarnessId>(props.defaultHarness ?? harnesses[0]);
  const [prompt, setPrompt] = useState(props.prompt ?? 'Fix the failing test');
  const [scenario, setScenario] = useState(props.scenario ?? 'fix-test');
  const [mode, setMode] = useState<GatewayMode | ''>(props.mode ?? '');
  const [opts, setOpts] = useState<Record<HarnessId, RunOptions>>(() => ({
    claude: { ...DEFAULT_OPTIONS.claude, ...(props.options?.claude ?? {}) },
    codex: { ...DEFAULT_OPTIONS.codex, ...(props.options?.codex ?? {}) },
    pi: { ...DEFAULT_OPTIONS.pi, ...(props.options?.pi ?? {}) },
  }));
  const built = useMemo(() => shellLine(harness, buildArgs(harness, prompt, opts[harness])), [harness, prompt, opts]);
  const [edited, setEdited] = useState<string | null>(null);
  const [clean, setClean] = useState(props.cleanFirst ?? true);
  const [runId, setRunId] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<ResultTab>('sequence');
  const [selected, setSelected] = useState<TraceEntry | null>(null);
  const run = useRun(runId);
  const lines = useRunLines(runId);
  const entries = useRunTrace(runId);
  const calls = llmCalls(entries);
  const cmdline = edited ?? built;
  const controls = props.controls ?? ['claudePermissions', 'codexSandbox', 'piWire'];
  const running = run?.status === 'running' || starting;

  async function onRun() {
    setStarting(true);
    setError(null);
    setSelected(null);
    try {
      const argv = parseShellLine(cmdline);
      if (argv[0] !== harness) throw new Error(t(`コマンドは ${harness} で始めてください`, `The command must start with ${harness}`));
      if (clean) await exec('git checkout -q . && git clean -fdq');
      if (props.prepare) await props.prepare(harness);
      const r = await startRun({ harness, args: argv.slice(1), scenario, mode: mode || undefined, label: cmdline });
      setRunId(r.id);
      if (r.status === 'failed') setError(r.error ?? 'failed');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setStarting(false);
    }
  }

  const stderr = lines.filter((l) => l.stream === 'stderr');
  const scenarioInfo = gateway.scenarios.find((s) => s.id === scenario);
  const effectiveMode: GatewayMode = mode || gateway.mode;
  const tabs: Array<{ id: ResultTab; label: string }> = [
    { id: 'sequence', label: t('シーケンス図', 'Sequence') },
    { id: 'calls', label: t(`LLM リクエスト (${calls.length})`, `LLM requests (${calls.length})`) },
    { id: 'events', label: t(`ハーネスの出力 (${jsonEvents(lines).length})`, `Harness output (${jsonEvents(lines).length})`) },
    { id: 'stderr', label: `stderr (${stderr.length})` },
    { id: 'diff', label: t('リポジトリの変更', 'Repository changes') },
  ];

  return (
    <div className="space-y-3">
      {harnesses.length > 1 && (
        <div className="flex flex-wrap gap-1.5">
          {harnesses.map((h) => (
            <button
              key={h}
              type="button"
              onClick={() => {
                setHarness(h);
                setEdited(null);
                props.onHarness?.(h);
              }}
              className={`rounded-md border px-3 py-1.5 text-sm font-semibold ${harness === h ? HARNESSES[h].color + ' ring-2 ring-indigo-300' : 'border-slate-200 bg-white text-slate-500 hover:text-slate-800'}`}
            >
              {HARNESSES[h].name}
            </button>
          ))}
        </div>
      )}
      <label className="block text-xs">
        <span className="mb-0.5 block font-semibold text-slate-600">{t('プロンプト', 'Prompt')}</span>
        <input className={inputClass} value={prompt} onChange={(e) => (setPrompt(e.target.value), setEdited(null))} />
      </label>
      <div className="flex flex-wrap gap-3">
        <label className="min-w-0 flex-1 text-xs">
          <span className="mb-0.5 block font-semibold text-slate-600">{t('台本のシナリオ', 'Scripted scenario')}</span>
          <select className={`${inputBase} w-full`} value={scenario} onChange={(e) => setScenario(e.target.value)}>
            {gateway.scenarios.map((s) => (
              <option key={s.id} value={s.id}>
                {tr(s.title)}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs">
          <span className="mb-0.5 block font-semibold text-slate-600">{t('応答のしかた', 'Answered by')}</span>
          <select className={inputBase} value={mode} onChange={(e) => setMode(e.target.value as GatewayMode | '')}>
            <option value="">{t(`ゲートウェイの設定 (${tr(MODE_INFO[gateway.mode].label)})`, `gateway setting (${tr(MODE_INFO[gateway.mode].label)})`)}</option>
            {(['script', 'manual', 'passthrough'] as GatewayMode[]).map((m) => (
              <option key={m} value={m}>
                {tr(MODE_INFO[m].label)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {scenarioInfo && effectiveMode !== 'passthrough' && <div className="-mt-1 text-[11px] text-slate-500">{tr(scenarioInfo.description)}</div>}
      {effectiveMode === 'passthrough' && !(harness === 'codex' || (harness === 'pi' && opts.pi.piWire !== 'anthropic') ? gateway.passthrough.openai : gateway.passthrough.anthropic) && (
        <Callout kind="warn">
          {t(
            'この API の鍵が .env にないため、ゲートウェイは 401 を返します (ハーネスがそれをどう扱うかは見られます)。',
            'There is no key for this API in .env, so the gateway answers 401 (you still get to see how the harness handles it).',
          )}
        </Callout>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
        {controls.map((c) => (
          <OptionControl key={c} control={c} harness={harness} value={opts[harness]} onChange={(v) => (setOpts({ ...opts, [harness]: v }), setEdited(null))} />
        ))}
      </div>
      <div>
        <div className="mb-0.5 flex items-center gap-2 text-xs">
          <span className="font-semibold text-slate-600">{t('実行するコマンド (ハーネスのコンテナ内、編集できる)', 'Command to run (inside the harness container, editable)')}</span>
          {edited !== null && (
            <button type="button" className="text-indigo-600 hover:text-indigo-800" onClick={() => setEdited(null)}>
              {t('オプションから作り直す', 'Rebuild from the options')}
            </button>
          )}
        </div>
        <textarea className={`${inputClass} font-mono`} rows={Math.min(4, Math.ceil(cmdline.length / 110))} spellCheck={false} value={cmdline} onChange={(e) => setEdited(e.target.value)} />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={() => void onRun()} disabled={running}>
          {running ? t('実行中…', 'Running…') : t('実行', 'Run')} ▶
        </Button>
        {run?.status === 'running' && (
          <Button variant="danger" small onClick={() => void stopRun(run.id)}>
            {t('止める', 'Stop')} ■
          </Button>
        )}
        <label className="flex items-center gap-1.5 text-xs text-slate-600">
          <input type="checkbox" checked={clean} onChange={(e) => setClean(e.target.checked)} />
          {t('先にデモのリポジトリを元に戻す (git checkout . && git clean -fd)', 'Restore the demo repository first (git checkout . && git clean -fd)')}
        </label>
        {run && (
          <span className="ml-auto flex items-center gap-2 text-xs">
            {run.status === 'running' ? (
              <Badge color="amber">{t('実行中', 'running')}</Badge>
            ) : run.status === 'failed' ? (
              <Badge color="red">{run.error ?? 'failed'}</Badge>
            ) : (
              <Badge color={run.exit?.code === 0 ? 'green' : 'red'}>exit {run.exit?.code ?? run.exit?.signal}</Badge>
            )}
            <span className="text-slate-500">
              {t(`LLM リクエスト ${calls.length} 回`, `${calls.length} LLM request(s)`)} · {t(`ツール実行 ${entries.filter((e) => e.kind === 'note' && e.to === 'tools').length} 回`, `${entries.filter((e) => e.kind === 'note' && e.to === 'tools').length} tool execution(s)`)}
            </span>
          </span>
        )}
      </div>
      {error && <Callout kind="danger">{error}</Callout>}
      {runId && (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-1 border-b border-slate-200">
            {tabs.map((tb) => (
              <button
                key={tb.id}
                type="button"
                onClick={() => setTab(tb.id)}
                className={`-mb-px rounded-t border-x border-t px-2.5 py-1 text-xs ${tab === tb.id ? 'border-slate-200 bg-white font-semibold text-slate-900' : 'border-transparent text-slate-500 hover:text-slate-800'}`}
              >
                {tb.label}
              </button>
            ))}
          </div>
          {tab === 'sequence' && (
            <div className="space-y-2">
              <SequenceDiagram entries={entries} selectedId={selected?.id} onSelect={setSelected} />
              {selected && selected.llm && (
                <div className="rounded-md border border-slate-200 bg-white p-2">
                  <LlmRequestView entry={selected} prev={calls.slice(0, calls.findIndex((c) => c.id === selected.id)).reverse().find((p) => p.llm?.conversation === selected.llm?.conversation)} />
                  <div className="mt-2">
                    <LlmResponseView entry={selected} />
                  </div>
                </div>
              )}
              {selected && !selected.llm && selected.object !== undefined && <JsonView value={selected.object} className="max-h-80 overflow-y-auto text-[11px]" />}
            </div>
          )}
          {tab === 'calls' && <CallList calls={calls} />}
          {tab === 'events' && <EventList harness={run?.harness ?? harness} lines={lines} />}
          {tab === 'stderr' && (
            <pre className="max-h-80 overflow-auto rounded bg-slate-900 p-2 font-mono text-[11px] whitespace-pre-wrap text-slate-200">{stderr.map((l) => l.text).join('\n') || t('(なし)', '(none)')}</pre>
          )}
          {tab === 'diff' && <DiffView refreshKey={`${runId}-${run?.status}`} />}
          {props.children?.({ harness: run?.harness ?? harness, run, entries, calls, lines })}
        </div>
      )}
    </div>
  );
}
