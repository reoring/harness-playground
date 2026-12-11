import { useEffect, useState } from 'react';
import { JsonView } from '../components/JsonView';
import { RunConsole, type RunContext } from '../components/RunConsole';
import { ResultSummary } from '../components/ResultSummary';
import { Badge, Button, Callout, Expectation, Page, Related, Step } from '../components/ui';
import { MCP_SERVER_PATH, type HarnessId } from '../lib/harness';
import { t, tr, type Text } from '../lib/i18n';
import { normalizeEntry, normalizeEntryResponse, systemParts, toolChars, type NormRequest } from '../lib/llm';
import { deletePath, readText, writeFile } from '../lib/workspace';

const TOOL = 'mcp__weather__get_weather';
const NEEDLE = 'mcp__weather';
const PI_MCP = '~/.pi/agent/mcp.json';
const LOG = '~/.playground/weather-mcp.log';
const MCP_JSON = JSON.stringify({ mcpServers: { weather: { command: 'node', args: [MCP_SERVER_PATH] } } }, null, 2);
const fmt = (n: number) => n.toLocaleString('en-US');

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

/** every place the text occurs in a request (system prompt, messages, other tools' descriptions), with a little context */
function mentions(req: NormRequest, needle: string): Array<{ where: string; snippet: string }> {
  const out: Array<{ where: string; snippet: string }> = [];
  const add = (where: string, text: string) => {
    let i = text.indexOf(needle);
    for (let k = 0; i >= 0 && k < 3; k++) {
      out.push({ where, snippet: (i > 120 ? '…' : '') + text.slice(Math.max(0, i - 120), i + needle.length + 120) + (i + needle.length + 120 < text.length ? '…' : '') });
      i = text.indexOf(needle, i + needle.length + 120);
    }
  };
  for (const p of systemParts(req)) add(p.where, p.text);
  for (const m of req.messages) {
    if (m.role === 'system' || m.role === 'developer') continue;
    for (const b of m.blocks) {
      if (b.kind === 'text' || b.kind === 'tool_result') add(`messages[${m.index}] ${m.role}`, b.text);
      else if (b.kind === 'other') add(`messages[${m.index}] ${b.type}`, JSON.stringify(b.raw));
    }
  }
  for (const tl of req.tools) if (tl.name !== TOOL) add(`tools: ${tl.name}`, tl.description);
  return out;
}

const RELATED_TOOL = /mcp|codemode|tool_search|ToolSearch|DeferredToolPlaceholder/i;

// ── pi reads ~/.pi/agent/mcp.json (Claude Code and Codex get the server on the command line)

function PiMcpPanel({ enabled, onEnabled, version }: { enabled: boolean; onEnabled: (v: boolean) => void; version: number }) {
  const [content, setContent] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let alive = true;
    void readText(PI_MCP).then(
      (c) => alive && setContent(c),
      () => alive && setContent(null),
    );
    return () => {
      alive = false;
    };
  }, [version, reload]);
  return (
    <div className="space-y-1.5 rounded border border-sky-200 bg-sky-50/40 p-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold text-slate-700">pi:</span>
        <code className="font-mono">{PI_MCP}</code>
        {content === undefined ? '…' : content === null ? <Badge color="slate">{t('なし (シードの状態)', 'absent (seed state)')}</Badge> : <Badge color="amber">{t('あり', 'present')}</Badge>}
        <label className="flex items-center gap-1 text-slate-700">
          <input type="checkbox" checked={enabled} onChange={(e) => onEnabled(e.target.checked)} />
          {t('pi の実行前に書く (外すと消す)', 'write it before a pi run (untick: delete)')}
        </label>
        {content && (
          <Button
            small
            variant="secondary"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void deletePath(PI_MCP)
                .catch(() => undefined)
                .finally(() => {
                  setBusy(false);
                  setReload((n) => n + 1);
                });
            }}
          >
            {t('消してシードに戻す', 'Delete (back to seed)')}
          </Button>
        )}
      </div>
      <pre className="rounded bg-slate-900 p-2 font-mono text-[11px] text-slate-100">{content ?? MCP_JSON}</pre>
      {content === null && <div className="text-[11px] text-slate-500">{t('↑ 実行前にこの内容で作られます', '↑ created with this content before the run')}</div>}
    </div>
  );
}

