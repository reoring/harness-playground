import { Fragment, useEffect, useState } from 'react';
import { JsonView } from '../components/JsonView';
import { LlmRequestView } from '../components/LlmView';
import { ResultSummary } from '../components/ResultSummary';
import { RunConsole, type RunContext } from '../components/RunConsole';
import { Badge, Button, Callout, Expectation, Page, Related, Step } from '../components/ui';
import { HARNESS_IDS, HARNESSES, type HarnessId } from '../lib/harness';
import { t, tr, type Text } from '../lib/i18n';
import { normalizeEntry } from '../lib/llm';
import { listSessions, readPath, resetHarness, type FileResult, type SessionFile } from '../lib/workspace';

const fmt = (n: number) => n.toLocaleString('en-US');
const shortPath = (p: string) => p.replace(/^\/home\/node\//, '~/');

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

function clip(v: unknown, n = 110): string {
  const s = typeof v === 'string' ? v : v === undefined ? '' : JSON.stringify(v);
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n) + '…' : one;
}

/** message content of any of the three formats, in a few words */
function contentSummary(content: unknown): string {
  if (typeof content === 'string') return `"${clip(content, 90)}"`;
  if (!Array.isArray(content)) return '';
  return content
    .map((b) => {
      if (!isObj(b)) return '';
      const ty = String(b.type ?? '');
      if (typeof b.text === 'string') return `${ty} "${clip(b.text, 70)}"`;
      if (ty === 'tool_use' || ty === 'toolCall') return `${ty} ${String(b.name ?? '')}`;
      if (ty === 'tool_result') return `tool_result${b.is_error ? ' (error)' : ''}: ${clip(typeof b.content === 'string' ? b.content : contentSummary(b.content), 60)}`;
      return ty;
    })
    .filter(Boolean)
    .join(' + ');
}

type Row = { n: number; type: string; link: string; text: string; value: unknown };

const short = (v: unknown) => (typeof v === 'string' ? v.slice(0, 8) : '—');

/** one JSONL line → its entry type, how it links to the previous entry, and a short summary */
function summarize(harness: HarnessId, e: Json, n: number): Row {
  if (harness === 'codex') {
    const p = isObj(e.payload) ? e.payload : {};
    const type = `${String(e.type ?? '?')}${p.type ? ` · ${String(p.type)}` : ''}`;
    let text = '';
    if (p.role || p.content) text = `${String(p.role ?? '')} ${contentSummary(p.content)}`;
    else if (p.name) text = `${String(p.name)} ${clip(p.arguments ?? p.input, 80)}`;
    else if (p.output !== undefined) text = clip(p.output, 100);
    else if (e.type === 'session_meta') text = `{ ${Object.keys(p).join(', ')} }`;
    else text = clip(p, 100);
    return { n, type, link: typeof e.timestamp === 'string' ? e.timestamp.slice(11, 23) : '', text, value: e };
  }
  const msg = isObj(e.message) ? e.message : null;
  const type = `${String(e.type ?? '?')}${msg?.role && msg.role !== e.type ? ` · ${String(msg.role)}` : ''}`;
  const link = harness === 'claude' ? (e.uuid ? `${short(e.parentUuid)} → ${short(e.uuid)}` : '') : e.id ? `${short(e.parentId)} → ${short(e.id)}` : '';
  let text = '';
  if (msg) text = contentSummary(msg.content);
  else if (harness === 'pi' && e.type === 'session') text = `version ${String(e.version ?? '')} · cwd ${String(e.cwd ?? '')}`;
  else text = clip(Object.fromEntries(Object.entries(e).filter(([k]) => !['uuid', 'parentUuid', 'id', 'parentId', 'sessionId', 'timestamp', 'type', 'cwd', 'version', 'gitBranch', 'userType', 'isSidechain'].includes(k))), 100);
  return { n, type, link, text, value: e };
}

function parseLines(content: string): Array<{ n: number; value: Json | null; raw: string }> {
  return content
    .split('\n')
    .map((raw, i) => ({ n: i + 1, raw }))
    .filter((l) => l.raw.trim())
    .map((l) => {
      try {
        const v = JSON.parse(l.raw) as unknown;
        return { ...l, value: isObj(v) ? v : null };
      } catch {
        return { ...l, value: null };
      }
    });
}

