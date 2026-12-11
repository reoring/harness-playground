import { useState, type ReactNode } from 'react';
import { LlmRequestView, LongText, Size } from '../components/LlmView';
import { ResultSummary } from '../components/ResultSummary';
import { RunConsole, type RunContext } from '../components/RunConsole';
import { Badge, Callout, Expectation, inputClass, Note, Page, Related, Step } from '../components/ui';
import { terminalCommand } from '../lib/harness';
import { Link } from '../lib/router';
import { t, tr, type Text } from '../lib/i18n';
import { normalizeEntry, systemParts, toolChars, type NormRequest } from '../lib/llm';
import type { TraceEntry } from '../lib/trace';
import { writeFile } from '../lib/workspace';

const fmt = (n: number) => n.toLocaleString('en-US');
const firstLine = (s: string, max = 110) => {
  const line = s.split('\n').find((l) => l.trim()) ?? '';
  return line.length > max ? `${line.slice(0, max)}…` : line;
};

/** the first request of the main conversation of a run */
const firstCall = (ctx: RunContext): TraceEntry | undefined => ctx.calls.find((c) => c.llm?.conversation === 'main') ?? ctx.calls[0];

const msgPrefix = (req: NormRequest) => (req.wire === 'responses' ? 'input' : 'messages');

