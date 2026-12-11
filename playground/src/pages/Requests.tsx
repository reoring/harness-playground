import { useState } from 'react';
import { laneName, LlmRequestView, LlmResponseView, Size } from '../components/LlmView';
import { Badge, Button, Callout, inputBase, Page, Related, Section, StatusBadge } from '../components/ui';
import { t, tr, type Text } from '../lib/i18n';
import { normalizeEntry, systemParts, type NormRequest } from '../lib/llm';
import { Link } from '../lib/router';
import { clearTrace, entryLabel, llmCalls, useTrace, type LlmMeta, type TraceEntry } from '../lib/trace';

const LANE_FILTER = ['claude-code', 'codex', 'pi', 'mini', 'you'];

const CONVERSATIONS: Array<{ id: LlmMeta['conversation']; label: Text }> = [
  { id: 'main', label: { ja: 'メイン', en: 'main' } },
  { id: 'subagent', label: { ja: 'サブエージェント', en: 'sub-agent' } },
  { id: 'compaction', label: { ja: 'コンパクション', en: 'compaction' } },
  { id: 'side', label: { ja: '横の要求 (タイトル生成など)', en: 'side (e.g. title)' } },
  { id: 'manual-request', label: { ja: '手書きのリクエスト', en: 'hand-written' } },
];

const fmt = (n: number) => n.toLocaleString('en-US');

/** the previous request of the same run and conversation */
function prevOf(calls: TraceEntry[], e: TraceEntry): TraceEntry | undefined {
  const i = calls.findIndex((c) => c.id === e.id);
  return calls
    .slice(0, i)
    .reverse()
    .find((c) => c.runId === e.runId && c.llm?.conversation === e.llm?.conversation);
}

function runLabel(runId: string, first: TraceEntry, count: number): string {
  const who = laneName(first.from);
  const time = new Date(first.ts).toLocaleTimeString(t('ja-JP', 'en-US'));
  const id = runId.startsWith('interactive:') ? t('ターミナル', 'terminal') : runId.slice(0, 8);
  return `${who} · ${time} · ${id} (${count})`;
}

// ── compare two requests

type PartDiff = { kind: 'added' | 'removed' | 'changed'; where: string; a?: string; b?: string; at?: number };

function diffSystem(ra: NormRequest, rb: NormRequest): { same: number; diffs: PartDiff[] } {
  const pa = systemParts(ra);
  const pb = systemParts(rb);
  let same = 0;
  const diffs: PartDiff[] = [];
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const a = pa[i];
    const b = pb[i];
    if (a && b) {
      if (a.text === b.text) {
        same++;
        continue;
      }
      let at = 0;
      while (at < a.text.length && at < b.text.length && a.text[at] === b.text[at]) at++;
      diffs.push({ kind: 'changed', where: a.where === b.where ? a.where : `${a.where} → ${b.where}`, a: a.text, b: b.text, at });
    } else if (a) diffs.push({ kind: 'removed', where: a.where, a: a.text });
    else if (b) diffs.push({ kind: 'added', where: b.where, b: b.text });
  }
  return { same, diffs };
}

function Snippet({ text, at }: { text: string; at: number }) {
  const from = Math.max(0, at - 20);
  return (
    <code className="block font-mono text-[11px] break-all whitespace-pre-wrap text-slate-700">
      {from > 0 ? '…' : ''}
      {text.slice(from, at)}
      <mark className="bg-amber-200">{text.slice(at, at + 60) || ' '}</mark>
      {text.length > at + 60 ? '…' : ''}
    </code>
  );
}