function SessionViewer({ file }: { file: SessionFile }) {
  const [data, setData] = useState<FileResult | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [filter, setFilter] = useState<string | null>(null);
  useEffect(() => {
    setData(undefined);
    setError(null);
    setOpen(null);
    setFilter(null);
    readPath(file.path).then(
      (r) => setData(r && r.type === 'file' ? r : null),
      (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
    );
  }, [file.path, file.mtime]);
  if (error) return <div className="text-xs text-rose-700">{error}</div>;
  if (data === undefined) return <div className="text-xs text-slate-500">…</div>;
  if (data === null) return <div className="text-xs text-slate-500">{t('ファイルがありません', 'The file is gone')}</div>;
  const lines = parseLines(data.content);
  const rows = lines.map((l) => (l.value ? summarize(file.harness, l.value, l.n) : { n: l.n, type: t('(JSON でない行)', '(not JSON)'), link: '', text: clip(l.raw), value: l.raw }));
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.type, (counts.get(r.type) ?? 0) + 1);
  const shown = filter ? rows.filter((r) => r.type === filter) : rows;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <code className="font-mono text-[11px] break-all">{shortPath(file.path)}</code>
        <span className="text-slate-500">
          {fmt(data.size)} B · {t(`${rows.length} 行`, `${rows.length} lines`)}
        </span>
        {data.truncated && <Badge color="amber">{t('先頭 512 KB だけ読んだ (最後の行は欠けているかもしれない)', 'only the first 512 KB was read (the last line may be cut)')}</Badge>}
      </div>
      <div className="flex flex-wrap gap-1">
        <button type="button" onClick={() => setFilter(null)} className={`rounded-full border px-2 py-0.5 text-[11px] ${filter === null ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-slate-300 bg-white text-slate-700'}`}>
          {t('すべて', 'all')} {rows.length}
        </button>
        {[...counts.entries()].map(([ty, c]) => (
          <button
            key={ty}
            type="button"
            onClick={() => setFilter(filter === ty ? null : ty)}
            className={`rounded-full border px-2 py-0.5 font-mono text-[11px] ${filter === ty ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-slate-300 bg-white text-slate-700'}`}
          >
            {ty} {c}
          </button>
        ))}
      </div>
      <div className="max-h-[480px] overflow-y-auto rounded border border-slate-200">
        <table className="w-full text-[11px]">
          <thead className="sticky top-0 bg-slate-50">
            <tr className="border-b border-slate-200 text-left text-slate-500">
              <th className="px-2 py-1">#</th>
              <th className="px-2 py-1">{t('種類', 'Type')}</th>
              <th className="px-2 py-1">{file.harness === 'codex' ? t('時刻', 'Time') : file.harness === 'claude' ? 'parentUuid → uuid' : 'parentId → id'}</th>
              <th className="px-2 py-1">{t('中身', 'Content')}</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <Fragment key={r.n}>
                <tr className="cursor-pointer border-b border-slate-100 align-top hover:bg-slate-50" onClick={() => setOpen(open === r.n ? null : r.n)}>
                  <td className="px-2 py-1 font-mono text-slate-400">{r.n}</td>
                  <td className="px-2 py-1 font-mono font-semibold whitespace-nowrap text-indigo-700">{r.type}</td>
                  <td className="px-2 py-1 font-mono whitespace-nowrap text-slate-500">{r.link}</td>
                  <td className="px-2 py-1 break-all text-slate-700">{r.text}</td>
                </tr>
                {open === r.n && (
                  <tr>
                    <td colSpan={4} className="px-2 pb-2">
                      <JsonView value={r.value} className="max-h-96 overflow-y-auto !p-2 text-[11px]" />
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const FORMAT: Record<HarnessId, { where: string; entries: Text; resume: string }> = {
  claude: {
    where: '~/.claude/projects/-home-node-work-calc/<session-id>.jsonl',
    entries: {
      ja: 'user / assistant (parentUuid で前の項目につながる鎖、isSidechain)、attachment、queue-operation、api-request-shape / api-request-blob / api-request (送ったリクエストの形も記録する)、atis-latch',
      en: 'user / assistant (a chain linked by parentUuid, isSidechain), attachment, queue-operation, api-request-shape / api-request-blob / api-request (the request shapes are recorded too), atis-latch',
    },
    resume: 'claude -p --continue "second"',
  },
  codex: {
    where: '~/.codex/sessions/YYYY/MM/DD/rollout-<ISO>-<thread-id>.jsonl',
    entries: {
      ja: 'session_meta (22 KB、基本の指示文を含む)、event_msg (task_started、token_count、item_completed…)、response_item (message、function_call、function_call_output)、world_state、turn_context、token_usage_record',
      en: 'session_meta (22 KB, includes the base instructions), event_msg (task_started, token_count, item_completed…), response_item (message, function_call, function_call_output), world_state, turn_context, token_usage_record',
    },
    resume: 'codex exec resume --last "second"',
  },
  pi: {
    where: '~/.pi/agent/sessions/--home-node-work-calc--/<ISO>_<id>.jsonl',
    entries: {
      ja: 'id / parentId でつながる木: session、model_change、thinking_level_change、message (system、user、assistant、toolResult)',
      en: 'a tree linked by id / parentId: session, model_change, thinking_level_change, message (system, user, assistant, toolResult)',
    },
    resume: 'pi --continue "second"',
  },
};

function SessionBrowser() {
  const [files, setFiles] = useState<SessionFile[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<SessionFile | null>(null);
  const [loading, setLoading] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [deleted, setDeleted] = useState<string | null>(null);
  async function refresh() {
    setLoading(true);
    setError(null);
    try {
      const list = await listSessions();
      setFiles(list);
      setSelected((cur) => (cur ? (list.find((f) => f.path === cur.path) ?? null) : null));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }
  async function deleteAll() {
    setConfirm(false);
    try {
      const r = await resetHarness({ sessions: true });
      setDeleted(r.reset.join(', '));
      setSelected(null);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  useEffect(() => {
    void refresh();
  }, []);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button small variant="secondary" disabled={loading} onClick={() => void refresh()}>
          {t('一覧を更新', 'Refresh')}
        </Button>
        {!confirm ? (
          <Button small variant="danger" onClick={() => setConfirm(true)}>
            {t('セッションファイルを全部消す', 'Delete all session files')}
          </Button>
        ) : (
          <span className="flex flex-wrap items-center gap-2 rounded border border-rose-200 bg-rose-50 px-2 py-1 text-xs text-rose-800">
            {t(
              '~/.claude/projects、~/.codex/sessions、~/.pi/agent/sessions (と ~/.claude/todos、~/.codex/history.jsonl) を消します。どのハーネスも「続き」から再開できなくなります。',
              'This deletes ~/.claude/projects, ~/.codex/sessions, ~/.pi/agent/sessions (and ~/.claude/todos, ~/.codex/history.jsonl). No harness will be able to continue an earlier session.',
            )}
            <Button small variant="danger" onClick={() => void deleteAll()}>
              {t('消す', 'Delete')}
            </Button>
            <Button small variant="ghost" onClick={() => setConfirm(false)}>
              {t('やめる', 'Cancel')}
            </Button>
          </span>
        )}
        {deleted !== null && <span className="text-xs text-slate-500">{t(`消しました (${deleted})`, `Deleted (${deleted})`)}</span>}
      </div>
      {error && <Callout kind="danger">{error}</Callout>}
      {files && files.length === 0 && (
        <div className="text-xs text-slate-500">{t('セッションファイルはまだありません。下のステップ 2 (またはどこかのページ) でハーネスを実行してから更新してください。', 'No session files yet. Run a harness in step 2 below (or on any page), then refresh.')}</div>
      )}
      {files && files.length > 0 && (
        <div className="grid gap-3 md:grid-cols-3">
          {HARNESS_IDS.map((h) => {
            const mine = files.filter((f) => f.harness === h);
            return (
              <div key={h} className="min-w-0 space-y-1">
                <div className={`rounded border px-2 py-1 text-xs font-semibold ${HARNESSES[h].color}`}>
                  {HARNESSES[h].name} <span className="font-normal">({mine.length})</span>
                </div>
                {mine.slice(0, 12).map((f) => (
                  <button
                    key={f.path}
                    type="button"
                    onClick={() => setSelected(f)}
                    className={`block w-full rounded border px-2 py-1 text-left text-[11px] ${selected?.path === f.path ? 'border-indigo-400 bg-indigo-50' : 'border-slate-200 bg-white hover:bg-slate-50'}`}
                  >
                    <div className="truncate font-mono" title={f.path}>
                      {f.path.split('/').at(-1)}
                    </div>
                    <div className="text-slate-500">
                      {new Date(f.mtime).toLocaleString(t('ja-JP', 'en-US'))} · {fmt(f.size)} B
                    </div>
                  </button>
                ))}
                {mine.length > 12 && <div className="text-[11px] text-slate-500">{t(`ほか ${mine.length - 12} 件`, `${mine.length - 12} more`)}</div>}
              </div>
            );
          })}
        </div>
      )}
      {selected && (
        <div className="space-y-2 rounded-md border border-slate-200 bg-white p-2">
          <p className="text-xs text-slate-600">{tr(FORMAT[selected.harness].entries)}</p>
          <SessionViewer file={selected} />
        </div>
      )}
    </div>
  );
}

function FirstResult({ ctx }: { ctx: RunContext }) {
  if (!ctx.run || ctx.run.status === 'running') return null;
  return (
    <ResultSummary ok={ctx.run.exit?.code === 0} expectOk outcome={t(`終了コード ${ctx.run.exit?.code ?? '?'}、LLM リクエスト ${ctx.calls.length} 回`, `exit code ${ctx.run.exit?.code ?? '?'}, ${ctx.calls.length} LLM request(s)`)}>
      {t(
        <>
          ハーネスはこの会話をファイルに書きました。ステップ 1 の「一覧を更新」を押し、{HARNESSES[ctx.harness].name} のいちばん新しいファイルを開いてください。次に、下の 2 つ目の実行で続きを頼みます。
        </>,
        <>
          The harness wrote this conversation to a file. Press “Refresh” in step 1 and open the newest {HARNESSES[ctx.harness].name} file. Then ask for the continuation with the second run below.
        </>,
      )}
    </ResultSummary>
  );
}

function ResumeResult({ ctx }: { ctx: RunContext }) {
  const first = ctx.calls.find((c) => c.llm?.conversation === 'main');
  if (!first) return null;
  const req = normalizeEntry(first);
  const at = req?.messages.find((m) => m.role === 'user' && m.blocks.some((b) => b.kind === 'text' && b.text.trim() === 'first'));
  const answer = req?.messages.find((m) => at && m.index > at.index && m.role === 'assistant');
  const reminders = at ? at.blocks.filter((b) => b.kind === 'text' && b.text.trimStart().startsWith('<system-reminder>')).length : 0;
  const done = !!ctx.run && ctx.run.status !== 'running';
  return (
    <div className="space-y-2">
      <div className="text-xs font-semibold text-slate-600">{t('再開した最初のリクエストの会話', 'The conversation in the first request after resuming')}</div>
      <LlmRequestView entry={first} />
      {done && (
        <ResultSummary
          ok={!!at}
          expectOk
          outcome={
            at
              ? t(
                  `会話 ${req?.messages.length ?? 0} 件。前回の「first」は ${req?.wire === 'responses' ? 'input' : 'messages'}[${at.index}]${answer ? `、前回の答えは [${answer.index}]` : ''}${reminders ? `。最初のメッセージの <system-reminder> ${reminders} 個もそのまま` : ''}`,
                  `${req?.messages.length ?? 0} items. The earlier “first” is at ${req?.wire === 'responses' ? 'input' : 'messages'}[${at.index}]${answer ? `, the earlier answer at [${answer.index}]` : ''}${reminders ? `. The first message keeps its ${reminders} <system-reminder> block(s)` : ''}`,
                )
              : t('リクエストに前回の「first」が見つからない (新しいセッションとして始まった?)', 'The earlier “first” is not in the request (did it start a new session?)')
          }
        >
          {t(
            <>
              モデルは何も覚えていません。「続き」に見えるのは、ハーネスが自分のセッションファイルを読み直し、前回の会話を全部リクエストに入れて送り直しているからです。本番で気をつけること: ファイルには会話の全部 (ツールの出力やファイルの中身も) が平文で残ります。
            </>,
            <>
              The model remembers nothing. What looks like “continuing” is the harness re-reading its own session file and sending the whole previous conversation again. In production: the file keeps the whole conversation (tool output and file contents included) in plain text.
            </>,
          )}
        </ResultSummary>
      )}
    </div>
  );
}

export function Sessions() {
  const [harness, setHarness] = useState<HarnessId>('claude');
  return (
    <Page
      title={t('セッションと再開', 'Sessions and resume')}
      lead={t(
        'ハーネスは会話を JSONL のファイルに 1 行ずつ書き残します。「続きから再開」はそのファイルを読み直して、会話の全部をもう一度送ることです。3 つのハーネスのファイルの中身を読み、再開したときのリクエストに前回の会話が戻ってくるのを確かめます。',
        'A harness writes the conversation to a JSONL file, one line per entry. “Resume” means reading that file again and sending the whole conversation once more. Read the three harnesses’ files and see the previous conversation come back in the request after resuming.',
      )}
    >
      <Step n={1} title={t('ディスク上のセッションファイル', 'Session files on disk')}>
        <p className="text-sm text-slate-600">
          {t(
            'ハーネスのコンテナの中にあるセッションファイルの一覧です。ファイルを選ぶと 1 行ずつ「種類」と短い要約を表にします。行をクリックすると JSON の全体が開きます。',
            'The session files inside the harness container. Pick a file to see one row per line with its entry type and a short summary; click a row for the full JSON.',
          )}
        </p>
        <SessionBrowser />
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-slate-200 text-left text-slate-500">
              <th className="py-1 pr-2" />
              <th className="py-1 pr-2">{t('場所', 'Location')}</th>
              <th className="py-1">{t('記録の種類', 'Entry types')}</th>
            </tr>
          </thead>
          <tbody>
            {HARNESS_IDS.map((h) => (
              <tr key={h} className="border-b border-slate-100 align-top">
                <td className="py-1 pr-2 font-semibold">{HARNESSES[h].name}</td>
                <td className="py-1 pr-2 font-mono text-[11px] break-all">{FORMAT[h].where}</td>
                <td className="py-1">{tr(FORMAT[h].entries)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Step>

      <Step n={2} title={t('前回の続きから再開する', 'Resume the previous session')}>
        <p className="text-sm text-slate-600">
          {t(
            'まず「first」とだけ頼んで 1 往復させ (台本は hello: テキストで答えるだけ)、次に同じハーネスで「直前のセッションを続ける」をオンにして「second」と頼みます。2 つ目の実行は 1 つ目で選んだハーネスを使います。',
            'First ask just “first” for one round trip (scenario hello: a text answer only), then ask “second” with the same harness and “continue the last session” on. The second run uses the harness picked in the first.',
          )}
        </p>
        <Expectation ok>
          {t(
            '再開したリクエストの会話には、前回の「first」とその答えが入っていて、新しいメッセージ「second」はその後ろに付く。Claude Code では最初のメッセージの <system-reminder> もそのまま残る',
            'The request after resuming carries the earlier “first” and its answer, with the new message “second” after them. In Claude Code the first message keeps its <system-reminder> blocks too',
          )}
        </Expectation>
        <div className="text-xs font-semibold text-slate-600">{t('1. 最初の実行', '1. The first run')}</div>
        <RunConsole scenario="hello" prompt="first" controls={['claudePermissions', 'codexSandbox']} onHarness={setHarness}>
          {(ctx) => <FirstResult ctx={ctx} />}
        </RunConsole>
        <div className="border-t border-slate-200 pt-3 text-xs font-semibold text-slate-600">
          {t(`2. 続きから (${HARNESSES[harness].name}: ${FORMAT[harness].resume})`, `2. Continue (${HARNESSES[harness].name}: ${FORMAT[harness].resume})`)}
        </div>
        <RunConsole
          key={harness}
          harnesses={[harness]}
          scenario="hello"
          prompt="second"
          options={{ claude: { resume: true }, codex: { resume: true }, pi: { resume: true } }}
          controls={['resume']}
        >
          {(ctx) => <ResumeResult ctx={ctx} />}
        </RunConsole>
        <Callout kind="tip" title={t('失敗させてみる', 'Make it fail')}>
          {t(
            <>
              ステップ 1 の「セッションファイルを全部消す」を押してから 2 つ目を実行すると、続ける相手のファイルがありません。この場合の動きはここでは測っていないので、終了コード、stderr のタブ、リクエストの会話に「first」があるかを見てください。
            </>,
            <>
              Press “Delete all session files” in step 1, then run the second one: there is no file to continue. This case was not measured here, so look at the exit code, the stderr tab, and whether “first” is in the request’s conversation.
            </>,
          )}
        </Callout>
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-slate-200 text-left text-slate-500">
              <th className="py-1 pr-2" />
              <th className="py-1 pr-2">{t('再開のしかた', 'How to resume')}</th>
              <th className="py-1">{t('再開したリクエストの中身 (実測)', 'What the resumed request contains (measured)')}</th>
            </tr>
          </thead>
          <tbody>
            <tr className="border-b border-slate-100 align-top">
              <td className="py-1 pr-2 font-semibold">{HARNESSES.claude.name}</td>
              <td className="py-1 pr-2 font-mono text-[11px]">claude -p --continue</td>
              <td className="py-1">{t('最初のユーザーメッセージを <system-reminder> ごと再送し、新しいメッセージは「second」だけ (cache_control 付き)', 'the first user message is re-sent with its <system-reminder> blocks; the new message is just “second” (with cache_control)')}</td>
            </tr>
            <tr className="border-b border-slate-100 align-top">
              <td className="py-1 pr-2 font-semibold">{HARNESSES.codex.name}</td>
              <td className="py-1 pr-2 font-mono text-[11px]">codex exec resume --last</td>
              <td className="py-1">{t('前回の input の項目 + 前回の答え (output_text) + 新しいユーザーメッセージ', 'the previous input items + the previous answer (output_text) + the new user message')}</td>
            </tr>
            <tr className="align-top">
              <td className="py-1 pr-2 font-semibold">{HARNESSES.pi.name}</td>
              <td className="py-1 pr-2 font-mono text-[11px]">pi --continue</td>
              <td className="py-1">{t('user「first」/ assistant / user「second」', 'user “first” / assistant / user “second”')}</td>
            </tr>
          </tbody>
        </table>
      </Step>

      <Callout kind="terminal" title={t('自分のターミナルで', 'In your own terminal')}>
        {t(
          <>
            ファイルを直接見る: <code>docker compose exec harness ls -R ~/.claude/projects ~/.codex/sessions ~/.pi/agent/sessions</code>。続きから: <code>docker compose exec harness claude -p --continue "second"</code>、<code>docker compose exec harness codex exec resume --last "second"</code>、<code>docker compose exec harness pi --continue "second"</code>。
          </>,
          <>
            Look at the files directly: <code>docker compose exec harness ls -R ~/.claude/projects ~/.codex/sessions ~/.pi/agent/sessions</code>. Continue: <code>docker compose exec harness claude -p --continue "second"</code>, <code>docker compose exec harness codex exec resume --last "second"</code>, <code>docker compose exec harness pi --continue "second"</code>.
          </>,
        )}
      </Callout>

      <Related
        links={[
          { to: '/loop', label: t('ループを 1 周ずつ見る', 'The loop, turn by turn'), why: t('1 回のランの中でも、毎回全部を送り直している', 'within one run, too, everything is re-sent every turn') },
          { to: '/context', label: t('コンテキスト・キャッシュ・要約', 'Context, caching and compaction'), why: t('長くなった会話をどう縮めるか', 'how a long conversation gets shrunk') },
          { to: '/headless', label: t('組み込み (JSON 出力)', 'Embedding (JSON output)'), why: t('pi の session と Codex の thread.started にセッションの ID が出る', 'pi’s session event and Codex’s thread.started carry the session id') },
        ]}
      />
    </Page>
  );
}
