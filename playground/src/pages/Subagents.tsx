import { RunConsole, type RunContext } from '../components/RunConsole';
import { ResultSummary } from '../components/ResultSummary';
import { LlmRequestView } from '../components/LlmView';
import { Badge, Callout, Expectation, More, Page, Related, Step } from '../components/ui';
import { t, tr, type Text } from '../lib/i18n';
import { normalizeEntry, normalizeEntryResponse, systemParts, type NormRequest } from '../lib/llm';
import { jsonEvents } from '../lib/runs';
import type { TraceEntry } from '../lib/trace';

const fmt = (n: number) => n.toLocaleString('en-US');
const convOf = (c: TraceEntry) => c.llm?.conversation ?? 'main';
const BILLING = 'x-anthropic-billing-header';
/** what the scripted Explore sub-agent reads (src/calc.js); used to check whether that content reached the parent */
const FILE_MARKER = 'export function add';

/** where a piece of text occurs in a request: tool descriptions, system blocks, messages */
function locate(req: NormRequest, needle: string): string[] {
  const out: string[] = [];
  req.system.forEach((s, i) => s.text.includes(needle) && out.push(`system[${i}]`));
  for (const tl of req.tools) if (tl.description.includes(needle) || JSON.stringify(tl.schema ?? '').includes(needle)) out.push(`tools: ${tl.name}`);
  for (const m of req.messages) if (m.blocks.some((b) => (b.kind === 'text' || b.kind === 'tool_result') && b.text.includes(needle))) out.push(`messages[${m.index}] ${m.role}`);
  return out;
}

/** both conversations in one time line: main on the left, the sub-agent on the right */
function Timeline({ calls }: { calls: TraceEntry[] }) {
  const t0 = calls[0]?.ts ?? 0;
  const count = { main: 0, subagent: 0 };
  return (
    <div className="rounded border border-slate-200">
      <div className="grid grid-cols-[4.5rem_1fr_1fr] border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600">
        <div className="px-2 py-1">{t('時刻', 'Time')}</div>
        <div className="px-2 py-1">{t('親の会話 (main)', 'Parent conversation (main)')}</div>
        <div className="px-2 py-1">{t('サブエージェントの会話', 'Sub-agent conversation')}</div>
      </div>
      {calls.map((c) => {
        const sub = convOf(c) === 'subagent';
        const n = sub ? ++count.subagent : ++count.main;
        const cell = (
          <div className={`m-1 rounded border px-2 py-1 text-[11px] ${sub ? 'border-violet-300 bg-violet-50' : 'border-orange-300 bg-orange-50'}`}>
            <span className="font-semibold">
              {sub ? t('サブ', 'sub') : 'main'} #{n}
            </span>{' '}
            <span className="font-mono text-slate-500">{fmt(c.request?.body?.length ?? 0)} B</span>
            <span className="ml-1 font-mono text-slate-700">→ {c.llm?.reply ?? (c.streaming ? '…' : '')}</span>
            {convOf(c) !== 'main' && !sub && <Badge color="slate">{convOf(c)}</Badge>}
          </div>
        );
        return (
          <div key={c.id} className="grid grid-cols-[4.5rem_1fr_1fr] border-b border-slate-100 last:border-b-0">
            <div className="px-2 py-1.5 font-mono text-[11px] text-slate-400">+{((c.ts - t0) / 1000).toFixed(2)}s</div>
            <div>{!sub && cell}</div>
            <div>{sub && cell}</div>
          </div>
        );
      })}
    </div>
  );
}

