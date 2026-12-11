import { useEffect, useState, type ReactNode } from 'react';
import { JsonView } from '../components/JsonView';
import { LlmRequestView, LlmResponseView } from '../components/LlmView';
import { ResultSummary } from '../components/ResultSummary';
import { SequenceDiagram } from '../components/SequenceDiagram';
import { Badge, Button, Callout, Expectation, Field, inputBase, inputClass, More, Page, PresetPicker, Related, Step } from '../components/ui';
import { MODE_INFO, useGateway } from '../lib/gateway';
import { t, tr, type Text } from '../lib/i18n';
import { Link } from '../lib/router';
import { llmCalls, useRunTrace, type GatewayMode, type TraceEntry } from '../lib/trace';
import { exec } from '../lib/workspace';

// ── the source viewer

type Source = { source: string; tools: string[]; defaultSystem: string };

const ALL_TOOLS = ['read_file', 'run_command', 'edit_file', 'write_file'];

/** the section comments in server/mini.ts, found by text so the viewer survives edits to the file */
const SECTIONS: Array<{ marker: string; title: Text; hint: Text }> = [
  {
    marker: '── 1.',
    title: { ja: '1. ツール', en: '1. The tools' },
    hint: { ja: 'モデルに見せる定義と、実際に動かす関数', en: 'what the model is shown, and the functions we actually run' },
  },
  {
    marker: '── 2.',
    title: { ja: '2. ループ', en: '2. The loop' },
    hint: { ja: 'ハーネスの本体。送る → ツールを実行する → 結果を足す → また送る', en: 'the harness itself: send → run tools → append results → send again' },
  },
  {
    marker: '── 3.',
    title: { ja: '3. UI 用の配線', en: '3. Plumbing' },
    hint: { ja: 'このプレイグラウンドの API。ハーネスの一部ではない', en: 'the playground’s API, not part of the harness' },
  },
];

/** short notes next to the key lines, located by searching the source text */
const NOTES: Array<{ find: string; note: Text }> = [
  {
    find: 'const TOOLS',
    note: {
      ja: 'ツール = 名前・説明・JSON スキーマ (モデルに送る) + run 関数 (こちらで動かす)。モデルはツールを実行できず、「これを呼んで」と頼むだけ',
      en: 'A tool = name, description and JSON schema (sent to the model) + a run function (run by us). The model cannot run anything; it can only ask',
    },
  },
  {
    find: '.slice(0, 20000)',
    note: {
      ja: '長い出力は先頭 20,000 文字で切るだけ。本物のハーネスはもっと工夫している (/tools)',
      en: 'Long output is simply cut after 20,000 characters. The real harnesses are smarter about it (/tools)',
    },
  },
  {
    find: '// 2a.',
    note: {
      ja: '1 回のリクエスト = それまでの会話の全部 + ツールの定義。モデルは前回のことを覚えていないので、毎回すべて送り直す',
      en: 'One request = the whole conversation so far + the tool definitions. The model remembers nothing, so everything is sent again every time',
    },
  },
  {
    find: 'if (!res.ok)',
    note: {
      ja: 'API エラーならその場で止まる。本物のハーネスは待ってから再試行する (/errors)',
      en: 'An API error stops the run at once. The real harnesses wait and retry (/errors)',
    },
  },
  {
    find: '// 2b.',
    note: {
      ja: 'ツール呼び出しがなければ終わり。返ってきたテキストがそのまま答えになる (本当に直したかは確かめない)',
      en: 'No tool call → done; the text that came back is the answer (nobody checks whether it is true)',
    },
  },
  {
    find: 'unknown tool',
    note: {
      ja: '宣言していないツール名は落とさずにエラーにする',
      en: 'A tool name that was never declared becomes an error, not a crash',
    },
  },
  {
    find: 'catch (err)',
    note: {
      ja: 'ツールの失敗はすべて is_error 付きの tool_result になる。どうするか決めるのはモデル',
      en: 'Every tool failure becomes a tool_result with is_error; the model decides what to do next',
    },
  },
  {
    find: "messages.push({ role: 'user', content: results })",
    note: {
      ja: '全部の結果を 1 つの user メッセージにまとめて会話に足し、次の周へ',
      en: 'All results go into one user message appended to the conversation; then the next turn',
    },
  },
  {
    find: 'stopped after',
    note: {
      ja: '周回数の上限。これがないと、ツールを呼び続けるモデルは永遠に (課金されながら) 回り続ける',
      en: 'The turn limit. Without it, a model that keeps calling tools would loop forever (and keep costing money)',
    },
  },
];

