import { useMemo, useState } from 'react';
import { answer, usePending, type PendingRequest, type Reply, type ReplyBlock } from '../lib/gateway';
import { t } from '../lib/i18n';
import { normalizeEntry, type NormTool } from '../lib/llm';
import { useTrace } from '../lib/trace';
import { laneName, LlmRequestView, MessageView } from './LlmView';
import { Badge, Button, Callout, inputBase, inputClass } from './ui';

type Draft = { kind: 'text' | 'thinking' | 'tool' | 'custom'; name: string; body: string };

function toDrafts(reply: Reply): Draft[] {
  return reply.blocks.map((b): Draft => {
    if (b.type === 'tool') return { kind: 'tool', name: b.name, body: JSON.stringify(b.input, null, 2) };
    if (b.type === 'custom') return { kind: 'custom', name: b.name, body: b.input };
    return { kind: b.type, name: '', body: b.text };
  });
}

/** a starting point for a tool's arguments, from its JSON schema (required properties only) */
function template(tool: NormTool | undefined): string {
  const schema = tool?.schema as { properties?: Record<string, { type?: string }>; required?: string[] } | null;
  if (!schema?.properties) return '{}';
  const out: Record<string, unknown> = {};
  for (const key of schema.required ?? Object.keys(schema.properties).slice(0, 2)) {
    const type = schema.properties[key]?.type;
    out[key] = type === 'number' || type === 'integer' ? 0 : type === 'boolean' ? false : type === 'array' ? [] : type === 'object' ? {} : '';
  }
  return JSON.stringify(out, null, 2);
}

function fromDrafts(drafts: Draft[]): { blocks: ReplyBlock[]; error?: string } {
  const blocks: ReplyBlock[] = [];
  for (const d of drafts) {
    if (d.kind === 'text' || d.kind === 'thinking') blocks.push({ type: d.kind, text: d.body });
    else if (d.kind === 'custom') blocks.push({ type: 'custom', name: d.name, input: d.body });
    else {
      try {
        blocks.push({ type: 'tool', name: d.name, input: JSON.parse(d.body || '{}') });
      } catch (err) {
        return { blocks, error: t(`${d.name} の引数が JSON として読めません: `, `The arguments of ${d.name} are not valid JSON: `) + (err instanceof Error ? err.message : String(err)) };
      }
    }
  }
  return { blocks };
}

const ERRORS = [
  { status: 429, type: 'rate_limit_error', message: 'Rate limited', retryAfter: '2' },
  { status: 529, type: 'overloaded_error', message: 'Overloaded', retryAfter: '' },
  { status: 500, type: 'api_error', message: 'Internal server error', retryAfter: '' },
  { status: 400, type: 'invalid_request_error', message: 'prompt is too long', retryAfter: '' },
];

