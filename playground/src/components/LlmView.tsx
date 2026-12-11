import { useState, type ReactNode } from 'react';
import { HARNESSES, LANES } from '../lib/harness';
import { t, tr } from '../lib/i18n';
import { approxTokens, blockChars, normalizeEntry, normalizeEntryResponse, systemParts, toolChars, WIRE_LABEL, type NormBlock, type NormMessage, type NormRequest } from '../lib/llm';
import type { TraceEntry } from '../lib/trace';
import { JsonView } from './JsonView';
import { Badge } from './ui';

const fmt = (n: number) => n.toLocaleString('en-US');

/** "12,345 chars (~3,086 tokens)" */
export function Size({ chars }: { chars: number }) {
  return (
    <span className="font-mono text-[11px] text-slate-500" title={t('トークン数は 4 文字 ≒ 1 トークンの目安', 'Tokens estimated as 4 characters ≈ 1 token')}>
      {fmt(chars)} {t('文字', 'chars')} (~{fmt(approxTokens(chars))} tok)
    </span>
  );
}

/** long text, folded after a few lines */
export function LongText({ text, lines = 6, className = '' }: { text: string; lines?: number; className?: string }) {
  const [open, setOpen] = useState(false);
  const all = text.split('\n');
  const long = all.length > lines || text.length > 800;
  const shown = open || !long ? text : all.slice(0, lines).join('\n').slice(0, 800);
  return (
    <div className={className}>
      <pre className="font-mono text-[11px] leading-relaxed break-words whitespace-pre-wrap text-slate-800">{shown}</pre>
      {long && (
        <button type="button" className="mt-0.5 text-[11px] font-semibold text-indigo-600 hover:text-indigo-800" onClick={() => setOpen(!open)}>
          {open ? t('たたむ', 'Fold') : t(`… 続きを表示 (全 ${fmt(text.length)} 文字)`, `… show all (${fmt(text.length)} chars)`)}
        </button>
      )}
    </div>
  );
}

const ROLE_STYLE: Record<string, string> = {
  system: 'border-violet-300 bg-violet-50/60',
  developer: 'border-violet-300 bg-violet-50/60',
  user: 'border-sky-300 bg-sky-50/60',
  assistant: 'border-emerald-300 bg-emerald-50/60',
  tool: 'border-amber-300 bg-amber-50/60',
};

function BlockView({ b }: { b: NormBlock }) {
  if (b.kind === 'text') {
    const reminder = b.text.trimStart().startsWith('<system-reminder>') || b.text.trimStart().startsWith('<environment_context>') || b.text.trimStart().startsWith('# AGENTS.md');
    return (
      <div className={reminder ? 'rounded border border-dashed border-violet-300 bg-white/70 px-2 py-1' : ''}>
        <div className="mb-0.5 flex items-center gap-1.5 text-[10px] text-slate-500">
          text {reminder && <Badge color="violet">{t('ハーネスが差し込んだ文脈', 'context the harness added')}</Badge>}
          {b.cache && <Badge color="amber">cache_control</Badge>}
          <Size chars={b.text.length} />
        </div>
        <LongText text={b.text} />
      </div>
    );
  }
  if (b.kind === 'thinking') {
    return (
      <div className="text-[11px] text-slate-600 italic">
        <span className="font-semibold not-italic">thinking:</span> {b.text}
      </div>
    );
  }
  if (b.kind === 'tool_call') {
    return (
      <div>
        <div className="mb-0.5 flex items-center gap-1.5 text-[10px] text-slate-500">
          {b.custom ? 'custom_tool_call' : 'tool call'} <code className="font-mono text-xs font-bold text-emerald-800">{b.name}</code>
          <span className="font-mono">{b.id}</span>
        </div>
        {typeof b.input === 'string' ? <LongText text={b.input} lines={12} /> : <JsonView value={b.input} className="max-h-64 overflow-y-auto !p-2 text-[11px]" />}
      </div>
    );
  }
  if (b.kind === 'tool_result') {
    return (
      <div>
        <div className="mb-0.5 flex items-center gap-1.5 text-[10px] text-slate-500">
          tool result <span className="font-mono">{b.id}</span>
          {b.isError && <Badge color="red">is_error</Badge>}
          {b.cache && <Badge color="amber">cache_control</Badge>}
          <Size chars={b.text.length} />
        </div>
        <LongText text={b.text} className={b.isError ? 'rounded bg-rose-50 px-1' : ''} />
      </div>
    );
  }
  return (
    <div>
      <div className="mb-0.5 text-[10px] text-slate-500">{b.type}</div>
      <JsonView value={b.raw} className="max-h-48 overflow-y-auto !p-2 text-[11px]" />
    </div>
  );
}