// ── step 1: where does the MCP tool show up in the first request?

function McpWhere({ ctx }: { ctx: RunContext }) {
  const first = ctx.calls[0];
  const req = first ? normalizeEntry(first) : null;
  if (!req) return null;
  const inTools = req.tools.some((tl) => tl.name === TOOL);
  const related = req.tools.filter((tl) => RELATED_TOOL.test(tl.name));
  const found = mentions(req, NEEDLE);
  const toolTotal = req.tools.reduce((n, tl) => n + toolChars(tl), 0);
  const deferred = !inTools && found.length > 0;
  return (
    <div className="space-y-2">
      <div className="rounded border border-slate-200 bg-white p-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <code className="font-mono">{TOOL}</code>
          <span className="text-slate-600">{t('tools[] にあるか:', 'in tools[]:')}</span>
          <Badge color={inTools ? 'amber' : 'green'}>{inTools ? t('ある', 'yes') : t('ない', 'no')}</Badge>
          <span className="ml-auto text-slate-500">
            {t(`ツール定義 ${req.tools.length} 個、合計`, `${req.tools.length} tool definitions, total`)} {fmt(toolTotal)} {t('文字', 'chars')}
          </span>
        </div>
        {related.length > 0 && (
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <span className="text-slate-600">{t('探す・呼ぶためのツール:', 'Tools for finding / calling:')}</span>
            {related.map((tl) => (
              <span key={tl.name} className="flex items-center gap-0.5">
                <code className="font-mono text-[11px] text-indigo-700">{tl.name}</code>
                {tl.deferred && <Badge color="amber">defer_loading</Badge>}
              </span>
            ))}
          </div>
        )}
      </div>
      <div className="space-y-1">
        <div className="text-xs font-semibold text-slate-600">
          {t(`「${NEEDLE}」が文章として出てくる場所 (${found.length})`, `Where “${NEEDLE}” appears as text (${found.length})`)}
        </div>
        {found.map((f, i) => (
          <div key={i} className="rounded border border-violet-200 bg-violet-50/50 px-2 py-1">
            <code className="font-mono text-[11px] font-semibold text-violet-800">{f.where}</code>
            <pre className="mt-0.5 font-mono text-[11px] break-words whitespace-pre-wrap text-slate-700">
              {f.snippet.split(NEEDLE).map((part, j, all) => (
                <span key={j}>
                  {part}
                  {j < all.length - 1 && <mark className="bg-amber-200">{NEEDLE}</mark>}
                </span>
              ))}
            </pre>
          </div>
        ))}
      </div>
      {ctx.run && ctx.run.status !== 'running' && (
        <ResultSummary
          ok={deferred}
          expectOk
          outcome={
            inTools
              ? t('定義ごと tools[] に入っている (遅延されていない)', 'the full definition is in tools[] (not deferred)')
              : found.length
                ? t('tools[] にはなく、名前だけが文章に出てくる (遅延読み込み)', 'not in tools[]; only its name appears in text (deferred)')
                : t('どこにも出てこない (MCP サーバーが付いていない?)', 'it appears nowhere (is the MCP server attached?)')
          }
        >
          {t(
            <>
              モデルが最初に知るのは <strong>名前</strong> だけです (Claude Code ではツール名、Codex と pi ではサーバーの名前空間 mcp__weather)。引数の形 (スキーマ) と説明はまだ送られていません。「weather MCP サーバーを付ける」を外して実行し直すと、ツールの数とリクエストの大きさの違いが見られます。
            </>,
            <>
              At first the model only learns a <strong>name</strong> (the tool name in Claude Code; the server’s namespace mcp__weather in Codex and pi). The argument shape (schema) and description have not been sent yet. Untick “attach the weather MCP server” and run again to compare the tool count and the request size.
            </>,
          )}
        </ResultSummary>
      )}
    </div>
  );
}

// ── step 2: find it, then call it

