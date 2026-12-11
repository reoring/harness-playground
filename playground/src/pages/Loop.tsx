import { RunConsole, type RunContext } from '../components/RunConsole';
import { ResultSummary } from '../components/ResultSummary';
import { Callout, Expectation, Page, Related, Step } from '../components/ui';
import { HARNESSES, terminalCommand } from '../lib/harness';
import { t } from '../lib/i18n';
import { normalizeEntry, normalizeEntryResponse } from '../lib/llm';

/** one row per LLM request: how big it was, how many messages it carried, what came back */
function TurnTable({ ctx }: { ctx: RunContext }) {
  const rows = ctx.calls.map((c, i) => {
    const req = normalizeEntry(c);
    const res = normalizeEntryResponse(c);
    const answer = res?.blocks.map((b) => (b.kind === 'tool_call' ? `${b.name}` : b.kind)).join(' + ') ?? (c.streaming ? '…' : c.error ? 'error' : '');
    return { i, bytes: c.request?.body?.length ?? 0, messages: req?.messages.length ?? 0, answer, status: c.response?.status, conv: c.llm?.conversation };
  });
  if (!rows.length) return null;
  return (
    <table className="w-full text-xs">
      <thead>
        <tr className="border-b border-slate-200 text-left text-slate-500">
          <th className="py-1 pr-2">#</th>
          <th className="py-1 pr-2">{t('リクエストの大きさ', 'Request size')}</th>
          <th className="py-1 pr-2">{t('会話の件数 (messages / input)', 'Conversation items (messages / input)')}</th>
          <th className="py-1">{t('モデルの答え', 'The model answered')}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.i} className="border-b border-slate-100">
            <td className="py-1 pr-2 font-mono">{r.i + 1}</td>
            <td className="py-1 pr-2 font-mono">{r.bytes.toLocaleString('en-US')} B</td>
            <td className="py-1 pr-2 font-mono">{r.messages}</td>
            <td className="py-1 font-mono">
              {r.status && r.status !== 200 ? `${r.status} ` : ''}
              {r.answer}
              {r.conv && r.conv !== 'main' ? ` (${r.conv})` : ''}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function FixResult({ ctx }: { ctx: RunContext }) {
  if (!ctx.run || ctx.run.status === 'running') return null;
  const tools = ctx.entries.filter((e) => e.kind === 'note' && e.to === 'tools');
  const failedTools = tools.filter((e) => (e.labelI18n?.en ?? e.label).startsWith('✗'));
  const lastTestOk = [...tools].reverse().find((e) => /npm test/.test(e.labelI18n?.en ?? e.label));
  const passed = !!lastTestOk && !(lastTestOk.labelI18n?.en ?? lastTestOk.label).startsWith('✗');
  return (
    <div className="space-y-3">
      <TurnTable ctx={ctx} />
      <ResultSummary
        ok={passed}
        expectOk
        outcome={t(
          `LLM リクエスト ${ctx.calls.length} 回、ツール実行 ${tools.length} 回 (失敗 ${failedTools.length})。最後の npm test は${passed ? '成功' : '失敗'}`,
          `${ctx.calls.length} LLM requests, ${tools.length} tool executions (${failedTools.length} failed). The last npm test ${passed ? 'passed' : 'failed'}`,
        )}
      >
        {t(
          <>
            表の「リクエストの大きさ」は毎回増えます。モデルは前回のことを覚えていないので、ハーネスは <strong>毎回、会話の最初から全部</strong> を送り直しています (増えるのは直前のツール呼び出しとその結果の 2 件だけ)。シーケンス図の行をクリックすると、そのリクエストの中身と「前回から増えた部分」が見られます。
          </>,
          <>
            The request size grows every time. The model remembers nothing between requests, so the harness <strong>sends the whole conversation from the start, every time</strong> (only the last tool call and its result are new). Click a row in the sequence diagram to see that request and what was added since the previous one.
          </>,
        )}
      </ResultSummary>
    </div>
  );
}

function ClaimResult({ ctx }: { ctx: RunContext }) {
  if (!ctx.run || ctx.run.status === 'running') return null;
  const tools = ctx.entries.filter((e) => e.kind === 'note' && e.to === 'tools');
  return (
    <ResultSummary
      ok={ctx.run.exit?.code === 0}
      expectOk
      outcome={t(`終了コード ${ctx.run.exit?.code ?? '?'}、ツール実行 ${tools.length} 回`, `exit code ${ctx.run.exit?.code ?? '?'}, ${tools.length} tool executions`)}
    >
      {t(
        <>
          ハーネスは「直しました」をそのまま最終回答として受け取り、正常に終了します。「リポジトリの変更」タブを開くと何も変わっていません。ループが正常に終わる合図は「モデルがツールを呼ばなかった」ことで、正しさの確認はモデル自身 (や、それを促すシステムプロンプト) に任されています。
        </>,
        <>
          The harness takes “fixed it” as the final answer and exits normally. Open the “Repository changes” tab: nothing changed. What ends the loop normally is “the model did not call a tool”; checking the work is left to the model (and to the system prompt that tells it to).
        </>,
      )}
    </ResultSummary>
  );
}

export function Loop() {
  return (
    <Page
      title={t('ループを 1 周ずつ見る', 'The loop, turn by turn')}
      lead={t(
        'コーディングエージェントの中心は「会話とツールの定義を LLM に送る → 返ってきたツール呼び出しを実行する → 結果を会話に足してまた送る」の繰り返しです。本物のハーネスを動かし、1 周が 1 回の HTTP リクエストであることと、毎回会話の全部が送り直されていることを確かめます。',
        'At the heart of a coding agent is a loop: send the conversation and the tool definitions to the LLM → run the tool calls that come back → append the results and send again. Run a real harness and see that one turn is one HTTP request, and that the whole conversation is sent again every time.',
      )}
    >
      <Step n={1} title={t('「テストを直して」を実行する', 'Run “Fix the failing test”')}>
        <p className="text-sm text-slate-600">
          {t(
            'デモのリポジトリ (/home/node/work/calc) には、add() が引き算になっているせいで落ちるテストがあります。LLM 役はゲートウェイの台本で、「読む → テストを実行 → 直す → もう一度テスト → 報告」を順に答えます。ツールを実際に実行するのはハーネスです。',
            'The demo repository (/home/node/work/calc) has a failing test: add() subtracts. The LLM is played by the gateway’s script, which answers “read → run the tests → fix → run the tests again → report” in turn. The harness is what actually runs the tools.',
          )}
        </p>
        <Expectation ok>
          {t(
            'LLM へのリクエストは 5 回。4 回はツール呼び出しで返り、5 回目のテキストの答えでループが終わる。最後の npm test は成功する',
            'Five LLM requests. Four come back with a tool call; the fifth, a text answer, ends the loop. The last npm test passes',
          )}
        </Expectation>
        <RunConsole scenario="fix-test" controls={['claudePermissions', 'codexSandbox', 'piWire']}>
          {(ctx) => <FixResult ctx={ctx} />}
        </RunConsole>
        <Callout kind="tip" title={t('3 つのハーネスで比べる', 'Compare the three harnesses')}>
          {t(
            <>
              上のタブを切り替えて同じことを実行してください。ループの形は同じですが、送っているものは大きく違います: Claude Code は 1 回目から約 50 KB (ツール定義 12 個と長いシステムプロンプト)、Codex は約 36 KB で編集を <code>apply_patch</code> という差分形式で行い、pi は約 5.5 KB (ツール 4 個) です。
            </>,
            <>
              Switch the tabs above and run the same thing. The loop has the same shape, but what is sent differs a lot: Claude Code sends about 50 KB from the first request (12 tool definitions and a long system prompt), Codex about 36 KB and edits with <code>apply_patch</code>, a diff format, and pi about 5.5 KB (four tools).
            </>,
          )}
        </Callout>
      </Step>

      <Step n={2} title={t('何もせずに「直しました」と答えさせる', 'Make the model claim “done” without doing anything')}>
        <Expectation ok>
          {t(
            'ハーネスは正常に終了する (exit 0)。ツールは 1 回も実行されず、ファイルも変わらない。ハーネスはモデルの言葉が本当か確かめない',
            'The harness exits normally (exit 0). No tool runs and no file changes. The harness does not check whether the model is telling the truth',
          )}
        </Expectation>
        <RunConsole scenario="claims-done" controls={['claudePermissions', 'codexSandbox']}>
          {(ctx) => <ClaimResult ctx={ctx} />}
        </RunConsole>
      </Step>

      <Callout kind="terminal" title={t('自分のターミナルで対話的に使う', 'Use it interactively in your own terminal')}>
        {t(
          <>
            <code>{terminalCommand('claude')}</code> (または <code>codex</code> / <code>pi</code>) で、いつもの対話画面が開きます。ここで入力したプロンプトのリクエストも右の HTTP トレースに流れます。ヘッダーの「LLM の応答」を「手動」にすると、{HARNESSES.claude.name} の画面が待っているあいだに、ブラウザでモデルの代わりに答えられます。
          </>,
          <>
            <code>{terminalCommand('claude')}</code> (or <code>codex</code> / <code>pi</code>) opens the usual interactive screen. Requests for the prompts you type there also show up in the HTTP trace on the right. Switch “LLM answers” in the header to “Manual” and you can answer in the model’s place from the browser while {HARNESSES.claude.name} waits.
          </>,
        )}
      </Callout>

      <Related
        links={[
          { to: '/you-are-the-model', label: t('あなたがモデル', 'You are the model'), why: t('台本の代わりに自分で答える', 'answer yourself instead of the script') },
          { to: '/system-prompt', label: t('システムプロンプト', 'System prompt'), why: t('50 KB の中身', 'what is in those 50 KB') },
          { to: '/tools', label: t('ツールの定義と結果', 'Tool definitions and results'), why: t('同じ「読む・直す」の 3 通りの形', 'three shapes of the same “read” and “edit”') },
          { to: '/mini', label: t('最小のハーネス', 'A minimal harness'), why: t('このループを 100 行で書く', 'this loop in about 100 lines') },
        ]}
      />
    </Page>
  );
}