function RequestShape({ label, entry }: { label: string; entry: TraceEntry }) {
  const req = normalizeEntry(entry);
  if (!req) return null;
  const billing = req.system.find((s) => s.text.startsWith(BILLING))?.text ?? '';
  return (
    <div className="space-y-1 rounded border border-slate-200 bg-white p-2 text-[11px]">
      <div className="flex items-center gap-2">
        <span className="text-xs font-semibold text-slate-700">{label}</span>
        <span className="ml-auto font-mono text-slate-500">{fmt(req.bytes)} B</span>
      </div>
      <div className="font-mono break-all text-slate-600">
        {billing.split(/(cc_is_subagent=true)/).map((part, i) => (part === 'cc_is_subagent=true' ? <mark key={i} className="bg-amber-200">{part}</mark> : <span key={i}>{part}</span>))}
      </div>
      <div className="space-y-0.5">
        {req.system.map((s, i) =>
          s.text.startsWith(BILLING) ? null : (
            <div key={i} className="text-slate-700">
              <code className="font-mono text-violet-800">system[{i}]</code> {fmt(s.text.length)} {t('文字', 'chars')}: <span className="text-slate-500">{s.text.slice(0, 90)}…</span>
            </div>
          ),
        )}
      </div>
      <div className="text-slate-700">
        {t(`ツール ${req.tools.length} 個`, `${req.tools.length} tools`)}: <span className="font-mono">{req.tools.map((tl) => tl.name).join(', ')}</span>
      </div>
    </div>
  );
}