const CALL_EXPECT: Record<HarnessId, { ok: boolean; text: Text }> = {
  claude: {
    ok: true,
    text: {
      ja: `ToolSearch {query: "select:${TOOL}"} の tool_result は tool_reference ブロックと「Tool loaded.」。次のリクエストの tools は 13 個になり ${TOOL} が加わる。それを呼ぶと「Sunny, 21°C in Tokyo」`,
      en: `The ToolSearch {query: "select:${TOOL}"} tool_result is a tool_reference block plus “Tool loaded.”. The next request has 13 tools, now including ${TOOL}. Calling it returns “Sunny, 21°C in Tokyo”`,
    },
  },
  codex: {
    ok: false,
    text: {
      ja: `台本は tool_search で見つけずに ${TOOL} を直接呼ぶので、function_call_output は「unsupported call: ${TOOL}」。MCP サーバーには tools/call が届かない`,
      en: `The script calls ${TOOL} directly without finding it through tool_search, so the function_call_output is “unsupported call: ${TOOL}”. The MCP server never gets a tools/call`,
    },
  },
  pi: {
    ok: true,
    text: {
      ja: "codemode {code: \"return await api('mcp__weather')\"} が TypeScript 風のシグネチャを返し、次の codemode で tools.mcp__weather.get_weather({city: 'Tokyo'}) を呼ぶと MCP の tools/call が飛んで「Sunny, 21°C in Tokyo」",
      en: "codemode {code: \"return await api('mcp__weather')\"} returns TypeScript-like signatures; the next codemode calls tools.mcp__weather.get_weather({city: 'Tokyo'}), which sends an MCP tools/call and returns “Sunny, 21°C in Tokyo”",
    },
  },
};