export function MessageView({ m, wire, isNew }: { m: NormMessage; wire: string; isNew?: boolean }) {
  const chars = m.blocks.reduce((n, b) => n + blockChars(b), 0);
  return (
    <div className={`rounded-md border-l-4 px-3 py-2 ${ROLE_STYLE[m.role] ?? 'border-slate-300 bg-slate-50'} ${isNew ? 'ring-2 ring-amber-300' : ''}`}>
      <div className="mb-1 flex items-center gap-2 text-[11px]">
        <span className="font-mono text-slate-400">{wire === 'responses' ? 'input' : 'messages'}[{m.index}]</span>
        <span className="font-semibold text-slate-700">{m.role}</span>
        {isNew && <Badge color="amber">{t('このリクエストで追加', 'new in this request')}</Badge>}
        <span className="ml-auto">
          <Size chars={chars} />
        </span>
      </div>
      <div className="space-y-2">
        {m.blocks.map((b, i) => (
          <BlockView key={i} b={b} />
        ))}
      </div>
    </div>
  );
}

export function SystemPromptView({ req }: { req: NormRequest }) {
  const parts = systemParts(req);
  const total = parts.reduce((n, p) => n + p.text.length, 0);
  return (
    <div className="space-y-2">
      <div className="text-xs text-slate-600">
        {t('合計', 'Total')} <Size chars={total} /> · {t(`${parts.length} か所`, `${parts.length} part(s)`)}
      </div>
      {parts.map((p, i) => (
        <div key={i} className="rounded-md border border-violet-200 bg-violet-50/50 px-3 py-2">
          <div className="mb-1 flex items-center gap-2 text-[11px]">
            <code className="font-mono font-semibold text-violet-800">{p.where}</code>
            {p.cache && <Badge color="amber">cache_control</Badge>}
            <span className="ml-auto">
              <Size chars={p.text.length} />
            </span>
          </div>
          <LongText text={p.text} lines={10} />
        </div>
      ))}
    </div>
  );
}

