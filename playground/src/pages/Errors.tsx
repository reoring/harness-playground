import { useState } from 'react';
import { RunConsole, type RunContext } from '../components/RunConsole';
import { ResultSummary } from '../components/ResultSummary';
import { Callout, Expectation, Page, Related, Step } from '../components/ui';
import type { HarnessId } from '../lib/harness';
import { HARNESSES, terminalCommand } from '../lib/harness';
import { t, tr, type Text } from '../lib/i18n';
import { jsonEvents, type RunLine } from '../lib/runs';
import { Link } from '../lib/router';
import type { TraceEntry } from '../lib/trace';

const ms = (n: number) => `${Math.round(n).toLocaleString('en-US')} ms`;

/**
 * One row per LLM request of a run: its status, the retry-after it got, and how long the harness waited after the
 * previous request had finished before it sent this one (the backoff, measured live).
 */
export function RetryGaps({ calls }: { calls: TraceEntry[] }) {
  if (calls.length === 0) return null;
  const sorted = [...calls].sort((a, b) => a.ts - b.ts);
  const t0 = sorted[0].ts;
  const showRetryCount = sorted.some((c) => c.request?.headers['x-stainless-retry-count'] !== undefined);
  return (
    <table className="w-full text-xs">
      <thead>
        <tr className="border-b border-slate-200 text-left text-slate-500">
          <th className="py-1 pr-2">#</th>
          <th className="py-1 pr-2">{t('開始 (最初から)', 'Started (from the first)')}</th>
          <th className="py-1 pr-2">{t('前の応答からの待ち時間', 'Wait after the previous answer')}</th>
          <th className="py-1 pr-2">{t('ゲートウェイの答え', 'Gateway answered')}</th>
          <th className="py-1 pr-2">retry-after</th>
          {showRetryCount && <th className="py-1">x-stainless-retry-count</th>}
        </tr>
      </thead>
      <tbody>
        {sorted.map((c, i) => {
          const prev = sorted[i - 1];
          const gap = prev ? c.ts - (prev.ts + (prev.durationMs ?? 0)) : null;
          const status = c.response?.status;
          return (
            <tr key={c.id} className="border-b border-slate-100">
              <td className="py-1 pr-2 font-mono">{i + 1}</td>
              <td className="py-1 pr-2 font-mono">+{ms(c.ts - t0)}</td>
              <td className="py-1 pr-2 font-mono font-semibold">{gap === null ? '—' : ms(gap)}</td>
              <td className={`py-1 pr-2 font-mono ${status && status >= 400 ? 'text-rose-700' : ''}`}>
                {c.streaming ? '…' : c.error ? t('切断', 'dropped') : `${status ?? ''} ${status && status >= 400 ? '' : (c.llm?.reply ?? '')}`}
              </td>
              <td className="py-1 pr-2 font-mono">{c.response?.headers['retry-after'] ?? ''}</td>
              {showRetryCount && <td className="py-1 font-mono">{c.request?.headers['x-stainless-retry-count'] ?? ''}</td>}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** the retry notices each harness prints on stdout */
function retryEvents(harness: HarnessId, lines: RunLine[]): string[] {
  const cut = (s: unknown, n = 160) => {
    const x = typeof s === 'string' ? s : JSON.stringify(s ?? '');
    return x.length > n ? x.slice(0, n) + '…' : x;
  };
  return jsonEvents(lines).flatMap(({ event: e }) => {
    if (harness === 'claude' && e.type === 'system' && e.subtype === 'api_retry')
      return [`system/api_retry attempt ${String(e.attempt)}/${String(e.max_retries)} · retry_delay_ms ${String(e.retry_delay_ms)} · ${String(e.error_status)} ${String(e.error)}`];
    if (harness === 'codex' && e.type === 'error') return [`error: ${cut(e.message)}`];
    if (harness === 'pi' && e.type === 'auto_retry_start') return [`auto_retry_start attempt ${String(e.attempt)}/${String(e.maxAttempts)} · delayMs ${String(e.delayMs)} · ${cut(e.errorMessage, 90)}`];
    return [];
  });
}

export function RetryEvents({ harness, lines }: { harness: HarnessId; lines: RunLine[] }) {
  const events = retryEvents(harness, lines);
  return (
    <div className="space-y-1">
      <div className="text-[11px] font-semibold text-slate-500">{t(`${HARNESSES[harness].name} が stdout に出した再試行の知らせ`, `Retry notices ${HARNESSES[harness].name} printed on stdout`)}</div>
      {events.length === 0 ? (
        <div className="text-xs text-slate-500">{t('(まだありません)', '(none yet)')}</div>
      ) : (
        <ul className="space-y-0.5 font-mono text-[11px] text-slate-700">
          {events.map((ev, i) => (
            <li key={i} className="break-all">
              {ev}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ScenarioResult({ ctx }: { ctx: RunContext }) {
  const errors = ctx.calls.filter((c) => (c.response?.status ?? 0) >= 400);
  const last = ctx.calls[ctx.calls.length - 1];
  const done = !!ctx.run && ctx.run.status !== 'running';
  const recovered = done && last?.response?.status === 200 && ctx.run?.exit?.code === 0;
  return (
    <div className="space-y-3">
      <RetryGaps calls={ctx.calls} />
      <RetryEvents harness={ctx.harness} lines={ctx.lines} />
      {done && (
        <ResultSummary
          ok={recovered}
          expectOk
          outcome={t(
            `LLM リクエスト ${ctx.calls.length} 回 (うちエラー ${errors.length} 回)、最後の答えは ${last?.response?.status ?? '—'}、終了コード ${ctx.run?.exit?.code ?? '?'}`,
            `${ctx.calls.length} LLM requests (${errors.length} errors), the last answer was ${last?.response?.status ?? '—'}, exit code ${ctx.run?.exit?.code ?? '?'}`,
          )}
        >
          {t(
            <>
              表の「前の応答からの待ち時間」が、ハーネスが自分で決めた待ち時間 (バックオフ) です。モデルの側から見ると、再試行は「同じ会話をもう一度送ってきた新しいリクエスト」でしかありません。シーケンス図で 2 回目以降のリクエストを開くと、中身が 1 回目と同じであることが確かめられます。
            </>,
            <>
              “Wait after the previous answer” is the delay (backoff) the harness chose by itself. From the model’s side a retry is just a new request carrying the same conversation again: open the second and later requests in the sequence diagram and compare them with the first.
            </>,
          )}
        </ResultSummary>
      )}
    </div>
  );
}

const EXPECT: Record<HarnessId, Text> = {
  claude: {
    ja: '3 回のエラーのたびに再試行し、4 回目のリクエストで成功して exit 0。実測の待ち時間は 529 のあと 517 ms、429 (retry-after: 2) のあと 2,412 ms、500 のあと 2,424 ms。stdout に "system/api_retry" が 3 回出る (max_retries 10、error は overloaded / rate_limit / server_error)。リクエストヘッダー "x-stainless-retry-count" はずっと 0',
    en: 'It retries after each of the three errors, succeeds on the 4th request and exits 0. Measured waits: 517 ms after the 529, 2,412 ms after the 429 (retry-after: 2), 2,424 ms after the 500. stdout shows "system/api_retry" three times (max_retries 10, error overloaded / rate_limit / server_error). The request header "x-stainless-retry-count" stays 0',
  },
  codex: {
    ja: '別の実測 (429 → 500 → 503) では 429 (retry-after: 2) のあと 2.0 秒、500 のあと 0.19 秒、503 のあと 0.37 秒待って再試行し、成功した。stdout には一度だけ "Reconnecting... 1/5 (exceeded retry limit, last status: 429 Too Many Requests)" が出た。この台本は最初に 529 を返すが、Codex の 529 は測っていない。下の表と stdout で確かめる',
    en: 'In a separate measurement (429 → 500 → 503) it waited 2.0 s after the 429 (retry-after: 2), 0.19 s after the 500 and 0.37 s after the 503, then succeeded. stdout showed "Reconnecting... 1/5 (exceeded retry limit, last status: 429 Too Many Requests)" once. This script starts with a 529, which was not measured for Codex: check the table and stdout below',
  },
  pi: {
    ja: '2 秒、4 秒、8 秒と倍々に待って再試行し、4 回目のリクエストで成功する。429 の retry-after: 2 には従わない (4 秒待つ)。stdout に "auto_retry_start" (maxAttempts 3、delayMs、errorMessage) が出て、失敗した回ごとに stopReason "error" の assistant メッセージが出る',
    en: 'It waits 2 s, 4 s, 8 s (doubling) and succeeds on the 4th request. It does not follow the 429’s retry-after: 2 (it waits 4 s). stdout shows "auto_retry_start" (maxAttempts 3, delayMs, errorMessage) and an assistant message with stopReason "error" for every failed attempt',
  },
};

type Row = { harness: HarnessId; delays: Text; stdout: string; retryAfter: Text };

const MEASURED: Row[] = [
  {
    harness: 'claude',
    delays: { ja: '529 → 517 ms、429 → 2,412 ms、500 → 2,424 ms、4 回目で成功', en: '529 → 517 ms, 429 → 2,412 ms, 500 → 2,424 ms, success on the 4th' },
    stdout: '{"type":"system","subtype":"api_retry","attempt":N,"max_retries":10,"retry_delay_ms":…,"error_status":529,"error":"overloaded"}',
    retryAfter: { ja: '区別できない (429 のあと 2.4 秒待ったが、retry-after のない 500 のあとも 2.4 秒)', en: 'Cannot tell (2.4 s after the 429, but also 2.4 s after the 500 that had no retry-after)' },
  },
  {
    harness: 'codex',
    delays: { ja: '429 → 2.0 s、500 → 0.19 s、503 → 0.37 s、そのあと成功', en: '429 → 2.0 s, 500 → 0.19 s, 503 → 0.37 s, then success' },
    stdout: '{"type":"error","message":"Reconnecting... 1/5 (exceeded retry limit, last status: 429 Too Many Requests)"}',
    retryAfter: { ja: '従ったように見える (429 だけ 2.0 秒、ほかは 0.4 秒未満)', en: 'Looks like it (2.0 s only after the 429; under 0.4 s after the others)' },
  },
  {
    harness: 'pi',
    delays: { ja: '529 → 2 s、429 → 4 s、500 → 8 s、4 回目で成功', en: '529 → 2 s, 429 → 4 s, 500 → 8 s, success on the 4th' },
    stdout: '{"type":"auto_retry_start","attempt":1,"maxAttempts":3,"delayMs":2000,"errorMessage":"529 {…overloaded_error…}"}',
    retryAfter: { ja: '従わない (retry-after: 2 なのに 4 秒)', en: 'No (4 s despite retry-after: 2)' },
  },
];

function ManualResult({ ctx }: { ctx: RunContext }) {
  return (
    <div className="space-y-3">
      <RetryGaps calls={ctx.calls} />
      <RetryEvents harness={ctx.harness} lines={ctx.lines} />
      {ctx.run && ctx.run.status !== 'running' && (
        <Callout kind="info" title={t('読み取り方', 'How to read it')}>
          {t(
            <>
              エラーを返した直後の行の「待ち時間」が、そのエラーに対するハーネスの判断です。429 で retry-after を変えて (応答の欄から送る値は 2) 間隔が変わるか、400 のあとに再試行が来るか、要約のリクエストが来るか、そのまま終了するかを、表と stdout と終了コードで確かめてください。
            </>,
            <>
              The wait in the row right after an error is the harness’s decision about that error. Check in the table, stdout and the exit code whether the gap follows retry-after (the composer sends 2), and whether a 400 is retried, followed by a summary request, or ends the run.
            </>,
          )}
        </Callout>
      )}
    </div>
  );
}

export function Errors() {
  const [harness, setHarness] = useState<HarnessId>('claude');
  return (
    <Page
      title={t('API エラーと再試行', 'API errors and retries')}
      lead={t(
        'LLM の API は混雑 (529)、レート制限 (429)、サーバーエラー (500) で失敗します。ゲートウェイにエラーを 3 回続けて返させ、それぞれのハーネスがどれだけ待って、何回まで、どう報告しながら再試行するかを実際の時刻で比べます。',
        'LLM APIs fail when they are overloaded (529), rate-limited (429) or broken (500). Make the gateway fail three times in a row and compare, with real timestamps, how long each harness waits, how many times it tries and how it reports the retries.',
      )}
    >
      <Step n={1} title={t('529 → 429 → 500 → 成功、を 3 つのハーネスで', '529 → 429 → 500 → success, in each harness')}>
        <p className="text-sm text-slate-600">
          {t(
            <>
              台本 <code>errors</code> は、1 回目に 529 overloaded、2 回目に 429 rate limit (<code>retry-after: 2</code> 付き)、3 回目に 500 を返し、4 回目にテキストで答えます。台本はどのハーネスにも同じエラーを返します。
            </>,
            <>
              The <code>errors</code> script answers the 1st request with 529 overloaded, the 2nd with 429 rate limit (with <code>retry-after: 2</code>), the 3rd with 500, and the 4th with text. It sends the same errors to every harness.
            </>,
          )}
        </p>
        <Expectation ok>{tr(EXPECT[harness])}</Expectation>
        <RunConsole scenario="errors" controls={[]} onHarness={setHarness}>
          {(ctx) => <ScenarioResult ctx={ctx} />}
        </RunConsole>
      </Step>

      <Step n={2} title={t('実測のまとめ', 'What was measured')}>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-left text-slate-500">
                <th className="py-1 pr-2">{t('ハーネス', 'Harness')}</th>
                <th className="py-1 pr-2">{t('再試行までの待ち時間', 'Wait before each retry')}</th>
                <th className="py-1 pr-2">{t('stdout での報告', 'What stdout reports')}</th>
                <th className="py-1">{t('retry-after に従ったか', 'Honored retry-after?')}</th>
              </tr>
            </thead>
            <tbody>
              {MEASURED.map((r) => (
                <tr key={r.harness} className="border-b border-slate-100 align-top">
                  <td className="py-1.5 pr-2 font-semibold whitespace-nowrap">{HARNESSES[r.harness].name}</td>
                  <td className="py-1.5 pr-2">{tr(r.delays)}</td>
                  <td className="py-1.5 pr-2 font-mono text-[11px] break-all">{r.stdout}</td>
                  <td className="py-1.5">{tr(r.retryAfter)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Callout kind="info" title={t('再試行しているのは誰か', 'Who is retrying')}>
          {t(
            <>
              Claude Code のリクエストには Anthropic SDK のヘッダー <code>x-stainless-retry-count</code> が付きますが、再試行のあいだもずっと <code>0</code> でした。再試行しているのは SDK ではなく Claude Code 自身のループで、それを stdout に <code>api_retry</code> として報告しています (ヘッダーの値は上の表の列で確かめられます)。
            </>,
            <>
              Claude Code’s requests carry the Anthropic SDK header <code>x-stainless-retry-count</code>, but it stayed <code>0</code> through the retries. The retries come from Claude Code’s own loop, not the SDK’s, and Claude Code reports them as <code>api_retry</code> on stdout (the header value is in the column of the table above).
            </>,
          )}
        </Callout>
        <Callout kind="warn" title={t('ゲートウェイそのものが落ちているとき (ここでは再現できません)', 'When the gateway itself is down (not reproducible here)')}>
          {t(
            <>
              接続できない (ECONNREFUSED) 場合、Claude Code は 528、1175、2397、4665、9636、16018、32082、37345 ms… と間隔を広げながら再試行し、<code>api_retry</code> は <code>error_status:null, error:"unknown"</code> になりました。Codex は <code>Reconnecting... waiting for network (Connection failed: error sending request)</code> を出しました。この playground ではゲートウェイを止められないので、実測の値だけを載せています。
            </>,
            <>
              When the connection is refused (ECONNREFUSED), Claude Code retried after 528, 1175, 2397, 4665, 9636, 16018, 32082, 37345 ms…, with <code>api_retry</code> reporting <code>error_status:null, error:"unknown"</code>. Codex printed <code>Reconnecting... waiting for network (Connection failed: error sending request)</code>. The playground cannot stop its own gateway, so these are measured values only.
            </>,
          )}
        </Callout>
      </Step>

      <Step n={3} title={t('自分でエラーを返す (手動モード)', 'Return the errors yourself (manual mode)')}>
        <p className="text-sm text-slate-600">
          {t(
            <>
              この実行はリクエストをあなたが答えるまで止めます。右下に出る箱の「エラーを返す」で、<code>429 rate_limit_error</code> (<code>retry-after: 2</code> 付き) や <code>400 invalid_request_error</code> (<code>prompt is too long</code>) を選んで返してください。再試行のリクエストもまた、あなたの応答を待つ新しいリクエストとして届きます。答え方の詳しい説明は <Link to="/you-are-the-model" className="text-indigo-700 underline">あなたがモデル</Link> のページにあります。
            </>,
            <>
              This run holds every request until you answer it. In the box at the bottom right, use “Return an error” with <code>429 rate_limit_error</code> (with <code>retry-after: 2</code>) or <code>400 invalid_request_error</code> (<code>prompt is too long</code>). A retry arrives as another request waiting for your answer. The <Link to="/you-are-the-model" className="text-indigo-700 underline">You are the model</Link> page explains the composer in detail.
            </>,
          )}
        </p>
        <Expectation ok={false}>
          {t(
            'エラーはハーネスに届き、ハーネスが次の手を決める。429 では待ってから同じ会話が再送される。400 "prompt is too long" は測っていないので、再試行するか、要約に進むか、あきらめて終了するかを下の表と stdout で見る',
            'The error reaches the harness, which decides what to do next. After a 429 the same conversation comes back after a wait. A 400 "prompt is too long" was not measured: watch the table and stdout to see whether the harness retries, moves on to a summary or gives up',
          )}
        </Expectation>
        <RunConsole scenario="fix-test" mode="manual" controls={[]}>
          {(ctx) => <ManualResult ctx={ctx} />}
        </RunConsole>
      </Step>

      <Callout kind="tip" title={t('本番で気をつけること', 'In production')}>
        {t(
          <>
            レート制限はキーや組織ごとにかかるので、並列に動かしたエージェントは同じ枠を取り合います。retry-after に従わないクライアントは制限中に叩き続けることになります。LLM のリクエスト自体には副作用がないので何度再試行しても安全ですが (ツールは成功した答えのあとでしか実行されない)、再試行のたびに会話全体が送り直されます。
          </>,
          <>
            Rate limits apply per key or organization, so agents running in parallel compete for the same budget, and a client that ignores retry-after keeps hitting the limit. An LLM request has no side effects, so retrying it is safe (tools only run after a successful answer), but every retry resends the whole conversation.
          </>,
        )}
      </Callout>

      <Callout kind="terminal" title={t('自分のターミナルで見る', 'Watch it in your own terminal')}>
        {t(
          <>
            ヘッダーで台本のシナリオを「API エラー 529 → 429 → 500 → 成功」にしてから <code>{terminalCommand('claude')}</code> (または <code>codex</code> / <code>pi</code>) で何か頼むと、対話画面がエラーと再試行をどう見せるかがわかります。リクエストの時刻は右の HTTP トレースに出ます。
          </>,
          <>
            Set the header’s scripted scenario to “API errors 529 → 429 → 500 → success”, then ask something in <code>{terminalCommand('claude')}</code> (or <code>codex</code> / <code>pi</code>) to see how the interactive screen shows the errors and retries. The request times appear in the HTTP trace on the right.
          </>,
        )}
      </Callout>

      <Related
        links={[
          { to: '/you-are-the-model', label: t('あなたがモデル', 'You are the model'), why: t('エラーや切断を自分の手で返す', 'return errors and drop connections by hand') },
          { to: '/wire', label: t('ワイヤ形式とストリーミング', 'Wire formats and streaming'), why: t('成功したときの答えの形', 'what a successful answer looks like') },
          { to: '/context', label: t('コンテキスト・キャッシュ・要約', 'Context, caching and compaction'), why: t('会話が長すぎるときにハーネスがすること', 'what harnesses do when the conversation gets too long') },
          { to: '/headless', label: t('組み込み (JSON 出力)', 'Embedding (JSON output)'), why: t('stdout の再試行イベントを自分のツールで拾う', 'pick up the retry events from stdout in your own tool') },
        ]}
      />
    </Page>
  );
}
