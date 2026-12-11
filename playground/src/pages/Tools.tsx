import type { ReactNode } from 'react';
import { LongText, Size, ToolList } from '../components/LlmView';
import { ResultSummary } from '../components/ResultSummary';
import { RunConsole, type RunContext } from '../components/RunConsole';
import { Badge, Callout, Expectation, Note, Page, Related, Step } from '../components/ui';
import { t } from '../lib/i18n';
import { normalizeEntry, normalizeEntryResponse, toolChars, type NormRequest } from '../lib/llm';
import { Link } from '../lib/router';
import type { TraceEntry } from '../lib/trace';

const fmt = (n: number) => n.toLocaleString('en-US');

const mainCalls = (ctx: RunContext): TraceEntry[] => ctx.calls.filter((c) => c.llm?.conversation === 'main');

type Exchange = { id: string; name: string; input: unknown; custom?: boolean; result?: { text: string; isError?: boolean } };

/** tool calls of the conversation paired with their results (the last request carries the whole history) */
function exchanges(req: NormRequest): Exchange[] {
  const out: Exchange[] = [];
  const byId = new Map<string, Exchange>();
  for (const m of req.messages)
    for (const b of m.blocks) {
      if (b.kind === 'tool_call') {
        const x: Exchange = { id: b.id, name: b.name, input: b.input, custom: b.custom };
        out.push(x);
        byId.set(b.id, x);
      } else if (b.kind === 'tool_result') {
        const x = byId.get(b.id);
        if (x) x.result = { text: b.text, isError: b.isError };
      }
    }
  return out;
}

/** the conversation as of the last request of the main conversation */
function lastExchanges(ctx: RunContext): Exchange[] {
  const calls = mainCalls(ctx);
  const req = calls.length ? normalizeEntry(calls[calls.length - 1]) : null;
  return req ? exchanges(req) : [];
}

