import type { ReactNode } from 'react';
import { ManualComposer } from '../components/ManualComposer';
import { ResultSummary } from '../components/ResultSummary';
import { RunConsole, type RunContext } from '../components/RunConsole';
import { Badge, Button, Callout, Expectation, More, Note, Page, Related, Step } from '../components/ui';
import { config } from '../lib/config';
import { MODE_INFO, setGateway, useGateway, usePending, type PendingRequest } from '../lib/gateway';
import { HARNESSES, terminalCommand, type HarnessId } from '../lib/harness';
import { t, tr } from '../lib/i18n';
import { normalizeEntry } from '../lib/llm';
import { Link } from '../lib/router';
import { RetryEvents, RetryGaps } from './Errors';

/** the composer for the first request that waits for you, plus how many more are queued */
function Waiting({ pending, idle }: { pending: PendingRequest[]; idle?: ReactNode }) {
  if (pending.length === 0) return idle ? <div className="text-xs text-slate-500">{idle}</div> : null;
  const first = pending[0];
  return (
    <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50/30 p-3">
      <ManualComposer key={first.id} pending={first} />
      {pending.length > 1 && (
        <div className="text-xs text-amber-900">
          {t(`ほかに ${pending.length - 1} 件があなたの応答を待っています (これに答えると次が出ます)`, `${pending.length - 1} more request(s) wait for you (answer this one to see the next)`)}
        </div>
      )}
    </div>
  );
}

/** the composer for this run's waiting requests (the floating dock is hidden on this page) */
function RunPending({ ctx }: { ctx: RunContext }) {
  const runId = ctx.run?.id;
  const pending = usePending().filter((p) => p.runId === runId);
  const running = ctx.run?.status === 'running';
  return <Waiting pending={pending} idle={running ? t('ハーネスが次のリクエストを準備しています (ツールの実行中など)…', 'The harness is preparing its next request (running a tool, for example)…') : undefined} />;
}

const finished = (ctx: RunContext) => !!ctx.run && ctx.run.status !== 'running';

function ToolCallResult({ ctx }: { ctx: RunContext }) {
  const tools = ctx.entries.filter((e) => e.kind === 'note' && e.to === 'tools');
  if (ctx.calls.length < 2 && !finished(ctx)) return null;
  const second = ctx.calls[1] ? normalizeEntry(ctx.calls[1]) : null;
  const lastItem = second?.messages[second.messages.length - 1];
  const result = lastItem?.blocks.find((b) => b.kind === 'tool_result');
  const ok = tools.length > 0 && ctx.calls.length >= 2;
  return (
    <ResultSummary
      ok={ok}
      expectOk
      outcome={t(`LLM リクエスト ${ctx.calls.length} 回、ツール実行 ${tools.length} 回`, `${ctx.calls.length} LLM requests, ${tools.length} tool executions`)}
    >
      {result && result.kind === 'tool_result' && (
        <div className="mb-1">
          {t('リクエスト #2 の最後の項目 (あなたのツール呼び出しの結果):', 'The last item of request #2 (the result of your tool call):')} <code className="break-all">{result.text.slice(0, 160)}{result.text.length > 160 ? '…' : ''}</code>
        </div>
      )}
      {t(
        'ツールを実行したのはハーネスで、あなた (モデル) は名前と引数を書いただけです。結果は会話の最後に足され、会話全体がもう一度送られてきます。',
        'The harness ran the tool; you (the model) only wrote its name and arguments. The result was appended to the end of the conversation, and the whole conversation was sent to you again.',
      )}
    </ResultSummary>
  );
}

function TextResult({ ctx }: { ctx: RunContext }) {
  if (!finished(ctx)) return null;
  const last = ctx.calls[ctx.calls.length - 1];
  const reply = last?.llm?.reply ?? '';
  const ok = ctx.run?.exit?.code === 0 && !!reply && !/tool_use|custom_tool_call|error/.test(reply);
  return (
    <ResultSummary
      ok={ok}
      expectOk
      outcome={t(
        `最後のリクエスト #${ctx.calls.length} への答え: ${reply || '—'}、終了コード ${ctx.run?.exit?.code ?? '?'}`,
        `Answer to the last request #${ctx.calls.length}: ${reply || '—'}, exit code ${ctx.run?.exit?.code ?? '?'}`,
      )}
    >
      {t(
        'ツール呼び出しのない答えが来た時点で、ハーネスはそれを最終回答として出力し、終了しました。「Harness output」タブの最後の行に、あなたが書いた文がそのまま入っています。',
        'As soon as an answer without a tool call arrived, the harness printed it as the final answer and exited. The last row of the “Harness output” tab carries the text you wrote.',
      )}
    </ResultSummary>
  );
}