function SourceView({ source }: { source: string }) {
  const [showPlumbing, setShowPlumbing] = useState(false);
  const lines = source.replace(/\n$/, '').split('\n');
  const starts = SECTIONS.map((s) => lines.findIndex((l) => l.includes(s.marker)));
  const found = starts.every((s, i) => s >= 0 && (i === 0 || s > starts[i - 1]));
  const blocks: Array<{ from: number; to: number; section?: number }> = found
    ? [{ from: 0, to: starts[0] }, ...starts.map((s, i) => ({ from: s, to: i + 1 < starts.length ? starts[i + 1] : lines.length, section: i }))]
    : [{ from: 0, to: lines.length }];
  const noteAt = new Map<number, Text>();
  for (const n of NOTES) {
    const i = lines.findIndex((l) => l.includes(n.find));
    if (i >= 0 && !noteAt.has(i)) noteAt.set(i, n.note);
  }

  const renderLines = (from: number, to: number) =>
    lines.slice(from, to).map((line, k) => {
      const i = from + k;
      const note = noteAt.get(i);
      return (
        <div key={i}>
          <div className={`flex ${note ? 'bg-slate-800' : ''}`}>
            <span className="w-10 shrink-0 pr-3 text-right text-slate-500 select-none">{i + 1}</span>
            <code className="min-w-0 flex-1 break-words whitespace-pre-wrap text-slate-100">{line || ' '}</code>
          </div>
          {note && (
            <div className="my-1 ml-10 mr-2 rounded border-l-2 border-amber-400 bg-amber-50 px-2 py-1 font-sans text-xs leading-relaxed text-slate-800">← {tr(note)}</div>
          )}
        </div>
      );
    });

  return (
    <div className="overflow-hidden rounded-md border border-slate-300 bg-slate-950 py-1 font-mono text-[12px] leading-relaxed">
      {blocks.map((b, bi) => {
        const sec = b.section !== undefined ? SECTIONS[b.section] : undefined;
        const folded = b.section === 2 && !showPlumbing;
        return (
          <div key={bi} className={bi > 0 ? 'mt-2 border-t border-slate-700' : ''}>
            {sec && (
              <div className="flex flex-wrap items-baseline gap-2 bg-indigo-950 px-3 py-1.5 font-sans">
                <span className="text-xs font-semibold text-indigo-100">{tr(sec.title)}</span>
                <span className="text-[11px] text-indigo-300">{tr(sec.hint)}</span>
                {b.section === 2 && (
                  <button type="button" className="ml-auto text-[11px] text-indigo-200 hover:text-white" onClick={() => setShowPlumbing(!showPlumbing)}>
                    {showPlumbing ? t('たたむ', 'Hide') : t(`表示する (${b.to - b.from} 行)`, `Show (${b.to - b.from} lines)`)}
                  </button>
                )}
              </div>
            )}
            {!folded && <div className={sec ? 'pt-1' : 'opacity-70'}>{renderLines(b.from, b.to)}</div>}
          </div>
        );
      })}
    </div>
  );
}

// ── running it

type MiniStatus = { status: 'running' | 'done'; answer?: string; messages: unknown[]; options: Record<string, unknown> };

type PresetId = 'fix' | 'noedit' | 'turns2' | 'badtool' | 'manual';

type Form = { tools: string[]; maxTurns: number; scenario: string; mode: GatewayMode };

