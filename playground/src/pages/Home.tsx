import { Callout, CopyButton, Page, Section } from '../components/ui';
import { config } from '../lib/config';
import { MODE_INFO, setGateway, useGateway } from '../lib/gateway';
import { HARNESS_IDS, HARNESSES, terminalCommand } from '../lib/harness';
import { t, tr, type Text } from '../lib/i18n';
import { Link } from '../lib/router';
import type { GatewayMode } from '../lib/trace';

const ORDER: Array<{ to: string; label: Text; why: Text }> = [
  { to: '/loop', label: { ja: 'ループを 1 周ずつ見る', en: 'The loop, turn by turn' }, why: { ja: '1 周 = 1 回の HTTP リクエスト。毎回会話の全部を送り直す', en: 'One turn = one HTTP request; the whole conversation is sent every time' } },
  { to: '/you-are-the-model', label: { ja: 'あなたがモデル', en: 'You are the model' }, why: { ja: 'ハーネスが待っているリクエストに自分で答える', en: 'Answer the waiting request yourself' } },
  { to: '/system-prompt', label: { ja: 'システムプロンプト', en: 'System prompt' }, why: { ja: '50 KB のうち何が指示で、何が環境の情報か', en: 'Which part of 50 KB is instructions and which is environment' } },
  { to: '/tools', label: { ja: 'ツールの定義と結果', en: 'Tool definitions and results' }, why: { ja: '同じ「読む・直す」の 3 通りの形と、結果の返し方', en: 'Three shapes of “read” and “edit”, and how results come back' } },
  { to: '/permissions', label: { ja: '権限・サンドボックス・フック', en: 'Permissions, sandbox and hooks' }, why: { ja: '拒否はモデルへの tool_result になる', en: 'A refusal is just a tool result for the model' } },
  { to: '/context', label: { ja: 'コンテキスト・キャッシュ・要約', en: 'Context, caching and compaction' }, why: { ja: '会話が長くなったときにハーネスがすること', en: 'What harnesses do when the conversation grows' } },
  { to: '/mini', label: { ja: '最小のハーネス', en: 'A minimal harness' }, why: { ja: '同じループを約 100 行で', en: 'The same loop in about 100 lines' } },
];