/** the tool_result the harness sent back for a call to a tool the request did not declare */
function undeclaredResult(ctx: RunContext): { name: string; text: string } | null {
  let found: { name: string; text: string } | null = null;
  for (const c of ctx.calls) {
    const req = normalizeEntry(c);
    if (!req) continue;
    const declared = new Set(req.tools.map((tl) => tl.name));
    const calls = req.messages.flatMap((m) => m.blocks).filter((b) => b.kind === 'tool_call' && !declared.has(b.name));
    for (const call of calls) {
      if (call.kind !== 'tool_call') continue;
      const res = req.messages.flatMap((m) => m.blocks).find((b) => b.kind === 'tool_result' && b.id === call.id);
      if (res && res.kind === 'tool_result') found = { name: call.name, text: res.text };
    }
  }
  return found;
}

function BadToolResult({ ctx }: { ctx: RunContext }) {
  const found = undeclaredResult(ctx);
  if (!found && !finished(ctx)) return null;
  return (
    <ResultSummary
      ok={!found}
      expectOk={false}
      outcome={found ? t(`${found.name} の結果としてハーネスが返したもの:`, `What the harness sent back as the result of ${found.name}:`) : t('宣言されていないツールの呼び出しは見つかりませんでした', 'No call to an undeclared tool was found')}
    >
      {found && <code className="mb-1 block break-all whitespace-pre-wrap">{found.text.slice(0, 400)}</code>}
      {t(
        'ハーネスはエラーで止まらず、エラーの文を「ツールの結果」として会話に足して、次のリクエストであなたに返しました。間違いを直すのはモデルの仕事です。',
        'The harness did not stop: it put the error text into the conversation as the tool’s result and handed it back to you in the next request. Fixing the mistake is the model’s job.',
      )}
    </ResultSummary>
  );
}

function ErrorResult({ ctx }: { ctx: RunContext }) {
  const dropped = ctx.calls.filter((c) => c.error && !c.response);
  return (
    <div className="space-y-3">
      <RetryGaps calls={ctx.calls} />
      <RetryEvents harness={ctx.harness} lines={ctx.lines} />
      {dropped.length > 0 && (
        <Callout kind="info" title={t('接続を切ったあと', 'After you dropped the connection')}>
          {t(
            `切ったリクエスト ${dropped.length} 件。そのあとハーネスが送ってきたリクエストは表の下の行、実行の状態は ${ctx.run?.status === 'running' ? '実行中' : `終了 (exit ${ctx.run?.exit?.code ?? '?'})`}。stderr と Harness output のタブに、ハーネス自身の言葉で何が起きたかが出ます。`,
            `${dropped.length} request(s) dropped. Any request the harness sent afterwards is in the rows below it; the run is ${ctx.run?.status === 'running' ? 'still running' : `finished (exit ${ctx.run?.exit?.code ?? '?'})`}. The stderr and Harness output tabs show what happened in the harness’s own words.`,
          )}
        </Callout>
      )}
    </div>
  );
}

function CompactionResult({ ctx }: { ctx: RunContext }) {
  const summaries = ctx.calls.filter((c) => c.llm?.conversation === 'compaction');
  if (summaries.length === 0 && !finished(ctx)) return null;
  return (
    <ResultSummary
      ok={summaries.length > 0}
      expectOk
      outcome={t(`要約のリクエスト ${summaries.length} 回 (全 ${ctx.calls.length} 回中)`, `${summaries.length} summary request(s) out of ${ctx.calls.length}`)}
    >
      {t(
        <>
          ハーネスは API の答えに書かれた usage.input_tokens を信じて「会話がコンテキストの上限に近い」と判断し、会話の要約をモデルに頼みました。実際の会話は小さいままです。要約の中身と、そのあとの会話の組み立て直しは <Link to="/context" className="text-indigo-700 underline">コンテキスト・キャッシュ・要約</Link> のページで詳しく見られます。
        </>,
        <>
          The harness believed the usage.input_tokens in the API’s answer, decided the conversation was close to the context limit, and asked the model for a summary, although the real conversation is still small. The <Link to="/context" className="text-indigo-700 underline">Context, caching and compaction</Link> page shows the summary prompt and the rebuilt history in detail.
        </>,
      )}
    </ResultSummary>
  );
}