const PRESETS: Array<{ id: PresetId; ok: boolean; title: Text; expect: Text; form: Form }> = [
  {
    id: 'fix',
    ok: true,
    title: { ja: 'fix-test・全ツール', en: 'fix-test, all tools' },
    expect: {
      ja: 'LLM へのリクエストは 5 回。ツールは 4 回実行される。最後の npm test は成功する',
      en: 'Five LLM requests. Four tool executions. The last npm test passes',
    },
    form: { tools: ALL_TOOLS, maxTurns: 8, scenario: 'fix-test', mode: 'script' },
  },
  {
    id: 'manual',
    ok: true,
    title: { ja: '自分で答える (手動)', en: 'Answer it yourself (manual)' },
    expect: {
      ja: 'リクエストはあなたが答えるまで待つ。画面下に応答パネルが出る。ツールを呼ぶ答えを返すとループが続き、テキストだけ返すと終わる',
      en: 'Each request waits for your answer. An answer panel appears at the bottom of the screen. Answer with a tool call and the loop goes on; answer with text only and it ends',
    },
    form: { tools: ALL_TOOLS, maxTurns: 8, scenario: 'fix-test', mode: 'manual' },
  },
  {
    id: 'noedit',
    ok: false,
    title: { ja: 'edit_file を外す', en: 'Without edit_file' },
    expect: {
      ja: '3 回目のリクエストには edit_file の定義がないので、台本は編集の代わりにテキストで答える。ツール呼び出しがないのでループはそこで終わる。テストは落ちたまま',
      en: 'The third request does not declare edit_file, so the script answers with text instead of the edit. With no tool call the loop ends there. The test still fails',
    },
    form: { tools: ['read_file', 'run_command', 'write_file'], maxTurns: 8, scenario: 'fix-test', mode: 'script' },
  },
  {
    id: 'turns2',
    ok: false,
    title: { ja: '上限 2 周', en: 'Max turns 2' },
    expect: {
      ja: '2 回のリクエストと 2 回のツール実行のあと、答えは "stopped after 2 turns" になる。ファイルは直らない',
      en: 'After two requests and two tool executions the answer is "stopped after 2 turns". The file is not fixed',
    },
    form: { tools: ALL_TOOLS, maxTurns: 2, scenario: 'fix-test', mode: 'script' },
  },
  {
    id: 'badtool',
    ok: false,
    title: { ja: 'bad-tool', en: 'bad-tool' },
    expect: {
      ja: '1 回目の答えは存在しないツール no_such_tool を呼び、"Error: unknown tool: no_such_tool" が is_error の tool_result で返る。2 回目は read_file を path なしで呼ぶ。3 回目のテキストで終わる',
      en: 'The first answer calls no_such_tool, which does not exist; "Error: unknown tool: no_such_tool" comes back as an is_error tool_result. The second calls read_file without path. The third, text, ends the loop',
    },
    form: { tools: ALL_TOOLS, maxTurns: 8, scenario: 'bad-tool', mode: 'script' },
  },
];

const sameForm = (a: Form, b: Form) =>
  a.maxTurns === b.maxTurns && a.scenario === b.scenario && a.mode === b.mode && a.tools.length === b.tools.length && a.tools.every((x) => b.tools.includes(x));

type ToolNote = { input: Record<string, unknown>; content: string; isError: boolean };

