import { useEffect, useState } from 'react';
import { LlmRequestView, LlmResponseView, LongText } from '../components/LlmView';
import { ResultSummary } from '../components/ResultSummary';
import { RunConsole, type RunContext } from '../components/RunConsole';
import { Badge, Button, Callout, Expectation, Page, Related, Step } from '../components/ui';
import { HARNESSES, type HarnessId } from '../lib/harness';
import { t, tr, type Text } from '../lib/i18n';
import { approxTokens, normalizeEntry, normalizeEntryResponse, type NormRequest } from '../lib/llm';
import { jsonEvents } from '../lib/runs';
import type { TraceEntry } from '../lib/trace';
import { readText, resetHarness, writeFile } from '../lib/workspace';

const fmt = (n: number) => n.toLocaleString('en-US');
const PI_SETTINGS = '~/.pi/agent/settings.json';
const PI_SEED = { defaultProvider: 'playground', defaultModel: 'claude-opus-5-5', defaultProjectTrust: 'always', radiusIntroShown: true };
const PI_KEEP1 = { ...PI_SEED, compaction: { keepRecentTokens: 1 } };
const json = (v: unknown) => JSON.stringify(v, null, 2) + '\n';

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

/** a message without its cache markers (they move every turn; the content itself does not). Compares the normalized
 * role + blocks, so a string content and the same text as a one-block array count as equal */
const messageKey = (m: NormRequest['messages'][number]) => JSON.stringify({ role: m.role, blocks: m.blocks.map((b) => ('cache' in b ? { ...b, cache: undefined } : b)) });

/** where the request asks the provider to cache: "system[1]", "messages[4] user tool_result (newest)" … */
function cacheMarks(req: NormRequest): string[] {
  const out: string[] = [];
  req.system.forEach((s, i) => s.cache && out.push(`system[${i}]`));
  const last = req.messages.at(-1)?.index;
  const list = req.wire === 'responses' ? 'input' : 'messages';
  for (const m of req.messages)
    for (const b of m.blocks)
      if ((b.kind === 'text' || b.kind === 'tool_result') && b.cache) out.push(`${list}[${m.index}] ${m.role}${b.kind === 'tool_result' ? ' tool_result' : ''}${m.index === last ? ' ★' : ''}`);
  return out;
}

/** cache read tokens the answer reported (Anthropic: cache_read_input_tokens, Responses / Chat: *_tokens_details.cached_tokens) */
function cacheRead(usage: Json | undefined): number | undefined {
  if (!usage) return undefined;
  if (typeof usage.cache_read_input_tokens === 'number') return usage.cache_read_input_tokens;
  for (const k of ['input_tokens_details', 'prompt_tokens_details']) {
    const d = usage[k];
    if (isObj(d) && typeof d.cached_tokens === 'number') return d.cached_tokens;
  }
  return undefined;
}

/** how many items of the previous request are sent again unchanged at the start of this one */
function reusedPrefix(prev: NormRequest | null, req: NormRequest | null): number | null {
  if (!prev || !req) return null;
  let n = 0;
  while (n < prev.messages.length && n < req.messages.length && messageKey(prev.messages[n]) === messageKey(req.messages[n])) n++;
  return n;
}