export function ToolList({ req }: { req: NormRequest }) {
  const [open, setOpen] = useState<string | null>(null);
  const total = req.tools.reduce((n, tl) => n + toolChars(tl), 0);
  return (
    <div className="space-y-1">
      <div className="text-xs text-slate-600">
        {t(`${req.tools.length} 個のツール定義`, `${req.tools.length} tool definitions`)} · <Size chars={total} />
      </div>
      <table className="w-full text-xs">
        <tbody>
          {req.tools.map((tl, i) => (
            <tr key={`${tl.name}-${i}`} className="border-b border-slate-100 align-top">
              <td className="py-1 pr-2">
                <button type="button" className="font-mono font-semibold text-indigo-700 hover:underline" onClick={() => setOpen(open === tl.name ? null : tl.name)}>
                  {tl.name}
                </button>
                <div className="flex gap-1">
                  {tl.type !== 'function' && <Badge color="sky">{tl.type}</Badge>}
                  {tl.deferred && <Badge color="amber">defer_loading</Badge>}
                </div>
              </td>
              <td className="py-1 pr-2 text-slate-600">
                {tl.description.split('\n')[0].slice(0, 160)}
                {open === tl.name && (
                  <div className="mt-1 space-y-1">
                    <LongText text={tl.description} lines={12} />
                    <JsonView value={tl.raw} className="max-h-80 overflow-y-auto !p-2 text-[11px]" />
                  </div>
                )}
              </td>
              <td className="py-1 text-right whitespace-nowrap">
                <Size chars={toolChars(tl)} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type Tab = 'conversation' | 'system' | 'tools' | 'params' | 'raw';

/** everything a harness sent in one LLM request: conversation, system prompt, tools, parameters, raw HTTP */
export function LlmRequestView({ entry, prev, initialTab = 'conversation', extra }: { entry: TraceEntry; prev?: TraceEntry; initialTab?: Tab; extra?: ReactNode }) {
  const [tab, setTab] = useState<Tab>(initialTab);
  const req = normalizeEntry(entry);
  if (!req) return <div className="text-xs text-slate-500">{t('リクエストのボディを読めません', 'Cannot read the request body')}</div>;
  const prevReq = prev ? normalizeEntry(prev) : null;
  const newFrom = prevReq && req.messages.length >= prevReq.messages.length ? prevReq.messages.length : req.messages.length;
  const lane = LANES[entry.from];
  const tabs: Array<{ id: Tab; label: string }> = [
    { id: 'conversation', label: t(`会話 (${req.messages.length})`, `Conversation (${req.messages.length})`) },
    { id: 'system', label: t('システムプロンプト', 'System prompt') },
    { id: 'tools', label: t(`ツール (${req.tools.length})`, `Tools (${req.tools.length})`) },
    { id: 'params', label: t('パラメータとヘッダー', 'Parameters & headers') },
    { id: 'raw', label: t('生の HTTP', 'Raw HTTP') },
  ];
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className={`rounded border px-1.5 py-0.5 text-[11px] font-semibold ${lane?.className ?? ''}`}>{lane ? tr(lane.label) : entry.from}</span>
        <span className="text-slate-400">→</span>
        <Badge color="indigo">{WIRE_LABEL[req.wire]}</Badge>
        <code className="font-mono text-[11px]">{req.model}</code>
        <Size chars={req.bytes} />
        {req.stream && <Badge color="sky">stream</Badge>}
        {entry.llm && entry.llm.conversation !== 'main' && <Badge color="violet">{entry.llm.conversation}</Badge>}
        {extra}
      </div>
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
      {tab === 'conversation' && (
        <div className="space-y-1.5">
          {prevReq && newFrom < req.messages.length && (
            <div className="text-[11px] text-slate-500">
              {t(
                `前のリクエストから増えたのは最後の ${req.messages.length - newFrom} 件。それより前は前回と同じものをもう一度送っている`,
                `Only the last ${req.messages.length - newFrom} item(s) are new since the previous request; everything before them is sent again`,
              )}
            </div>
          )}
          {req.messages.map((m) => (
            <MessageView key={m.index} m={m} wire={req.wire} isNew={!!prevReq && m.index >= newFrom} />
          ))}
        </div>
      )}
      {tab === 'system' && <SystemPromptView req={req} />}
      {tab === 'tools' && <ToolList req={req} />}
      {tab === 'params' && (
        <div className="space-y-2">
          <JsonView value={req.params} className="max-h-80 overflow-y-auto text-[11px]" />
          <table className="w-full font-mono text-[11px]">
            <tbody>
              {Object.entries(entry.request?.headers ?? {}).map(([k, v]) => (
                <tr key={k} className="border-b border-slate-100 align-top">
                  <td className="py-0.5 pr-2 font-semibold whitespace-nowrap">{k}</td>
                  <td className="py-0.5 break-all">{v}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {tab === 'raw' && (
        <pre className="max-h-[520px] overflow-auto rounded bg-slate-900 p-3 font-mono text-[11px] break-all whitespace-pre-wrap text-slate-100">
          {`${entry.request?.method} ${entry.request?.url}\n${Object.entries(entry.request?.headers ?? {})
            .map(([k, v]) => `${k}: ${v}`)
            .join('\n')}\n\n${entry.request?.body ?? ''}`}
        </pre>
      )}
    </div>
  );
}

/** what the model answered: the rebuilt reply, stop reason, usage, and the raw events */
export function LlmResponseView({ entry }: { entry: TraceEntry }) {
  const res = normalizeEntryResponse(entry);
  if (!res) return entry.streaming ? <div className="text-xs text-amber-700">{t('応答を待っています…', 'Waiting for the answer…')}</div> : null;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {res.stopReason && (
          <span>
            stop: <code className="font-mono font-semibold">{res.stopReason}</code>
          </span>
        )}
        {res.usage && <code className="font-mono text-[11px] text-slate-500">usage {JSON.stringify(res.usage)}</code>}
      </div>
      <div className="space-y-2 rounded-md border-l-4 border-emerald-300 bg-emerald-50/60 px-3 py-2">
        {res.blocks.length === 0 && <div className="text-xs text-slate-500">{t('(空の応答)', '(empty answer)')}</div>}
        {res.blocks.map((b, i) => (
          <BlockView key={i} b={b} />
        ))}
      </div>
      {res.isStream && (
        <details className="text-xs">
          <summary className="cursor-pointer font-semibold text-slate-500 hover:text-slate-800">
            {t(`サーバー送信イベント (SSE) ${res.events.length} 件`, `Server-sent events (SSE): ${res.events.length}`)}
          </summary>
          <SseList text={entry.response?.body ?? ''} />
        </details>
      )}
    </div>
  );
}

/** the raw event stream, one row per event */
export function SseList({ text, max = 400 }: { text: string; max?: number }) {
  const frames = text.split(/\n\n+/).filter((f) => f.trim());
  return (
    <div className="mt-1 max-h-96 overflow-auto rounded bg-slate-900 p-2 font-mono text-[10.5px] leading-snug text-slate-100">
      {frames.slice(0, max).map((f, i) => {
        const ev = f.match(/^event: ?(.*)$/m)?.[1];
        const data = f.match(/^data: ?(.*)$/m)?.[1] ?? '';
        return (
          <div key={i} className="border-b border-slate-800 py-0.5 break-all">
            {ev && <span className="text-amber-300">{ev} </span>}
            <span className="text-slate-300">{data.length > 300 ? data.slice(0, 300) + '…' : data}</span>
          </div>
        );
      })}
      {frames.length > max && <div className="text-slate-400">… {frames.length - max} more</div>}
    </div>
  );
}

/** harness name for a lane id */
export const laneName = (lane: string) => (LANES[lane] ? tr(LANES[lane].label) : (Object.values(HARNESSES).find((h) => h.lane === lane)?.name ?? lane));