function McpCall({ ctx }: { ctx: RunContext }) {
  if (!ctx.calls.length) return null;
  const rows = ctx.calls.map((c, i) => {
    const req = normalizeEntry(c);
    const res = normalizeEntryResponse(c);
    return {
      i,
      id: c.id,
      tools: req?.tools.length ?? 0,
      has: !!req?.tools.some((tl) => tl.name === TOOL),
      answer: res?.blocks.map((b) => (b.kind === 'tool_call' ? `${b.name} ${JSON.stringify(b.input).slice(0, 80)}` : b.kind === 'text' ? `"${b.text.slice(0, 60)}"` : b.kind)).join(' + ') ?? (c.streaming ? '…' : ''),
    };
  });
  const last = normalizeEntry(ctx.calls[ctx.calls.length - 1]);
  const names = new Map<string, string>();
  const results: Array<{ id: string; text: string; isError?: boolean }> = [];
  for (const m of last?.messages ?? [])
    for (const b of m.blocks) {
      if (b.kind === 'tool_call') names.set(b.id, b.name);
      if (b.kind === 'tool_result') results.push(b);
    }
  const all = results.map((r) => r.text).join('\n');
  const sunny = all.includes('Sunny');
  const denied = all.includes("haven't granted");
  const done = !!ctx.run && ctx.run.status !== 'running';
  const exp = CALL_EXPECT[ctx.harness];
  return (
    <div className="space-y-2">
      <table className="w-full text-xs">
        <thead>
          <tr className="border-b border-slate-200 text-left text-slate-500">
            <th className="py-1 pr-2">#</th>
            <th className="py-1 pr-2">{t('tools の数', 'Tools')}</th>
            <th className="py-1 pr-2">{TOOL}</th>
            <th className="py-1">{t('モデルの答え', 'The model answered')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-b border-slate-100">
              <td className="py-1 pr-2 font-mono">{r.i + 1}</td>
              <td className="py-1 pr-2 font-mono">{r.tools}</td>
              <td className="py-1 pr-2">{r.has ? <Badge color="green">{t('定義あり', 'defined')}</Badge> : <span className="text-slate-400">—</span>}</td>
              <td className="py-1 font-mono text-[11px] break-all">{r.answer}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {results.length > 0 && (
        <div className="space-y-1">
          <div className="text-xs font-semibold text-slate-600">{t('モデルが受け取った tool result (最後のリクエストから)', 'Tool results the model received (from the last request)')}</div>
          {results.map((r, i) => (
            <div key={`${r.id}-${i}`} className="rounded border border-slate-200 bg-white px-2 py-1">
              <div className="flex items-center gap-1.5 text-[11px]">
                <code className="font-mono font-semibold text-emerald-800">{names.get(r.id) ?? '?'}</code>
                {r.isError && <Badge color="red">is_error</Badge>}
              </div>
              <pre className="mt-0.5 max-h-40 overflow-y-auto font-mono text-[11px] break-words whitespace-pre-wrap text-slate-700">{r.text.length > 1200 ? r.text.slice(0, 1200) + '…' : r.text}</pre>
            </div>
          ))}
        </div>
      )}
      {done && (
        <ResultSummary
          ok={sunny}
          expectOk={exp.ok}
          outcome={sunny ? t('MCP のツールが呼ばれ、天気が返った', 'the MCP tool was called and returned the weather') : t('天気は返らなかった', 'no weather came back')}
        >
          {denied && (
            <p>
              {t(
                <>
                  ツールは読み込まれましたが、呼び出しは権限で拒否されました。Claude Code は MCP のツールにも許可が要ります。コマンドの <code>--allowedTools</code> に <code>{TOOL}</code> があるか確かめてください。
                </>,
                <>
                  The tool was loaded, but the call was denied by permissions. Claude Code needs permission for MCP tools too. Check that <code>--allowedTools</code> in the command contains <code>{TOOL}</code>.
                </>,
              )}
            </p>
          )}
          <p>
            {ctx.harness === 'claude'
              ? t(
                  '表の「tools の数」が途中で 1 つ増えています。ToolSearch の結果を受けて、ハーネスが次のリクエストからそのツールの定義を tools に足しました。',
                  'The tool count in the table goes up by one partway through: after the ToolSearch result, the harness added the tool’s definition to tools from the next request on.',
                )
              : ctx.harness === 'codex'
                ? t(
                    'Codex は、tool_search で見つけていないツールの呼び出しを受け付けません。名前を知っているだけでは呼べず、まず探して定義を読み込む必要があります (この台本にはその手順がありません)。',
                    'Codex does not accept a call to a tool that was not found through tool_search. Knowing the name is not enough; it must be searched for and loaded first (this script has no such step).',
                  )
                : t(
                    'pi はツール定義を足すのではなく、モデルに JavaScript を書かせます。api() で型を調べ、tools.… で呼ぶ。MCP の呼び出しはそのコードの中で行われます。',
                    'pi does not add tool definitions; it has the model write JavaScript. api() looks up the types, tools.… makes the call, and the MCP call happens inside that code.',
                  )}
          </p>
        </ResultSummary>
      )}
    </div>
  );
}

// ── step 3: the protocol itself

type LogRow = { n: number; time: string; dir: string; msg: unknown; method: string; summary: string };

function parseLog(text: string): LogRow[] {
  const pending = new Map<string, string>();
  const rows: LogRow[] = [];
  text.split('\n').forEach((line, n) => {
    const m = line.match(/^(\S+) (<-|->) (.*)$/);
    if (!m) return;
    let msg: unknown = m[3];
    try {
      msg = JSON.parse(m[3]);
    } catch {
      // keep the raw text
    }
    const o = isObj(msg) ? msg : {};
    const params = isObj(o.params) ? o.params : {};
    const result = isObj(o.result) ? o.result : null;
    let method = typeof o.method === 'string' ? o.method : '';
    let summary = '';
    if (m[2] === '<-' && method && o.id !== undefined) pending.set(String(o.id), method);
    if (method === 'initialize') {
      const client = isObj(params.clientInfo) ? params.clientInfo : {};
      summary = `protocolVersion ${String(params.protocolVersion ?? '?')} · clientInfo ${String(client.name ?? '?')} ${String(client.version ?? '')}`;
    } else if (method === 'tools/call') summary = `${String(params.name)} ${JSON.stringify(params.arguments ?? {})}`;
    else if (method && Object.keys(params).length) summary = JSON.stringify(params).slice(0, 140);
    if (!method && m[2] === '->') {
      const of = pending.get(String(o.id)) ?? '?';
      method = `result (${of})`;
      if (result && Array.isArray(result.tools)) summary = result.tools.map((x) => (isObj(x) ? String(x.name) : '')).join(', ');
      else if (result && Array.isArray(result.content)) summary = result.content.map((x) => (isObj(x) ? String(x.text ?? '') : '')).join(' ');
      else if (result && result.protocolVersion) summary = `protocolVersion ${String(result.protocolVersion)}`;
      else summary = JSON.stringify(o.result ?? o.error ?? '').slice(0, 140);
    }
    rows.push({ n, time: m[1].slice(11, 23), dir: m[2], msg, method: method || '?', summary });
  });
  return rows;
}

function McpLog() {
  const [text, setText] = useState<string | null | undefined>(undefined);
  const [auto, setAuto] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    void readText(LOG).then(
      (c) => alive && setText(c),
      () => alive && setText(null),
    );
    return () => {
      alive = false;
    };
  }, [tick]);
  useEffect(() => {
    if (!auto) return;
    const id = setInterval(() => setTick((n) => n + 1), 2000);
    return () => clearInterval(id);
  }, [auto]);
  const rows = text ? parseLog(text) : [];
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <code className="font-mono">{LOG}</code>
        <Button small variant="secondary" onClick={() => setTick((n) => n + 1)}>
          {t('読み直す', 'Refresh')}
        </Button>
        <Button small variant="secondary" onClick={() => void deletePath(LOG).catch(() => undefined).finally(() => setTick((n) => n + 1))}>
          {t('ログを消す', 'Clear log')}
        </Button>
        <label className="flex items-center gap-1 text-slate-600">
          <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
          {t('2 秒ごとに読み直す', 'refresh every 2 s')}
        </label>
        <span className="ml-auto text-slate-500">{t(`${rows.length} 行`, `${rows.length} line(s)`)}</span>
      </div>
      <div className="max-h-[480px] overflow-y-auto rounded border border-slate-200">
        {text === undefined && <div className="p-2 text-xs text-slate-500">…</div>}
        {text !== undefined && rows.length === 0 && (
          <div className="p-2 text-xs text-slate-500">{t('(まだログがありません。ステップ 1 か 2 を MCP 付きで実行してください)', '(no log yet: run Step 1 or 2 with MCP attached)')}</div>
        )}
        {rows.map((r) => (
          <div key={r.n} className="border-b border-slate-100 text-[11px]">
            <button type="button" className="flex w-full items-baseline gap-2 px-2 py-1 text-left hover:bg-slate-50" onClick={() => setOpen(open === r.n ? null : r.n)}>
              <span className="w-20 shrink-0 font-mono text-slate-400">{r.time}</span>
              <span className={`w-28 shrink-0 font-mono ${r.dir === '<-' ? 'text-sky-700' : 'text-emerald-700'}`}>
                {r.dir} {r.dir === '<-' ? t('ハーネス→サーバー', 'harness→server') : t('サーバー→ハーネス', 'server→harness')}
              </span>
              <code className="shrink-0 font-mono font-semibold text-indigo-700">{r.method}</code>
              <span className="min-w-0 truncate text-slate-600">{r.summary}</span>
            </button>
            {open === r.n && <JsonView value={r.msg} className="mx-2 mb-2 max-h-80 overflow-y-auto !p-2 text-[11px]" />}
          </div>
        ))}
      </div>
    </div>
  );
}