/** answer one waiting request as the model */
export function ManualComposer({ pending }: { pending: PendingRequest }) {
  const all = useTrace();
  const entry = all.find((e) => e.id === pending.id);
  const req = useMemo(() => (entry ? normalizeEntry(entry) : null), [entry]);
  const [drafts, setDrafts] = useState<Draft[]>(() => toDrafts(pending.suggestion));
  const [inputTokens, setInputTokens] = useState('');
  const [stop, setStop] = useState<'' | 'end_turn' | 'max_tokens'>('');
  const [errorIdx, setErrorIdx] = useState(0);
  const [showRequest, setShowRequest] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const tools = req?.tools ?? [];
  const customTools = tools.filter((tl) => tl.type === 'custom').map((tl) => tl.name);
  const fnTools = pending.toolNames.filter((n) => !customTools.includes(n));
  // what the harness is asking now: the newest user / tool item (Claude Code may put a system message after the prompt)
  const last = req ? ([...req.messages].reverse().find((m) => m.role === 'user' || m.role === 'tool') ?? req.messages[req.messages.length - 1]) : undefined;
  const update = (i: number, patch: Partial<Draft>) => setDrafts(drafts.map((d, j) => (j === i ? { ...d, ...patch } : d)));
  const hasTool = drafts.some((d) => d.kind === 'tool' || d.kind === 'custom');

  async function send(reply: Reply | 'drop') {
    setBusy(true);
    setProblem(null);
    try {
      await answer(pending.id, reply);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  function sendAnswer() {
    const built = fromDrafts(drafts);
    if (built.error) return setProblem(built.error);
    const usage = inputTokens ? { input_tokens: Number(inputTokens) } : undefined;
    void send({ blocks: built.blocks, ...(stop ? { stop } : {}), ...(usage ? { usage } : {}) });
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Badge color="amber">{t('あなたの応答待ち', 'waiting for you')}</Badge>
        <span className="font-semibold">{laneName(pending.lane)}</span>
        <span className="text-slate-500">
          {t(`リクエスト #${pending.turn + 1}`, `request #${pending.turn + 1}`)} · {pending.wire} · <code className="font-mono">{pending.model}</code> · {t(`ツール ${pending.toolNames.length} 個`, `${pending.toolNames.length} tools`)}
        </span>
        {pending.conversation !== 'main' && <Badge color="violet">{pending.conversation}</Badge>}
        <button type="button" className="ml-auto text-indigo-600 hover:text-indigo-800" onClick={() => setShowRequest(!showRequest)}>
          {showRequest ? t('リクエスト全体を閉じる', 'Hide the full request') : t('リクエスト全体を見る', 'Show the full request')}
        </button>
      </div>
      {showRequest && entry ? (
        <div className="max-h-[480px] overflow-y-auto rounded-md border border-slate-200 bg-white p-2">
          <LlmRequestView entry={entry} />
        </div>
      ) : (
        last && (
          <div>
            <div className="mb-1 text-[11px] font-semibold text-slate-500">{t('会話の最後 (いまハーネスがあなたに渡しているもの)', 'The end of the conversation (what the harness is handing you now)')}</div>
            <MessageView m={last} wire={pending.wire} />
          </div>
        )
      )}

      <div className="space-y-2 rounded-md border border-emerald-200 bg-emerald-50/40 p-3">
        <div className="text-xs font-semibold text-emerald-900">{t('あなたの応答 (モデルとして)', 'Your answer (as the model)')}</div>
        {drafts.map((d, i) => (
          <div key={i} className="space-y-1 rounded border border-emerald-200 bg-white p-2">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <select className={inputBase} value={d.kind} onChange={(e) => update(i, { kind: e.target.value as Draft['kind'] })}>
                <option value="text">text</option>
                <option value="tool">{t('ツール呼び出し', 'tool call')}</option>
                {customTools.length > 0 && <option value="custom">{t('custom ツール呼び出し (自由形式)', 'custom tool call (free-form)')}</option>}
                <option value="thinking">thinking</option>
              </select>
              {(d.kind === 'tool' || d.kind === 'custom') && (
                <>
                  <input
                    className={`${inputBase} w-56`}
                    list={`tools-${pending.id}-${d.kind}`}
                    value={d.name}
                    onChange={(e) => {
                      const name = e.target.value;
                      const tool = tools.find((tl) => tl.name === name);
                      update(i, { name, ...(d.kind === 'tool' && tool && (d.body === '{}' || !d.body.trim()) ? { body: template(tool) } : {}) });
                    }}
                    placeholder={t('ツール名', 'tool name')}
                  />
                  <datalist id={`tools-${pending.id}-${d.kind}`}>
                    {(d.kind === 'custom' ? customTools : fnTools).map((n) => (
                      <option key={n} value={n} />
                    ))}
                  </datalist>
                  {d.name && !pending.toolNames.includes(d.name) && <Badge color="red">{t('このリクエストでは宣言されていない', 'not declared in this request')}</Badge>}
                </>
              )}
              <button type="button" className="ml-auto text-slate-400 hover:text-rose-600" onClick={() => setDrafts(drafts.filter((_, j) => j !== i))} title={t('削除', 'Remove')}>
                ×
              </button>
            </div>
            <textarea className={`${inputClass} font-mono`} rows={Math.min(Math.max(d.body.split('\n').length, 2), 14)} spellCheck={false} value={d.body} onChange={(e) => update(i, { body: e.target.value })} />
          </div>
        ))}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Button small variant="secondary" onClick={() => setDrafts([...drafts, { kind: 'text', name: '', body: '' }])}>
            + text
          </Button>
          <Button small variant="secondary" onClick={() => setDrafts([...drafts, { kind: 'tool', name: fnTools[0] ?? '', body: template(tools.find((tl) => tl.name === fnTools[0])) }])}>
            + {t('ツール呼び出し', 'tool call')}
          </Button>
          <Button small variant="ghost" onClick={() => setDrafts(toDrafts(pending.suggestion))}>
            {t('台本の案に戻す', 'Back to the script’s suggestion')}
          </Button>
          <label className="ml-auto flex items-center gap-1">
            usage.input_tokens
            <input className={`${inputBase} w-28`} placeholder={t('自動', 'auto')} value={inputTokens} onChange={(e) => setInputTokens(e.target.value.replace(/[^0-9]/g, ''))} />
          </label>
          <label className="flex items-center gap-1">
            stop
            <select className={inputBase} value={stop} onChange={(e) => setStop(e.target.value as typeof stop)}>
              <option value="">{t('自動', 'auto')}</option>
              <option value="end_turn">end_turn</option>
              <option value="max_tokens">max_tokens</option>
            </select>
          </label>
        </div>
        <div className="text-[11px] text-slate-600">
          {hasTool
            ? t('ツール呼び出しを含む → ハーネスがツールを実行し、結果を付けて次のリクエストを送ってくる', 'Contains a tool call → the harness runs it and sends the next request with the result')
            : t('テキストだけ → ハーネスはこれを最終回答として扱い、ループが終わる', 'Text only → the harness takes this as the final answer and the loop ends')}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={sendAnswer} disabled={busy}>
            {t('この応答を返す', 'Send this answer')} ▶
          </Button>
          <span className="mx-1 text-xs text-slate-400">{t('または', 'or')}</span>
          <select className={inputBase} value={errorIdx} onChange={(e) => setErrorIdx(Number(e.target.value))}>
            {ERRORS.map((er, i) => (
              <option key={er.status} value={i}>
                {er.status} {er.type}
              </option>
            ))}
          </select>
          <Button
            variant="danger"
            small
            disabled={busy}
            onClick={() => {
              const er = ERRORS[errorIdx];
              void send({ blocks: [], error: { status: er.status, type: er.type, message: er.message, ...(er.retryAfter ? { headers: { 'retry-after': er.retryAfter } } : {}) } });
            }}
          >
            {t('エラーを返す', 'Return an error')}
          </Button>
          <Button variant="ghost" small disabled={busy} onClick={() => void send('drop')}>
            {t('接続を切る', 'Drop the connection')}
          </Button>
        </div>
        {problem && <Callout kind="danger">{problem}</Callout>}
      </div>
    </div>
  );
}

/** a floating box on every page while requests wait for you (manual mode) */
export function PendingDock({ hidden }: { hidden?: boolean }) {
  const pending = usePending();
  const [open, setOpen] = useState(true);
  if (hidden || pending.length === 0) return null;
  const first = pending[0];
  return (
    <div className="fixed right-4 bottom-4 z-40 w-[min(720px,calc(100vw-2rem))] rounded-lg border border-amber-300 bg-white shadow-2xl">
      <button type="button" className="flex w-full items-center gap-2 rounded-t-lg bg-amber-100 px-3 py-2 text-left text-sm font-semibold text-amber-950" onClick={() => setOpen(!open)}>
        <span className="h-2 w-2 animate-pulse rounded-full bg-amber-500" />
        {t(`${pending.length} 件のリクエストがあなた (モデル) の応答を待っています`, `${pending.length} request(s) waiting for you (the model)`)}
        <span className="ml-auto text-xs">{open ? '▾' : '▴'}</span>
      </button>
      {open && (
        <div className="max-h-[70vh] overflow-y-auto p-3">
          <ManualComposer key={first.id} pending={first} />
        </div>
      )}
    </div>
  );
}