/** the anatomy of a harness, drawn once */
function Anatomy() {
  const box = 'fill-white stroke-slate-300';
  return (
    <svg viewBox="0 0 860 300" className="h-auto w-full max-w-[860px] font-sans text-slate-700" role="img" aria-label={t('ハーネスの構成図', 'Anatomy of a harness')}>
      <defs>
        <marker id="home-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0,0 L10,5 L0,10 z" fill="#64748b" />
        </marker>
      </defs>
      {/* you */}
      <rect x="10" y="120" width="110" height="56" rx="8" className={box} />
      <text x="65" y="145" textAnchor="middle" fontSize="13" fontWeight="600">
        {t('あなた', 'You')}
      </text>
      <text x="65" y="163" textAnchor="middle" fontSize="11" fill="#64748b">
        {t('プロンプト', 'a prompt')}
      </text>
      <line x1="120" y1="148" x2="182" y2="148" stroke="#64748b" strokeWidth="1.5" markerEnd="url(#home-arrow)" />
      {/* harness */}
      <rect x="185" y="40" width="300" height="220" rx="12" fill="#eef2ff" stroke="#a5b4fc" />
      <text x="335" y="64" textAnchor="middle" fontSize="14" fontWeight="700" fill="#3730a3">
        {t('ハーネス (Claude Code / Codex / pi)', 'Harness (Claude Code / Codex / pi)')}
      </text>
      <rect x="205" y="80" width="260" height="66" rx="8" className={box} />
      <text x="335" y="100" textAnchor="middle" fontSize="12" fontWeight="600">
        {t('毎回のリクエストを組み立てる', 'builds every request')}
      </text>
      <text x="335" y="118" textAnchor="middle" fontSize="11" fill="#475569">
        {t('システムプロンプト + ツール定義', 'system prompt + tool definitions')}
      </text>
      <text x="335" y="134" textAnchor="middle" fontSize="11" fill="#475569">
        {t('+ これまでの会話の全部', '+ the whole conversation so far')}
      </text>
      <rect x="205" y="160" width="125" height="84" rx="8" className={box} />
      <text x="267" y="182" textAnchor="middle" fontSize="12" fontWeight="600">
        {t('ツールを実行', 'runs tools')}
      </text>
      <text x="267" y="200" textAnchor="middle" fontSize="11" fill="#475569">
        {t('権限・サンドボックス', 'permissions, sandbox')}
      </text>
      <text x="267" y="216" textAnchor="middle" fontSize="11" fill="#475569">
        {t('フック', 'hooks')}
      </text>
      <rect x="340" y="160" width="125" height="84" rx="8" className={box} />
      <text x="402" y="182" textAnchor="middle" fontSize="12" fontWeight="600">
        {t('会話を保つ', 'keeps the log')}
      </text>
      <text x="402" y="200" textAnchor="middle" fontSize="11" fill="#475569">
        {t('セッションファイル', 'session file')}
      </text>
      <text x="402" y="216" textAnchor="middle" fontSize="11" fill="#475569">
        {t('要約 (compaction)', 'compaction')}
      </text>
      {/* LLM */}
      <line x1="485" y1="105" x2="583" y2="105" stroke="#64748b" strokeWidth="1.5" markerEnd="url(#home-arrow)" />
      <text x="534" y="97" textAnchor="middle" fontSize="11" fill="#475569">
        {t('HTTP リクエスト', 'HTTP request')}
      </text>
      <line x1="585" y1="130" x2="487" y2="130" stroke="#64748b" strokeWidth="1.5" strokeDasharray="5 4" markerEnd="url(#home-arrow)" />
      <text x="534" y="146" textAnchor="middle" fontSize="11" fill="#475569">
        {t('テキスト or ツール呼び出し', 'text or tool calls')}
      </text>
      <rect x="588" y="70" width="262" height="90" rx="10" fill="#fefce8" stroke="#fde047" />
      <text x="719" y="94" textAnchor="middle" fontSize="13" fontWeight="700" fill="#854d0e">
        {t('LLM ゲートウェイ (playground)', 'LLM gateway (playground)')}
      </text>
      <text x="719" y="114" textAnchor="middle" fontSize="11" fill="#713f12">
        {t('全リクエストを記録して答える:', 'records every request and answers:')}
      </text>
      <text x="719" y="132" textAnchor="middle" fontSize="11" fill="#713f12">
        {t('台本 / 手動 (あなた) / 本物の API', 'script / manual (you) / real API')}
      </text>
      {/* workspace */}
      <line x1="267" y1="244" x2="267" y2="276" stroke="#64748b" strokeWidth="1.5" markerEnd="url(#home-arrow)" />
      <text x="275" y="292" fontSize="11" fill="#475569">
        {t('ワークスペース /home/node/work/calc (テストが 1 本落ちる)', 'workspace /home/node/work/calc (one failing test)')}
      </text>
      {/* extensions */}
      <rect x="588" y="186" width="262" height="58" rx="10" fill="#f0fdf4" stroke="#86efac" />
      <text x="719" y="208" textAnchor="middle" fontSize="12" fontWeight="600" fill="#166534">
        {t('外から足すもの', 'what you plug in')}
      </text>
      <text x="719" y="226" textAnchor="middle" fontSize="11" fill="#166534">
        {t('CLAUDE.md / AGENTS.md · スキル · MCP', 'CLAUDE.md / AGENTS.md · skills · MCP')}
      </text>
      <line x1="586" y1="215" x2="467" y2="190" stroke="#86efac" strokeWidth="1.5" markerEnd="url(#home-arrow)" />
    </svg>
  );
}