/** the harness's own "read" tool; Claude Code's Read wants an absolute path (filled in at render from config) */
const READ_TOOL: Record<HarnessId, { name: string; input: string }> = {
  claude: { name: 'Read', input: '{"file_path": "<workspace>/src/calc.js"}' },
  codex: { name: 'exec_command', input: '{"cmd": "cat src/calc.js"}' },
  pi: { name: 'read', input: '{"path": "src/calc.js"}' },
};

/** the composer for requests from your own terminal sessions (the floating dock is hidden on this page) */
function TerminalPending() {
  const pending = usePending().filter((p) => p.runId.startsWith('interactive:'));
  return <Waiting pending={pending} />;
}

function ModeSwitch() {
  const gateway = useGateway();
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="text-slate-600">{t('いまの「LLM の応答」:', 'Current “LLM answers”:')}</span>
      <Badge color={gateway.mode === 'manual' ? 'amber' : 'slate'}>{tr(MODE_INFO[gateway.mode].label)}</Badge>
      {gateway.mode !== 'manual' ? (
        <Button small variant="secondary" onClick={() => void setGateway({ mode: 'manual' })}>
          {t('手動にする', 'Switch to Manual')}
        </Button>
      ) : (
        <Button small variant="secondary" onClick={() => void setGateway({ mode: 'script' })}>
          {t('台本に戻す', 'Back to Script')}
        </Button>
      )}
    </div>
  );
}