function SubagentResult({ ctx }: { ctx: RunContext }) {
  const main = ctx.calls.filter((c) => convOf(c) === 'main');
  const sub = ctx.calls.filter((c) => convOf(c) === 'subagent');
  if (!ctx.calls.length) return null;

  // the Agent tool call and what the harness answered to it
  let launch: { input: unknown; text: string } | null = null;
  for (const c of main) {
    const req = normalizeEntry(c);
    if (!req) continue;
    const calls = req.messages.flatMap((m) => m.blocks).filter((b) => b.kind === 'tool_call' && b.name === 'Agent');
    for (const call of calls) {
      if (call.kind !== 'tool_call') continue;
      const result = req.messages.flatMap((m) => m.blocks).find((b) => b.kind === 'tool_result' && b.id === call.id);
      if (result && result.kind === 'tool_result') launch = { input: call.input, text: result.text };
    }
    if (launch) break;
  }

  const firstMain = main[0] ? normalizeEntry(main[0]) : null;
  const lastMain = main.length > 1 ? normalizeEntry(main[main.length - 1]) : null;
  const known = new Set(firstMain ? systemParts(firstMain).map((p) => p.text) : []);
  const reports = lastMain ? systemParts(lastMain).filter((p) => p.where.startsWith('messages') && !known.has(p.text)) : [];
  const typesAt = firstMain ? locate(firstMain, 'statusline-setup') : [];
  const fileInParent = lastMain ? locate(lastMain, FILE_MARKER) : [];
  const lastSub = sub.length ? normalizeEntry(sub[sub.length - 1]) : null;
  const fileInSub = lastSub ? locate(lastSub, FILE_MARKER) : [];
  const tagged = jsonEvents(ctx.lines).filter(({ event }) => typeof event.parent_tool_use_id === 'string');
  const done = !!ctx.run && ctx.run.status !== 'running';

  return (
    <div className="space-y-3">
      <Timeline calls={ctx.calls} />
      {launch && (
        <div className="rounded border border-slate-200 bg-white p-2 text-xs">
          <div className="mb-1 font-semibold text-slate-600">{t('Agent ツールの呼び出しと、ハーネスがすぐに返した tool result', 'The Agent tool call and the tool result the harness returned right away')}</div>
          <pre className="font-mono text-[11px] break-words whitespace-pre-wrap text-emerald-900">{JSON.stringify(launch.input)}</pre>
          <pre className="mt-1 max-h-32 overflow-y-auto font-mono text-[11px] break-words whitespace-pre-wrap text-slate-700">{launch.text}</pre>
        </div>
      )}
      {main[0] && sub[0] && (
        <div className="grid gap-2 md:grid-cols-2">
          <RequestShape label={t('親: main #1', 'Parent: main #1')} entry={main[0]} />
          <RequestShape label={t('サブエージェント #1', 'Sub-agent #1')} entry={sub[0]} />
        </div>
      )}
      {sub[0] && (
        <More summary={t('サブエージェントの最初のリクエスト: システムプロンプト', 'The sub-agent’s first request: system prompt')}>
          <LlmRequestView entry={sub[0]} initialTab="system" />
        </More>
      )}
      {sub[0] && (
        <More summary={t('サブエージェントの最初のリクエスト: ツール', 'The sub-agent’s first request: tools')}>
          <LlmRequestView entry={sub[0]} initialTab="tools" />
        </More>
      )}
      {reports.length > 0 && (
        <div className="rounded border border-violet-200 bg-violet-50/50 p-2 text-xs">
          <div className="mb-1 font-semibold text-slate-600">
            {t(`親の最後のリクエスト (main #${main.length}) に新しく入った system メッセージ`, `New system message(s) in the parent’s last request (main #${main.length})`)}
          </div>
          {reports.map((p, i) => (
            <div key={i} className="mb-1">
              <code className="font-mono text-[11px] text-violet-800">{p.where}</code> <span className="text-slate-500">{fmt(p.text.length)} {t('文字', 'chars')}</span>
              <pre className="max-h-40 overflow-y-auto font-mono text-[11px] break-words whitespace-pre-wrap text-slate-700">{p.text.length > 1200 ? p.text.slice(0, 1200) + '…' : p.text}</pre>
            </div>
          ))}
        </div>
      )}
      <ul className="list-disc space-y-0.5 pl-5 text-xs text-slate-700">
        <li>
          {t('エージェントの種類 (statusline-setup など) が書かれている場所 (main #1): ', 'Where the agent types (statusline-setup …) are listed (main #1): ')}
          <code className="font-mono">{typesAt.join(', ') || t('(見つからない)', '(not found)')}</code>
        </li>
        <li>
          {t(`サブエージェントが読んだ calc.js の中身 (「${FILE_MARKER}」) がある場所: `, `Where the content of calc.js the sub-agent read (“${FILE_MARKER}”) appears: `)}
          {t('サブの最後のリクエスト ', 'sub-agent’s last request ')}
          <code className="font-mono">{fileInSub.join(', ') || '—'}</code>
          {t(' / 親の最後のリクエスト ', ' / parent’s last request ')}
          <code className="font-mono">{fileInParent.join(', ') || '—'}</code>
        </li>
        <li>
          {t(`stdout で parent_tool_use_id が付いた行: ${tagged.length}`, `stdout lines carrying parent_tool_use_id: ${tagged.length}`)}
          {tagged.length > 0 && <span className="text-slate-500"> ({[...new Set(tagged.map(({ event }) => String(event.type)))].join(', ')})</span>}
        </li>
      </ul>
      {done && (
        <ResultSummary
          ok={sub.length > 0}
          expectOk
          outcome={t(`親の会話 ${main.length} 回、サブエージェントの会話 ${sub.length} 回のリクエスト`, `${main.length} parent request(s), ${sub.length} sub-agent request(s)`)}
        >
          {t(
            <>
              左右の列は同じハーネスの中で同時に進む 2 つの会話です。サブエージェントのリクエストは親とは別の system prompt と少ないツールで送られ、最後の報告が親の次のリクエストに system メッセージとして足されます。サブエージェントが読んだファイルの中身まで親に届いたかどうかは、上の一覧 (calc.js の中身がある場所) で確かめてください。
            </>,
            <>
              The two columns are two conversations running at the same time inside one harness. The sub-agent’s requests use their own system prompt and a smaller tool set, and its final report is added to the parent’s next request as a system message. Whether the content of the file it read also reached the parent: check the list above (where the content of calc.js appears).
            </>,
          )}
        </ResultSummary>
      )}
    </div>
  );
}

