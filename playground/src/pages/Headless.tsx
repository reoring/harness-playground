import { JsonView } from '../components/JsonView';
import { ResultSummary } from '../components/ResultSummary';
import { RunConsole, type RunContext } from '../components/RunConsole';
import { Badge, Callout, Expectation, More, Note, Page, Related, Step } from '../components/ui';
import { HARNESS_IDS, HARNESSES, type HarnessId } from '../lib/harness';
import { t, tr, type Text } from '../lib/i18n';
import { jsonEvents } from '../lib/runs';

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

/** the name an embedding program would switch on: claude type/subtype, codex type + item.type, pi type */
function eventKey(harness: HarnessId, e: Json): string {
  if (harness === 'claude') return `${String(e.type ?? '?')}${e.subtype ? `/${String(e.subtype)}` : ''}`;
  if (harness === 'codex') return `${String(e.type ?? '?')}${isObj(e.item) ? ` ${String(e.item.type)}` : ''}`;
  return String(e.type ?? '?');
}

function EventTimeline({ ctx }: { ctx: RunContext }) {
  const events = jsonEvents(ctx.lines);
  if (!events.length) return null;
  const keys = events.map(({ event }) => eventKey(ctx.harness, event));
  const runs: Array<{ key: string; n: number }> = [];
  for (const k of keys) {
    const last = runs.at(-1);
    if (last && last.key === k) last.n++;
    else runs.push({ key: k, n: 1 });
  }
  const counts = new Map<string, number>();
  for (const k of keys) counts.set(k, (counts.get(k) ?? 0) + 1);
  return (
    <div className="space-y-2 rounded-md border border-slate-200 bg-white p-2">
      <div className="text-xs font-semibold text-slate-600">
        {t(`${HARNESSES[ctx.harness].name} の stdout: JSON ${events.length} 行の順番`, `${HARNESSES[ctx.harness].name} stdout: the order of ${events.length} JSON lines`)}
      </div>
      <div className="flex flex-wrap items-center gap-1 font-mono text-[11px]">
        {runs.map((r, i) => (
          <span key={i} className="flex items-center gap-1">
            {i > 0 && <span className="text-slate-300">→</span>}
            <span className="rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-indigo-800">
              {r.key}
              {r.n > 1 && <span className="text-slate-500"> ×{r.n}</span>}
            </span>
          </span>
        ))}
      </div>
      <table className="text-[11px]">
        <tbody>
          {[...counts.entries()].map(([k, n]) => (
            <tr key={k}>
              <td className="pr-3 font-mono text-slate-700">{k}</td>
              <td className="font-mono text-slate-500">{n}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** what an embedding program reads at the end of the stream */
function FinalEvent({ ctx }: { ctx: RunContext }) {
  const events = jsonEvents(ctx.lines).map(({ event }) => event);
  const final =
    ctx.harness === 'claude'
      ? events.findLast((e) => e.type === 'result')
      : ctx.harness === 'codex'
        ? events.findLast((e) => e.type === 'turn.completed')
        : events.findLast((e) => e.type === 'agent_end');
  if (!final) return null;
  const facts: Array<[string, string]> =
    ctx.harness === 'claude'
      ? [
          ['subtype', String(final.subtype)],
          ['num_turns', String(final.num_turns)],
          ['total_cost_usd', String(final.total_cost_usd)],
          ['permission_denials', String(Array.isArray(final.permission_denials) ? final.permission_denials.length : '—')],
        ]
      : ctx.harness === 'codex'
        ? Object.entries(isObj(final.usage) ? final.usage : {}).map(([k, v]) => [k, String(v)])
        : [['agent_settled', events.some((e) => e.type === 'agent_settled') ? '✓' : '—']];
  return (
    <div className="space-y-1 text-xs">
      <div className="font-semibold text-slate-600">
        {t('終わりのイベント', 'The final event')}: <code className="font-mono">{eventKey(ctx.harness, final)}</code>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-0.5 font-mono text-[11px]">
        {facts.map(([k, v]) => (
          <span key={k}>
            <span className="text-slate-500">{k}</span> {v}
          </span>
        ))}
      </div>
      <More summary={t('JSON の全体', 'The whole JSON')}>
        <JsonView value={final} className="max-h-80 overflow-y-auto !p-2 text-[11px]" />
      </More>
    </div>
  );
}

function StreamResult({ ctx }: { ctx: RunContext }) {
  const stderr = ctx.lines.filter((l) => l.stream === 'stderr');
  const done = !!ctx.run && ctx.run.status !== 'running';
  return (
    <div className="space-y-3">
      <EventTimeline ctx={ctx} />
      {done && <FinalEvent ctx={ctx} />}
      {stderr.length > 0 && (
        <div className="text-xs">
          <div className="font-semibold text-slate-600">{t(`stderr の先頭 (${stderr.length} 行)`, `Start of stderr (${stderr.length} lines)`)}</div>
          <pre className="max-h-32 overflow-auto rounded bg-slate-900 p-2 font-mono text-[11px] whitespace-pre-wrap text-slate-200">
            {stderr
              .slice(0, 4)
              .map((l) => l.text)
              .join('\n')}
          </pre>
        </div>
      )}
      {done && ctx.run && (
        <ResultSummary
          ok={ctx.run.exit?.code === 0}
          expectOk
          outcome={t(
            `終了コード ${ctx.run.exit?.code ?? ctx.run.exit?.signal ?? '?'}、JSON ${jsonEvents(ctx.lines).length} 行、stderr ${stderr.length} 行`,
            `exit code ${ctx.run.exit?.code ?? ctx.run.exit?.signal ?? '?'}, ${jsonEvents(ctx.lines).length} JSON lines, ${stderr.length} stderr lines`,
          )}
        >
          {t(
            <>
              組み込むプログラムが頼りにするのは、stdout の JSON の行、終了コード、そして終わりのイベントです。stderr は人間向けのメッセージなので、解析しないほうが安全です。タブを切り替えて同じことを実行し、イベントの名前と順番を比べてください。中身を 1 行ずつ見るには上の「ハーネスの出力」タブを使います。
            </>,
            <>
              An embedding program relies on the JSON lines on stdout, the exit code and the final event. stderr carries messages for humans; better not to parse it. Switch the tabs and run the same thing to compare the event names and their order. The “Harness output” tab above shows each line in full.
            </>,
          )}
        </ResultSummary>
      )}
    </div>
  );
}

function PlanResult({ ctx }: { ctx: RunContext }) {
  if (!ctx.run || ctx.run.status === 'running') return null;
  const events = jsonEvents(ctx.lines).map(({ event }) => event);
  const denied = events.filter((e) => e.type === 'system' && e.subtype === 'permission_denied');
  const result = events.findLast((e) => e.type === 'result');
  const denials = result && Array.isArray(result.permission_denials) ? result.permission_denials.length : null;
  const failed = ctx.entries.filter((e) => e.kind === 'note' && e.to === 'tools' && (e.labelI18n?.en ?? e.label).startsWith('✗'));
  const code = ctx.run.exit?.code;
  return (
    <ResultSummary
      ok={code === 0}
      expectOk={false}
      outcome={t(
        `終了コード ${code ?? '?'}。失敗したツール ${failed.length} 個、system/permission_denied ${denied.length} 行${denials !== null ? `、result.permission_denials ${denials} 件` : ''}`,
        `exit code ${code ?? '?'}. ${failed.length} failed tool(s), ${denied.length} system/permission_denied line(s)${denials !== null ? `, result.permission_denials: ${denials}` : ''}`,
      )}
    >
      {t(
        <>
          組み込む側は「終了コード 0 なら成功」とだけ判断しないこと。拒否は result の permission_denials と system/permission_denied に、ツールの失敗は tool_result の is_error に出ます。どのモードで何が拒否されるかは <strong>権限・サンドボックス・フック</strong> のページで比べられます。
        </>,
        <>
          An embedding program should not treat “exit code 0” as the only success signal. Denials show up in the result’s permission_denials and in system/permission_denied lines; tool failures in the tool_result’s is_error. The <strong>Permissions, sandbox and hooks</strong> page compares what each mode denies.
        </>,
      )}
    </ResultSummary>
  );
}

type MapRow = { phase: Text; cells: Record<HarnessId, string> };

const MAPPING: MapRow[] = [
  {
    phase: { ja: '開始', en: 'Start' },
    cells: { claude: 'system/init {tools: [22 names], …}', codex: 'thread.started {thread_id}, turn.started', pi: 'session {version:3, id, cwd}, agent_start, turn_start' },
  },
  {
    phase: { ja: 'モデルの出力', en: 'Assistant output' },
    cells: { claude: 'assistant {message}', codex: 'item.completed agent_message', pi: 'message_start, message_update, message_end' },
  },
  {
    phase: { ja: 'ツールの実行', en: 'Tool execution' },
    cells: { claude: 'user {message: tool_result}', codex: 'item.started / item.completed command_execution, file_change', pi: 'tool_execution_start / tool_execution_end, turn_end {message, toolResults}' },
  },
  {
    phase: { ja: '拒否と再試行', en: 'Denials and retries' },
    cells: { claude: 'system/permission_denied, system/api_retry', codex: 'error {message: "Reconnecting... 1/5 …"}', pi: 'auto_retry_start {attempt, maxAttempts, delayMs}' },
  },
  {
    phase: { ja: '終了', en: 'End' },
    cells: { claude: 'result {num_turns, total_cost_usd, permission_denials, modelUsage}', codex: 'turn.completed {usage}', pi: 'agent_end, agent_settled' },
  },
];

export function Headless() {
  return (
    <Page
      title={t('組み込み (JSON 出力)', 'Embedding (JSON output)')}
      lead={t(
        '3 つのハーネスはどれも、画面を出さずに 1 回実行して JSON の行を stdout に流すモードを持っています。CI やほかのプログラムに組み込むときに読むのはこの流れです。同じ作業をさせてイベントの名前と順番を比べ、終了コードの意味も確かめます。',
        'All three harnesses have a mode that runs once without a screen and streams JSON lines to stdout. That stream is what you read when you embed a harness in CI or another program. Give them the same task, compare the event names and their order, and see what the exit code does and does not tell you.',
      )}
    >
      <Step n={1} title={t('3 つの JSON の流れを比べる', 'Compare the three JSON streams')}>
        <p className="text-sm text-slate-600">
          {t(
            <>
              このページの実行はすべてヘッドレスです: <code>{HARNESSES.claude.headless}</code>、<code>{HARNESSES.codex.headless}</code>、<code>{HARNESSES.pi.headless}</code>。下に、出てきたイベントの種類を順番どおり (同じものが続くときは ×n) と、種類ごとの数で並べます。
            </>,
            <>
              Every run on this page is headless: <code>{HARNESSES.claude.headless}</code>, <code>{HARNESSES.codex.headless}</code>, <code>{HARNESSES.pi.headless}</code>. Below, the event types appear in order (×n for repeats) together with a count per type.
            </>,
          )}
        </p>
        <Expectation ok>
          {t(
            'どれも終了コード 0 で終わる。stdout は 1 行 1 イベントの JSON で、名前は違っても「開始 → モデルの出力 → ツールの実行 → 終わりのイベント」という形は同じ',
            'All of them exit with code 0. stdout is one JSON event per line; the names differ, but the shape is the same: start → model output → tool execution → a final event',
          )}
        </Expectation>
        <RunConsole scenario="fix-test">{(ctx) => <StreamResult ctx={ctx} />}</RunConsole>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-left text-slate-500">
                <th className="py-1 pr-2" />
                {HARNESS_IDS.map((h) => (
                  <th key={h} className="py-1 pr-2">
                    {HARNESSES[h].name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {MAPPING.map((r) => (
                <tr key={r.phase.en} className="border-b border-slate-100 align-top">
                  <td className="py-1 pr-2 font-semibold whitespace-nowrap">{tr(r.phase)}</td>
                  {HARNESS_IDS.map((h) => (
                    <td key={h} className="py-1 pr-2 font-mono text-[11px]">
                      {r.cells[h]}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <More summary={t('Claude Code の init が挙げる 22 個のツール', 'The 22 tools Claude Code’s init lists')}>
          <code className="text-[11px]">
            Task, Bash, CronCreate, CronDelete, CronList, Edit, EnterWorktree, ExitWorktree, ListAgents, Monitor, NotebookEdit, Read, ReportFindings, ScheduleWakeup, SendMessage, Skill, TaskStop, ToolSearch, WebFetch, WebSearch, Workflow, Write
          </code>
        </More>
      </Step>

      <Step n={2} title={t('終了コードが 0 でないとき (Claude Code の plan モード)', 'When the exit code is not 0 (Claude Code plan mode)')}>
        <Expectation ok={false}>
          {t(
            <>
              Read は通る。Bash は「Auto mode is unavailable: its safety check does not run for this session, so Bash was not run. …」で実行されず、Edit は <code>Cannot write to /home/node/work/calc/src/calc.js while in plan mode.</code> で拒否される。終了コードは 1
            </>,
            <>
              Read goes through. Bash is not run (“Auto mode is unavailable: its safety check does not run for this session, so Bash was not run. …”) and Edit is denied with <code>Cannot write to /home/node/work/calc/src/calc.js while in plan mode.</code> The exit code is 1
            </>,
          )}
        </Expectation>
        <RunConsole harnesses={['claude']} scenario="fix-test" options={{ claude: { claudePermissions: 'plan' } }} controls={['claudePermissions']}>
          {(ctx) => (
            <div className="space-y-3">
              <EventTimeline ctx={ctx} />
              <PlanResult ctx={ctx} />
            </div>
          )}
        </RunConsole>
      </Step>

      <Step n={3} title={t('組み込むときの注意 (実測)', 'Things to know when embedding (measured)')}>
        <div className="space-y-3">
          <Callout kind="warn" title={<>{HARNESSES.codex.name}: stdin</>}>
            {t(
              <>
                <code>codex exec</code> は stdin からも入力を読みます (stderr に <code>Reading additional input from stdin...</code>)。ほかのプログラムから起動するときは、開いたままのパイプを待たせないように stdin を閉じるか <code>{'< /dev/null'}</code> を付けてください (この playground のランナーは起動直後に stdin を閉じています)。stderr にはもう 1 つ、exec は承認の依頼を拒否するという WARNING が出ます: 承認が必要な操作 (read-only での apply_patch など) は <code>approval request failed</code> になります。
              </>,
              <>
                <code>codex exec</code> also reads input from stdin (stderr: <code>Reading additional input from stdin...</code>). When another program starts it, close stdin or add <code>{'< /dev/null'}</code> so it is not left waiting on an open pipe (this playground’s runner closes stdin right after the start). stderr also carries a WARNING that exec rejects approval requests: anything that needs approval (apply_patch under read-only, for example) ends in <code>approval request failed</code>.
              </>,
            )}
          </Callout>
          <Callout kind="info" title={<>{HARNESSES.claude.name}: -p</>}>
            {t(
              <>
                <code>claude -p</code> で動くときの Claude Code は、システムプロンプトで <code>You are a Claude agent, built on Anthropic's Claude Agent SDK.</code> と名乗り、請求用ヘッダーのブロックは <code>cc_entrypoint=sdk-cli</code>、user-agent は <code>claude-cli/2.1.341 (external, sdk-cli)</code> です。対話画面のときにこれらがどうなるかは、自分のターミナルで対話セッションを開いて HTTP トレースで見比べてください。JSON の流れは <code>--output-format stream-json --verbose</code> で得られ、サブエージェントのメッセージには <code>parent_tool_use_id</code> が付きます。
              </>,
              <>
                Run as <code>claude -p</code>, Claude Code introduces itself in the system prompt as <code>You are a Claude agent, built on Anthropic's Claude Agent SDK.</code>, the billing header block says <code>cc_entrypoint=sdk-cli</code>, and the user-agent is <code>claude-cli/2.1.341 (external, sdk-cli)</code>. To see what these look like for the interactive screen, open an interactive session in your own terminal and compare in the HTTP trace. The JSON stream comes from <code>--output-format stream-json --verbose</code>; sub-agent messages carry <code>parent_tool_use_id</code>.
              </>,
            )}
          </Callout>
          <Callout kind="info" title={<>{HARNESSES.pi.name}: --mode json</>}>
            {t(
              <>
                pi の JSON は LF (\n) だけで行に分けてください。JSON の文字列には U+2028 / U+2029 がそのまま入りうるので、これも改行として扱う分け方 (たとえば Python の <code>str.splitlines()</code>) では JSON の行が途中で切れます。pi にほかにどんな動かし方があるかは <code>pi --help</code> で確かめられます。
              </>,
              <>
                Split pi’s JSON on LF (\n) only. JSON strings may carry raw U+2028 / U+2029, and a splitter that also treats those as line breaks (Python’s <code>str.splitlines()</code>, for example) cuts a JSON line in half. <code>pi --help</code> shows which other ways of running pi exist.
              </>,
            )}
          </Callout>
          <Note>
            <Badge color="slate">{t('実測', 'measured')}</Badge> {t('Claude Code 2.1.341、Codex CLI 0.177.0、pi 1.9.1 で確かめた内容。', 'Checked with Claude Code 2.1.341, Codex CLI 0.177.0 and pi 1.9.1.')}
          </Note>
        </div>
      </Step>

      <Callout kind="terminal" title={t('自分のターミナルで JSON の流れを見る', 'Watch the JSON stream in your own terminal')}>
        <div className="space-y-1 font-mono text-[11px]">
          <div>docker compose exec harness claude -p "Fix the failing test" --output-format stream-json --verbose</div>
          <div>docker compose exec -T harness codex exec --json --skip-git-repo-check -s workspace-write "Fix the failing test" {'< /dev/null'}</div>
          <div>docker compose exec harness pi --mode json "Fix the failing test"</div>
        </div>
        <div className="mt-1 text-xs">
          {t('LLM の応答はヘッダーで選んだゲートウェイの設定 (台本のシナリオ) に従います。', 'The LLM answers follow the gateway setting chosen in the header (the scripted scenario).')}
        </div>
      </Callout>

      <Related
        links={[
          { to: '/permissions', label: t('権限・サンドボックス・フック', 'Permissions, sandbox and hooks'), why: t('どのモードで何が拒否され、終了コードがどうなるか', 'what each mode denies and how the run ends') },
          { to: '/errors', label: t('API エラーと再試行', 'API errors and retries'), why: t('api_retry / error / auto_retry_start を実際に出す', 'produce api_retry / error / auto_retry_start for real') },
          { to: '/sessions', label: t('セッションと再開', 'Sessions and resume'), why: t('ヘッドレスの実行も続きから再開できる', 'headless runs can be resumed too') },
          { to: '/loop', label: t('ループを 1 周ずつ見る', 'The loop, turn by turn'), why: t('イベントの裏で送られているリクエスト', 'the requests behind the events') },
        ]}
      />
    </Page>
  );
}
