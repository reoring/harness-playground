import { useEffect, useState, type ComponentType } from 'react';
import { PendingDock } from './components/ManualComposer';
import { TracePanel } from './components/TracePanel';
import { Badge } from './components/ui';
import { MODE_INFO, setGateway, useGateway, usePending } from './lib/gateway';
import { setLang, t, tr, useLang, type Lang, type Text } from './lib/i18n';
import { Link, useLocation } from './lib/router';
import { useTrace, type GatewayMode } from './lib/trace';
import { Context } from './pages/Context';
import { Errors } from './pages/Errors';
import { Headless } from './pages/Headless';
import { Home } from './pages/Home';
import { Instructions } from './pages/Instructions';
import { Loop } from './pages/Loop';
import { Mcp } from './pages/Mcp';
import { Mini } from './pages/Mini';
import { Permissions } from './pages/Permissions';
import { Requests } from './pages/Requests';
import { Sessions } from './pages/Sessions';
import { Subagents } from './pages/Subagents';
import { SystemPrompt } from './pages/SystemPrompt';
import { Tools } from './pages/Tools';
import { Wire } from './pages/Wire';
import { Workspace } from './pages/Workspace';
import { YouAreTheModel } from './pages/YouAreTheModel';

type NavItem = { to: string; label: Text; page: ComponentType };

const NAV: Array<{ title: Text; items: NavItem[] }> = [
  { title: { ja: 'はじめに', en: 'Start here' }, items: [{ to: '/', label: { ja: 'この playground について', en: 'About this playground' }, page: Home }] },
  {
    title: { ja: 'エージェントループ', en: 'The agent loop' },
    items: [
      { to: '/loop', label: { ja: 'ループを 1 周ずつ見る', en: 'The loop, turn by turn' }, page: Loop },
      { to: '/you-are-the-model', label: { ja: 'あなたがモデル', en: 'You are the model' }, page: YouAreTheModel },
      { to: '/wire', label: { ja: 'ワイヤ形式とストリーミング', en: 'Wire formats and streaming' }, page: Wire },
      { to: '/errors', label: { ja: 'API エラーと再試行', en: 'API errors and retries' }, page: Errors },
    ],
  },
  {
    title: { ja: 'ハーネスが送っているもの', en: 'What the harness sends' },
    items: [
      { to: '/system-prompt', label: { ja: 'システムプロンプト', en: 'System prompt' }, page: SystemPrompt },
      { to: '/tools', label: { ja: 'ツールの定義と結果', en: 'Tool definitions and results' }, page: Tools },
      { to: '/instructions', label: { ja: 'CLAUDE.md・AGENTS.md・スキル', en: 'CLAUDE.md, AGENTS.md and skills' }, page: Instructions },
      { to: '/context', label: { ja: 'コンテキスト・キャッシュ・要約', en: 'Context, caching and compaction' }, page: Context },
    ],
  },
  {
    title: { ja: 'ハーネスがすること', en: 'What the harness does' },
    items: [
      { to: '/permissions', label: { ja: '権限・サンドボックス・フック', en: 'Permissions, sandbox and hooks' }, page: Permissions },
      { to: '/subagents', label: { ja: 'サブエージェント', en: 'Sub-agents' }, page: Subagents },
      { to: '/mcp', label: { ja: 'MCP とツールの遅延読み込み', en: 'MCP and deferred tools' }, page: Mcp },
      { to: '/sessions', label: { ja: 'セッションと再開', en: 'Sessions and resume' }, page: Sessions },
      { to: '/headless', label: { ja: '組み込み (JSON 出力)', en: 'Embedding (JSON output)' }, page: Headless },
    ],
  },
  { title: { ja: '自作する', en: 'Build your own' }, items: [{ to: '/mini', label: { ja: '最小のハーネス', en: 'A minimal harness' }, page: Mini }] },
  {
    title: { ja: 'インスペクター', en: 'Inspectors' },
    items: [
      { to: '/inspect/requests', label: { ja: 'LLM リクエスト', en: 'LLM requests' }, page: Requests },
      { to: '/inspect/workspace', label: { ja: 'ワークスペースとファイル', en: 'Workspace and files' }, page: Workspace },
    ],
  },
];

const ROUTES: Record<string, ComponentType> = Object.fromEntries(NAV.flatMap((s) => s.items.map((i) => [i.to, i.page])));

const TRACE_KEY = 'harness-playground.trace-open';