function MiniResult({ preset, mini, entries, calls }: { preset: PresetId | null; mini: MiniStatus; entries: TraceEntry[]; calls: TraceEntry[] }) {
  if (mini.status !== 'done') return null;
  const notes = entries.filter((e) => e.kind === 'note' && e.from === 'mini' && e.to === 'tools' && e.object).map((e) => ({ e, o: e.object as ToolNote }));
  const errors = notes.filter((n) => n.o.isError);
  const tests = notes.filter((n) => String(n.o.input?.command ?? '').includes('npm test'));
  const lastTest = tests[tests.length - 1];
  const passed = !!lastTest && lastTest.o.content.startsWith('exit code 0');
  const answer = mini.answer ?? '';
  const stopped = answer.startsWith('stopped');
  const counts = t(
    `リクエスト ${calls.length} 回、ツール実行 ${notes.length} 回 (エラー ${errors.length})、${lastTest ? (passed ? '最後の npm test は成功' : '最後の npm test は失敗') : 'npm test は未実行'}`,
    `${calls.length} request(s), ${notes.length} tool execution(s) (${errors.length} error(s)), ${lastTest ? (passed ? 'last npm test passed' : 'last npm test failed') : 'npm test never ran'}`,
  );
  if (preset === 'fix' || preset === 'manual') {
    return (
      <ResultSummary outcome={counts} ok={preset === 'fix' ? passed : !stopped} expectOk>
        {preset === 'fix'
          ? t(
              'リクエストの一覧で、会話の件数が 1 → 3 → 5 → 7 → 9 と 2 件ずつ (assistant のツール呼び出し + user の tool_result) 増えていくのを確かめてください。本物のハーネスと同じ形です。',
              'In the request list, check that the conversation grows 1 → 3 → 5 → 7 → 9, two items per turn (assistant tool call + user tool_result). The same shape as the real harnesses.',
            )
          : t(
              'ループを進めたのはあなたの答えです。ハーネスは返ってきたものにツール呼び出しがあるかどうかだけを見ています。',
              'Your answers drove the loop. The harness only looks at whether what came back contains a tool call.',
            )}
      </ResultSummary>
    );
  }
  if (preset === 'noedit') {
    return (
      <ResultSummary outcome={counts} ok={passed} expectOk={false}>
        {t(
          <>
            答え: <code>{answer}</code>。モデルが使えるのはリクエストで宣言されたツールだけです。台本は宣言のないツールを呼ばずにテキストで答え、テキストの答えはループの「終わり」の合図なので、ハーネスはそのまま終了しました。
          </>,
          <>
            Answer: <code>{answer}</code>. The model can only use the tools the request declares. The script answered with text rather than call an undeclared tool, and a text answer is the loop’s “done” signal, so the harness stopped right there.
          </>,
        )}
      </ResultSummary>
    );
  }
  if (preset === 'turns2') {
    return (
      <ResultSummary outcome={counts} ok={!stopped} expectOk={false}>
        {t(
          <>
            答え: <code>{answer}</code>。上限に達したのでモデルが途中でもループを打ち切りました。上限が低すぎると仕事が終わらず、高すぎると暴走したモデルにお金を払い続けます。
          </>,
          <>
            Answer: <code>{answer}</code>. The limit was reached, so the loop was cut off mid-task. Too low and the work never finishes; too high and you keep paying for a runaway model.
          </>,
        )}
      </ResultSummary>
    );
  }
  if (preset === 'badtool') {
    return (
      <ResultSummary outcome={counts} ok={errors.length === 0} expectOk={false}>
        <p>{t('モデルに返ったエラー (tool_result の中身そのまま):', 'Errors returned to the model (the tool_result content as sent):')}</p>
        <ul>
          {errors.map((n) => (
            <li key={n.e.id}>
              <code>{n.e.labelI18n ? tr(n.e.labelI18n) : n.e.label}</code> → <code>{n.o.content}</code>
            </li>
          ))}
        </ul>
        <p>
          {t(
            <>
              このハーネスは引数をスキーマで検査しません。<code>path</code> がないまま <code>read_file</code> の関数が呼ばれ、<code>path</code> は undefined のまま URL に入り、ランナーは「undefined」という名前のファイルを探して 404 を返します。その例外がそのまま is_error の結果になります (コードから読める動きです。上の実際の結果と比べてください)。本物のハーネスは実行の前に検査します: Claude Code は <code>InputValidationError: Read failed due to the following issues: …</code>、Codex は <code>failed to parse function arguments: missing field `cmd` …</code>、pi は <code>Validation failed for tool "read": …</code>。
            </>,
            <>
              This harness does not check arguments against the schema. The <code>read_file</code> function is called without <code>path</code>, the undefined value ends up in the URL, and the runner looks for a file literally named “undefined” and answers 404. That exception becomes the is_error result (this is what the code says; compare it with the live result above). The real harnesses validate before running: Claude Code returns <code>InputValidationError: Read failed due to the following issues: …</code>, Codex <code>failed to parse function arguments: missing field `cmd` …</code>, pi <code>Validation failed for tool "read": …</code>.
            </>,
          )}
        </p>
      </ResultSummary>
    );
  }
  return <div className="text-xs text-slate-600">{counts}</div>;
}