const HANDSHAKE: Array<{ harness: string; seq: Text }> = [
  { harness: 'Claude Code', seq: { ja: 'server/discover (探り) → initialize (protocolVersion 2025-11-25) → tools/list', en: 'server/discover (a probe) → initialize (protocolVersion 2025-11-25) → tools/list' } },
  {
    harness: 'Codex CLI',
    seq: { ja: 'server/discover → initialize (2025-06-18) → notifications/initialized → tools/list (_meta.progressToken 付き)', en: 'server/discover → initialize (2025-06-18) → notifications/initialized → tools/list (with _meta.progressToken)' },
  },
  {
    harness: 'pi',
    seq: { ja: 'mcp シナリオで initialize (2025-11-25) → notifications/initialized → tools/list → tools/call (_meta.progressToken 付き)。起動時に見えたのは initialize だけ', en: 'In the mcp scenario: initialize (2025-11-25) → notifications/initialized → tools/list → tools/call (with _meta.progressToken). At startup only initialize was seen' },
  },
];

const WHERE: Array<{ harness: string; first: Text; load: Text }> = [
  {
    harness: 'Claude Code',
    first: { ja: 'tools には入らず、system メッセージの遅延ツール一覧に名前だけ', en: 'Not in tools; only its name, in a deferred-tool list inside a system message' },
    load: { ja: 'ToolSearch {query: "select:…"} → 次のリクエストから tools に定義が入る', en: 'ToolSearch {query: "select:…"} → the definition is in tools from the next request' },
  },
  {
    harness: 'Codex CLI',
    first: { ja: '「Deferred tool namespaces」に - mcp__weather が加わる。list_mcp_resources、list_mcp_resource_templates、read_mcp_resource の 3 ツールも増える', en: '“Deferred tool namespaces” gains - mcp__weather, plus three tools: list_mcp_resources, list_mcp_resource_templates, read_mcp_resource' },
    load: { ja: 'tool_search で探す (見つけずに直接呼ぶと unsupported call)', en: 'Search with tool_search (calling it without that: unsupported call)' },
  },
  {
    harness: 'pi',
    first: { ja: 'codemode ツールが加わり、system prompt に <mcp_servers> … - mcp__weather (codemode)', en: 'Adds a codemode tool; the system prompt gets <mcp_servers> … - mcp__weather (codemode)' },
    load: { ja: "codemode の中で api('mcp__weather') が型を返し、tools.mcp__weather.get_weather(…) で呼ぶ", en: "Inside codemode, api('mcp__weather') returns the types and tools.mcp__weather.get_weather(…) calls it" },
  },
];