function Status() {
  const [status, setStatus] = useState<{ runner: boolean } | null>(null);
  useEffect(() => {
    let alive = true;
    const check = () =>
      fetch('/api/status')
        .then((r) => r.json() as Promise<{ runner: boolean }>)
        .then((s) => alive && setStatus(s))
        .catch(() => alive && setStatus({ runner: false }));
    void check();
    const timer = setInterval(() => void check(), 10000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  return (
    <span className="flex items-center gap-1.5 text-xs whitespace-nowrap text-slate-300" title={t('ハーネスのコンテナの runner (10 秒ごと)', 'The runner in the harness container (every 10 s)')}>
      <span className={`h-2 w-2 rounded-full ${status === null ? 'bg-slate-500' : status.runner ? 'bg-emerald-400' : 'bg-rose-500'}`} />
      {status === null ? t('確認中', 'checking') : status.runner ? t('ハーネス: 準備完了', 'harnesses ready') : t('ハーネスのコンテナに接続できません', 'harness container unreachable')}
    </span>
  );
}

/** the gateway's answering mode, switchable from every page */
function ModeSwitch() {
  const gateway = useGateway();
  const pending = usePending();
  return (
    <span className="flex items-center gap-1.5 text-[11px]" title={tr(MODE_INFO[gateway.mode].hint)}>
      <span className="text-slate-400">{t('LLM の応答', 'LLM answers')}</span>
      <span className="flex overflow-hidden rounded border border-slate-600">
        {(['script', 'manual', 'passthrough'] as GatewayMode[]).map((m) => (
          <button
            key={m}
            type="button"
            onClick={() => void setGateway({ mode: m })}
            aria-pressed={gateway.mode === m}
            title={tr(MODE_INFO[m].hint)}
            className={`px-2 py-0.5 whitespace-nowrap ${gateway.mode === m ? (m === 'passthrough' ? 'bg-rose-500' : m === 'manual' ? 'bg-amber-500' : 'bg-indigo-500') + ' font-semibold text-white' : 'text-slate-300 hover:bg-slate-700'}`}
          >
            {tr(MODE_INFO[m].label)}
            {m === 'manual' && pending.length > 0 && <span className="ml-1 rounded bg-white/90 px-1 text-amber-700">{pending.length}</span>}
          </button>
        ))}
      </span>
    </span>
  );
}

const LANGS: Array<{ lang: Lang; label: string }> = [
  { lang: 'ja', label: '日本語' },
  { lang: 'en', label: 'English' },
];

function LangSwitch({ lang }: { lang: Lang }) {
  return (
    <span className="flex overflow-hidden rounded border border-slate-600 text-[11px]" role="group" aria-label="Language">
      {LANGS.map((l) => (
        <button
          key={l.lang}
          type="button"
          onClick={() => setLang(l.lang)}
          aria-pressed={lang === l.lang}
          className={`px-2 py-0.5 ${lang === l.lang ? 'bg-indigo-500 font-semibold text-white' : 'text-slate-300 hover:bg-slate-700'}`}
        >
          {l.label}
        </button>
      ))}
    </span>
  );
}

export function App() {
  const lang = useLang();
  const { path } = useLocation();
  const Page = ROUTES[path] ?? Home;
  const [traceOpen, setTraceOpen] = useState(() => localStorage.getItem(TRACE_KEY) !== '0');
  const trace = useTrace();

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const toggleTrace = (open: boolean) => {
    setTraceOpen(open);
    localStorage.setItem(TRACE_KEY, open ? '1' : '0');
  };

  return (
    <div className="flex h-full flex-col">
      <header className="flex h-12 shrink-0 items-center gap-4 bg-slate-900 px-4 text-white">
        <Link to="/" className="flex items-center gap-2 font-semibold whitespace-nowrap">
          <span>🧰</span> Harness Playground
        </Link>
        <Status />
        <nav className="ml-auto flex items-center gap-4 text-xs">
          <ModeSwitch />
          <Link to="/inspect/requests" className="whitespace-nowrap hover:text-indigo-300">
            {t('LLM リクエスト', 'LLM requests')}
          </Link>
          <button
            type="button"
            aria-pressed={traceOpen}
            title={traceOpen ? t('HTTP トレースを閉じる', 'Close the HTTP trace') : t('HTTP トレースを開く', 'Open the HTTP trace')}
            className={`flex items-center gap-1.5 rounded px-2 py-1 whitespace-nowrap ${traceOpen ? 'bg-white/15 text-white' : 'text-slate-300 hover:bg-white/10 hover:text-white'}`}
            onClick={() => toggleTrace(!traceOpen)}
          >
            {t('HTTP トレース', 'HTTP trace')} <Badge color="indigo">{trace.length}</Badge>
            <span aria-hidden>{traceOpen ? '⟩' : '⟨'}</span>
          </button>
          <LangSwitch lang={lang} />
        </nav>
      </header>
      <div className="flex min-h-0 flex-1">
        <aside className="w-60 shrink-0 overflow-y-auto border-r border-slate-200 bg-white py-4">
          {NAV.map((section) => (
            <div key={section.title.en} className="mb-4">
              <div className="px-4 pb-1 text-[11px] font-semibold tracking-wide text-slate-400 uppercase">{tr(section.title)}</div>
              {section.items.map((item) => (
                <Link
                  key={item.to}
                  to={item.to}
                  className={`block px-4 py-1.5 text-sm ${path === item.to ? 'border-r-2 border-indigo-600 bg-indigo-50 font-semibold text-indigo-700' : 'text-slate-700 hover:bg-slate-50'}`}
                >
                  {tr(item.label)}
                </Link>
              ))}
            </div>
          ))}
        </aside>
        <main className="min-w-0 flex-1 overflow-y-auto">
          <Page key={path} />
        </main>
        {traceOpen ? (
          <TracePanel onClose={() => toggleTrace(false)} />
        ) : (
          <button
            type="button"
            onClick={() => toggleTrace(true)}
            title={t('HTTP トレースを開く', 'Open the HTTP trace')}
            className="flex w-9 shrink-0 flex-col items-center gap-2 border-l border-slate-200 bg-white py-3 text-slate-600 hover:bg-indigo-50 hover:text-indigo-700"
          >
            <span aria-hidden className="text-sm">
              ⟨
            </span>
            <span className="text-xs font-semibold whitespace-nowrap [writing-mode:vertical-rl]">{t('HTTP トレース', 'HTTP trace')}</span>
            <Badge color="indigo">{trace.length}</Badge>
          </button>
        )}
      </div>
      <PendingDock hidden={path === '/you-are-the-model'} />
    </div>
  );
}