/** text blocks of user messages: what the harness put next to your prompt */
function userBlocks(req: NormRequest): Array<{ where: string; text: string; cache?: boolean }> {
  const out: Array<{ where: string; text: string; cache?: boolean }> = [];
  for (const m of req.messages) {
    if (m.role !== 'user') continue;
    m.blocks.forEach((b, i) => {
      if (b.kind === 'text') out.push({ where: `${msgPrefix(req)}[${m.index}] user${m.blocks.length > 1 ? ` #${i}` : ''}`, text: b.text, cache: b.cache });
    });
  }
  return out;
}

/** every place in the request (system parts, messages, tool descriptions) where `needle` occurs, with a little context */
function findInRequest(req: NormRequest, needle: string): Array<{ where: string; snippet: string }> {
  if (!needle) return [];
  const hits: Array<{ where: string; snippet: string }> = [];
  const look = (where: string, text: string) => {
    const at = text.indexOf(needle);
    if (at < 0) return;
    const start = Math.max(0, text.lastIndexOf('\n', Math.max(0, at - 1)) + 1);
    const end = text.indexOf('\n', at + needle.length);
    hits.push({ where, snippet: text.slice(start, end < 0 ? Math.min(text.length, at + 200) : Math.min(end, at + 200)) });
  };
  for (const p of systemParts(req)) look(p.where, p.text);
  for (const m of req.messages) {
    if (m.role === 'system' || m.role === 'developer') {
      // text blocks are already covered by systemParts; look at the rest (unknown item types)
      m.blocks.forEach((b) => b.kind === 'other' && look(`${msgPrefix(req)}[${m.index}] ${m.role}`, JSON.stringify(b.raw)));
      continue;
    }
    m.blocks.forEach((b, i) => {
      const where = `${msgPrefix(req)}[${m.index}] ${m.role}${m.blocks.length > 1 ? ` #${i}` : ''}`;
      if (b.kind === 'text' || b.kind === 'tool_result' || b.kind === 'thinking') look(where, b.text);
      else look(where, JSON.stringify(b.kind === 'tool_call' ? b.input : b.raw));
    });
  }
  for (const tl of req.tools) look(`tools[${tl.name}]`, tl.description);
  return hits;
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

/** how the request divides into system prompt, tool definitions and the rest */
function ShareBar({ req }: { req: NormRequest }) {
  const sys = systemParts(req).reduce((n, p) => n + p.text.length, 0);
  const tools = req.tools.reduce((n, tl) => n + toolChars(tl), 0);
  const rest = Math.max(0, req.bytes - sys - tools);
  const total = Math.max(1, sys + tools + rest);
  const parts = [
    { label: t('システムプロンプト', 'System prompt'), n: sys, cls: 'bg-violet-400' },
    { label: t('ツール定義', 'Tool definitions'), n: tools, cls: 'bg-sky-400' },
    { label: t('残り (会話・パラメータ・JSON)', 'Rest (conversation, parameters, JSON)'), n: rest, cls: 'bg-slate-300' },
  ];
  return (
    <div className="space-y-1">
      <div className="flex h-3 w-full overflow-hidden rounded">
        {parts.map((p) => (
          <div key={p.label} className={p.cls} style={{ width: `${(p.n / total) * 100}%` }} title={`${p.label}: ${fmt(p.n)}`} />
        ))}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-[11px] text-slate-600">
        {parts.map((p) => (
          <span key={p.label} className="flex items-center gap-1">
            <span className={`inline-block h-2 w-2 rounded-sm ${p.cls}`} />
            {p.label} {Math.round((p.n / total) * 100)}% <Size chars={p.n} />
          </span>
        ))}
      </div>
    </div>
  );
}

/** where the system prompt lives in this request, and what else the harness added next to the prompt */
function PromptMap({ req }: { req: NormRequest }) {
  const parts = systemParts(req);
  const users = userBlocks(req);
  return (
    <div className="space-y-3">
      <ShareBar req={req} />
      <div>
        <div className="mb-1 text-xs font-semibold text-slate-600">
          {t(`システムプロンプトとして読まれる部分 (${parts.length} か所)`, `Parts the model reads as the system prompt (${parts.length})`)}
        </div>
        {parts.length === 0 ? (
          <div className="text-xs text-slate-500">{t('(なし)', '(none)')}</div>
        ) : (
          <Table
            head={[t('場所', 'Where'), t('先頭の行', 'First line'), t('大きさ', 'Size'), '']}
            rows={parts.map((p) => [<code className="font-mono">{p.where}</code>, <code className="font-mono text-[11px] break-all">{firstLine(p.text)}</code>, <Size chars={p.text.length} />, p.cache ? <Badge color="amber">cache_control</Badge> : null])}
          />
        )}
      </div>
      <div>
        <div className="mb-1 text-xs font-semibold text-slate-600">{t('ユーザーのメッセージに入っているテキスト (最後がプロンプト)', 'Text in user messages (the last one is your prompt)')}</div>
        <Table
          head={[t('場所', 'Where'), t('先頭の行', 'First line'), t('大きさ', 'Size'), '']}
          rows={users.map((u, i) => [
            <code className="font-mono">{u.where}</code>,
            <code className="font-mono text-[11px] break-all">
              {firstLine(u.text)}
              {i === users.length - 1 ? <span className="ml-1 font-sans text-slate-500">{t('← プロンプト', '← your prompt')}</span> : null}
            </code>,
            <Size chars={u.text.length} />,
            u.cache ? <Badge color="amber">cache_control</Badge> : null,
          ])}
        />
      </div>
    </div>
  );
}

function FirstRequest({ ctx }: { ctx: RunContext }) {
  const call = firstCall(ctx);
  const req = call ? normalizeEntry(call) : null;
  if (!call || !req) return null;
  const parts = systemParts(req);
  const sys = parts.reduce((n, p) => n + p.text.length, 0);
  return (
    <div className="space-y-3">
      <PromptMap req={req} />
      <div className="rounded-md border border-slate-200 bg-white p-2">
        <LlmRequestView key={call.id} entry={call} initialTab="system" />
      </div>
      {ctx.run && ctx.run.status !== 'running' && (
        <ResultSummary
          ok={ctx.run.exit?.code === 0}
          expectOk
          outcome={t(
            `1 回目のリクエスト ${fmt(req.bytes)} 文字のうち、システムプロンプトは ${parts.length} か所・${fmt(sys)} 文字`,
            `Of the first request’s ${fmt(req.bytes)} chars, the system prompt is ${fmt(sys)} chars in ${parts.length} place(s)`,
          )}
        >
          {t(
            <>
              「hello」と送っただけでも、ハーネスはまず自分の説明書きを付けて送ります。上の表の「場所」を見ると、Claude Code と Codex ではシステムプロンプトが 1 か所にまとまっていません。上のタブで 3 つのハーネスを順に実行し、見比べてください。
            </>,
            <>
              Even for a bare “hello”, the harness first attaches its own instructions. Look at the “Where” column: in Claude Code and Codex the system prompt is not in one place. Run all three harnesses with the tabs above and compare.
            </>,
          )}
        </ResultSummary>
      )}
    </div>
  );
}

function DirtyReport({ ctx, needle }: { ctx: RunContext; needle: string }) {
  const call = firstCall(ctx);
  const req = call ? normalizeEntry(call) : null;
  if (!call || !req) return null;
  const hits = findInRequest(req, needle);
  const reminders = userBlocks(req).filter((u) => /<system-reminder>|<environment_context>/.test(u.text));
  return (
    <div className="space-y-3">
      <div>
        <div className="mb-1 text-xs font-semibold text-slate-600">{t(`リクエストの中の「${needle}」`, `“${needle}” in the request`)}</div>
        {hits.length === 0 ? (
          <div className="text-xs text-slate-600">{t(`このリクエストには ${needle} が出てきません。`, `${needle} does not appear anywhere in this request.`)}</div>
        ) : (
          <Table head={[t('場所', 'Where'), t('その行', 'The line')]} rows={hits.map((h) => [<code className="font-mono">{h.where}</code>, <code className="font-mono text-[11px] break-all">{h.snippet}</code>])} />
        )}
      </div>
      {reminders.length > 0 && (
        <div className="space-y-2">
          <div className="text-xs font-semibold text-slate-600">{t('ワークスペースの状態を伝えるブロック', 'Blocks that describe the workspace')}</div>
          {reminders.map((r) => (
            <div key={r.where} className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2">
              <div className="mb-1 flex items-center gap-2 text-[11px]">
                <code className="font-mono font-semibold">{r.where}</code>
                <span className="ml-auto">
                  <Size chars={r.text.length} />
                </span>
              </div>
              <LongText text={r.text} lines={12} />
            </div>
          ))}
        </div>
      )}
      {ctx.run && ctx.run.status !== 'running' && (
        <ResultSummary
          ok={ctx.run.exit?.code === 0}
          expectOk
          outcome={
            hits.length > 0
              ? t(`${needle} は ${hits.map((h) => h.where).join(', ')} に出てくる`, `${needle} appears in ${hits.map((h) => h.where).join(', ')}`)
              : t(`${needle} はリクエストに出てこない`, `${needle} is not in the request`)
          }
        >
          {t(
            <>
              ハーネスは起動するたびに、作業ディレクトリ・git・日付などを調べ直してプロンプトに書き込みます。3 つのハーネスで、どこにワークスペースの様子が書かれているか (Claude Code の gitStatus の <code>&lt;system-reminder&gt;</code>、Codex の <code>&lt;environment_context&gt;</code>、pi はそもそも書くか) を見比べてください。プロンプトキャッシュは先頭から同じ部分にしか効かないので、このような「毎回変わる部分」より後ろはキャッシュに当たりません。
            </>,
            <>
              Every time it starts, the harness looks at the working directory, git, the date and so on again and writes them into the prompt. Compare where each harness describes the workspace (Claude Code’s gitStatus <code>&lt;system-reminder&gt;</code>, Codex’s <code>&lt;environment_context&gt;</code>, and whether pi mentions it at all). A prompt cache only covers the part that is identical from the start, so nothing after such a changing part can be served from the cache.
            </>,
          )}
        </ResultSummary>
      )}
    </div>
  );
}

function CodexModelReport({ ctx }: { ctx: RunContext }) {
  const call = firstCall(ctx);
  const req = call ? normalizeEntry(call) : null;
  if (!call || !req) return null;
  const extra = req.messages.find((m) => JSON.stringify(m.raw).includes('additional_tools'));
  const head = systemParts(req)[0];
  return (
    <div className="space-y-3">
      <Table
        head={[t('項目', 'Item'), t('このリクエスト', 'This request')]}
        rows={[
          [t('モデル', 'Model'), <code className="font-mono">{req.model}</code>],
          [t('大きさ', 'Size'), <Size chars={req.bytes} />],
          [t('最初の developer メッセージ', 'First developer message'), <code className="font-mono text-[11px] break-all">{head ? firstLine(head.text) : '—'}</code>],
          [<code>tools</code>, t(`${req.tools.length} 個`, `${req.tools.length} definition(s)`)],
          [
            <code>additional_tools</code>,
            extra ? <code className="font-mono">{`input[${extra.index}]`}</code> : t('なし', 'none'),
          ],
        ]}
      />
      <div className="rounded-md border border-slate-200 bg-white p-2">
        <LlmRequestView key={call.id} entry={call} initialTab="system" />
      </div>
      {ctx.run && ctx.run.status !== 'running' && (
        <ResultSummary
          ok={ctx.run.exit?.code === 0}
          expectOk
          outcome={t(`${req.model}: ${fmt(req.bytes)} 文字、tools ${req.tools.length} 個`, `${req.model}: ${fmt(req.bytes)} chars, ${req.tools.length} entries in tools`)}
        >
          {t(
            <>モデルを切り替えて、もう一度実行して比べてください。同じ Codex でも、モデル名によってプロンプトの文章もツールの渡し方も変わります。</>,
            <>Switch the model and run again to compare. The same Codex binary sends a different prompt and hands over its tools differently depending on the model name.</>,
          )}
        </ResultSummary>
      )}
    </div>
  );
}

const DEFAULT_NOTES = '# Notes\n\nAn untracked file, so the workspace is dirty.\n';

const CODEX_MODELS: Array<{ item: Text; gpt55: Text; gpt62: Text }> = [
  { item: { ja: '1 回目のリクエスト', en: 'First request' }, gpt55: { ja: '約 36 KB', en: '~36 KB' }, gpt62: { ja: '57.5 KB', en: '57.5 KB' } },
  {
    item: { ja: 'プロンプトの書き出し', en: 'Prompt opens with' },
    gpt55: { ja: 'You are Codex, a coding agent based on GPT-5. …', en: 'You are Codex, a coding agent based on GPT-5. …' },
    gpt62: { ja: 'You are Codex, an agent based on GPT-6.', en: 'You are Codex, an agent based on GPT-6.' },
  },
  {
    item: { ja: 'ツールの渡し方', en: 'Where the tools are' },
    gpt55: { ja: 'tools に 7 個 (exec_command, apply_patch …)', en: '7 entries in tools (exec_command, apply_patch …)' },
    gpt62: {
      ja: 'tools ではなく input の additional_tools 項目に名前空間ごと (functions: custom の exec、wait、request_user_input_async … / clock / collaboration: spawn_agent、send_message …)',
      en: 'not in tools but in an additional_tools input item, by namespace (functions: custom exec, wait, request_user_input_async … / clock / collaboration: spawn_agent, send_message …)',
    },
  },
  {
    item: { ja: '台本のモデル', en: 'Scripted model' },
    gpt55: { ja: '5 ステップのループまで動く', en: 'runs the whole 5-step loop' },
    gpt62: { ja: 'テキストでしか答えられない', en: 'can only answer with text' },
  },
];

export function SystemPrompt() {
  const [notes, setNotes] = useState(DEFAULT_NOTES);
  return (
    <Page
      title={t('システムプロンプト', 'System prompt')}
      lead={t(
        'ハーネスが LLM に送る「システムプロンプト」は 1 つの文章ではありません。1 回目のリクエストを開いて、指示がどこに・どれだけ入っているか、毎回作り直される部分はどこかを 3 つのハーネスで比べます。',
        'The “system prompt” a harness sends is not one piece of text. Open the first request and compare, for three harnesses, where the instructions are, how large they are, and which parts are rebuilt every time.',
      )}
    >
      <Step n={1} title={t('「hello」の 1 回目のリクエストを開く', 'Open the first request of “hello”')}>
        <p className="text-sm text-slate-600">
          {t(
            '台本のモデルはテキストで答えるだけなので、リクエストは 1 回です。その 1 回に、ハーネスが用意した指示が全部入っています。',
            'The scripted model only answers with text, so there is a single request. Everything the harness prepared as instructions is in that one request.',
          )}
        </p>
        <Expectation ok>
          {t(
            'リクエストは 1 回で、終了コード 0。Claude Code はシステムプロンプトを system の 3 ブロックと会話の途中の system メッセージに分けて送る。Codex は instructions を使わず developer メッセージで送る。pi は system の 1 ブロックだけ',
            'One request, exit code 0. Claude Code splits the system prompt into three system blocks plus a system message inside the conversation. Codex does not use instructions and sends developer messages instead. pi sends a single system block',
          )}
        </Expectation>
        <RunConsole scenario="hello" prompt="hello" controls={['piWire']}>
          {(ctx) => <FirstRequest ctx={ctx} />}
        </RunConsole>
      </Step>

      <section className="space-y-3">
        <h2 className="text-[15px] font-semibold text-slate-900">{t('実測: 1 回目のリクエストのどこに何があるか', 'Measured: what is where in the first request')}</h2>
        <Table
          head={[t('ハーネス', 'Harness'), t('システムプロンプトの場所', 'Where the system prompt is'), t('プロンプトの横に足されるもの', 'Added next to your prompt'), t('キャッシュの指定', 'Caching')]}
          rows={[
            [
              'Claude Code',
              t(
                <>
                  <code>system</code> に 3 ブロック: ① 課金ヘッダー <code>x-anthropic-billing-header: cc_version=2.1.341.&lt;3hex&gt;; cc_entrypoint=sdk-cli;</code> (74 文字、リクエストごとに変わる) ② <code>You are a Claude agent, built on Anthropic's Claude Agent SDK.</code> (62 文字。-p で測ったときの名乗り) ③ 本体 7,022 文字。さらに最初のユーザーメッセージの後ろに <code>role:"system"</code> のメッセージ <code># Environment …</code> 9,213 文字 (cwd、git、プラットフォーム、OS)
                </>,
                <>
                  Three <code>system</code> blocks: ① billing header <code>x-anthropic-billing-header: cc_version=2.1.341.&lt;3hex&gt;; cc_entrypoint=sdk-cli;</code> (74 chars, changes every request) ② <code>You are a Claude agent, built on Anthropic's Claude Agent SDK.</code> (62 chars: how it introduced itself when measured under -p) ③ the main prompt, 7,022 chars. Plus a <code>role:"system"</code> message after the first user message: <code># Environment …</code>, 9,213 chars (cwd, git, platform, OS)
                </>,
              ),
              t(
                <>
                  最初のユーザーメッセージの、プロンプトの前に <code>&lt;system-reminder&gt;</code> のテキストブロック: gitStatus (ブランチ・状態・最近のコミット) と、コミットの署名 (<code>Co-Authored-By: Claude Opus 5.5 &lt;noreply@anthropic.com&gt;</code>)
                </>,
                <>
                  <code>&lt;system-reminder&gt;</code> text blocks before the prompt in the first user message: gitStatus (branch, status, recent commits) and commit attribution (<code>Co-Authored-By: Claude Opus 5.5 &lt;noreply@anthropic.com&gt;</code>)
                </>,
              ),
              t(
                <>
                  ② ③ と <code># Environment</code> に <code>cache_control</code>。① には付かない
                </>,
                <>
                  <code>cache_control</code> on ②, ③ and <code># Environment</code>; not on ①
                </>,
              ),
            ],
            [
              'Codex',
              t(
                <>
                  <code>instructions</code> は使わない。<code>input[0]</code> developer: <code>You are Codex, a coding agent based on GPT-5. …</code> 21,299 文字。<code>input[1]</code> developer: <code>&lt;skills_instructions&gt;</code> 3,110 文字 + <code>&lt;permissions instructions&gt;</code> 3,882 文字 (sandbox_mode) + <code>&lt;tools&gt;Deferred tool namespaces: goals, message_user, multi_agent_v1&lt;/tools&gt;</code>
                </>,
                <>
                  No <code>instructions</code> field. <code>input[0]</code> developer: <code>You are Codex, a coding agent based on GPT-5. …</code>, 21,299 chars. <code>input[1]</code> developer: <code>&lt;skills_instructions&gt;</code> 3,110 chars + <code>&lt;permissions instructions&gt;</code> 3,882 chars (sandbox_mode) + <code>&lt;tools&gt;Deferred tool namespaces: goals, message_user, multi_agent_v1&lt;/tools&gt;</code>
                </>,
              ),
              t(
                <>
                  <code>input[2]</code> user: <code>&lt;environment_context&gt;</code> (cwd、shell、current_date、timezone、workspace roots) 423 文字。プロンプトは <code>input[3]</code>
                </>,
                <>
                  <code>input[2]</code> user: <code>&lt;environment_context&gt;</code> (cwd, shell, current_date, timezone, workspace roots), 423 chars. The prompt is <code>input[3]</code>
                </>,
              ),
              t(
                <>
                  <code>cache_control</code> はない (Responses API)。<code>prompt_cache_key</code> = スレッド ID
                </>,
                <>
                  No <code>cache_control</code> (Responses API). <code>prompt_cache_key</code> = the thread id
                </>,
              ),
            ],
            [
              'pi',
              t(
                <>
                  <code>system</code> に 1 ブロック 2,358 文字: <code>You are a coding assistant running inside pi, a coding agent harness. Help users inspect files, run commands, and modify code.</code>
                </>,
                <>
                  One <code>system</code> block, 2,358 chars: <code>You are a coding assistant running inside pi, a coding agent harness. Help users inspect files, run commands, and modify code.</code>
                </>,
              ),
              t('なし (プロンプトだけ)', 'nothing (just the prompt)'),
              t(
                <>
                  system ブロックと、最後のユーザーメッセージのブロックに <code>cache_control</code>
                </>,
                <>
                  <code>cache_control</code> on the system block and on the last user content block
                </>,
              ),
            ],
          ]}
        />
        <Note>
          {t(
            '1 回目のリクエスト全体は Claude Code 約 50 KB、Codex 約 36 KB、pi 約 5.5 KB (いずれも「hello」)。',
            'Whole first request (“hello”): Claude Code ~50 KB, Codex ~36 KB, pi ~5.5 KB.',
          )}
        </Note>
        <Callout kind="info" title={t('キャッシュの目印', 'Cache marks')}>
          {t(
            <>
              Anthropic 形式では <code>cache_control</code> を付けたブロックまでが「キャッシュしてよい接頭辞」になり、それより前が 1 文字でも変わるとキャッシュに当たりません。Claude Code と pi が目印を付けている場所と、毎回変わる部分 (環境、git の状態) を別のブロックやメッセージに分けている様子を表で確かめてください。なお Claude Code の課金ヘッダー (① <code>system[0]</code>) は目印より前にあるのにリクエストごとに変わります。API 側でそれがどう扱われるかは、ここからは見えません。自分のハーネスを作るときも、日付や git の状態をシステムプロンプトの本文に混ぜ込むと、毎回キャッシュが外れて費用と待ち時間が増えます。
            </>,
            <>
              In the Anthropic format, everything up to a block marked <code>cache_control</code> is a prefix that may be cached; if anything before the mark changes, the cache misses. Check in the table where Claude Code and pi put the marks, and how the parts that change (environment, git state) sit in blocks or messages of their own. Note that Claude Code’s billing header (① <code>system[0]</code>) comes before the marks yet changes with every request; how the API treats it cannot be seen from here. If your own harness mixes the date or the git state into the main system prompt text, every request misses the cache and costs more time and money.
            </>,
          )}
        </Callout>
      </section>

      <Step n={2} title={t('ワークスペースを変えてもう一度送る', 'Change the workspace and send again')}>
        <p className="text-sm text-slate-600">
          {t(
            '実行の直前に、追跡されていないファイル NOTES.md をワークスペースに作ります (先に git clean でリポジトリを元に戻してから作るので、毎回同じ状態になります)。システムプロンプトの中の「毎回作り直される部分」がこれをどう写すかを見ます。',
            'Right before the run, an untracked file NOTES.md is created in the workspace (after the git clean-up, so every run starts the same way). See how the “rebuilt every time” parts of the prompt reflect it.',
          )}
        </p>
        <label className="block text-xs">
          <span className="mb-0.5 block font-semibold text-slate-600">{t('NOTES.md の中身', 'Contents of NOTES.md')}</span>
          <textarea className={inputClass} rows={3} spellCheck={false} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
        <Expectation ok>
          {t(
            '実行は成功する。下の表は、リクエストのどこに NOTES.md が出てくるかを実際のリクエストから探して示す。Claude Code では gitStatus の system-reminder を、Codex では environment_context を見る',
            'The run succeeds. The table below searches the actual request for NOTES.md and shows where it appears. For Claude Code look at the gitStatus system-reminder, for Codex at environment_context',
          )}
        </Expectation>
        <RunConsole scenario="hello" prompt="hello" controls={['piWire']} prepare={() => writeFile('NOTES.md', notes).then(() => undefined)}>
          {(ctx) => <DirtyReport ctx={ctx} needle="NOTES.md" />}
        </RunConsole>
        <Note>
          {t(
            <>
              Claude Code の課金ヘッダー (<code>system[0]</code>) もリクエストごとに変わります。ステップ 1 と 2 の <code>cc_version=2.1.341.…</code> の末尾を比べてください。NOTES.md は次の実行の前の git clean で消えます。
            </>,
            <>
              Claude Code’s billing header (<code>system[0]</code>) also changes with every request: compare the end of <code>cc_version=2.1.341.…</code> in steps 1 and 2. NOTES.md is removed by the git clean-up before the next run.
            </>,
          )}
        </Note>
      </Step>

      <Step n={3} title={t('Codex: モデル名でプロンプトが変わる', 'Codex: the model name changes the prompt')}>
        <p className="text-sm text-slate-600">
          {t(
            <>
              Codex はモデルごとに別のプロンプトとツールの組を持っています。playground の config.toml は <code>gpt-5.5</code> ですが、ここでは Codex 自身の既定 <code>gpt-6.2-sol</code> を <code>-m</code> で指定しています。モデルの選択を切り替えて両方実行してください。
            </>,
            <>
              Codex carries a different prompt and tool set per model. The playground’s config.toml says <code>gpt-5.5</code>; here <code>-m</code> selects Codex’s own default, <code>gpt-6.2-sol</code>. Switch the model and run both.
            </>,
          )}
        </p>
        <Expectation ok>
          {t(
            'gpt-6.2-sol では 1 回目のリクエストが約 57.5 KB に増え、書き出しが You are Codex, an agent based on GPT-6. になる。ツールは tools ではなく additional_tools という input の項目に入る。台本のモデルはテキストで答えて終わる',
            'With gpt-6.2-sol the first request grows to about 57.5 KB and opens with You are Codex, an agent based on GPT-6. The tools move from tools into an additional_tools input item. The scripted model answers with text and the run ends',
          )}
        </Expectation>
        <RunConsole harnesses={['codex']} controls={['codexModel']} scenario="hello" prompt="hello" options={{ codex: { codexModel: 'gpt-6.2-sol' } }}>
          {(ctx) => <CodexModelReport ctx={ctx} />}
        </RunConsole>
        <Table
          head={[t('実測', 'Measured'), 'gpt-5.5 (config.toml)', 'gpt-6.2-sol']}
          rows={CODEX_MODELS.map((r) => [tr(r.item), tr(r.gpt55), tr(r.gpt62)])}
        />
        <Note>
          {t(
            <>
              gpt-6.2-sol のツールには custom ツール <code>exec</code> (「Run JavaScript code to orchestrate/compose tool calls … in a fresh V8 isolate」) があります。説明のとおり、モデルは個々のツールを直接呼ぶ代わりに、JavaScript を書いてその中からツールを呼べます (「コードモード」。<Link to="/tools">ツールの定義と結果</Link> も参照)。
            </>,
            <>
              gpt-6.2-sol’s tools include the custom tool <code>exec</code> (“Run JavaScript code to orchestrate/compose tool calls … in a fresh V8 isolate”). As its description says, instead of calling each tool directly, the model can write JavaScript that calls them (“code mode”; see also <Link to="/tools">Tool definitions and results</Link>).
            </>,
          )}
        </Note>
      </Step>

      <Callout kind="tip" title={t('まとめ', 'Takeaway')}>
        {t(
          <>
            「システムプロンプト」は system フィールド・会話の途中の system / developer メッセージ・ユーザーメッセージに付く <code>&lt;system-reminder&gt;</code> や <code>&lt;environment_context&gt;</code> に分かれていて、ハーネスはそれをリクエストのたびに組み立て直します。毎回のリクエストの大部分は前回と同じ接頭辞なので、プロンプトキャッシュがよく効きます (<Link to="/context">コンテキスト・キャッシュ・要約</Link>)。
          </>,
          <>
            The “system prompt” is spread over the system field, system / developer messages inside the conversation, and <code>&lt;system-reminder&gt;</code> or <code>&lt;environment_context&gt;</code> blocks attached to user messages, and the harness rebuilds it for every request. Most of every request is the same prefix as last time, which is why prompt caching pays off (<Link to="/context">Context, caching and compaction</Link>).
          </>,
        )}
      </Callout>

      <Callout kind="terminal" title={t('対話モードのリクエストと比べる', 'Compare with an interactive session')}>
        {t(
          <>
            <code>{terminalCommand('claude')}</code> (または <code>codex</code> / <code>pi</code>) で対話画面を開き、hello と入力すると、そのリクエストも HTTP トレースに流れます。ここで見た headless (-p / exec / --mode json) のリクエストとシステムプロンプトを見比べてください。
          </>,
          <>
            Open the interactive screen with <code>{terminalCommand('claude')}</code> (or <code>codex</code> / <code>pi</code>) and type hello: that request shows up in the HTTP trace too. Compare its system prompt with the headless (-p / exec / --mode json) request you saw here.
          </>,
        )}
      </Callout>

      <Related
        links={[
          { to: '/context', label: t('コンテキスト・キャッシュ・要約', 'Context, caching and compaction'), why: t('同じ接頭辞がキャッシュされる仕組み', 'how the shared prefix is cached') },
          { to: '/tools', label: t('ツールの定義と結果', 'Tool definitions and results'), why: t('リクエストのもう 1 つの大きな部分', 'the other big part of the request') },
          { to: '/instructions', label: t('CLAUDE.md・AGENTS.md・スキル', 'CLAUDE.md, AGENTS.md and skills'), why: t('あなたの指示がどこに入るか', 'where your own instructions go') },
          { to: '/loop', label: t('ループを 1 周ずつ見る', 'The loop, turn by turn'), why: t('毎回全部送り直していること', 'everything is sent again every turn') },
        ]}
      />
    </Page>
  );
}
