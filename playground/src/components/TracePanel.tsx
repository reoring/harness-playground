import { useState } from 'react';
import { LANES } from '../lib/harness';
import { getLang, t, tr, type Text } from '../lib/i18n';
import { clearTrace, entryLabel, useTrace, type TraceEntry } from '../lib/trace';
import { JsonView } from './JsonView';
import { LlmRequestView, LlmResponseView } from './LlmView';
import { Badge, Button, inputClass, StatusBadge } from './ui';

export function Lane({ name }: { name: string }) {
  const lane = LANES[name];
  return <span className={`rounded border px-1 py-px text-[10px] font-medium whitespace-nowrap ${lane?.className ?? 'border-slate-300 bg-white'}`}>{lane ? tr(lane.label) : name}</span>;
}

const time = (ts: number) =>
  new Date(ts).toLocaleTimeString(getLang() === 'ja' ? 'ja-JP' : 'en-US', { hour12: false }) + '.' + String(Math.floor(ts) % 1000).padStart(3, '0');

const KIND_LABEL: Record<TraceEntry['kind'], Text> = {
  http: { ja: '', en: '' },
  incoming: { ja: 'LLM', en: 'LLM' },
  note: { ja: 'メモ', en: 'note' },
};

export function TracePanel({ onClose }: { onClose: () => void }) {
  const entries = useTrace();
  const [filter, setFilter] = useState('');
  const [hideNotes, setHideNotes] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const q = filter.toLowerCase();
  const list = entries
    .filter((e) => !(hideNotes && e.kind === 'note'))
    .filter((e) => !q || `${entryLabel(e)} ${e.from} ${e.to} ${e.request?.url ?? ''}`.toLowerCase().includes(q))
    .slice()
    .reverse();
  return (
    <aside className="relative flex h-full w-[460px] shrink-0 flex-col border-l border-slate-200 bg-white">
      <button
        type="button"
        onClick={onClose}
        title={t('HTTP トレースを閉じる', 'Close the HTTP trace')}
        className="absolute top-1/2 -left-3.5 z-10 flex h-14 w-3.5 -translate-y-1/2 items-center justify-center rounded-l-md border border-r-0 border-slate-300 bg-white text-xs text-slate-500 shadow-sm hover:bg-indigo-50 hover:text-indigo-700"
      >
        ⟩
      </button>
      <div className="flex items-center gap-2 border-b border-slate-200 px-3 py-2">
        <h2 className="text-sm font-semibold whitespace-nowrap text-slate-900">{t('HTTP トレース', 'HTTP trace')}</h2>
        <Badge>{entries.length}</Badge>
        <input className={`${inputClass} font-sans`} placeholder={t('絞り込み', 'Filter')} value={filter} onChange={(e) => setFilter(e.target.value)} />
        <Button variant="ghost" small onClick={() => void clearTrace()}>
          {t('クリア', 'Clear')}
        </Button>
        <Button variant="ghost" small onClick={onClose} title={t('HTTP トレースを閉じる', 'Close the HTTP trace')}>
          ⟩
        </Button>
      </div>
      <label className="flex items-center gap-1.5 border-b border-slate-100 px-3 py-1 text-[11px] text-slate-600">
        <input type="checkbox" checked={hideNotes} onChange={(e) => setHideNotes(e.target.checked)} />
        {t('メモの行 (ツールの実行・起動と終了) を隠す', 'Hide note rows (tool executions, start and exit)')}
      </label>
      <div className="flex-1 overflow-y-auto">
        {list.length === 0 && (
          <p className="p-4 text-xs leading-relaxed text-slate-500">
            {t(
              'まだ通信はありません。左のメニューからハーネスを実行すると、ハーネスが LLM に送ったリクエスト (system prompt・ツール定義・会話の全体) と応答、その間に実行したツールがここに流れます。',
              'No traffic yet. Run a harness from the menu on the left and every request it sends to the LLM (system prompt, tool definitions, the whole conversation), the answers, and the tools it runs in between will show up here.',
            )}
          </p>
        )}
        {list.map((e) => (
          <div key={e.id} className={`flash border-b border-slate-100 ${e.kind === 'note' ? 'bg-amber-50/30' : ''}`}>
            <button type="button" className="w-full px-3 py-2 text-left hover:bg-slate-50" onClick={() => setOpenId(openId === e.id ? null : e.id)}>
              <div className="flex items-center gap-1.5 text-[11px]">
                <span className="font-mono text-slate-400">{time(e.ts)}</span>
                <Lane name={e.from} />
                <span className="text-slate-400">→</span>
                <Lane name={e.to} />
                {tr(KIND_LABEL[e.kind]) && <Badge color={e.kind === 'note' ? 'amber' : 'violet'}>{tr(KIND_LABEL[e.kind])}</Badge>}
                <span className="ml-auto flex items-center gap-1">
                  {e.streaming && <Badge color="amber">{e.llm?.mode === 'manual' ? t('あなたの応答待ち', 'waiting for you') : t('受信中', 'streaming')}</Badge>}
                  {e.kind !== 'note' && !e.streaming && <StatusBadge status={e.response?.status} error={e.error} />}
                  {e.durationMs !== undefined && <span className="text-slate-400">{Math.round(e.durationMs)}ms</span>}
                </span>
              </div>
              <div className="mt-0.5 text-xs font-medium break-words text-slate-800">{entryLabel(e)}</div>
              {e.request && (
                <div className="truncate font-mono text-[10px] text-slate-500">
                  {e.request.method} {e.request.url.replace(/^https?:\/\/[^/]+/, '')} · {(e.request.body?.length ?? 0).toLocaleString('en-US')} B
                </div>
              )}
            </button>
            {openId === e.id && (
              <div className="bg-slate-50 px-3 pt-1 pb-3">
                <TraceDetail entry={e} />
              </div>
            )}
          </div>
        ))}
      </div>
    </aside>
  );
}