function OtherResult({ ctx }: { ctx: RunContext }) {
  if (!ctx.run || ctx.run.status === 'running' || !ctx.calls.length) return null;
  const first = ctx.calls[0];
  const body = first.request?.body ?? '';
  const req = normalizeEntry(first);
  const sub = ctx.calls.filter((c) => convOf(c) === 'subagent');
  const last = normalizeEntryResponse(ctx.calls[ctx.calls.length - 1]);
  const answer = last?.blocks.map((b) => (b.kind === 'text' ? b.text : b.kind === 'tool_call' ? `[${b.name}]` : '')).join(' ') ?? '';
  const checks: Array<{ label: string; found: boolean }> = [
    { label: 'multi_agent_v1', found: body.includes('multi_agent_v1') },
    { label: 'list_agent_models (tools)', found: !!req?.tools.some((tl) => tl.name === 'list_agent_models') },
    { label: 'spawn_agent', found: body.includes('spawn_agent') },
  ];
  return (
    <div className="space-y-2">
      <div className="rounded border border-slate-200 bg-white p-2 text-xs">
        <div className="mb-1 font-semibold text-slate-600">{t('最初のリクエストに含まれているか', 'Present in the first request?')}</div>
        <div className="flex flex-wrap gap-2">
          {checks.map((c) => (
            <span key={c.label} className="flex items-center gap-1">
              <code className="font-mono text-[11px]">{c.label}</code>
              <Badge color={c.found ? 'green' : 'slate'}>{c.found ? t('あり', 'yes') : t('なし', 'no')}</Badge>
            </span>
          ))}
        </div>
        {req && (
          <div className="mt-1 text-slate-600">
            {t(`tools[] (${req.tools.length}): `, `tools[] (${req.tools.length}): `)}
            <span className="font-mono">{req.tools.map((tl) => tl.name).join(', ') || '—'}</span>
          </div>
        )}
      </div>
      <ResultSummary
        ok={ctx.run.exit?.code === 0 && sub.length === 0}
        expectOk
        outcome={t(`サブエージェントのリクエスト ${sub.length} 回、終了コード ${ctx.run.exit?.code ?? '?'}`, `${sub.length} sub-agent request(s), exit code ${ctx.run.exit?.code ?? '?'}`)}
      >
        <p>
          {t('最後の答え: ', 'Final answer: ')}
          <code>{answer.slice(0, 200)}</code>
        </p>
        <p>
          {t(
            'このハーネスには台本が呼べるサブエージェントのツールがないので、台本は代わりの文章で答えます。仕組みがあるかどうかは、上のリクエストの中身 (ツールと開発者メッセージ) で確かめられます。',
            'This harness has no sub-agent tool the script can call, so the script answers with fallback text instead. Whether a mechanism exists can be checked in the request above (its tools and developer messages).',
          )}
        </p>
      </ResultSummary>
    </div>
  );
}

const OTHERS: Array<{ name: string; how: Text }> = [
  {
    name: 'Claude Code',
    how: {
      ja: 'Agent ツール (subagent_type: claude, Explore, general-purpose, Plan, statusline-setup)。起動はすぐに返り、サブエージェントは並行して自分の会話を進める。報告は親の会話に role:"system" で戻る',
      en: 'The Agent tool (subagent_type: claude, Explore, general-purpose, Plan, statusline-setup). Launching returns at once; the sub-agent runs its own conversation in parallel. Its report comes back into the parent as role:"system"',
    },
  },
  {
    name: 'Codex CLI (gpt-5.5)',
    how: {
      ja: '遅延読み込みの名前空間 multi_agent_v1 (「Deferred tool namespaces」に名前だけ) と list_agent_models ツール。中身は tool_search で取り出す',
      en: 'The deferred namespace multi_agent_v1 (only its name, under “Deferred tool namespaces”) plus the list_agent_models tool. The definitions are loaded through tool_search',
    },
  },
  {
    name: 'Codex CLI (gpt-6.2-sol)',
    how: {
      ja: 'ツールは tools ではなく入力の additional_tools に名前空間で入る。collaboration 名前空間に spawn_agent、send_message など。台本のモデルはこのモデルにはテキストでしか答えられない',
      en: 'Tools are not in tools but in an additional_tools input item, by namespace. The collaboration namespace has spawn_agent, send_message and more. The scripted model can only answer this model with text',
    },
  },
  {
    name: 'pi',
    how: { ja: '組み込みのサブエージェントはない (意図的な設計)。拡張の例 subagent/ で足す', en: 'No built-in sub-agents (by design). An extension example, subagent/, adds them' },
  },
];