function GrowthTable({ ctx }: { ctx: RunContext }) {
  const rows = ctx.calls.map((c, i) => {
    const req = normalizeEntry(c);
    const prevCall = ctx.calls.slice(0, i).reverse().find((p) => p.llm?.conversation === c.llm?.conversation);
    const prev = prevCall ? normalizeEntry(prevCall) : null;
    const bytes = c.request?.body?.length ?? 0;
    const key = req?.params.prompt_cache_key;
    return {
      id: c.id,
      i,
      conv: c.llm?.conversation ?? '',
      bytes,
      items: req?.messages.length ?? 0,
      reused: reusedPrefix(prev, req),
      prevItems: prev?.messages.length ?? 0,
      usage: c.llm?.usage,
      read: cacheRead(normalizeEntryResponse(c)?.usage),
      marks: req ? cacheMarks(req) : [],
      key: typeof key === 'string' ? key : undefined,
    };
  });
  if (!rows.length) return null;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead>
          <tr className="border-b border-slate-200 text-left text-slate-500">
            <th className="py-1 pr-2">#</th>
            <th className="py-1 pr-2">{t('大きさ', 'Size')}</th>
            <th className="py-1 pr-2">{t('会話の件数 (前回と同じ先頭)', 'Items (same prefix as before)')}</th>
            <th className="py-1 pr-2">{t('申告された usage (in / out)', 'Reported usage (in / out)')}</th>
            <th className="py-1 pr-2">cache read</th>
            <th className="py-1">{t('キャッシュの指定', 'Cache markers')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-b border-slate-100 align-top">
              <td className="py-1 pr-2 font-mono">
                {r.i + 1}
                {r.conv !== 'main' && <span className="ml-1 text-violet-700">{r.conv}</span>}
              </td>
              <td className="py-1 pr-2 font-mono whitespace-nowrap">
                {fmt(r.bytes)} B<div className="text-slate-400">~{fmt(approxTokens(r.bytes))} tok</div>
              </td>
              <td className="py-1 pr-2 font-mono">
                {r.items}
                {r.reused !== null && (
                  <span className={r.reused === r.prevItems ? 'text-emerald-700' : 'text-amber-700'}>
                    {' '}
                    ({r.reused}/{r.prevItems} {r.reused === r.prevItems ? '✓' : '≠'})
                  </span>
                )}
              </td>
              <td className="py-1 pr-2 font-mono whitespace-nowrap">{r.usage ? `${fmt(r.usage.input_tokens)} / ${fmt(r.usage.output_tokens)}` : '—'}</td>
              <td className="py-1 pr-2 font-mono">{r.read ?? '—'}</td>
              <td className="py-1 font-mono text-[11px]">
                {r.marks.map((m) => (
                  <div key={m} className={m.endsWith('★') ? 'font-semibold text-amber-800' : 'text-slate-700'}>
                    {m}
                  </div>
                ))}
                {r.key && <div className="text-sky-800">prompt_cache_key = {r.key}</div>}
                {!r.marks.length && !r.key && <span className="text-slate-400">{t('(なし)', '(none)')}</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-1 text-[11px] text-slate-500">
        {t(
          '★ = その時点でいちばん新しい会話の項目。「同じ先頭」は前回のリクエストの項目が、cache_control の位置を除いて変わらずに送り直されているか。~tok は 4 文字 ≒ 1 トークンの目安。',
          '★ = the newest conversation item at that point. “Same prefix”: whether the previous request’s items are sent again unchanged (ignoring where cache_control sits). ~tok assumes 4 characters ≈ 1 token.',
        )}
      </div>
    </div>
  );
}

/** Claude Code's result event reports the model's context window */
function ContextWindowLive({ ctx }: { ctx: RunContext }) {
  const result = jsonEvents(ctx.lines).find(({ event }) => event.type === 'result')?.event;
  const usage = result && isObj(result.modelUsage) ? result.modelUsage : null;
  if (!usage) return null;
  const rows = Object.entries(usage).filter(([, v]) => isObj(v) && typeof v.contextWindow === 'number');
  if (!rows.length) return null;
  return (
    <div className="text-xs text-slate-600">
      {t('このランの result.modelUsage:', 'result.modelUsage of this run:')}{' '}
      {rows.map(([model, v]) => (
        <code key={model} className="mr-2 font-mono">
          {model} contextWindow {fmt((v as Json).contextWindow as number)}
        </code>
      ))}
    </div>
  );
}

function GrowthResult({ ctx }: { ctx: RunContext }) {
  if (!ctx.run || ctx.run.status === 'running') return ctx.calls.length ? <GrowthTable ctx={ctx} /> : null;
  const main = ctx.calls.filter((c) => c.llm?.conversation === 'main');
  const sizes = main.map((c) => c.request?.body?.length ?? 0);
  const grows = sizes.length > 1 && sizes.every((s, i) => i === 0 || s >= sizes[i - 1]);
  const reqs = main.map(normalizeEntry);
  const allReused = reqs.every((r, i) => i === 0 || reusedPrefix(reqs[i - 1], r) === reqs[i - 1]?.messages.length);
  const keys = reqs.map((r) => r?.params.prompt_cache_key).filter((k): k is string => typeof k === 'string');
  const threadId = jsonEvents(ctx.lines).find(({ event }) => event.type === 'thread.started')?.event.thread_id;
  const sameKey = keys.length > 0 && keys.every((k) => k === keys[0]);
  const reads = ctx.calls.map((c) => cacheRead(normalizeEntryResponse(c)?.usage)).filter((n): n is number => n !== undefined);
  return (
    <div className="space-y-3">
      <GrowthTable ctx={ctx} />
      <ContextWindowLive ctx={ctx} />
      <ResultSummary
        ok={grows && allReused}
        expectOk
        outcome={t(
          `メインの会話 ${main.length} 回: ${fmt(sizes[0] ?? 0)} B → ${fmt(sizes.at(-1) ?? 0)} B。先頭は${allReused ? '毎回同じ' : '途中で変わった'}${keys.length ? `。prompt_cache_key は${sameKey ? '全部同じ' : 'ばらばら'}${typeof threadId === 'string' ? (keys[0] === threadId ? ' (= thread_id)' : ' (thread_id と違う)') : ''}` : ''}`,
          `${main.length} main requests: ${fmt(sizes[0] ?? 0)} B → ${fmt(sizes.at(-1) ?? 0)} B. The prefix was ${allReused ? 'the same every time' : 'changed along the way'}${keys.length ? `. prompt_cache_key was ${sameKey ? 'identical in all of them' : 'not constant'}${typeof threadId === 'string' ? (keys[0] === threadId ? ' (= thread_id)' : ' (≠ thread_id)') : ''}` : ''}`,
        )}
      >
        {t(
          <>
            リクエストは毎回、前回送ったものをそっくり先頭に含み、新しい項目を後ろに足すだけです。プロバイダの「プロンプトキャッシュ」はこの性質を利用します: 前回と同じ先頭部分の計算結果を再利用できるので、送り直す履歴が安く速くなります。cache_control はその「ここまでをキャッシュして」の印で、Claude Code と pi は印を最新の項目へ毎ターン進めます。Codex は印の代わりに <code>prompt_cache_key</code> (スレッド ID) で同じ会話であることを伝えます。cache read の列は {reads.length ? `${reads.join(', ')}` : '—'} です。台本のモデルはキャッシュを持たないので 0 を申告します (in の値もゲートウェイがリクエストの文字数 ÷ 4 で出した見積もり)。本物のヒットは、応答のしかたを「パススルー」にして実際の API に送ったときだけ見えます。
          </>,
          <>
            Every request contains everything sent before, unchanged, at the start, and only appends the new items. Provider “prompt caching” builds on this: the work done for an identical prefix can be reused, so the re-sent history becomes cheap and fast. cache_control is the “cache up to here” marker; Claude Code and pi move it to the newest item every turn. Codex sends no markers but tells the provider it is the same conversation with <code>prompt_cache_key</code> (the thread id). The cache read column shows {reads.length ? reads.join(', ') : '—'}: the scripted model has no cache and reports 0 (its input count is also just the gateway’s estimate, request characters ÷ 4). Real cache hits only show up when you switch “Answered by” to passthrough and the request goes to the real API.
          </>,
        )}
      </ResultSummary>
    </div>
  );
}

/** first text block in a request that matches */
function findText(req: NormRequest | null, re: RegExp): string | null {
  if (!req) return null;
  for (const m of req.messages) for (const b of m.blocks) if ((b.kind === 'text' || b.kind === 'tool_result') && re.test(b.text)) return b.text;
  return null;
}

/** the last text the harness wrote into the request (the summarization instruction) */
function lastText(req: NormRequest | null): string | null {
  if (!req) return null;
  for (const m of [...req.messages].reverse()) {
    if (m.role === 'assistant') continue;
    for (const b of [...m.blocks].reverse()) if (b.kind === 'text') return b.text;
  }
  return null;
}

const CONTINUATION = /This session is being continued|compacted into the following summary|Another language model started to solve this problem/;

const SUMMARY_NOTE: Record<HarnessId, Text> = {
  claude: {
    ja: '同じシステムプロンプト・ツール・履歴のまま、最後のユーザーメッセージに「CRITICAL: Respond with TEXT ONLY. Do NOT call any tools.」で始まる要約の指示 (9 つの見出し: Primary Request and Intent … Optional Next Step) を足して送ります。',
    en: 'Same system prompt, tools and history, plus a last user message with the summary instruction that starts “CRITICAL: Respond with TEXT ONLY. Do NOT call any tools.” (nine sections: Primary Request and Intent … Optional Next Step).',
  },
  codex: {
    ja: 'tools を空 ([]) にし、最後のユーザーテキストに「You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task.」で始まる指示を入れた「チェックポイント」のリクエストです。',
    en: 'A “checkpoint” request with tools set to [] and a last user text that starts “You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task.”',
  },
  pi: {
    ja: '別人格の要約係として送ります: システムプロンプトは「You are a context summarization assistant. …」(310 文字)、ツールなし、ユーザーメッセージに「# Conversation\\n[User]: Fix the failing test …」と会話を書き起こしたもの。',
    en: 'Sent as a separate summarization assistant: system prompt “You are a context summarization assistant. …” (310 chars), no tools, and the conversation transcribed into one user message (“# Conversation\\n[User]: Fix the failing test …”).',
  },
};

const AFTER_NOTE: Record<HarnessId, Text> = {
  claude: {
    ja: '履歴を組み立て直して続けます。ユーザーメッセージに「This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.」と要約、そして細部が必要なら読める元の記録の場所 (/home/node/.claude/projects/-home-node-work-calc/<id>.jsonl) が入ります。',
    en: 'It rebuilds the history and continues. A user message carries “This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.”, the summary, and where the full transcript can be read if details are needed (/home/node/.claude/projects/-home-node-work-calc/<id>.jsonl).',
  },
  codex: {
    ja: '次のリクエストは元のプロンプトと、「Another language model started to solve this problem and produced a summary of its thinking process. …」で始まるユーザーメッセージ (要約入り) から始まります。',
    en: 'The next request starts with the original prompt and a user message beginning “Another language model started to solve this problem and produced a summary of its thinking process. …” with the summary.',
  },
  pi: {
    ja: '次のリクエストの先頭のユーザーメッセージが「The conversation history before this point was compacted into the following summary:」+ <summary>…</summary> になります。stdout には compaction_start / compaction_end が出ます。',
    en: 'The next request starts with a user message “The conversation history before this point was compacted into the following summary:” + <summary>…</summary>. stdout shows compaction_start / compaction_end.',
  },
};

function RequestRows({ calls }: { calls: TraceEntry[] }) {
  return (
    <table className="w-full text-xs">
      <thead>
        <tr className="border-b border-slate-200 text-left text-slate-500">
          <th className="py-1 pr-2">#</th>
          <th className="py-1 pr-2">conversation</th>
          <th className="py-1 pr-2">{t('大きさ', 'Size')}</th>
          <th className="py-1 pr-2">{t('会話 / ツール', 'Items / tools')}</th>
          <th className="py-1 pr-2">usage in</th>
          <th className="py-1">{t('モデルの答え', 'The model answered')}</th>
        </tr>
      </thead>
      <tbody>
        {calls.map((c, i) => {
          const req = normalizeEntry(c);
          return (
            <tr key={c.id} className={`border-b border-slate-100 ${c.llm?.conversation === 'compaction' ? 'bg-violet-50' : ''}`}>
              <td className="py-1 pr-2 font-mono">{i + 1}</td>
              <td className="py-1 pr-2 font-mono">{c.llm?.conversation}</td>
              <td className="py-1 pr-2 font-mono">{fmt(c.request?.body?.length ?? 0)} B</td>
              <td className="py-1 pr-2 font-mono">
                {req?.messages.length ?? 0} / {req?.tools.length ?? 0}
              </td>
              <td className="py-1 pr-2 font-mono">{c.llm?.usage ? fmt(c.llm.usage.input_tokens) : '—'}</td>
              <td className="py-1 font-mono">{c.llm?.reply ?? ''}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function CompactionResult({ ctx, piKeep1 }: { ctx: RunContext; piKeep1: boolean }) {
  if (!ctx.calls.length) return null;
  const h = ctx.harness;
  const done = !!ctx.run && ctx.run.status !== 'running';
  const summaries = ctx.calls.filter((c) => c.llm?.conversation === 'compaction');
  const first = summaries[0];
  const idx = first ? ctx.calls.indexOf(first) : -1;
  const after = idx >= 0 ? ctx.calls.slice(idx + 1).find((c) => c.llm?.conversation === 'main') : undefined;
  const summaryReq = first ? normalizeEntry(first) : null;
  const afterReq = after ? normalizeEntry(after) : null;
  const instruction = lastText(summaryReq);
  const continuation = findText(afterReq, CONTINUATION);
  const piEvents = jsonEvents(ctx.lines).filter(({ event }) => String(event.type).startsWith('compaction'));
  const expectOk = h !== 'pi' || piKeep1;
  return (
    <div className="space-y-3">
      <RequestRows calls={ctx.calls} />
      {piEvents.length > 0 && (
        <div className="space-y-0.5 font-mono text-[11px] text-slate-700">
          {piEvents.map(({ line, event }) => (
            <div key={line.seq}>{JSON.stringify(Object.fromEntries(Object.entries(event).filter(([k]) => k !== 'summary' && k !== 'messages'))).slice(0, 200)}</div>
          ))}
        </div>
      )}
      {first && (
        <div className="space-y-2 rounded-md border border-violet-200 bg-white p-2">
          <div className="text-xs font-semibold text-violet-800">
            {t(`要約のリクエスト (#${idx + 1}${summaries.length > 1 ? `、ほかに ${summaries.length - 1} 回` : ''})`, `The summary request (#${idx + 1}${summaries.length > 1 ? `, plus ${summaries.length - 1} more` : ''})`)}
          </div>
          <p className="text-xs text-slate-600">{tr(SUMMARY_NOTE[h])}</p>
          {instruction && (
            <div className="rounded border border-dashed border-violet-300 px-2 py-1">
              <div className="text-[10px] text-slate-500">{t('最後にハーネスが書いた指示', 'The instruction the harness wrote last')}</div>
              <LongText text={instruction} lines={8} />
            </div>
          )}
          <LlmRequestView entry={first} extra={<Badge color="violet">compaction</Badge>} />
          <div className="text-xs font-semibold text-slate-600">{t('モデルの要約', 'The model’s summary')}</div>
          <LlmResponseView entry={first} />
        </div>
      )}
      {after && (
        <div className="space-y-2 rounded-md border border-slate-200 bg-white p-2">
          <div className="text-xs font-semibold text-slate-700">{t(`要約の後のリクエスト (#${ctx.calls.indexOf(after) + 1})`, `The request after it (#${ctx.calls.indexOf(after) + 1})`)}</div>
          <p className="text-xs text-slate-600">{tr(AFTER_NOTE[h])}</p>
          {continuation && (
            <div className="rounded border border-dashed border-sky-300 px-2 py-1">
              <div className="text-[10px] text-slate-500">{t('要約を渡している部分', 'Where the summary is handed over')}</div>
              <LongText text={continuation} lines={8} />
            </div>
          )}
          <LlmRequestView entry={after} />
        </div>
      )}
      {done && (
        <ResultSummary
          ok={!!first}
          expectOk={expectOk}
          outcome={
            first
              ? t(
                  `要約のリクエスト ${summaries.length} 回。その後のリクエストは ${fmt(after?.request?.body?.length ?? 0)} B、会話 ${afterReq?.messages.length ?? 0} 件`,
                  `${summaries.length} summary request(s). The request after it: ${fmt(after?.request?.body?.length ?? 0)} B, ${afterReq?.messages.length ?? 0} items`,
                )
              : t(`要約は起きなかった (LLM リクエスト ${ctx.calls.length} 回)`, `No compaction (${ctx.calls.length} LLM requests)`)
          }
        >
          {first
            ? t(
                <>
                  台本のモデルは 1 回目の応答で usage.input_tokens を大きく申告しただけで、実際のリクエストは小さいままです。ハーネスは申告された数字を信じて「コンテキストがもうすぐあふれる」と判断し、モデル自身に要約を書かせて、履歴をその要約で置き換えました。本番で気をつけること: 要約に入らなかった細部 (正確なエラー文やファイルの行) は失われます。長い作業では、大事なことをファイルや CLAUDE.md / AGENTS.md に書かせておくと、要約の後も残ります。
                </>,
                <>
                  The scripted model only claimed a large usage.input_tokens in its first answer; the real requests stay small. The harness trusted the reported number, decided the context was about to overflow, had the model write a summary, and replaced the history with it. In production: details that did not make it into the summary (exact error texts, file lines) are gone. In long tasks, having the agent write important facts to a file or CLAUDE.md / AGENTS.md keeps them past a compaction.
                </>,
              )
            : h === 'pi'
              ? t(
                  <>
                    pi の要約は「最近の keepRecentTokens (既定 20,000 トークン) は残し、それより古い部分を要約する」しくみです。この会話はまだ 20,000 トークンよりずっと小さく、190,000 と申告されても要約する「古い部分」がありません。上の設定で keepRecentTokens を 1 にして、もう一度実行してください。
                  </>,
                  <>
                    pi summarizes “everything older than the most recent keepRecentTokens (default 20,000 tokens)”. This conversation is still far smaller than 20,000 tokens, so even with 190,000 reported there is nothing older to summarize. Set keepRecentTokens to 1 above and run again.
                  </>,
                )
              : t('シーケンス図と「LLM リクエスト」タブで、何が送られたかを確かめてください。', 'Check the sequence diagram and the “LLM requests” tab to see what was sent.')}
        </ResultSummary>
      )}
    </div>
  );
}

function PiSettingsPanel({ piKeep1, setPiKeep1, writes }: { piKeep1: boolean; setPiKeep1: (v: boolean) => void; writes: number }) {
  const [current, setCurrent] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = () =>
    readText(PI_SETTINGS).then(
      (s) => setCurrent(s),
      (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
    );
  useEffect(() => {
    void load();
  }, [writes]);
  let parsed: unknown = null;
  try {
    parsed = current ? JSON.parse(current) : null;
  } catch {
    parsed = null;
  }
  const isSeed = parsed !== null && JSON.stringify(parsed) === JSON.stringify(PI_SEED);
  const keep = isObj(parsed) && isObj(parsed.compaction) ? parsed.compaction.keepRecentTokens : undefined;
  const next = json(piKeep1 ? PI_KEEP1 : PI_SEED).split('\n');
  const addedFrom = next.findIndex((l) => l.includes('"compaction"'));
  async function restore() {
    setBusy(true);
    setError(null);
    try {
      await resetHarness({ config: true });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-2 rounded-md border border-sky-200 bg-sky-50/40 p-3 text-xs">
      <div className="font-semibold text-slate-700">{t('pi だけ: ~/.pi/agent/settings.json', 'pi only: ~/.pi/agent/settings.json')}</div>
      <label className="flex items-center gap-1.5">
        <input type="checkbox" checked={piKeep1} onChange={(e) => setPiKeep1(e.target.checked)} />
        {t('実行の前に "compaction": {"keepRecentTokens": 1} を足して書き込む (外すとシードの値を書き込む)', 'Before the run, write it with "compaction": {"keepRecentTokens": 1} added (unchecked: write the seed values)')}
      </label>
      <div className="grid gap-2 md:grid-cols-2">
        <div>
          <div className="mb-0.5 text-[11px] text-slate-500">{t('次の実行で書き込む内容 (シードとの違い: + の行)', 'What the next run writes (difference from the seed: + lines)')}</div>
          <pre className="rounded bg-slate-900 p-2 font-mono text-[11px] text-slate-200">
            {next.map((l, i) => {
              const added = addedFrom >= 0 && i >= addedFrom && i < next.length - 2;
              return (
                <div key={i} className={added ? 'text-emerald-300' : ''}>
                  {added ? '+ ' : '  '}
                  {l}
                </div>
              );
            })}
          </pre>
        </div>
        <div>
          <div className="mb-0.5 flex items-center gap-2 text-[11px] text-slate-500">
            {t('いまのファイル', 'The file now')}
            {current !== undefined && (isSeed ? <Badge color="green">{t('シードと同じ', 'same as the seed')}</Badge> : <Badge color="amber">{current === null ? t('ファイルなし', 'no file') : t('シードと違う', 'differs from the seed')}</Badge>)}
            {keep !== undefined && <code className="font-mono">keepRecentTokens {String(keep)}</code>}
          </div>
          <pre className="max-h-48 overflow-auto rounded bg-slate-900 p-2 font-mono text-[11px] text-slate-200">{current === undefined ? '…' : (current ?? t('(なし)', '(none)'))}</pre>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button small variant="secondary" onClick={() => void load()}>
          {t('読み直す', 'Reload')}
        </Button>
        <Button small variant="secondary" disabled={busy} onClick={() => void restore()}>
          {t('シードの値に戻す', 'Restore seed values')}
        </Button>
        <span className="text-[11px] text-slate-500">{t('(resetHarness({config:true}): 3 つのハーネスの設定ファイルをすべてシードに戻す)', '(resetHarness({config:true}): restores every harness config file to the seed)')}</span>
      </div>
      {error && <div className="text-rose-700">{error}</div>}
    </div>
  );
}

export function Context() {
  const [compactHarness, setCompactHarness] = useState<HarnessId>('claude');
  const [piKeep1, setPiKeep1] = useState(true);
  const [piWrites, setPiWrites] = useState(0);
  return (
    <Page
      title={t('コンテキスト・キャッシュ・要約', 'Context, caching and compaction')}
      lead={t(
        'ハーネスは毎ターン会話の全部を送り直すので、リクエストは大きくなり続けます。それを安くするのがプロンプトキャッシュ、限界に近づいたときに履歴を縮めるのが要約 (compaction) です。キャッシュの印がどこに付くか、要約のときに何が送られ、その後の会話がどう組み直されるかを 3 つのハーネスで確かめます。',
        'A harness re-sends the whole conversation every turn, so requests keep growing. Prompt caching makes that cheap; compaction shrinks the history when it gets close to the limit. See where each of the three harnesses puts its cache markers, what it sends to get a summary, and how the conversation is rebuilt afterwards.',
      )}
    >
      <Step n={1} title={t('大きくなる会話とキャッシュの印', 'The growing conversation and the cache markers')}>
        <p className="text-sm text-slate-600">
          {t(
            '「テストを直して」の 5 回のリクエストを並べ、大きさ、前回と同じ先頭が送り直されているか、応答が申告した usage、そしてリクエストのどこに「ここまでをキャッシュして」の印が付いているかを表にします。',
            'Lay out the five requests of “Fix the failing test”: their size, whether the previous request is re-sent unchanged at the start, the usage the answer reported, and where the request says “cache up to here”.',
          )}
        </p>
        <Expectation ok>
          {t(
            'リクエストは毎回大きくなり、前回の項目はそのまま先頭に残る。Claude Code はシステムの 2 ブロックと Environment のシステムメッセージ、そして最新の項目に cache_control を付け、最新の印は毎ターン前に進む。pi はシステムのブロックと最後のユーザーのブロックに付ける。Codex は印の代わりに prompt_cache_key (スレッド ID) を送る。台本のモデルが申告する cache read は 0',
            'Each request is bigger than the last, and the previous items stay unchanged at the start. Claude Code puts cache_control on two system blocks, on the Environment system message and on the newest item, and the newest marker moves forward every turn. pi marks the system block and the last user block. Codex sends prompt_cache_key (the thread id) instead of markers. The scripted model reports a cache read of 0',
          )}
        </Expectation>
        <RunConsole scenario="fix-test">{(ctx) => <GrowthResult ctx={ctx} />}</RunConsole>
        <Callout kind="info" title={t('コンテキストウィンドウ (実測した値)', 'Context windows (measured values)')}>
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-left text-slate-500">
                <th className="py-1 pr-2" />
                <th className="py-1 pr-2">{t('ウィンドウ', 'Window')}</th>
                <th className="py-1">{t('どこで分かるか', 'Where it comes from')}</th>
              </tr>
            </thead>
            <tbody>
              <tr className="border-b border-slate-100 align-top">
                <td className="py-1 pr-2 font-semibold">{HARNESSES.claude.name}</td>
                <td className="py-1 pr-2 font-mono">1,000,000</td>
                <td className="py-1">{t('claude-opus-5-5 について result.modelUsage の contextWindow が報告する', 'reported for claude-opus-5-5 as contextWindow in result.modelUsage')}</td>
              </tr>
              <tr className="border-b border-slate-100 align-top">
                <td className="py-1 pr-2 font-semibold">{HARNESSES.pi.name}</td>
                <td className="py-1 pr-2 font-mono">200,000</td>
                <td className="py-1">
                  {t(
                    <>
                      ~/.pi/agent/models.json の contextWindow。要約の設定は reserveTokens 16,384 (応答のために空けておく分)、keepRecentTokens 20,000 (要約せずに残す最近の分)
                    </>,
                    <>
                      contextWindow in ~/.pi/agent/models.json. Compaction settings: reserveTokens 16,384 (kept free for the answer), keepRecentTokens 20,000 (recent part kept as is)
                    </>,
                  )}
                </td>
              </tr>
              <tr className="align-top">
                <td className="py-1 pr-2 font-semibold">{HARNESSES.codex.name}</td>
                <td className="py-1 pr-2 font-mono">—</td>
                <td className="py-1">{t('ここでは測っていない (下の要約の実験で、申告 250,000 のときの動きは見られる)', 'not measured here (the compaction experiment below shows what happens at a reported 250,000)')}</td>
              </tr>
            </tbody>
          </table>
        </Callout>
      </Step>

      <Step n={2} title={t('コンテキストがあふれそうだと思わせる (要約)', 'Make the harness think the context is full (compaction)')}>
        <p className="text-sm text-slate-600">
          {t(
            <>
              台本のモデルが 1 回目の応答の usage で巨大な input_tokens を申告します (Claude Code に 990,000、pi に 190,000、Codex に 250,000)。実際のリクエストは小さいままですが、ハーネスはこの申告された数字に従って要約に入ります。usage を自分で決めて答えたいときは <strong>あなたがモデル</strong> のページで usage.input_tokens を入れてください。
            </>,
            <>
              The scripted model reports a huge input_tokens in the usage of its first answer (990,000 to Claude Code, 190,000 to pi, 250,000 to Codex). The real requests stay small, yet the harness goes by the reported number and starts compacting. To choose the usage yourself, answer on the <strong>You are the model</strong> page and fill in usage.input_tokens.
            </>,
          )}
        </p>
        {compactHarness === 'pi' && !piKeep1 ? (
          <Expectation ok={false}>
            {t(
              'pi は要約しない。keepRecentTokens 20,000 より古い部分がまだないので、要約するものがない',
              'pi does not compact. Nothing is older than keepRecentTokens 20,000 yet, so there is nothing to summarize',
            )}
          </Expectation>
        ) : (
          <Expectation ok>
            {tr(
              {
                claude: {
                  ja: '要約のリクエスト (conversation compaction) が挟まり、その後のリクエストは要約で組み直した履歴で続く。要約の指示は「CRITICAL: Respond with TEXT ONLY…」',
                  en: 'A summary request (conversation compaction) is inserted, and the following request continues with a history rebuilt around the summary. The instruction starts “CRITICAL: Respond with TEXT ONLY…”',
                },
                codex: {
                  ja: 'tools が空のチェックポイントのリクエストが挟まり、その後のリクエストは「Another language model started to solve this problem…」で要約を渡す',
                  en: 'A checkpoint request with empty tools is inserted, and the following request hands over the summary with “Another language model started to solve this problem…”',
                },
                pi: {
                  ja: 'keepRecentTokens 1 なら、ツールなしの要約係へのリクエストが挟まり、次のリクエストは「The conversation history before this point was compacted…」から始まる',
                  en: 'With keepRecentTokens 1, a request to a tool-less summarization assistant is inserted, and the next request starts with “The conversation history before this point was compacted…”',
                },
              }[compactHarness],
            )}
          </Expectation>
        )}
        {compactHarness === 'pi' && <PiSettingsPanel piKeep1={piKeep1} setPiKeep1={setPiKeep1} writes={piWrites} />}
        <RunConsole
          scenario="compaction"
          onHarness={setCompactHarness}
          prepare={async (h) => {
            if (h !== 'pi') return;
            await writeFile(PI_SETTINGS, json(piKeep1 ? PI_KEEP1 : PI_SEED));
            setPiWrites((n) => n + 1);
          }}
        >
          {(ctx) => <CompactionResult ctx={ctx} piKeep1={piKeep1} />}
        </RunConsole>
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-slate-200 text-left text-slate-500">
              <th className="py-1 pr-2" />
              <th className="py-1 pr-2">{t('要約のリクエスト', 'Summary request')}</th>
              <th className="py-1">{t('その後', 'Afterwards')}</th>
            </tr>
          </thead>
          <tbody>
            {(['claude', 'codex', 'pi'] as HarnessId[]).map((h) => (
              <tr key={h} className="border-b border-slate-100 align-top">
                <td className="py-1 pr-2 font-semibold">{HARNESSES[h].name}</td>
                <td className="py-1 pr-2">{tr(SUMMARY_NOTE[h])}</td>
                <td className="py-1">{tr(AFTER_NOTE[h])}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <Callout kind="tip" title={t('要約させないための工夫', 'Keeping the context small in the first place')}>
          {t(
            <>
              要約は情報を失う操作なので、ハーネスはそもそも会話を大きくしない工夫もしています。たとえば長いツールの出力: Claude Code はファイルに保存して先頭 2 KB だけを返し、Codex は先頭と末尾を残して中を切り、pi は末尾だけを返します (<strong>ツールの定義と結果</strong> のページで実際に見られます)。
            </>,
            <>
              Compaction loses information, so harnesses also try not to grow the conversation in the first place. Long tool output is one example: Claude Code saves it to a file and returns the first 2 KB, Codex keeps the head and tail and cuts the middle, pi returns only the tail (see it live on the <strong>Tool definitions and results</strong> page).
            </>,
          )}
        </Callout>
      </Step>

      <Related
        links={[
          { to: '/you-are-the-model', label: t('あなたがモデル', 'You are the model'), why: t('usage.input_tokens を自分で決めて要約を起こす', 'set usage.input_tokens yourself and trigger a compaction') },
          { to: '/tools', label: t('ツールの定義と結果', 'Tool definitions and results'), why: t('長い出力の切り詰めでコンテキストを小さく保つ', 'truncating long output keeps the context small') },
          { to: '/sessions', label: t('セッションと再開', 'Sessions and resume'), why: t('要約の前の会話が残っているファイル', 'the file where the pre-compaction conversation lives') },
          { to: '/loop', label: t('ループを 1 周ずつ見る', 'The loop, turn by turn'), why: t('なぜ毎回全部を送り直すのか', 'why everything is re-sent every turn') },
        ]}
      />
    </Page>
  );
}