export function Mcp() {
  const [piMcp, setPiMcp] = useState(true);
  const [fileVersion, setFileVersion] = useState(0);
  const [callHarness, setCallHarness] = useState<HarnessId>('claude');
  const prepare = async (h: HarnessId) => {
    if (h !== 'pi') return;
    if (piMcp) await writeFile(PI_MCP, MCP_JSON + '\n');
    else await deletePath(PI_MCP).catch(() => undefined);
    setFileVersion((n) => n + 1);
  };
  const callExp = CALL_EXPECT[callHarness];
  return (
    <Page
      title={t('MCP とツールの遅延読み込み', 'MCP and deferred tools')}
      lead={t(
        'MCP サーバーのツールを付けても、3 つのハーネスはどれもその定義を最初から送りません。名前 (ツールかサーバーの名前) だけを知らせ、必要になったら読み込みます。小さな weather MCP サーバーを付けて、ツールがリクエストのどこに現れ、どう呼ばれ、裏で MCP のメッセージがどう流れるのかを見ます。',
        'When you attach an MCP server, none of the three harnesses sends its tool definitions up front. They announce only a name (the tool’s or the server’s) and load the definition when it is needed. Attach a tiny weather MCP server and see where the tool appears in the request, how it gets called, and which MCP messages flow underneath.',
      )}
    >
      <Callout kind="info" title={t('MCP とは', 'What MCP is')}>
        {t(
          <>
            MCP (Model Context Protocol) は、ハーネスと外部のツールサーバーをつなぐ JSON-RPC の取り決めです。ここで使う <code>{MCP_SERVER_PATH}</code> は標準入出力で話す小さなサーバーで、ツールは <code>get_weather</code> の 1 つだけ。ハーネスはこのサーバーを子プロセスとして起動し、モデルにはツール <code>{TOOL}</code> として見せます (名前は <code>mcp__サーバー名__ツール名</code>)。
          </>,
          <>
            MCP (Model Context Protocol) is a JSON-RPC convention that connects a harness to external tool servers. <code>{MCP_SERVER_PATH}</code> used here is a tiny server speaking over stdin/stdout with one tool, <code>get_weather</code>. The harness starts it as a child process and shows it to the model as the tool <code>{TOOL}</code> (named <code>mcp__server__tool</code>).
          </>,
        )}
      </Callout>

      <Step n={1} title={t('最初のリクエストで MCP のツールはどこにあるか', 'Where the MCP tool is in the first request')}>
        <p className="text-sm text-slate-600">
          {t(
            'ツールを使わない「hello」シナリオで、MCP サーバーを付けたときの最初のリクエストだけを見ます。Claude Code は --mcp-config、Codex は -c mcp_servers.weather…、pi は ~/.pi/agent/mcp.json でサーバーを受け取ります。',
            'Use the “hello” scenario (no tools) and look only at the first request with the MCP server attached. Claude Code gets the server via --mcp-config, Codex via -c mcp_servers.weather…, pi via ~/.pi/agent/mcp.json.',
          )}
        </p>
        <Expectation ok>
          {t(
            `3 つとも ${TOOL} の定義を tools[] に入れない。Claude Code は system メッセージの遅延ツール一覧に名前だけ、Codex は「Deferred tool namespaces」に - mcp__weather (と MCP リソース用の 3 ツール)、pi は codemode ツールと <mcp_servers> の節`,
            `None of the three puts the ${TOOL} definition in tools[]. Claude Code lists only its name in a deferred-tool list in a system message; Codex adds - mcp__weather to “Deferred tool namespaces” (plus three MCP resource tools); pi adds a codemode tool and an <mcp_servers> section`,
          )}
        </Expectation>
        <RunConsole scenario="hello" prompt="hello" controls={['mcp']} options={{ claude: { mcp: true }, codex: { mcp: true } }} prepare={prepare}>
          {(ctx) => <McpWhere ctx={ctx} />}
        </RunConsole>
        <PiMcpPanel enabled={piMcp} onEnabled={setPiMcp} version={fileVersion} />
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-slate-200 text-left text-slate-500">
              <th className="py-1 pr-2">{t('ハーネス', 'Harness')}</th>
              <th className="py-1 pr-2">{t('最初のリクエスト (実測)', 'First request (measured)')}</th>
              <th className="py-1">{t('定義の読み込み方', 'How the definition is loaded')}</th>
            </tr>
          </thead>
          <tbody>
            {WHERE.map((w) => (
              <tr key={w.harness} className="border-b border-slate-100 align-top">
                <td className="py-1 pr-2 font-semibold whitespace-nowrap text-slate-800">{w.harness}</td>
                <td className="py-1 pr-2 text-slate-700">{tr(w.first)}</td>
                <td className="py-1 text-slate-700">{tr(w.load)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Step>

      <Step n={2} title={t('探してから呼ぶ', 'Find it, then call it')}>
        <p className="text-sm text-slate-600">
          {t(
            <>
              「mcp」シナリオの台本は、ハーネスごとの方法でツールを探してから呼びます (Codex だけは探さずに直接呼びます)。Claude Code では、MCP を付けて acceptEdits のとき、コンソールが <code>--allowedTools</code> に <code>{TOOL}</code> を足します。これがないと、ToolSearch は通っても呼び出しは「Claude requested permissions to use {TOOL}, but you haven't granted it yet.」で拒否されました (コマンドを編集して試せます)。
            </>,
            <>
              The “mcp” scenario’s script finds the tool in each harness’s own way and then calls it (only for Codex it calls directly, without finding it). For Claude Code with MCP and acceptEdits, the console adds <code>{TOOL}</code> to <code>--allowedTools</code>. Without it, ToolSearch went through but the call was denied with “Claude requested permissions to use {TOOL}, but you haven't granted it yet.” (edit the command to try it).
            </>,
          )}
        </p>
        <Expectation ok={callExp.ok}>{tr(callExp.text)}</Expectation>
        <RunConsole
          scenario="mcp"
          prompt="What is the weather in Tokyo?"
          controls={['claudePermissions', 'mcp']}
          options={{ claude: { mcp: true }, codex: { mcp: true } }}
          prepare={prepare}
          onHarness={setCallHarness}
        >
          {(ctx) => <McpCall ctx={ctx} />}
        </RunConsole>
      </Step>

      <Step n={3} title={t('MCP のメッセージそのものを見る', 'The MCP messages themselves')}>
        <p className="text-sm text-slate-600">
          {t(
            'weather MCP サーバーは、受け取ったメッセージ (<-) と返したメッセージ (->) をすべてログに書きます。ハーネスごとの違いを見るときは、ログを消してから 1 回だけ実行してください。initialize の clientInfo で、どのハーネスが話しているかが分かります。',
            'The weather MCP server logs every message it receives (<-) and sends (->). To compare harnesses, clear the log and run just one. The clientInfo in initialize tells you which harness is talking.',
          )}
        </p>
        <McpLog />
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-slate-200 text-left text-slate-500">
              <th className="py-1 pr-2">{t('ハーネス', 'Harness')}</th>
              <th className="py-1">{t('サーバーに送ったもの (実測)', 'What it sent to the server (measured)')}</th>
            </tr>
          </thead>
          <tbody>
            {HANDSHAKE.map((h) => (
              <tr key={h.harness} className="border-b border-slate-100 align-top">
                <td className="py-1 pr-2 font-semibold whitespace-nowrap text-slate-800">{h.harness}</td>
                <td className="py-1 font-mono text-[11px] text-slate-700">{tr(h.seq)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="text-xs text-slate-500">
          {t(
            'このサーバーは知らないメソッド (server/discover など) には空の結果 {} を返します。Codex の「mcp」シナリオでは tools/call が届かないことも、ここで確かめられます。',
            'This server answers unknown methods (such as server/discover) with an empty result {}. You can also confirm here that Codex’s “mcp” run sends no tools/call.',
          )}
        </p>
      </Step>

      <Callout kind="tip" title={t('なぜ遅延させるのか', 'Why defer')}>
        {t(
          <>
            ツールの定義はリクエストのたびに毎回送られます。Claude Code の組み込みツール 12 個は、説明文だけで実測 約 18,000 文字 (Agent 3,225、Workflow 3,496、ScheduleWakeup 3,396、Bash 2,110 …、4 文字 ≒ 1 トークンの目安で約 4,500 トークン) あります。MCP サーバーを足すたびにここが増えるので、ハーネスは名前だけを知らせ、使うときに定義を読み込みます。代わりに、探すための往復 (Claude Code では ToolSearch の 1 回) が増えます。本番では、モデルが名前から探せるように、MCP のツール名と説明を分かりやすく付けることが大事になります。
          </>,
          <>
            Tool definitions are sent with every request. Claude Code’s 12 built-in tools already carry about 18,000 characters of descriptions alone (measured: Agent 3,225, Workflow 3,496, ScheduleWakeup 3,396, Bash 2,110 …; about 4,500 tokens at 4 characters ≈ 1 token). Every MCP server you add would grow that, so the harness announces names only and loads the definition when it is used. The price is an extra round trip to find it (one ToolSearch in Claude Code). In production, give MCP tools clear names and descriptions so the model can find them by name.
          </>,
        )}
      </Callout>

      <Callout kind="terminal" title={t('ターミナルでログを追う', 'Follow the log in your terminal')}>
        <code>docker compose exec harness tail -f /home/node/.playground/weather-mcp.log</code>
      </Callout>

      <Related
        links={[
          { to: '/tools', label: t('ツールの定義と結果', 'Tool definitions and results'), why: t('組み込みツールの定義の大きさ', 'how big the built-in tool definitions are') },
          { to: '/system-prompt', label: t('システムプロンプト', 'System prompt'), why: t('遅延ツールの一覧が入る場所', 'where the deferred-tool list goes') },
          { to: '/permissions', label: t('権限・サンドボックス・フック', 'Permissions, sandbox and hooks'), why: t('MCP のツールにも許可が要る', 'MCP tools need permission too') },
          { to: '/context', label: t('コンテキスト・キャッシュ・要約', 'Context, caching and compaction'), why: t('毎回送るものを減らす他の方法', 'other ways to send less every time') },
        ]}
      />
    </Page>
  );
}