export function YouAreTheModel() {
  return (
    <Page
      title={t('あなたがモデル', 'You are the model')}
      lead={t(
        '本物のハーネスを動かし、LLM へのリクエストにあなたが答えます。ツール呼び出しを書けばハーネスがそれを実行し、テキストだけを書けばループが終わります。存在しないツールやエラーを返して、ハーネスがモデルの失敗をどう扱うかも確かめます。',
        'Run a real harness and answer its LLM requests yourself. Write a tool call and the harness runs it; write only text and the loop ends. Then return a tool that does not exist, or an error, and see how the harness handles a failing model.',
      )}
    >
      <Step n={1} title={t('最初のリクエストにツール呼び出しで答える', 'Answer the first request with a tool call')}>
        <p className="text-sm text-slate-600">
          {t(
            <>
              「実行」を押すと、ハーネスは 1 回目の LLM リクエストを送り、<strong>答えが返るまで開いた HTTP 接続の上で待ちます</strong>。その間、下に応答の欄が出ます。上の部分は会話の最後 (いまハーネスがあなたに渡しているもの、たいていは直前のツールの結果) で、応答の欄には台本の案があらかじめ入っています。最初の案はそのハーネスの「読む」ツールで <code>src/calc.js</code> を読む呼び出しです。
            </>,
            <>
              Press Run: the harness sends its first LLM request and <strong>waits on the open HTTP connection until an answer comes back</strong>. Meanwhile an answer form appears below. Its top part is the end of the conversation (what the harness is handing you now, usually the latest tool result); the form is pre-filled with the script’s suggestion. The first suggestion reads <code>src/calc.js</code> with that harness’s own “read” tool.
            </>,
          )}
        </p>
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-slate-200 text-left text-slate-500">
              <th className="py-1 pr-2">{t('ハーネス', 'Harness')}</th>
              <th className="py-1 pr-2">{t('ツール名', 'Tool name')}</th>
              <th className="py-1">{t('引数', 'Arguments')}</th>
            </tr>
          </thead>
          <tbody>
            {(['claude', 'codex', 'pi'] as HarnessId[]).map((h) => (
              <tr key={h} className="border-b border-slate-100">
                <td className="py-1 pr-2 font-semibold">{HARNESSES[h].name}</td>
                <td className="py-1 pr-2 font-mono">{READ_TOOL[h].name}</td>
                <td className="py-1 font-mono break-all">{READ_TOOL[h].input.replace('<workspace>', config.paths.workspace)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <Expectation ok>
          {t(
            'ハーネスが src/calc.js を読み、その結果を会話の最後に付けたリクエスト #2 が届く。そのあとも、答えるたびに次のリクエストが来る',
            'The harness reads src/calc.js and request #2 arrives with the result at the end of the conversation. From then on, every answer you send brings the next request',
          )}
        </Expectation>
        <RunConsole scenario="fix-test" mode="manual">
          {(ctx) => (
            <div className="space-y-3">
              <RunPending ctx={ctx} />
              <ToolCallResult ctx={ctx} />
            </div>
          )}
        </RunConsole>
        <Callout kind="info" title={t('台本の案について', 'About the suggestion')}>
          {t(
            '案は「何回目のリクエストか」で台本 (読む → npm test → 直す → npm test → 報告) から選ばれます。あなたが違う答えを返しても台本は 1 つ進むので、案が今の状況に合わないときは書き換えてください。',
            'The suggestion is picked from the script (read → npm test → fix → npm test → report) by request number. The script moves on one step even when you answered differently, so rewrite the suggestion when it no longer fits.',
          )}
        </Callout>
      </Step>

      <Step n={2} title={t('テキストだけで答える', 'Answer with text only')}>
        <p className="text-sm text-slate-600">
          {t(
            <>
              最初のリクエストで、応答の欄の種類を「ツール呼び出し」から <code>text</code> に変えて (または × で消して「+ text」)、たとえば <code>I fixed it.</code> と書いて返します。
            </>,
            <>
              On the first request, switch the block in the form from “tool call” to <code>text</code> (or remove it with × and use “+ text”), write something like <code>I fixed it.</code> and send it.
            </>,
          )}
        </p>
        <Expectation ok>
          {t(
            'ツール呼び出しのない答えでループが終わり、ハーネスはあなたの文を最終回答として出して exit 0 で終わる。何も直っていなくても確かめない',
            'An answer without a tool call ends the loop: the harness prints your text as the final answer and exits 0. It does not check that anything was actually fixed',
          )}
        </Expectation>
        <RunConsole scenario="fix-test" mode="manual">
          {(ctx) => (
            <div className="space-y-3">
              <RunPending ctx={ctx} />
              <TextResult ctx={ctx} />
            </div>
          )}
        </RunConsole>
      </Step>

      <Step n={3} title={t('宣言されていないツールを呼ぶ', 'Call a tool the request does not declare')}>
        <p className="text-sm text-slate-600">
          {t(
            <>
              ツール名を <code>NoSuchTool</code> のような、リクエストの <code>tools</code> にない名前に書き換えて返します (欄に「このリクエストでは宣言されていない」と出ます)。
            </>,
            <>
              Change the tool name to something that is not in the request’s <code>tools</code>, such as <code>NoSuchTool</code> (the form shows “not declared in this request”), and send it.
            </>,
          )}
        </p>
        <Expectation ok={false}>
          {t(
            'ハーネスはツールを実行せず、エラーの文をツールの結果として次のリクエストに入れて返してくる。実測の文言 (台本 bad-tool のツール名で測ったもの。あなたが書いた名前がそこに入る): Claude Code は "<tool_use_error>Error: No such tool available: NoSuchTool</tool_use_error>"、Codex は "unsupported call: no_such_tool"、pi は "Tool nosuch not found"',
            'The harness does not run anything; it puts an error text into the next request as the tool’s result. Measured texts (with the tool names of the scripted bad-tool scenario; the name you wrote takes their place): Claude Code "<tool_use_error>Error: No such tool available: NoSuchTool</tool_use_error>", Codex "unsupported call: no_such_tool", pi "Tool nosuch not found"',
          )}
        </Expectation>
        <RunConsole scenario="fix-test" mode="manual">
          {(ctx) => (
            <div className="space-y-3">
              <RunPending ctx={ctx} />
              <BadToolResult ctx={ctx} />
            </div>
          )}
        </RunConsole>
        <More summary={t('引数を間違えたとき (実測の文言)', 'Wrong arguments (measured texts)')}>
          {t(
            <>
              名前は正しく引数が違う場合 (たとえば Claude Code の <code>Read</code> に <code>file_path</code> ではなく <code>path</code> を渡す) も、同じくツールの結果としてエラーが返ります。Claude Code: <code>{'<tool_use_error>InputValidationError: Read failed due to the following issues:\nThe required parameter `file_path` is missing\nAn unexpected parameter `path` was provided</tool_use_error>'}</code>。Codex: <code>{'failed to parse function arguments: missing field `cmd` at line 1 column 16'}</code>。pi: <code>{'Validation failed for tool "read":\n  - path: missing'}</code>。
            </>,
            <>
              A correct name with wrong arguments (for example <code>path</code> instead of <code>file_path</code> for Claude Code’s <code>Read</code>) also comes back as an error in the tool result. Claude Code: <code>{'<tool_use_error>InputValidationError: Read failed due to the following issues:\nThe required parameter `file_path` is missing\nAn unexpected parameter `path` was provided</tool_use_error>'}</code>. Codex: <code>{'failed to parse function arguments: missing field `cmd` at line 1 column 16'}</code>. pi: <code>{'Validation failed for tool "read":\n  - path: missing'}</code>.
            </>,
          )}
        </More>
      </Step>

      <Step n={4} title={t('エラーを返す・接続を切る', 'Return an error, drop the connection')}>
        <p className="text-sm text-slate-600">
          {t(
            <>
              応答の欄の下で <code>429 rate_limit_error</code> (<code>retry-after: 2</code> 付き)、<code>529 overloaded_error</code>、<code>500 api_error</code> のどれかを選んで「エラーを返す」を押します。
            </>,
            <>
              Below the form, pick <code>429 rate_limit_error</code> (sent with <code>retry-after: 2</code>), <code>529 overloaded_error</code> or <code>500 api_error</code> and press “Return an error”.
            </>,
          )}
        </p>
        <Expectation ok={false}>
          {t(
            'ハーネスは少し待って同じ会話をもう一度送ってくる (新しいリクエストとして応答の欄に出る)。待ち時間は何回目の失敗か、retry-after があるかで変わりうる。529 → 429 → 500 と続けて返したときの実測: Claude Code は 517 ms、2,412 ms、2,424 ms。pi は 2 秒、4 秒、8 秒 (倍々で、retry-after には従わない)。Codex は別の実測 (429 → 500 → 503) で 2.0 秒、0.19 秒、0.37 秒。1 回だけ返したときの間隔は下の表で確かめる',
            'The harness waits a little and sends the same conversation again (it shows up in the form as a new request). The wait can depend on how many attempts have failed and on retry-after. Measured with 529 → 429 → 500 in a row: Claude Code waited 517 ms, 2,412 ms, 2,424 ms; pi 2 s, 4 s, 8 s (doubling, not following retry-after). Codex, in a separate measurement (429 → 500 → 503): 2.0 s, 0.19 s, 0.37 s. For a single error, read the gap in the table below',
          )}
        </Expectation>
        <RunConsole scenario="fix-test" mode="manual">
          {(ctx) => (
            <div className="space-y-3">
              <RunPending ctx={ctx} />
              <ErrorResult ctx={ctx} />
            </div>
          )}
        </RunConsole>
        <Callout kind="warn" title={t('「接続を切る」は測っていません', '“Drop the connection” was not measured')}>
          {t(
            <>
              「接続を切る」は、答えずに HTTP 接続を閉じます (ストリームの途中でネットワークが切れたのと同じ状況)。ハーネスがこれを再試行するのか、エラーで終わるのかは測っていないので、上の表 (次のリクエストが来るか、何 ms 後か)、stderr、Harness output のタブで確かめてください。
            </>,
            <>
              “Drop the connection” closes the HTTP connection without an answer (as if the network failed mid-stream). Whether a harness retries or ends with an error was not measured: check the table above (does another request arrive, and how many ms later?), the stderr tab and the Harness output tab.
            </>,
          )}
        </Callout>
        <Note>
          {t(
            <>
              待ち時間とメッセージの比較は <Link to="/errors" className="text-indigo-700 underline">API エラーと再試行</Link> のページにまとめてあります。
            </>,
            <>
              The <Link to="/errors" className="text-indigo-700 underline">API errors and retries</Link> page compares the delays and messages side by side.
            </>,
          )}
        </Note>
      </Step>

      <Step n={5} title={t('usage.input_tokens で嘘をつく', 'Lie in usage.input_tokens')}>
        <p className="text-sm text-slate-600">
          {t(
            <>
              最初のリクエストに台本どおりのツール呼び出しで答えるとき、欄の右下の <code>usage.input_tokens</code> に大きな数を入れます。Claude Code は <code>990000</code>、Codex は <code>250000</code> (どちらも台本の compaction シナリオと同じ値)。pi は <code>~/.pi/agent/settings.json</code> に <code>{'{"compaction":{"keepRecentTokens":1}}'}</code> がないと 190,000 でも要約しませんでした (<Link to="/context" className="text-indigo-700 underline">コンテキストのページ</Link> で設定できます)。
            </>,
            <>
              When you answer the first request with the suggested tool call, put a large number into <code>usage.input_tokens</code> at the bottom right of the form: <code>990000</code> for Claude Code, <code>250000</code> for Codex (the same values as the scripted compaction scenario). pi did not summarize even at 190,000 without <code>{'{"compaction":{"keepRecentTokens":1}}'}</code> in <code>~/.pi/agent/settings.json</code> (the <Link to="/context" className="text-indigo-700 underline">Context page</Link> sets it up).
            </>,
          )}
        </p>
        <Expectation ok>
          {t(
            '次のリクエストは要約のリクエストになる (応答の欄に compaction のバッジが付き、案には <summary> の文が入っている)。それに答えると、組み立て直した会話でループが続く',
            'The next request is a summary request (the form shows a compaction badge, and the suggestion is a <summary> text). Answer it and the loop continues with a rebuilt conversation',
          )}
        </Expectation>
        <RunConsole scenario="fix-test" mode="manual" harnesses={['claude', 'codex']}>
          {(ctx) => (
            <div className="space-y-3">
              <RunPending ctx={ctx} />
              <CompactionResult ctx={ctx} />
            </div>
          )}
        </RunConsole>
      </Step>

      <Callout kind="info" title={t('ハーネスはいつまで待つのか', 'How long does the harness wait?')}>
        {t(
          <>
            Claude Code はリクエストヘッダー <code>x-stainless-timeout: 600</code> を送っています。これはクライアント (SDK) 側のタイムアウトの秒数です。それを過ぎたときに何が起きるかは測っていません。本番では、遅いモデルや長い出力がこの時間に引っかからないかに注意します。
          </>,
          <>
            Claude Code sends the request header <code>x-stainless-timeout: 600</code>: the client’s (SDK’s) timeout in seconds. What happens when you take longer was not measured. In production, watch for slow models or long outputs running into this limit.
          </>,
        )}
      </Callout>

      <Callout kind="terminal" title={t('ヘッダーの「LLM の応答 → 手動」と自分のターミナル', 'The header’s “LLM answers → Manual” and your own terminal')}>
        {t(
          <>
            上の実行は、この実行だけを手動にしています。ヘッダーの「LLM の応答」を「手動」にすると、<strong>すべての実行</strong>と、自分のターミナルで開いたセッション (<code>{terminalCommand('claude')}</code>、<code>codex</code>、<code>pi</code>) のリクエストも、あなたが答えるまで待つようになります。ほかのページでは右下の箱に、このページでは下に応答の欄が出ます。
          </>,
          <>
            The runs above are manual on their own. Switching the header’s “LLM answers” to “Manual” makes <strong>every run</strong>, and the sessions you open in your own terminal (<code>{terminalCommand('claude')}</code>, <code>codex</code>, <code>pi</code>), wait for your answer too. On other pages the form appears in a box at the bottom right; on this page it appears below.
          </>,
        )}
        <div className="mt-2 space-y-2">
          <ModeSwitch />
          <TerminalPending />
        </div>
      </Callout>

      <Related
        links={[
          { to: '/loop', label: t('ループを 1 周ずつ見る', 'The loop, turn by turn'), why: t('台本が答えたときの同じループ', 'the same loop answered by the script') },
          { to: '/tools', label: t('ツールの定義と結果', 'Tool definitions and results'), why: t('同じ「読む」が 3 通りの名前と引数になる理由', 'why the same “read” has three names and argument shapes') },
          { to: '/errors', label: t('API エラーと再試行', 'API errors and retries'), why: t('再試行の間隔の実測', 'measured retry delays') },
          { to: '/context', label: t('コンテキスト・キャッシュ・要約', 'Context, caching and compaction'), why: t('要約のリクエストの中身', 'what is inside the summary request') },
        ]}
      />
    </Page>
  );
}