export function Home() {
  const gateway = useGateway();
  return (
    <Page
      title="Harness Playground"
      lead={t(
        'Claude Code・Codex CLI・pi のようなコーディングエージェントの「ハーネス」が、LLM に何を送り、返ってきたものをどう実行しているかを、本物を動かして確かめる playground です。3 つのハーネスはコンテナの中で実際に動き、LLM へのリクエストはすべて playground のゲートウェイを通って右の HTTP トレースに残ります。',
        'A playground for seeing how coding-agent harnesses such as Claude Code, Codex CLI and pi work: what they send to the LLM and how they act on what comes back. The three harnesses really run in a container, and every request they make to the LLM goes through the playground’s gateway and shows up in the HTTP trace on the right.',
      )}
    >
      <Section title={t('接続情報', 'Connection info')}>
        <table className="w-full text-sm">
          <tbody className="[&_td]:border-b [&_td]:border-slate-100 [&_td]:py-1.5 [&_td]:pr-3 [&_td]:align-top">
            <tr>
              <td className="font-semibold whitespace-nowrap">Playground UI</td>
              <td className="font-mono text-xs">{config.playgroundUrl || 'http://localhost:3200'}</td>
              <td className="text-xs text-slate-600">{t('この画面。127.0.0.1 でだけ待ち受ける', 'This screen. Listens on 127.0.0.1 only')}</td>
            </tr>
            <tr>
              <td className="font-semibold whitespace-nowrap">{t('LLM ゲートウェイ', 'LLM gateway')}</td>
              <td className="font-mono text-xs">{config.gatewayUrl}</td>
              <td className="text-xs text-slate-600">
                {t(
                  'コンテナ内のハーネスが使う URL (/anthropic/v1/messages, /openai/v1/responses, /openai/v1/chat/completions)。ホストには公開していない',
                  'The URL the harnesses in the container use (/anthropic/v1/messages, /openai/v1/responses, /openai/v1/chat/completions). Not published on the host',
                )}
              </td>
            </tr>
            {HARNESS_IDS.map((h) => (
              <tr key={h}>
                <td className="font-semibold whitespace-nowrap">
                  {HARNESSES[h].name} <span className="font-mono text-xs font-normal text-slate-500">{config.versions[h]}</span>
                </td>
                <td className="font-mono text-xs">
                  {terminalCommand(h)} <CopyButton text={terminalCommand(h)} />
                </td>
                <td className="text-xs text-slate-600">{t('自分のターミナルで対話的に使う (ここからのリクエストもトレースに出る)', 'Use it interactively in your own terminal (its requests show up in the trace too)')}</td>
              </tr>
            ))}
            <tr>
              <td className="font-semibold whitespace-nowrap">{t('API キー', 'API keys')}</td>
              <td className="font-mono text-xs">sk-ant-playground-dummy / playground-dummy-key</td>
              <td className="text-xs text-slate-600">
                {t('ハーネスが持っているのはダミーの鍵だけ。本物の鍵 (任意) は .env に書き、playground のコンテナだけが持つ。', 'The harnesses only hold dummy keys. Real keys (optional) go in .env and stay in the playground container.')}{' '}
                {t('本物の API への中継:', 'Relay to the real API:')} Anthropic {config.passthrough.anthropic ? '✓' : '—'} · OpenAI {config.passthrough.openai ? '✓' : '—'}
              </td>
            </tr>
          </tbody>
        </table>
      </Section>

      <Section title={t('ハーネスの正体', 'What a harness is')}>
        <Anatomy />
        <p className="text-sm leading-relaxed text-slate-700">
          {t(
            'LLM 自体はテキストを返すだけで、ファイルも読めず、前回のことも覚えていません。ハーネスは「システムプロンプト・使えるツールの定義・これまでの会話の全部」を毎回 LLM に送り、返ってきたツール呼び出しを自分で実行し、結果を会話に足してもう一度送ります。ツール呼び出しがない答えが返ってきたら終わりです。権限の確認、サンドボックス、要約、セッションの保存、サブエージェント、MCP は、すべてこのループの周りにハーネスが足している仕組みです。',
            'The LLM itself only returns text: it cannot read files and remembers nothing between requests. Each time, the harness sends the system prompt, the definitions of the tools it offers and the whole conversation so far; it runs the tool calls that come back itself, appends the results and sends again, until an answer comes back with no tool call. Permission checks, sandboxes, summarization, saved sessions, sub-agents and MCP are all things the harness adds around this loop.',
          )}
        </p>
      </Section>

      <Section title={t('登場人物', 'The cast')}>
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-slate-200 text-left text-slate-500">
              <th className="py-1 pr-2">{t('ハーネス', 'Harness')}</th>
              <th className="py-1 pr-2">{t('npm パッケージ / ライセンス', 'npm package / license')}</th>
              <th className="py-1 pr-2">{t('実体', 'Runtime')}</th>
              <th className="py-1 pr-2">{t('LLM との通信', 'Talks to the LLM with')}</th>
              <th className="py-1">{t('特徴', 'In short')}</th>
            </tr>
          </thead>
          <tbody>
            {HARNESS_IDS.map((h) => (
              <tr key={h} className="border-b border-slate-100 align-top">
                <td className="py-1.5 pr-2">
                  <span className={`rounded border px-1.5 py-0.5 font-semibold ${HARNESSES[h].color}`}>{HARNESSES[h].name}</span>
                  <div className="mt-1 font-mono text-[11px] text-slate-500">{config.versions[h]}</div>
                </td>
                <td className="py-1.5 pr-2 font-mono text-[11px]">
                  {HARNESSES[h].npm}
                  <div className="font-sans text-slate-500">{HARNESSES[h].license}</div>
                </td>
                <td className="py-1.5 pr-2">{tr(HARNESSES[h].runtime)}</td>
                <td className="py-1.5 pr-2">{tr(HARNESSES[h].wire)}</td>
                <td className="py-1.5 text-slate-600">{tr(HARNESSES[h].summary)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      <Section title={t('LLM の応答は 3 通りから選べる', 'Three ways to answer as the LLM')}>
        <div className="grid gap-2 md:grid-cols-3">
          {(['script', 'manual', 'passthrough'] as GatewayMode[]).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => void setGateway({ mode: m })}
              className={`rounded-md border p-3 text-left text-sm ${gateway.mode === m ? 'border-indigo-400 bg-indigo-50 ring-2 ring-indigo-200' : 'border-slate-200 bg-white hover:border-slate-300'}`}
            >
              <div className="font-semibold text-slate-900">
                {tr(MODE_INFO[m].label)} {gateway.mode === m && <span className="text-xs text-indigo-600">✓</span>}
              </div>
              <div className="mt-1 text-xs text-slate-600">{tr(MODE_INFO[m].hint)}</div>
            </button>
          ))}
        </div>
        <p className="text-xs text-slate-600">
          {t(
            'ヘッダーの「LLM の応答」でも切り替えられます。各ページの実行ボタンの横でも、その実行だけの応答のしかたを選べます。台本は、ハーネスごとに違うツール名と引数の形に合わせて同じ手順を答えます。',
            'You can also switch with “LLM answers” in the header, and choose per run next to each page’s Run button. The script answers the same steps in whatever tool names and argument shapes each harness declares.',
          )}
        </p>
        <label className="flex flex-wrap items-center gap-2 text-xs text-slate-700">
          {t('自分のターミナルから使うときの台本:', 'Script for your own terminal sessions:')}
          <select className="rounded border border-slate-300 px-2 py-1 text-xs" value={gateway.scenario} onChange={(e) => void setGateway({ scenario: e.target.value })}>
            {gateway.scenarios.map((s) => (
              <option key={s.id} value={s.id}>
                {tr(s.title)}
              </option>
            ))}
          </select>
        </label>
      </Section>

      <Section title={t('おすすめの順番', 'Suggested order')}>
        <ol className="list-decimal space-y-1.5 pl-5 text-sm">
          {ORDER.map((o) => (
            <li key={o.to}>
              <Link to={o.to} className="font-semibold text-indigo-700 hover:underline">
                {tr(o.label)}
              </Link>{' '}
              <span className="text-slate-600">— {tr(o.why)}</span>
            </li>
          ))}
        </ol>
      </Section>

      <Callout kind="tip" title={t('元に戻すには', 'To start over')}>
        {t(
          <>
            デモのリポジトリ・ハーネスの設定ファイル・セッションファイルは <Link to="/inspect/workspace" className="text-indigo-700 underline">ワークスペースとファイル</Link> から seed の状態に戻せます。<code>docker compose down</code> をすれば全部が初期状態に戻ります (ハーネスのコンテナはボリュームを持ちません)。
          </>,
          <>
            Restore the demo repository, the harness config files and the session files from <Link to="/inspect/workspace" className="text-indigo-700 underline">Workspace and files</Link>. <code>docker compose down</code> resets everything (the harness container has no volumes).
          </>,
        )}
      </Callout>
    </Page>
  );
}