function Compare({ a, b }: { a: TraceEntry; b: TraceEntry }) {
  const ra = normalizeEntry(a);
  const rb = normalizeEntry(b);
  if (!ra || !rb) return <div className="text-xs text-slate-500">{t('リクエストのボディを読めません', 'Cannot read the request body')}</div>;
  const sys = diffSystem(ra, rb);
  const namesA = ra.tools.map((x) => x.name);
  const namesB = rb.tools.map((x) => x.name);
  const toolsAdded = namesB.filter((n) => !namesA.includes(n));
  const toolsRemoved = namesA.filter((n) => !namesB.includes(n));
  const appended = rb.messages.length - ra.messages.length;
  const sameThread = a.runId === b.runId && a.llm?.conversation === b.llm?.conversation;

  const head = (e: TraceEntry, r: NormRequest, name: string) => (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <Badge color="indigo">{name}</Badge>
      <span className="font-medium text-slate-700">{laneName(e.from)}</span>
      <span className="text-slate-500">{entryLabel(e)}</span>
      <code className="font-mono text-[11px]">{r.model}</code>
      <Size chars={r.bytes} />
    </div>
  );

  return (
    <div className="space-y-3">
      <div className="space-y-1">
        {head(a, ra, 'A')}
        {head(b, rb, 'B')}
      </div>
      {!sameThread && (
        <Callout kind="warn">
          {t(
            'A と B は別の実行か別の会話です。比べることはできますが、「B は A の続き」とは読まないでください。',
            'A and B belong to different runs or conversations. You can still compare them, but B is not a continuation of A.',
          )}
        </Callout>
      )}
      {ra.wire !== rb.wire && (
        <Callout kind="info">{t('ワイヤー形式が違うので、位置ごとの比較はあまり意味を持ちません。', 'The wire formats differ, so the position-by-position comparison means little.')}</Callout>
      )}
      <table className="w-full text-xs">
        <tbody>
          <tr className="border-b border-slate-100 align-top">
            <td className="w-40 py-1.5 pr-3 font-semibold text-slate-600">{t('大きさ', 'Size')}</td>
            <td className="py-1.5 font-mono">
              {fmt(ra.bytes)} → {fmt(rb.bytes)} B ({rb.bytes > ra.bytes ? '+' : ''}{fmt(rb.bytes - ra.bytes)})
            </td>
          </tr>
          <tr className="border-b border-slate-100 align-top">
            <td className="py-1.5 pr-3 font-semibold text-slate-600">{t('モデル', 'Model')}</td>
            <td className="py-1.5">
              <code className="font-mono">{ra.model}</code>
              {ra.model !== rb.model ? (
                <>
                  {' → '}
                  <code className="font-mono font-semibold text-rose-700">{rb.model}</code>
                </>
              ) : (
                <span className="text-slate-500"> ({t('同じ', 'same')})</span>
              )}
            </td>
          </tr>
          <tr className="border-b border-slate-100 align-top">
            <td className="py-1.5 pr-3 font-semibold text-slate-600">{t('会話の項目', 'Conversation items')}</td>
            <td className="py-1.5">
              <span className="font-mono">
                {ra.messages.length} → {rb.messages.length} ({appended > 0 ? '+' : ''}{appended})
              </span>{' '}
              <span className="text-slate-600">
                {appended > 0
                  ? t(`B は A の後ろに ${appended} 件足して送っている`, `B carries ${appended} more item(s) than A`)
                  : appended < 0
                    ? t('B の方が少ない: 会話が作り直された (コンパクションなど)', 'B has fewer: the conversation was rebuilt (compaction, for example)')
                    : t('同じ数', 'same count')}
              </span>
            </td>
          </tr>
          <tr className="border-b border-slate-100 align-top">
            <td className="py-1.5 pr-3 font-semibold text-slate-600">{t('ツール', 'Tools')}</td>
            <td className="space-y-1 py-1.5">
              <div className="font-mono">
                {ra.tools.length} → {rb.tools.length}
              </div>
              {toolsAdded.length > 0 && (
                <div className="flex flex-wrap items-center gap-1">
                  <span className="text-emerald-700">{t('追加', 'added')}:</span>
                  {toolsAdded.map((n) => (
                    <Badge key={n} color="green">
                      {n}
                    </Badge>
                  ))}
                </div>
              )}
              {toolsRemoved.length > 0 && (
                <div className="flex flex-wrap items-center gap-1">
                  <span className="text-rose-700">{t('削除', 'removed')}:</span>
                  {toolsRemoved.map((n) => (
                    <Badge key={n} color="red">
                      {n}
                    </Badge>
                  ))}
                </div>
              )}
              {!toolsAdded.length && !toolsRemoved.length && <div className="text-slate-500">{t('同じ名前の組', 'same set of names')}</div>}
            </td>
          </tr>
          <tr className="align-top">
            <td className="py-1.5 pr-3 font-semibold text-slate-600">{t('システムプロンプト', 'System prompt')}</td>
            <td className="space-y-2 py-1.5">
              <div className="text-slate-600">
                {t(`位置ごとに比べて、同じもの ${sys.same} 個、違うもの ${sys.diffs.length} 個`, `Compared by position: ${sys.same} unchanged, ${sys.diffs.length} different`)}
              </div>
              {sys.diffs.map((d, i) => (
                <div key={i} className="space-y-1 rounded border border-slate-200 p-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge color={d.kind === 'added' ? 'green' : d.kind === 'removed' ? 'red' : 'amber'}>
                      {d.kind === 'added' ? t('追加', 'added') : d.kind === 'removed' ? t('削除', 'removed') : t('変更', 'changed')}
                    </Badge>
                    <code className="font-mono text-[11px]">{d.where}</code>
                    {d.a !== undefined && <Size chars={d.a.length} />}
                    {d.a !== undefined && d.b !== undefined && <span className="text-slate-400">→</span>}
                    {d.b !== undefined && <Size chars={d.b.length} />}
                  </div>
                  {d.kind === 'changed' && d.at !== undefined && d.a !== undefined && d.b !== undefined && (
                    <div className="space-y-0.5">
                      <div className="text-[11px] text-slate-500">{t(`${fmt(d.at)} 文字目から違う`, `Differs from character ${fmt(d.at)}`)}</div>
                      <div className="flex gap-1">
                        <span className="text-[11px] font-semibold text-slate-500">A</span>
                        <Snippet text={d.a} at={d.at} />
                      </div>
                      <div className="flex gap-1">
                        <span className="text-[11px] font-semibold text-slate-500">B</span>
                        <Snippet text={d.b} at={d.at} />
                      </div>
                    </div>
                  )}
                  {d.kind !== 'changed' && <Snippet text={(d.a ?? d.b ?? '').slice(0, 200)} at={0} />}
                </div>
              ))}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

export function Requests() {
  const all = useTrace();
  const calls = llmCalls(all);
  const [lane, setLane] = useState('');
  const [run, setRun] = useState('');
  const [conv, setConv] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>([]);

  const runs = new Map<string, { first: TraceEntry; count: number }>();
  for (const c of calls) {
    if (!c.runId || (lane && c.from !== lane)) continue;
    const r = runs.get(c.runId);
    if (r) r.count++;
    else runs.set(c.runId, { first: c, count: 1 });
  }
  const runOptions = [...runs.entries()].sort((x, y) => y[1].first.ts - x[1].first.ts);
  const rows = calls.filter((c) => (!lane || c.from === lane) && (!run || c.runId === run) && (!conv || c.llm?.conversation === conv)).reverse();
  const selected = selectedId ? calls.find((c) => c.id === selectedId) : undefined;
  const pair = picked
    .map((id) => calls.find((c) => c.id === id))
    .filter((c): c is TraceEntry => !!c)
    .sort((x, y) => x.ts - y.ts);

  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id].slice(-2)));

  return (
    <Page
      title={t('LLM リクエスト', 'LLM requests')}
      lead={t(
        'ハーネスがゲートウェイに送ったリクエストを、すべて新しい順に並べます。1 つを選ぶと中身 (会話・システムプロンプト・ツール・ヘッダー) と応答が、2 つを選ぶと何が増えて何が変わったかが見えます。',
        'Every request the harnesses sent to the gateway, newest first. Select one to read it (conversation, system prompt, tools, headers) with its answer; tick two to see what was added and what changed between them.',
      )}
    >
      {calls.length === 0 ? (
        <Callout kind="info" title={t('まだリクエストはありません', 'No requests yet')}>
          {t(
            <>
              <Link to="/loop" className="text-indigo-700 hover:underline">
                ループを 1 周ずつ見る
              </Link>{' '}
              でハーネスを実行するか、自分のターミナルで <code>docker compose exec harness claude</code> を使うと、ここに並びます。
            </>,
            <>
              Run a harness on{' '}
              <Link to="/loop" className="text-indigo-700 hover:underline">
                The loop, turn by turn
              </Link>{' '}
              or use <code>docker compose exec harness claude</code> in your own terminal, and the requests show up here.
            </>,
          )}
        </Callout>
      ) : (
        <>
          <Section
            title={t(`リクエスト (${rows.length} / ${calls.length})`, `Requests (${rows.length} of ${calls.length})`)}
            aside={
              <Button
                variant="danger"
                small
                onClick={() => {
                  void clearTrace();
                  setSelectedId(null);
                  setPicked([]);
                  setRun('');
                }}
              >
                {t('トレースを消す', 'Clear trace')}
              </Button>
            }
          >
            <div className="flex flex-wrap gap-3">
              <label className="text-xs">
                <span className="mb-0.5 block font-semibold text-slate-600">{t('ハーネス', 'Harness')}</span>
                <select
                  className={inputBase}
                  value={lane}
                  onChange={(e) => {
                    setLane(e.target.value);
                    setRun('');
                  }}
                >
                  <option value="">{t('すべて', 'all')}</option>
                  {LANE_FILTER.map((l) => (
                    <option key={l} value={l}>
                      {laneName(l)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="min-w-0 flex-1 text-xs">
                <span className="mb-0.5 block font-semibold text-slate-600">{t('実行', 'Run')}</span>
                <select className={`${inputBase} w-full`} value={run} onChange={(e) => setRun(e.target.value)}>
                  <option value="">{t('すべて', 'all')}</option>
                  {runOptions.map(([id, r]) => (
                    <option key={id} value={id}>
                      {runLabel(id, r.first, r.count)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs">
                <span className="mb-0.5 block font-semibold text-slate-600">{t('会話', 'Conversation')}</span>
                <select className={inputBase} value={conv} onChange={(e) => setConv(e.target.value)}>
                  <option value="">{t('すべて', 'all')}</option>
                  {CONVERSATIONS.map((c) => (
                    <option key={c.id} value={c.id}>
                      {tr(c.label)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="max-h-[420px] overflow-auto rounded border border-slate-200">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-slate-50">
                  <tr className="text-left text-slate-500">
                    <th className="w-8 px-2 py-1 font-semibold" title={t('比べる 2 つを選ぶ', 'Pick two to compare')}>
                      A/B
                    </th>
                    <th className="px-2 py-1 font-semibold">{t('時刻', 'Time')}</th>
                    <th className="px-2 py-1 font-semibold">{t('ハーネス', 'Harness')}</th>
                    <th className="px-2 py-1 font-semibold">{t('内容', 'Label')}</th>
                    <th className="px-2 py-1 text-right font-semibold">{t('バイト', 'Bytes')}</th>
                    <th className="px-2 py-1 text-right font-semibold">usage</th>
                    <th className="px-2 py-1 font-semibold">{t('状態', 'Status')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((c) => (
                    <tr
                      key={c.id}
                      onClick={() => setSelectedId(c.id === selectedId ? null : c.id)}
                      className={`cursor-pointer border-t border-slate-100 align-top ${c.id === selectedId ? 'bg-indigo-50' : 'hover:bg-slate-50'}`}
                    >
                      <td className="px-2 py-1" onClick={(e) => e.stopPropagation()}>
                        <input type="checkbox" checked={picked.includes(c.id)} onChange={() => toggle(c.id)} />
                      </td>
                      <td className="px-2 py-1 font-mono whitespace-nowrap text-slate-500">{new Date(c.ts).toLocaleTimeString(t('ja-JP', 'en-US'))}</td>
                      <td className="px-2 py-1 whitespace-nowrap">{laneName(c.from)}</td>
                      <td className="px-2 py-1">
                        <span className="text-slate-800">{entryLabel(c)}</span>
                        {c.llm && c.llm.conversation !== 'main' && (
                          <span className="ml-1">
                            <Badge color="violet">{c.llm.conversation}</Badge>
                          </span>
                        )}
                      </td>
                      <td className="px-2 py-1 text-right font-mono whitespace-nowrap">{fmt(c.request?.body?.length ?? 0)}</td>
                      <td className="px-2 py-1 text-right font-mono whitespace-nowrap text-slate-500">
                        {c.llm?.usage ? `${fmt(c.llm.usage.input_tokens)} / ${fmt(c.llm.usage.output_tokens)}` : ''}
                      </td>
                      <td className="px-2 py-1 whitespace-nowrap">
                        {c.streaming ? (
                          <Badge color="amber">{c.llm?.mode === 'manual' ? t('応答待ち', 'waiting') : t('受信中', 'streaming')}</Badge>
                        ) : (
                          <StatusBadge status={c.response?.status} error={c.error} />
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="text-[11px] text-slate-500">
              {t(
                'usage は入力 / 出力トークン (台本のモードでは、入力トークンはリクエストの大きさから概算した値)。行をクリックで中身、チェックで比較。',
                'usage is input / output tokens (in script mode the input count is an estimate from the request size). Click a row to open it; tick two to compare.',
              )}
            </div>
            {selected && (
              <div className="space-y-3 rounded-md border border-slate-200 bg-white p-3">
                <LlmRequestView key={selected.id} entry={selected} prev={prevOf(calls, selected)} />
                <div>
                  <div className="mb-1 text-xs font-semibold text-slate-600">{t('モデルの応答', 'The model’s answer')}</div>
                  <LlmResponseView entry={selected} />
                </div>
              </div>
            )}
          </Section>

          <Section title={t('2 つのリクエストを比べる', 'Compare two requests')}>
            {pair.length < 2 ? (
              <div className="text-xs text-slate-500">
                {t(
                  `上の表で 2 つにチェックを付けてください (いま ${pair.length} 個)。古い方が A、新しい方が B になります。`,
                  `Tick two rows in the table above (${pair.length} ticked so far). The older one becomes A, the newer B.`,
                )}
              </div>
            ) : (
              <Compare a={pair[0]} b={pair[1]} />
            )}
            <Callout kind="tip" title={t('比べると見えるもの', 'What a comparison shows')}>
              <ul>
                <li>
                  {t(
                    '同じ実行の続けて 2 つ: ループが足したもの (assistant のツール呼び出し + user の tool_result) だけ会話が増え、それより前は毎回送り直されている。',
                    'Two consecutive requests of one run: the conversation grows only by what the loop appended (assistant tool call + user tool_result); everything before is sent again.',
                  )}
                </li>
                <li>
                  {t(
                    <>
                      Claude Code の 2 つ: <code>system[0]</code> の請求用ヘッダー <code>x-anthropic-billing-header: cc_version=…</code> はリクエストごとに変わる。
                    </>,
                    <>
                      Two Claude Code requests: the billing header in <code>system[0]</code> (<code>x-anthropic-billing-header: cc_version=…</code>) changes on every request.
                    </>,
                  )}
                </li>
                <li>
                  {t(
                    <>
                      コンパクション (<Link to="/context" className="text-indigo-700 hover:underline">/context</Link>) の前後: 会話の項目が減る。
                    </>,
                    <>
                      Before and after compaction (<Link to="/context" className="text-indigo-700 hover:underline">/context</Link>): the conversation has fewer items.
                    </>,
                  )}
                </li>
                <li>
                  {t(
                    <>
                      Claude Code の ToolSearch (<Link to="/mcp" className="text-indigo-700 hover:underline">/mcp</Link>) の前後: ツールが 12 → 13 個になり <code>mcp__weather__get_weather</code> が足される。
                    </>,
                    <>
                      Before and after Claude Code’s ToolSearch (<Link to="/mcp" className="text-indigo-700 hover:underline">/mcp</Link>): tools go from 12 to 13, adding <code>mcp__weather__get_weather</code>.
                    </>,
                  )}
                </li>
                <li>
                  {t(
                    <>
                      モデル名: <code>~/.codex/config.toml</code> の model が変わると (Codex の移行の案内を受け入れたときの <code>gpt-5.5</code> → <code>gpt-6-sol</code> など)、以後のリクエストの model も変わる。
                    </>,
                    <>
                      Model slug: when the model in <code>~/.codex/config.toml</code> changes (e.g. <code>gpt-5.5</code> → <code>gpt-6-sol</code>, what accepting Codex’s migration offer writes), later requests carry the new model.
                    </>,
                  )}
                </li>
              </ul>
            </Callout>
          </Section>
        </>
      )}

      <Related
        links={[
          { to: '/loop', label: t('ループを 1 周ずつ見る', 'The loop, turn by turn'), why: t('リクエストを作る', 'make some requests') },
          { to: '/system-prompt', label: t('システムプロンプト', 'System prompt'), why: t('system の各部分の中身', 'what each system part says') },
          { to: '/inspect/workspace', label: t('ワークスペースとファイル', 'Workspace and files'), why: t('ゲートウェイの設定と台本の位置', 'gateway settings and script positions') },
        ]}
      />
    </Page>
  );
}