function CallList({ calls }: { calls: TraceEntry[] }) {
  const [open, setOpen] = useState<string | null>(null);
  if (!calls.length) return <div className="text-xs text-slate-500">{t('まだ LLM へのリクエストはありません', 'No LLM requests yet')}</div>;
  return (
    <div className="space-y-1">
      {calls.map((c, i) => (
        <div key={c.id} className="rounded border border-slate-200">
          <button type="button" className="flex w-full flex-wrap items-center gap-2 px-2 py-1.5 text-left text-xs hover:bg-slate-50" onClick={() => setOpen(open === c.id ? null : c.id)}>
            <span className="font-mono text-slate-400">#{i + 1}</span>
            <span className="font-medium text-slate-800">{c.labelI18n ? tr(c.labelI18n) : c.label}</span>
            {c.streaming && <Badge color="amber">{c.llm?.mode === 'manual' ? t('あなたの応答待ち', 'waiting for you') : t('待機中', 'waiting')}</Badge>}
            {c.error && <Badge color="red">{t('エラー', 'error')}</Badge>}
            <span className="ml-auto font-mono text-[11px] text-slate-500">{(c.request?.body?.length ?? 0).toLocaleString('en-US')} B</span>
          </button>
          {open === c.id && (
            <div className="space-y-3 border-t border-slate-100 p-2">
              <LlmRequestView
                entry={c}
                prev={calls
                  .slice(0, i)
                  .reverse()
                  .find((p) => p.llm?.conversation === c.llm?.conversation)}
              />
              <div>
                <div className="mb-1 text-xs font-semibold text-slate-600">{t('モデルの応答', 'The model’s answer')}</div>
                <LlmResponseView entry={c} />
              </div>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function MiniRunner({ src }: { src: Source | null }) {
  const gateway = useGateway();
  const [preset, setPreset] = useState<PresetId>('fix');
  const [prompt, setPrompt] = useState('Fix the failing test');
  const [system, setSystem] = useState<string | null>(null);
  const [form, setForm] = useState<Form>(PRESETS[0].form);
  const [runId, setRunId] = useState<string | null>(null);
  const [runPreset, setRunPreset] = useState<PresetId | null>(null);
  const [mini, setMini] = useState<MiniStatus | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<TraceEntry | null>(null);
  const entries = useRunTrace(runId);
  const calls = llmCalls(entries);
  const toolList = src?.tools ?? ALL_TOOLS;
  const systemText = system ?? src?.defaultSystem ?? '';
  const current = PRESETS.find((p) => p.id === preset) ?? PRESETS[0];
  const running = starting || mini?.status === 'running';

  useEffect(() => {
    if (!runId) return;
    let stop = false;
    let timer: number | undefined;
    const tick = async () => {
      try {
        const res = await fetch(`/api/mini/runs/${runId}`);
        if (res.ok) {
          const json = (await res.json()) as MiniStatus;
          if (stop) return;
          setMini(json);
          if (json.status === 'done') return;
        }
      } catch {
        // keep polling; the server may be restarting
      }
      if (!stop) timer = window.setTimeout(() => void tick(), 1000);
    };
    void tick();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [runId]);

  function choose(id: string) {
    const p = PRESETS.find((x) => x.id === id);
    if (!p) return;
    setPreset(p.id);
    setForm(p.form);
  }

  async function onRun() {
    setStarting(true);
    setError(null);
    setSelected(null);
    setMini(null);
    try {
      await exec('git checkout -q . && git clean -fdq');
      const res = await fetch('/api/mini/runs', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt, system: systemText || undefined, tools: form.tools, maxTurns: form.maxTurns, scenario: form.scenario, mode: form.mode }),
      });
      const json = (await res.json()) as { id?: string; error?: string };
      if (!res.ok || !json.id) throw new Error(json.error ?? `HTTP ${res.status}`);
      setRunPreset(sameForm(form, current.form) ? current.id : null);
      setRunId(json.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setStarting(false);
    }
  }

  return (
    <div className="space-y-3">
      <PresetPicker presets={PRESETS} value={preset} onChange={choose} />
      <Expectation ok={current.ok}>{tr(current.expect)}</Expectation>
      {!sameForm(form, current.form) && (
        <div className="text-[11px] text-amber-700">{t('フォームを変えたので、上の予想は当てはまらないかもしれません。', 'You changed the form, so the expectation above may not apply.')}</div>
      )}
      <Field label={t('プロンプト', 'Prompt')}>
        <input className={inputClass} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
      </Field>
      <Field
        label={t('システムプロンプト', 'System prompt')}
        hint={
          system !== null && (
            <button type="button" className="text-indigo-600 hover:text-indigo-800" onClick={() => setSystem(null)}>
              {t('既定に戻す', 'Back to the default')}
            </button>
          )
        }
      >
        <textarea className={inputClass} rows={3} value={systemText} onChange={(e) => setSystem(e.target.value)} />
      </Field>
      <div className="flex flex-wrap items-end gap-x-5 gap-y-3">
        <div className="text-xs">
          <span className="mb-1 block font-semibold text-slate-600">{t('宣言するツール', 'Declared tools')}</span>
          <div className="flex flex-wrap gap-3">
            {toolList.map((name) => (
              <label key={name} className="flex items-center gap-1 font-mono text-slate-700">
                <input
                  type="checkbox"
                  checked={form.tools.includes(name)}
                  onChange={(e) => setForm({ ...form, tools: e.target.checked ? [...form.tools, name] : form.tools.filter((x) => x !== name) })}
                />
                {name}
              </label>
            ))}
          </div>
        </div>
        <label className="text-xs">
          <span className="mb-1 block font-semibold text-slate-600">{t('最大周回数', 'Max turns')}</span>
          <input
            type="number"
            min={1}
            max={30}
            className={`${inputBase} w-20`}
            value={form.maxTurns}
            onChange={(e) => setForm({ ...form, maxTurns: Math.max(1, Math.min(30, Number(e.target.value) || 1)) })}
          />
        </label>
      </div>
      <div className="flex flex-wrap gap-3">
        <label className="min-w-0 flex-1 text-xs">
          <span className="mb-1 block font-semibold text-slate-600">{t('台本のシナリオ', 'Scripted scenario')}</span>
          <select className={`${inputBase} w-full`} value={form.scenario} onChange={(e) => setForm({ ...form, scenario: e.target.value })}>
            {gateway.scenarios.map((s) => (
              <option key={s.id} value={s.id}>
                {tr(s.title)}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs">
          <span className="mb-1 block font-semibold text-slate-600">{t('応答のしかた', 'Answered by')}</span>
          <select className={inputBase} value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value as GatewayMode })}>
            {(['script', 'manual', 'passthrough'] as GatewayMode[]).map((m) => (
              <option key={m} value={m}>
                {tr(MODE_INFO[m].label)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="-mt-1 text-[11px] text-slate-500">{tr(MODE_INFO[form.mode].hint)}</div>
      {form.mode === 'passthrough' && !gateway.passthrough.anthropic && (
        <Callout kind="warn">
          {t(
            'Anthropic の API キーが .env にないため、ゲートウェイは 401 を返します。このハーネスは再試行しないので、その場で止まります。',
            'There is no Anthropic API key in .env, so the gateway answers 401. This harness does not retry, so it stops right there.',
          )}
        </Callout>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={() => void onRun()} disabled={running || !prompt.trim()}>
          {running ? t('実行中…', 'Running…') : t('実行', 'Run')} ▶
        </Button>
        <span className="text-[11px] text-slate-500">{t('実行の前にデモのリポジトリを元に戻します (git checkout . && git clean -fd)', 'Restores the demo repository first (git checkout . && git clean -fd)')}</span>
        {mini && (
          <span className="ml-auto flex items-center gap-2 text-xs">
            <Badge color={mini.status === 'running' ? 'amber' : 'green'}>{mini.status === 'running' ? t('実行中', 'running') : t('完了', 'done')}</Badge>
            <span className="text-slate-500">{t(`LLM リクエスト ${calls.length} 回`, `${calls.length} LLM request(s)`)}</span>
          </span>
        )}
      </div>
      {error && <Callout kind="danger">{error}</Callout>}
      {runId && (
        <div className="space-y-3">
          <SequenceDiagram entries={entries} selectedId={selected?.id} onSelect={setSelected} />
          {selected && selected.llm && (
            <div className="rounded-md border border-slate-200 bg-white p-2">
              <LlmRequestView
                entry={selected}
                prev={calls
                  .slice(
                    0,
                    calls.findIndex((c) => c.id === selected.id),
                  )
                  .reverse()
                  .find((p) => p.llm?.conversation === selected.llm?.conversation)}
              />
              <div className="mt-2">
                <LlmResponseView entry={selected} />
              </div>
            </div>
          )}
          {selected && !selected.llm && selected.object !== undefined && <JsonView value={selected.object} className="max-h-80 overflow-y-auto text-[11px]" />}
          <div>
            <div className="mb-1 text-xs font-semibold text-slate-600">{t('LLM へのリクエスト', 'LLM requests')}</div>
            <CallList calls={calls} />
          </div>
          {mini?.status === 'done' && (
            <div className="space-y-2 rounded-md border border-slate-200 bg-white p-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-semibold text-slate-600">{t('ハーネスの答え', 'The harness’s answer')}</span>
                <span className="text-slate-500">{t(`最終的な会話: ${mini.messages.length} 件`, `Final conversation: ${mini.messages.length} message(s)`)}</span>
              </div>
              <pre className="font-sans text-sm whitespace-pre-wrap text-slate-800">{mini.answer}</pre>
              <More summary={t('最終的な messages 配列 (次に送るはずだったもの)', 'The final messages array (what the next request would carry)')}>
                <JsonView value={mini.messages} className="max-h-96 overflow-y-auto text-[11px]" />
              </More>
            </div>
          )}
          {mini && <MiniResult preset={runPreset} mini={mini} entries={entries} calls={calls} />}
        </div>
      )}
    </div>
  );
}

// ── what the real harnesses add

const ADDS: Array<{ to: string; topic: Text; mini: Text; real: Text }> = [
  {
    to: '/permissions',
    topic: { ja: '権限の確認・サンドボックス', en: 'Permission checks, sandbox' },
    mini: { ja: 'モデルが頼んだものは何でも実行する', en: 'Runs whatever the model asks for' },
    real: {
      ja: 'Claude Code は権限モードで止める ("This command requires approval")。Codex は bubblewrap のサンドボックス。pi は確認なし',
      en: 'Claude Code stops calls by permission mode ("This command requires approval"). Codex runs commands in a bubblewrap sandbox. pi asks nothing',
    },
  },
  {
    to: '/errors',
    topic: { ja: '再試行', en: 'Retries' },
    mini: { ja: 'API エラーで即終了', en: 'Stops on the first API error' },
    real: {
      ja: '529 / 429 / 500 を待ってから再試行する。間隔と回数はハーネスごとに違う',
      en: 'Wait and retry on 529 / 429 / 500; delays and limits differ per harness',
    },
  },
  {
    to: '/wire',
    topic: { ja: 'ストリーミング', en: 'Streaming' },
    mini: { ja: 'stream なし。答え全体を 1 つの JSON で受け取る', en: 'No stream; gets the whole answer as one JSON' },
    real: { ja: '3 つともストリーミング (SSE) を頼み、答えを少しずつ受け取る', en: 'All three ask for a stream and receive the answer bit by bit over SSE' },
  },
  {
    to: '/context',
    topic: { ja: 'コンパクション', en: 'Compaction' },
    mini: { ja: '会話は増える一方', en: 'The conversation only grows' },
    real: {
      ja: 'コンテキストが埋まりそうになると要約を頼む別のリクエストを送り、会話を作り直す',
      en: 'When the context is nearly full, send a separate summary request and rebuild the conversation',
    },
  },
  {
    to: '/sessions',
    topic: { ja: 'セッション・再開', en: 'Sessions, resume' },
    mini: { ja: '会話はサーバーのメモリにあるだけ', en: 'The conversation lives only in server memory' },
    real: {
      ja: '会話を JSONL ファイルに書き、再開するときは読み戻して全部送り直す',
      en: 'Write the conversation to a JSONL file; resuming reads it back and sends it all again',
    },
  },
  {
    to: '/subagents',
    topic: { ja: 'サブエージェント', en: 'Sub-agents' },
    mini: { ja: 'なし', en: 'None' },
    real: {
      ja: 'Claude Code は Agent ツールで別の会話を並行して走らせる。Codex は multi_agent_v1。pi は拡張で',
      en: 'Claude Code runs a separate conversation in parallel through its Agent tool. Codex has multi_agent_v1. pi leaves it to extensions',
    },
  },
  {
    to: '/mcp',
    topic: { ja: 'MCP・遅延読み込みのツール', en: 'MCP, deferred tools' },
    mini: { ja: 'ツールはコードに固定の 4 つ', en: 'Four tools fixed in code' },
    real: { ja: '外部の MCP サーバーのツールを足す。3 つともスキーマは必要になるまで送らない', en: 'Add tools from external MCP servers; all three defer their schemas until needed' },
  },
  {
    to: '/instructions',
    topic: { ja: 'コンテキストファイル・スキル', en: 'Context files, skills' },
    mini: { ja: 'システムプロンプトは固定の 1 文', en: 'A fixed one-sentence system prompt' },
    real: { ja: 'CLAUDE.md / AGENTS.md やスキルの一覧をリクエストに差し込む', en: 'Inject CLAUDE.md / AGENTS.md and the list of skills into the request' },
  },
  {
    to: '/tools',
    topic: { ja: '長い出力の切り詰め', en: 'Truncating long output' },
    mini: { ja: '先頭 20,000 文字で切る (run_command のみ)', en: 'Cuts after 20,000 characters (run_command only)' },
    real: {
      ja: 'Claude Code はファイルに保存して先頭 2 KB を見せる。Codex は先頭と末尾。pi は末尾',
      en: 'Claude Code saves it to a file and shows the first 2 KB; Codex keeps head and tail; pi keeps the tail',
    },
  },
];

export function Mini() {
  const [src, setSrc] = useState<Source | null>(null);
  const [srcError, setSrcError] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/mini/source')
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        setSrc((await r.json()) as Source);
      })
      .catch((err: unknown) => setSrcError(err instanceof Error ? err.message : String(err)));
  }, []);

  let body: ReactNode = <div className="text-xs text-slate-500">…</div>;
  if (srcError) body = <Callout kind="danger">{srcError}</Callout>;
  else if (src) body = <SourceView source={src.source} />;

  return (
    <Page
      title={t('最小のハーネス', 'A minimal harness')}
      lead={t(
        'Claude Code・Codex・pi の中心にあるループを、100 行ほどの TypeScript で書いたものを読んで動かします。同じゲートウェイに同じ形のリクエストを送るので、本物との違い (権限・再試行・コンパクション…) がそのまま見えてきます。',
        'Read and run the loop at the heart of Claude Code, Codex and pi, written in about 100 lines of TypeScript. It sends the same kind of requests to the same gateway, so what the real harnesses add on top (permissions, retries, compaction…) stands out.',
      )}
    >
      <Step n={1} title={t('ソースを読む', 'Read the source')}>
        <p className="text-sm text-slate-600">
          {t(
            <>
              プレイグラウンドのサーバーにある <code>server/mini.ts</code> そのものです。ハーネスに当たるのは「1. ツール」と「2. ループ」だけで、残りは UI から動かすための配線です。黄色の注釈が要所です。
            </>,
            <>
              This is <code>server/mini.ts</code> exactly as the playground server runs it. Only “1. The tools” and “2. The loop” are the harness; the rest is wiring for the UI. The yellow notes mark the key lines.
            </>,
          )}
        </p>
        {body}
      </Step>

      <Step n={2} title={t('動かして、壊す', 'Run it, then break it')}>
        <p className="text-sm text-slate-600">
          {t(
            <>
              ツールはハーネスのコンテナの中で実行され、LLM 役はゲートウェイの台本です。台本は手順を自作ハーネスのツール名 (<code>read_file</code>・<code>run_command</code>・<code>edit_file</code>) に合わせて答えます。
            </>,
            <>
              The tools run inside the harness container, and the LLM is played by the gateway’s script, which maps each step to this harness’s tool names (<code>read_file</code>, <code>run_command</code>, <code>edit_file</code>).
            </>,
          )}
        </p>
        <MiniRunner src={src} />
        <Callout kind="info" title={t('ストリーミングしない', 'No streaming')}>
          {t(
            <>
              このハーネスのリクエストには <code>stream</code> がないので、ゲートウェイは答え全体を 1 つの JSON で返します。応答の表示に SSE のイベント一覧が出ないのはそのためです。本物の 3 つはストリーミングで受け取ります (<Link to="/wire" className="text-indigo-700 hover:underline">/wire</Link>)。
            </>,
            <>
              This harness’s requests have no <code>stream</code> field, so the gateway answers with the whole message as one JSON body; that is why the answer view shows no SSE event list. The three real harnesses stream (<Link to="/wire" className="text-indigo-700 hover:underline">/wire</Link>).
            </>,
          )}
        </Callout>
      </Step>

      <Step n={3} title={t('本物のハーネスが上に足しているもの', 'What the real harnesses add on top')}>
        <p className="text-sm text-slate-600">
          {t(
            'ループの形は同じです。違いはその周りにあります。どれも本番でこのループを安全に・長く・安く回すための仕組みです。',
            'The loop has the same shape; the difference is everything around it. Each piece exists to run this loop safely, for longer, and for less money in production.',
          )}
        </p>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-left text-slate-500">
                <th className="py-1 pr-3 font-semibold">{t('仕組み', 'Feature')}</th>
                <th className="py-1 pr-3 font-semibold">{t('このハーネス', 'This harness')}</th>
                <th className="py-1 pr-3 font-semibold">{t('本物のハーネス', 'The real harnesses')}</th>
                <th className="py-1 font-semibold">{t('ページ', 'Page')}</th>
              </tr>
            </thead>
            <tbody>
              {ADDS.map((a) => (
                <tr key={a.to} className="border-b border-slate-100 align-top">
                  <td className="py-1.5 pr-3 font-medium text-slate-800">{tr(a.topic)}</td>
                  <td className="py-1.5 pr-3 text-slate-600">{tr(a.mini)}</td>
                  <td className="py-1.5 pr-3 text-slate-700">{tr(a.real)}</td>
                  <td className="py-1.5 whitespace-nowrap">
                    <Link to={a.to} className="font-mono text-indigo-700 hover:underline">
                      {a.to} →
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Step>

      <Related
        links={[
          { to: '/loop', label: t('ループを 1 周ずつ見る', 'The loop, turn by turn'), why: t('同じループを本物のハーネスで', 'the same loop in the real harnesses') },
          { to: '/you-are-the-model', label: t('あなたがモデル', 'You are the model'), why: t('台本の代わりに答える', 'answer instead of the script') },
          { to: '/inspect/requests', label: t('LLM リクエスト', 'LLM requests'), why: t('2 つのリクエストを比べる', 'compare two requests') },
        ]}
      />
    </Page>
  );
}