export function Subagents() {
  return (
    <Page
      title={t('サブエージェント', 'Sub-agents')}
      lead={t(
        'サブエージェントは、ハーネスが自分の中で始めるもう 1 つの会話です。Claude Code の Agent ツールを動かして、別の system prompt・少ないツールで進むリクエスト列と、その報告が親の会話にどう戻ってくるかを確かめます。',
        'A sub-agent is another conversation the harness starts inside itself. Run Claude Code’s Agent tool and see a separate series of requests with its own system prompt and fewer tools, and how its report comes back into the parent’s conversation.',
      )}
    >
      <Step n={1} title={t('Claude Code: Agent ツールで Explore サブエージェントを起動する', 'Claude Code: start an Explore sub-agent with the Agent tool')}>
        <p className="text-sm text-slate-600">
          {t(
            '台本の親モデルは Agent ツールを呼び (subagent_type: Explore)、サブエージェントには「src/calc.js を読んで、バグを 1 文で報告して」と頼みます。サブエージェントのリクエストはゲートウェイが請求ヘッダーの cc_is_subagent=true で見分け、台本の別の列 (読む → 報告) で答えます。',
            'The scripted parent calls the Agent tool (subagent_type: Explore) and asks the sub-agent to “read src/calc.js and report any bug in one sentence”. The gateway recognizes the sub-agent’s requests by cc_is_subagent=true in the billing header and answers them from a separate script (read → report).',
          )}
        </p>
        <Expectation ok>
          {t(
            'Agent の tool result は「Async agent launched successfully. …」ですぐに返り、親は待たずに次のリクエストを送る。サブエージェントは別のリクエスト列 (約 22 KB、system prompt「You are a file search specialist for Claude Code…」3,639 文字、ツール 5 個: Bash, Read, Skill, DeferredToolPlaceholder, ToolSearch) で calc.js を読む。報告は親の 3 回目のリクエスト (約 53 KB) に role:"system" のメッセージとして入る',
            'The Agent tool result, “Async agent launched successfully. …”, comes back at once and the parent sends its next request without waiting. The sub-agent reads calc.js in a separate series of requests (about 22 KB; system prompt “You are a file search specialist for Claude Code…”, 3,639 chars; 5 tools: Bash, Read, Skill, DeferredToolPlaceholder, ToolSearch). Its report enters the parent’s third request (about 53 KB) as a role:"system" message',
          )}
        </Expectation>
        <RunConsole harnesses={['claude']} scenario="subagent" prompt="Find the bug with a sub-agent">
          {(ctx) => <SubagentResult ctx={ctx} />}
        </RunConsole>
        <Callout kind="tip" title={t('ハーネスの出力 (stream-json) で見分ける', 'Telling them apart in the harness output (stream-json)')}>
          {t(
            <>
              「ハーネスの出力」タブでは、サブエージェントの中のメッセージに <code>parent_tool_use_id</code> (起動した Agent 呼び出しの id) が付きます。Claude Code を組み込むプログラムは、これで親とサブエージェントの出力を分けられます。
            </>,
            <>
              In the “Harness output” tab, messages from inside the sub-agent carry <code>parent_tool_use_id</code> (the id of the Agent call that started it). A program embedding Claude Code can use it to separate the parent’s output from the sub-agent’s.
            </>,
          )}
        </Callout>
      </Step>

      <Step n={2} title={t('他のハーネスでは', 'In the other harnesses')}>
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-slate-200 text-left text-slate-500">
              <th className="py-1 pr-2">{t('ハーネス', 'Harness')}</th>
              <th className="py-1">{t('サブエージェントの仕組み (実測)', 'Sub-agent mechanism (measured)')}</th>
            </tr>
          </thead>
          <tbody>
            {OTHERS.map((o) => (
              <tr key={o.name} className="border-b border-slate-100 align-top">
                <td className="py-1 pr-2 font-semibold whitespace-nowrap text-slate-800">{o.name}</td>
                <td className="py-1 text-slate-700">{tr(o.how)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <Expectation ok>
          {t(
            'Codex と pi では、同じシナリオでも台本はサブエージェントを起動しない (起動できるツールがない) ので、代わりの文章「This harness has no built-in sub-agent tool in this setup, so I will look myself.」で答え、正常に終わる。サブエージェントのリクエストは 0 回',
            'With Codex and pi the same scenario cannot start a sub-agent (there is no tool the script can call), so the script answers with the fallback text “This harness has no built-in sub-agent tool in this setup, so I will look myself.” and the run ends normally. Zero sub-agent requests',
          )}
        </Expectation>
        <RunConsole harnesses={['codex', 'pi']} scenario="subagent" prompt="Find the bug with a sub-agent" controls={['codexModel']}>
          {(ctx) => <OtherResult ctx={ctx} />}
        </RunConsole>
        <p className="text-xs text-slate-500">
          {t(
            'Codex のモデルを gpt-6.2-sol に切り替えると、最初のリクエストに spawn_agent が現れるか確かめられます。',
            'Switch the Codex model to gpt-6.2-sol and check whether spawn_agent shows up in the first request.',
          )}
        </p>
      </Step>

      <Callout kind="info" title={t('まとめ', 'Takeaway')}>
        {t(
          <>
            サブエージェントは特別な仕組みではなく、<strong>同じループで回る、もう 1 つの会話</strong> です。自分の system prompt と小さなツールの組を持ち、調べものは自分のリクエストの中で進めて、親は報告を system メッセージとして受け取ります。調べた中身まで親のコンテキストに入るかどうかは、ステップ 1 の一覧で確かめられます。
          </>,
          <>
            A sub-agent is not a special mechanism: it is <strong>another conversation, run by the same loop</strong>. It has its own system prompt and a smaller set of tools, does its searching in its own requests, and the parent receives its report as a system message. Whether what it read also enters the parent’s context is shown by the list in step 1.
          </>,
        )}
      </Callout>
      <Callout kind="tip" title={t('本番で考えること', 'In production')}>
        {t(
          <>
            サブエージェントのリクエストは親とは別に、それぞれ自分の system prompt とツール定義を毎回送ります (ここでは約 22 KB)。並行して動くので速くなる一方、リクエストの数とトークンは増えます。親が受け取るのは報告なので、サブエージェントへの指示 (Agent の prompt) には「何を報告してほしいか」をはっきり書く必要があります。
          </>,
          <>
            A sub-agent sends its own system prompt and tool definitions with every request, separately from the parent (about 22 KB here). Running in parallel saves time but adds requests and tokens. Since what the parent receives is the report, the instructions to the sub-agent (the Agent prompt) must say clearly what to report.
          </>,
        )}
      </Callout>

      <Related
        links={[
          { to: '/context', label: t('コンテキスト・キャッシュ・要約', 'Context, caching and compaction'), why: t('コンテキストを小さく保つ別の方法', 'another way to keep the context small') },
          { to: '/system-prompt', label: t('システムプロンプト', 'System prompt'), why: t('親の system prompt と比べる', 'compare with the parent’s system prompt') },
          { to: '/mcp', label: t('MCP とツールの遅延読み込み', 'MCP and deferred tools'), why: t('ToolSearch と DeferredToolPlaceholder', 'ToolSearch and DeferredToolPlaceholder') },
          { to: '/headless', label: t('組み込み (JSON 出力)', 'Embedding (JSON output)'), why: t('parent_tool_use_id を読む', 'read parent_tool_use_id') },
        ]}
      />
    </Page>
  );
}