function Table({ head, rows }: { head: ReactNode[]; rows: ReactNode[][] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead>
          <tr className="border-b border-slate-200 text-left text-slate-500">
            {head.map((h, i) => (
              <th key={i} className="py-1 pr-3 align-bottom font-semibold">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b border-slate-100 align-top">
              {r.map((c, j) => (
                <td key={j} className={`py-1.5 pr-3 ${j === 0 ? 'font-semibold whitespace-nowrap text-slate-800' : 'text-slate-700'}`}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Pre({ children }: { children: string }) {
  return <pre className="rounded bg-slate-100 px-2 py-1 font-mono text-[11px] leading-relaxed break-words whitespace-pre-wrap text-slate-800">{children}</pre>;
}

/** each tool call the model made, its arguments, and the text the harness sent back as the result */
function ExchangeList({ items }: { items: Exchange[] }) {
  if (!items.length) return null;
  return (
    <div className="space-y-2">
      {items.map((x, i) => (
        <div key={`${x.id}-${i}`} className="rounded-md border border-slate-200 bg-white">
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-3 py-1.5 text-xs">
            <span className="font-mono text-slate-400">#{i + 1}</span>
            <code className="font-mono font-semibold text-indigo-700">{x.name}</code>
            {x.custom && <Badge color="sky">custom</Badge>}
            {x.result?.isError && <Badge color="red">is_error</Badge>}
            {!x.result && <Badge color="amber">{t('結果なし', 'no result')}</Badge>}
            {x.result && (
              <span className="ml-auto">
                <Size chars={x.result.text.length} />
              </span>
            )}
          </div>
          <div className="grid gap-2 px-3 py-2 md:grid-cols-2">
            <div className="min-w-0">
              <div className="mb-0.5 text-[11px] font-semibold text-slate-500">{t('モデルが送った引数', 'Arguments from the model')}</div>
              <Pre>{typeof x.input === 'string' ? x.input : JSON.stringify(x.input, null, 2)}</Pre>
            </div>
            <div className="min-w-0">
              <div className="mb-0.5 text-[11px] font-semibold text-slate-500">{t('ハーネスが返した結果', 'Result from the harness')}</div>
              {x.result ? <LongText text={x.result.text} lines={8} className="rounded bg-emerald-50/60 px-2 py-1" /> : <span className="text-xs text-slate-500">—</span>}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

function Catalog({ ctx }: { ctx: RunContext }) {
  const call = mainCalls(ctx)[0];
  const req = call ? normalizeEntry(call) : null;
  if (!req) return null;
  const total = req.tools.reduce((n, tl) => n + toolChars(tl), 0);
  const deferred = req.tools.filter((tl) => tl.deferred).length;
  return (
    <div className="space-y-3">
      <div className="rounded-md border border-slate-200 bg-white p-2">
        <ToolList req={req} />
      </div>
      {ctx.run && ctx.run.status !== 'running' && (
        <ResultSummary
          ok={req.tools.length > 0}
          expectOk
          outcome={t(
            `ツール定義 ${req.tools.length} 個 (defer_loading ${deferred} 個)、合計 ${fmt(total)} 文字 = リクエスト ${fmt(req.bytes)} 文字の ${Math.round((total / Math.max(1, req.bytes)) * 100)}%`,
            `${req.tools.length} tool definitions (${deferred} with defer_loading), ${fmt(total)} chars = ${Math.round((total / Math.max(1, req.bytes)) * 100)}% of the ${fmt(req.bytes)}-char request`,
          )}
        >
          {t(
            <>ツール名をクリックすると、説明文と JSON Schema (Codex の apply_patch は lark の文法) が開きます。モデルが知っているツールはここに書かれたものだけで、説明文の長さはそのまま毎回のリクエストの大きさになります。3 つのハーネスで実行して比べてください。</>,
            <>Click a tool name to open its description and JSON Schema (for Codex’s apply_patch, a lark grammar). The model knows only the tools written here, and every character of those descriptions is sent with every request. Run all three harnesses and compare.</>,
          )}
        </ResultSummary>
      )}
    </div>
  );
}

function FixResults({ ctx }: { ctx: RunContext }) {
  const items = lastExchanges(ctx);
  if (!items.length) return null;
  return (
    <div className="space-y-3">
      <ExchangeList items={items} />
      {ctx.run && ctx.run.status !== 'running' && (
        <ResultSummary
          ok={ctx.run.exit?.code === 0 && items.every((x) => x.result)}
          expectOk
          outcome={t(`ツール呼び出し ${items.length} 回、結果 ${items.filter((x) => x.result).length} 件`, `${items.length} tool calls, ${items.filter((x) => x.result).length} results`)}
        >
          {t(
            <>結果はどれも「ただのテキスト」です。行番号を付けるか、終了コードをどこに書くか、成功をどう伝えるかはハーネスが決めていて、モデルはその書き方に合わせて読むしかありません。下の表と見比べてください。</>,
            <>Every result is “just text”. Whether lines get numbers, where the exit code goes and how success is reported are the harness’s choices; the model has to read whatever format it gets. Compare with the table below.</>,
          )}
        </ResultSummary>
      )}
    </div>
  );
}

function BadToolResults({ ctx }: { ctx: RunContext }) {
  const items = lastExchanges(ctx);
  if (!items.length) return null;
  // Codex's errors are plain function_call_output text without an is_error flag
  const bad = items.filter((x) => x.result && (x.result.isError || /^(unsupported call|failed to parse)/.test(x.result.text))).length;
  const finalText = ctx.run && ctx.run.status !== 'running' ? normalizeEntryResponse(mainCalls(ctx)[mainCalls(ctx).length - 1])?.blocks.find((b) => b.kind === 'text') : undefined;
  return (
    <div className="space-y-3">
      <ExchangeList items={items} />
      {ctx.run && ctx.run.status !== 'running' && (
        <ResultSummary
          ok={bad === 0}
          expectOk={false}
          outcome={t(
            `ツール呼び出し ${items.length} 回のうち ${bad} 回がエラーの結果になった。終了コード ${ctx.run.exit?.code ?? '?'}`,
            `${bad} of ${items.length} tool calls came back as errors. Exit code ${ctx.run.exit?.code ?? '?'}`,
          )}
        >
          {t(
            <>
              ハーネスは呼び出しを実行する前に、ツール名と引数を自分の定義と照らし合わせます。合わなければ実行せず、その理由を <strong>ツールの結果としてモデルに返し</strong>、ループは続きます。本物のモデルなら次の応答で引数を直して呼び直せます (ここでは台本のモデルが{finalText && finalText.kind === 'text' ? <> <code>{finalText.text}</code> と</> : ''}あきらめて終わります)。
            </>,
            <>
              Before running a call, the harness checks the tool name and the arguments against its own definitions. If they do not match, it runs nothing and <strong>returns the reason to the model as the tool result</strong>, and the loop goes on. A real model can fix the arguments and call again in its next answer (here the scripted model gives up{finalText && finalText.kind === 'text' ? <> with <code>{finalText.text}</code></> : ''}).
            </>,
          )}
        </ResultSummary>
      )}
    </div>
  );
}

function ParallelResults({ ctx }: { ctx: RunContext }) {
  const calls = mainCalls(ctx);
  if (!calls.length) return null;
  const firstAnswer = normalizeEntryResponse(calls[0]);
  const asked = firstAnswer?.blocks.filter((b) => b.kind === 'tool_call').length ?? 0;
  const second = calls[1] ? normalizeEntry(calls[1]) : null;
  const results = second ? second.messages.flatMap((m) => m.blocks.filter((b) => b.kind === 'tool_result').map(() => m.index)) : [];
  const where = [...new Set(results)];
  const prefix = second?.wire === 'responses' ? 'input' : 'messages';
  return (
    <div className="space-y-3">
      {second && <ExchangeList items={exchanges(second)} />}
      {ctx.run && ctx.run.status !== 'running' && (
        <ResultSummary
          ok={asked >= 2 && results.length >= 2}
          expectOk
          outcome={t(
            `1 回目の応答のツール呼び出し ${asked} 個 → 2 回目のリクエストに結果 ${results.length} 個 (${where.map((i) => `${prefix}[${i}]`).join(', ') || '—'})。リクエスト ${calls.length} 回`,
            `${asked} tool calls in the first answer → ${results.length} results in the second request (${where.map((i) => `${prefix}[${i}]`).join(', ') || '—'}). ${calls.length} requests`,
          )}
        >
          {t(
            <>2 つのツールの両方を実行してから、結果をまとめて 1 回のリクエストで返します。Claude Code と pi は 1 つのユーザーメッセージに tool_result を 2 つ並べ、Codex は function_call_output を 2 項目送ります (上の場所で確かめてください)。1 往復ぶんの待ち時間とリクエストが減ります。</>,
            <>The harness runs both tools first, then returns both results in one request. Claude Code and pi put two tool_result blocks in one user message; Codex sends two function_call_output items (check the locations above). That saves a round trip and a request.</>,
          )}
        </ResultSummary>
      )}
    </div>
  );
}

function LongOutputResult({ ctx }: { ctx: RunContext }) {
  const x = lastExchanges(ctx).find((e) => e.result);
  if (!x || !x.result) return null;
  const lines = x.result.text.split('\n');
  return (
    <div className="space-y-3">
      <div className="rounded-md border border-slate-200 bg-white px-3 py-2">
        <div className="mb-1 flex flex-wrap items-center gap-2 text-xs">
          <code className="font-mono font-semibold text-indigo-700">{x.name}</code>
          <span className="text-slate-600">{t('の結果としてモデルに届いたもの', 'result as the model received it')}</span>
          <span className="ml-auto">
            <Size chars={x.result.text.length} /> · {t(`${fmt(lines.length)} 行`, `${fmt(lines.length)} lines`)}
          </span>
        </div>
        <div className="grid gap-2 md:grid-cols-2">
          <div className="min-w-0">
            <div className="mb-0.5 text-[11px] font-semibold text-slate-500">{t('先頭の 8 行', 'First 8 lines')}</div>
            <Pre>{lines.slice(0, 8).join('\n')}</Pre>
          </div>
          <div className="min-w-0">
            <div className="mb-0.5 text-[11px] font-semibold text-slate-500">{t('最後の 8 行', 'Last 8 lines')}</div>
            <Pre>{lines.slice(-8).join('\n')}</Pre>
          </div>
        </div>
        <div className="mt-2">
          <LongText text={x.result.text} lines={0} />
        </div>
      </div>
      {ctx.run && ctx.run.status !== 'running' && (
        <ResultSummary
          ok={x.result.text.length < 100_000}
          expectOk
          outcome={t(`seq 1 30000 の出力 (約 165 KB) のうち ${fmt(x.result.text.length)} 文字がモデルに届いた`, `${fmt(x.result.text.length)} chars of the ~165 KB seq 1 30000 output reached the model`)}
        >
          {t(
            <>3 つのハーネスで実行して、どこを残したか (先頭・末尾・両方) と、残りをどこに置いたかを比べてください。切り捨てた部分はモデルには見えないので、全体のファイルの場所を伝えるかどうかで、モデルが後から読みに行けるかが決まります。</>,
            <>Run all three and compare what each kept (the start, the end, or both) and where it put the rest. The model cannot see what was cut, so whether the harness tells it where the full output is decides whether the model can go back and read it.</>,
          )}
        </ResultSummary>
      )}
    </div>
  );
}

const CLAUDE_TOOLS: Array<[string, string]> = [
  ['Agent', '3,225'],
  ['Bash', '2,110'],
  ['Edit', '360'],
  ['ListAgents', '1,433'],
  ['Read', '790'],
  ['ReportFindings', '574'],
  ['ScheduleWakeup', '3,396'],
  ['Skill', '1,417'],
  ['ToolSearch', '952'],
  ['Workflow', '3,496'],
  ['DeferredToolPlaceholder', 'defer_loading: true'],
  ['Write', '240'],
];

const PATCH_EXAMPLE = `*** Begin Patch
*** Update File: src/calc.js
@@
-  return a - b;
+  return a + b;
*** End Patch`;

const ADD_EXAMPLE = `*** Begin Patch
*** Add File: notes.txt
+hello
*** End Patch`;

export function Tools() {
  return (
    <Page
      title={t('ツールの定義と結果', 'Tool definitions and results')}
      lead={t(
        'モデルはツールを実行しません。リクエストに書かれた「ツールの定義」を見て呼び出しを答え、ハーネスがそれを実行して結果をテキストで返します。3 つのハーネスの定義の違い、結果の書き方、間違った呼び出し・並列の呼び出し・長すぎる出力の扱いを見ます。',
        'The model runs no tools. It reads the tool definitions in the request and answers with a call; the harness runs it and sends the result back as text. See how the three harnesses define their tools, how they format results, and how they handle bad calls, parallel calls and output that is too long.',
      )}
    >
      <Step n={1} title={t('ツールの一覧を開く', 'Open the tool catalog')}>
        <Expectation ok>
          {t(
            '1 回目のリクエストの tools に、Claude Code は 12 個、Codex は 7 個、pi は 4 個の定義を入れて送る',
            'In the first request’s tools, Claude Code sends 12 definitions, Codex 7 and pi 4',
          )}
        </Expectation>
        <RunConsole scenario="hello" prompt="hello" controls={['piWire']}>
          {(ctx) => <Catalog ctx={ctx} />}
        </RunConsole>
        <Table
          head={[t('ハーネス', 'Harness'), t('実測の定義', 'Measured definitions')]}
          rows={[
            [
              'Claude Code (12)',
              <div className="space-y-1.5">
                <div className="flex flex-wrap gap-x-3 gap-y-0.5">
                  {CLAUDE_TOOLS.map(([name, size]) => (
                    <span key={name}>
                      <code>{name}</code> <span className="text-slate-500">{size}</span>
                    </span>
                  ))}
                </div>
                <div className="text-slate-600">
                  {t(
                    <>
                      数字は説明文の文字数。stream-json の init には 22 個のツールが出ますが、残り (CronCreate、CronDelete、CronList、EnterWorktree、ExitWorktree、Monitor、NotebookEdit、SendMessage、TaskStop、WebFetch、WebSearch) は tools に定義がありません。システムメッセージの中の、名前だけの遅延ツールの一覧を探してみてください。ToolSearch で定義を読み込む流れは <Link to="/mcp">MCP とツールの遅延読み込み</Link> で実測しています。
                    </>,
                    <>
                      Numbers are description lengths in chars. The stream-json init event lists 22 tools; the rest (CronCreate, CronDelete, CronList, EnterWorktree, ExitWorktree, Monitor, NotebookEdit, SendMessage, TaskStop, WebFetch, WebSearch) have no definition in tools. Look for the names-only list of deferred tools in the system messages. Loading a definition through ToolSearch is measured on <Link to="/mcp">MCP and deferred tools</Link>.
                    </>,
                  )}
                </div>
              </div>,
            ],
            [
              'Codex (7)',
              t(
                <>
                  <code>exec_command</code>、<code>write_stdin</code>、<code>apply_patch</code> (type custom、lark の文法)、<code>view_image</code>、<code>list_agent_models</code>、<code>tool_search</code> (type tool_search、execution client)、<code>web_search</code> (type web_search、external_web_access false)
                </>,
                <>
                  <code>exec_command</code>, <code>write_stdin</code>, <code>apply_patch</code> (type custom, lark grammar), <code>view_image</code>, <code>list_agent_models</code>, <code>tool_search</code> (type tool_search, execution client), <code>web_search</code> (type web_search, external_web_access false)
                </>,
              ),
            ],
            [
              'pi (4)',
              t(
                <>
                  <code>read</code>、<code>bash</code>、<code>edit</code> (oldText / newText の edits[])、<code>write</code>
                </>,
                <>
                  <code>read</code>, <code>bash</code>, <code>edit</code> (edits[] of oldText / newText), <code>write</code>
                </>,
              ),
            ],
          ]}
        />
      </Step>

      <section className="space-y-3">
        <h2 className="text-[15px] font-semibold text-slate-900">{t('同じ仕事、違う形', 'Same job, different shapes')}</h2>
        <p className="text-sm text-slate-600">
          {t(
            '台本のモデルが「読む・実行する・直す・書く」をそれぞれのハーネスに合わせて呼ぶときの、実際のツール名と引数です。モデルはリクエストの定義を見て、この形に合わせなければなりません。',
            'The actual tool names and arguments the scripted model uses for “read, run, edit, write” with each harness. The model has to match these shapes from the definitions in the request.',
          )}
        </p>
        <Table
          head={['', 'Claude Code', 'Codex', 'pi']}
          rows={[
            [
              t('読む', 'Read'),
              <code>{'Read {file_path}'}</code>,
              <code>{'exec_command {cmd: "cat src/calc.js"}'}</code>,
              <code>{'read {path}'}</code>,
            ],
            [t('コマンド', 'Run'), <code>{'Bash {command, description}'}</code>, <code>{'exec_command {cmd}'}</code>, <code>{'bash {command}'}</code>],
            [
              t('直す', 'Edit'),
              <code>{'Edit {file_path, old_string, new_string}'}</code>,
              <div className="min-w-48">
                <code>apply_patch</code> {t('(引数は JSON ではなくパッチの文字列)', '(free-form patch text, not JSON)')}
                <Pre>{PATCH_EXAMPLE}</Pre>
              </div>,
              <code>{'edit {path, edits: [{oldText, newText}]}'}</code>,
            ],
            [
              t('書く', 'Write'),
              <code>{'Write {file_path, content}'}</code>,
              <div className="min-w-48">
                <code>apply_patch</code>
                <Pre>{ADD_EXAMPLE}</Pre>
              </div>,
              <code>{'write {path, content}'}</code>,
            ],
          ]}
        />
        <Note>
          {t(
            <>
              Codex は読むのも専用のツールではなく、シェルのコマンド (<code>/bin/bash -lc '&lt;cmd&gt;'</code>) です。Codex の編集は function_call ではなく <code>custom_tool_call</code> として会話に残ります。
            </>,
            <>
              Codex has no dedicated read tool: reading is a shell command (<code>/bin/bash -lc '&lt;cmd&gt;'</code>). Codex edits stay in the conversation as <code>custom_tool_call</code> items, not function_call.
            </>,
          )}
        </Note>
      </section>

      <Step n={2} title={t('ツールの結果の書き方を見る', 'Look at how results are written')}>
        <Expectation ok>
          {t(
            '読む → npm test → 直す → npm test の 4 回の呼び出しすべてに結果が返り、最後の npm test は通る。結果の書き方はハーネスごとに違う',
            'All four calls (read → npm test → edit → npm test) get a result and the last npm test passes. Each harness writes its results differently',
          )}
        </Expectation>
        <RunConsole scenario="fix-test" controls={['claudePermissions', 'codexSandbox', 'piWire']}>
          {(ctx) => <FixResults ctx={ctx} />}
        </RunConsole>
        <Table
          head={['', 'Claude Code', 'Codex', 'pi']}
          rows={[
            [
              t('読む', 'Read'),
              t(
                <>
                  <code>cat -n</code> 形式 (行番号とタブ): <code>1\texport function add(a, b) {'{'}</code>
                </>,
                <>
                  <code>cat -n</code> style (line number and tab): <code>1\texport function add(a, b) {'{'}</code>
                </>,
              ),
              t(<>コマンドの結果 (下の形)</>, <>a command result (format below)</>),
              t('上の実行結果を見てください', 'see the live result above'),
            ],
            [
              t('コマンドの失敗', 'Failed command'),
              t(
                <>
                  先頭が <code>Exit code 1</code>、続けて出力
                </>,
                <>
                  starts with <code>Exit code 1</code>, then the output
                </>,
              ),
              <Pre>{'Chunk ID: …\nWall time: …\nProcess exited with code N\nOriginal token count: N\nOutput:\n…'}</Pre>,
              t(<>出力そのもの、is_error true</>, <>the output itself, is_error true</>),
            ],
            [
              t('編集', 'Edit'),
              <code>The file /home/node/work/calc/src/calc.js has been updated successfully. (file state is current in your context — no need to Read it back)</code>,
              <Pre>{'Exit code: 0\nWall time: 0 seconds\nOutput:\nSuccess. Updated the following files:\nM src/calc.js'}</Pre>,
              <code>Successfully replaced 1 block(s) in src/calc.js.</code>,
            ],
          ]}
        />
        <Callout kind="info" title={t('結果の文章もプロンプトの一部', 'Result text is part of the prompt')}>
          {t(
            <>
              Claude Code の編集結果の「no need to Read it back」は、モデルに次の行動を指示する文です。ツールの結果は毎回のリクエストに残り続けるので、書き方ひとつでモデルの動きとトークン数が変わります。自分でツールを作るときは、失敗を is_error と終了コードで分かるようにし、成功のときは短く返すのが基本です。
            </>,
            <>
              The “no need to Read it back” in Claude Code’s edit result is an instruction to the model about what to do next. Tool results stay in every later request, so how they are worded changes both the model’s behaviour and the token count. When you write your own tools, make failures recognisable (is_error, the exit code) and keep successes short.
            </>,
          )}
        </Callout>
      </Step>

      <Step n={3} title={t('❌ 存在しないツール・間違った引数', '❌ A tool that does not exist, wrong arguments')}>
        <p className="text-sm text-slate-600">
          {t(
            '台本のモデルが、まず宣言されていないツール名を呼び、次に本物のツールを必須の引数なしで呼びます (Claude Code: Read {path}、Codex: exec_command {command}、pi: read {file})。',
            'The scripted model first calls a tool name that was never declared, then calls a real tool without its required argument (Claude Code: Read {path}, Codex: exec_command {command}, pi: read {file}).',
          )}
        </p>
        <Expectation ok={false}>
          {t(
            'どちらの呼び出しも実行されない。ハーネスはエラーの文章をツールの結果としてモデルに返し、ループは止まらずに 3 回目のリクエストまで進む',
            'Neither call runs. The harness returns the error text to the model as the tool result, and the loop keeps going to a third request',
          )}
        </Expectation>
        <RunConsole scenario="bad-tool" controls={['claudePermissions', 'codexSandbox', 'piWire']}>
          {(ctx) => <BadToolResults ctx={ctx} />}
        </RunConsole>
        <Table
          head={[t('ハーネス', 'Harness'), t('存在しないツール', 'Unknown tool'), t('引数の間違い', 'Wrong arguments')]}
          rows={[
            ['Claude Code', <Pre>{'<tool_use_error>Error: No such tool available: NoSuchTool</tool_use_error>'}</Pre>, <Pre>{'<tool_use_error>InputValidationError: Read failed due to the following issues:\nThe required parameter `file_path` is missing\nAn unexpected parameter `path` was provided</tool_use_error>'}</Pre>],
            ['Codex', <Pre>{'unsupported call: no_such_tool'}</Pre>, <Pre>{'failed to parse function arguments: missing field `cmd` at line 1 column 16'}</Pre>],
            ['pi', <Pre>{'Tool nosuch not found'}</Pre>, <Pre>{'Validation failed for tool "read":\n  - path: missing\n\nReceived arguments:\n{\n  "file": "src/calc.js"\n}'}</Pre>],
          ]}
        />
        <Note>
          {t(
            'Claude Code は is_error: true を付けます。Codex は function_call_output の文章だけで、エラーの印はありません。pi が印を付けるかは、上の結果の is_error のバッジで確かめてください。Claude Code と pi はどこが違うか (足りない引数・余計な引数・受け取った値) まで書くので、モデルは次の呼び出しで直しやすくなります。',
            'Claude Code sets is_error: true; Codex sends only the function_call_output text, with no error flag. Whether pi flags it: look for the is_error badge in the results above. Claude Code and pi spell out what is wrong (missing parameter, unexpected parameter, the arguments received), which makes it easier for the model to fix the next call.',
          )}
        </Note>
      </Step>

      <Step n={4} title={t('1 回の応答で 2 つのツールを呼ぶ', 'Two tool calls in one answer')}>
        <Expectation ok>
          {t(
            '1 回目の応答で src/calc.js と test/calc.test.js を同時に読む。ハーネスは両方を実行し、2 回目のリクエストに 2 つの結果を入れる。リクエストは 2 回で終わる',
            'The first answer reads src/calc.js and test/calc.test.js at once. The harness runs both and puts both results in the second request. Two requests in total',
          )}
        </Expectation>
        <RunConsole scenario="parallel" controls={['claudePermissions', 'codexSandbox', 'piWire']}>
          {(ctx) => <ParallelResults ctx={ctx} />}
        </RunConsole>
      </Step>

      <Step n={5} title={t('長すぎる出力をどう切り詰めるか', 'How output that is too long gets cut')}>
        <p className="text-sm text-slate-600">
          {t(
            <>
              <code>seq 1 30000</code> (約 165 KB) を実行します。この RunConsole では Claude Code を <code>--dangerously-skip-permissions</code> で起動します。このページの他の実行で使う acceptEdits + <code>Bash(npm test)</code> では npm test しか許可されていないので、<code>seq</code> は承認が必要になり、headless では拒否されるからです (<Link to="/permissions">権限・サンドボックス・フック</Link>)。
            </>,
            <>
              Runs <code>seq 1 30000</code> (about 165 KB). This RunConsole starts Claude Code with <code>--dangerously-skip-permissions</code>: the acceptEdits + <code>Bash(npm test)</code> setting used elsewhere on this page allows only npm test, so <code>seq</code> would need approval, which headless runs deny (<Link to="/permissions">Permissions, sandbox and hooks</Link>).
            </>,
          )}
        </p>
        <Expectation ok>
          {t(
            'コマンドは成功するが、モデルに届くのは一部だけ。Claude Code は全体をファイルに保存して先頭 2 KB とその場所を、Codex は先頭と末尾を、pi は末尾とログの場所を返す',
            'The command succeeds, but only part of the output reaches the model. Claude Code saves the whole output to a file and returns the first 2 KB plus the path; Codex returns the start and the end; pi returns the end plus a log path',
          )}
        </Expectation>
        <RunConsole scenario="long-output" controls={['claudePermissions', 'codexSandbox', 'piWire']} options={{ claude: { claudePermissions: 'skip' } }}>
          {(ctx) => <LongOutputResult ctx={ctx} />}
        </RunConsole>
        <Table
          head={[t('ハーネス', 'Harness'), t('残すところ', 'What it keeps'), t('実測の結果', 'Measured result')]}
          rows={[
            [
              'Claude Code',
              t('全体をファイルに保存、先頭 2 KB のプレビューとファイルの場所', 'saves everything to a file; a 2 KB preview plus the path'),
              <div>
                <Pre>{'<persisted-output>\nOutput too large (164.9KB). Full output saved to: /home/node/.claude/projects/-home-node-work-calc/<session>/tool-results/<id>.txt\n\nPreview (first 2KB):\n1\n2…'}</Pre>
                <span className="text-slate-500">2,227 {t('文字', 'chars')}</span>
              </div>,
            ],
            [
              'Codex',
              t('先頭と末尾、真ん中に「tokens truncated」の印', 'the start and the end, with a “tokens truncated” marker in the middle'),
              <div>
                <Pre>{'Warning: truncated output (original token count: 42224)\nTotal output lines: 30000 … 42…32224 tokens truncated…7 …'}</Pre>
                <span className="text-slate-500">40,213 {t('文字', 'chars')}</span>
              </div>,
            ],
            [
              'pi',
              t('末尾だけ (28001〜30000 行目) とログファイルの場所', 'only the end (lines 28001-30000) plus the log path'),
              <div>
                <Pre>{'[Showing lines 28001-30000 of 30000. Full output: /tmp/pi-bash-<id>.log]'}</Pre>
                <span className="text-slate-500">12,085 {t('文字', 'chars')}</span>
              </div>,
            ],
          ]}
        />
        <Callout kind="warn" title={t('本番で気をつけること', 'What to watch in production')}>
          {t(
            'ビルドやテストのログは、エラーが末尾にあることも先頭にあることもあります。どこを残すかで、モデルが原因を見つけられるかが変わります。切り詰めの上限が大きすぎると、その結果は以後のすべてのリクエストに乗り続けてコンテキストを圧迫します。',
            'In build and test logs the error can be at the end or at the start, so what a harness keeps decides whether the model can find the cause. A limit that is too large keeps the result in every later request and fills up the context.',
          )}
        </Callout>
      </Step>

      <Callout kind="info" title={t('コードモード: ツールを JavaScript から呼ぶ', 'Code mode: calling tools from JavaScript')}>
        {t(
          <>
            ツールを 1 つずつ呼ぶ代わりに、モデルに JavaScript を書かせて、その中からツールを呼ばせるやり方もあります。Codex を <code>gpt-6.2-sol</code> で動かすと、ツールに custom ツール <code>exec</code> (「Run JavaScript code to orchestrate/compose tool calls … in a fresh V8 isolate」) が入ります (<Link to="/system-prompt">システムプロンプト</Link> のステップ 3)。pi は MCP サーバーがあると <code>codemode</code> ツールを足し、モデルは <code>api('mcp__weather')</code> で型の一覧を見てから <code>tools.mcp__weather.get_weather(…)</code> を呼びます (<Link to="/mcp">MCP とツールの遅延読み込み</Link>)。
          </>,
          <>
            Instead of calling tools one by one, the model can write JavaScript that calls them. With Codex on <code>gpt-6.2-sol</code>, the tools include the custom tool <code>exec</code> (“Run JavaScript code to orchestrate/compose tool calls … in a fresh V8 isolate”) (step 3 of <Link to="/system-prompt">System prompt</Link>). With an MCP server configured, pi adds a <code>codemode</code> tool: the model looks at the signatures with <code>api('mcp__weather')</code>, then calls <code>tools.mcp__weather.get_weather(…)</code> (<Link to="/mcp">MCP and deferred tools</Link>).
          </>,
        )}
      </Callout>

      <Related
        links={[
          { to: '/loop', label: t('ループを 1 周ずつ見る', 'The loop, turn by turn'), why: t('ツールの結果が会話に足されていく', 'results are appended to the conversation') },
          { to: '/permissions', label: t('権限・サンドボックス・フック', 'Permissions, sandbox and hooks'), why: t('ツールの実行を止める仕組み', 'what stops a tool from running') },
          { to: '/mcp', label: t('MCP とツールの遅延読み込み', 'MCP and deferred tools'), why: t('定義を後から読み込む', 'loading definitions later') },
          { to: '/system-prompt', label: t('システムプロンプト', 'System prompt'), why: t('リクエストのもう 1 つの大きな部分', 'the other big part of the request') },
        ]}
      />
    </Page>
  );
}