function BodyView({ body }: { body: string }) {
  if (!body) return <div className="text-[11px] text-slate-500">{t('(ボディなし)', '(no body)')}</div>;
  try {
    return <JsonView value={JSON.parse(body)} className="max-h-[420px] overflow-y-auto" />;
  } catch {
    return <pre className="max-h-[420px] overflow-auto font-mono text-[11px] break-all whitespace-pre-wrap">{body}</pre>;
  }
}

export function TraceDetail({ entry }: { entry: TraceEntry }) {
  if (entry.llm) {
    return (
      <div className="space-y-3 text-xs">
        <LlmRequestView entry={entry} />
        {entry.error && <div className="rounded bg-rose-50 px-2 py-1 text-rose-800">{entry.error}</div>}
        {entry.response && (
          <div>
            <div className="mb-1 flex items-center gap-2 font-semibold text-slate-600">
              {t('応答', 'Answer')} <StatusBadge status={entry.response.status} />
            </div>
            {entry.response.status === 200 ? <LlmResponseView entry={entry} /> : <BodyView body={entry.response.body} />}
          </div>
        )}
      </div>
    );
  }
  if (entry.kind === 'note') {
    return entry.object !== undefined ? <JsonView value={entry.object} className="max-h-[420px] overflow-y-auto text-[11px]" /> : null;
  }
  const req = entry.request;
  const res = entry.response;
  return (
    <div className="space-y-3 text-xs">
      {req && (
        <div className="space-y-1">
          <div className="font-semibold text-slate-600">{t('リクエスト', 'Request')}</div>
          <div className="font-mono text-[11px] break-all">
            <span className="font-bold">{req.method}</span> {req.url}
          </div>
          {req.body !== undefined && <BodyView body={req.body} />}
        </div>
      )}
      {entry.error && (
        <div className="rounded bg-rose-50 px-2 py-1 text-rose-800">
          {t('通信エラー', 'Network error')}: {entry.error}
        </div>
      )}
      {res && (
        <div className="space-y-1">
          <div className="flex items-center gap-2 font-semibold text-slate-600">
            {t('レスポンス', 'Response')} <StatusBadge status={res.status} /> <span className="font-normal text-slate-500">{res.statusText}</span>
          </div>
          <BodyView body={res.body} />
        </div>
      )}
    </div>
  );
}
