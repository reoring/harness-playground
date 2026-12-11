import { useEffect, useState, type ReactNode } from 'react';
import { LongText } from '../components/LlmView';
import { ResultSummary } from '../components/ResultSummary';
import { RunConsole, type RunContext } from '../components/RunConsole';
import { Badge, Button, Callout, Expectation, inputClass, Note, Page, Related, Step } from '../components/ui';
import { terminalCommand } from '../lib/harness';
import { t, tr, type Text } from '../lib/i18n';
import { normalizeEntry, systemParts, type NormRequest } from '../lib/llm';
import type { TraceEntry } from '../lib/trace';
import { deletePath, readPath, resetHarness, writeFile } from '../lib/workspace';

const mainCalls = (ctx: RunContext): TraceEntry[] => ctx.calls.filter((c) => c.llm?.conversation === 'main');

const markerOf = (text: string) => text.split('\n').find((l) => l.trim())?.trim() ?? '';

type Hit = { where: string; snippet: string; system: boolean };

/**
 * every place in the request (system prompt parts, messages, tool descriptions) where `needle` occurs,
 * with the line it is on and `before` lines in front of it (to show the wrapper the harness put around it)
 */
function findInRequest(req: NormRequest, needle: string, before: number): Hit[] {
  if (!needle) return [];
  const hits: Hit[] = [];
  const prefix = req.wire === 'responses' ? 'input' : 'messages';
  const look = (where: string, text: string, system: boolean) => {
    const at = text.indexOf(needle);
    if (at < 0) return;
    let start = text.lastIndexOf('\n', Math.max(0, at - 1)) + 1;
    for (let i = 0; i < before && start > 0; i++) start = text.lastIndexOf('\n', start - 2) + 1;
    const end = text.indexOf('\n', at + needle.length);
    hits.push({ where, snippet: text.slice(Math.max(0, start, at - 600), end < 0 ? Math.min(text.length, at + 300) : Math.min(end, at + 300)), system });
  };
  for (const p of systemParts(req)) look(p.where, p.text, true);
  for (const m of req.messages) {
    if (m.role === 'system' || m.role === 'developer') {
      m.blocks.forEach((b) => b.kind === 'other' && look(`${prefix}[${m.index}] ${m.role}`, JSON.stringify(b.raw), true));
      continue;
    }
    m.blocks.forEach((b, i) => {
      const where = `${prefix}[${m.index}] ${m.role}${m.blocks.length > 1 ? ` #${i}` : ''}`;
      if (b.kind === 'text' || b.kind === 'tool_result' || b.kind === 'thinking') look(where, b.text, false);
      else look(where, JSON.stringify(b.kind === 'tool_call' ? b.input : b.raw), false);
    });
  }
  for (const tl of req.tools) look(`tools[${tl.name}]`, tl.description, true);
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

function Pre({ children }: { children: string }) {
  return <pre className="rounded bg-slate-100 px-2 py-1 font-mono text-[11px] leading-relaxed break-words whitespace-pre-wrap text-slate-800">{children}</pre>;
}

function HitList({ hits }: { hits: Hit[] }) {
  return (
    <div className="space-y-1.5">
      {hits.map((h, i) => (
        <div key={`${h.where}-${i}`} className="rounded-md border border-slate-200 bg-white px-3 py-1.5">
          <div className="mb-1 flex items-center gap-2 text-[11px]">
            <code className="font-mono font-semibold text-slate-800">{h.where}</code>
            <Badge color={h.system ? 'violet' : 'sky'}>{h.system ? t('システムプロンプト側', 'system prompt side') : t('会話の中', 'in the conversation')}</Badge>
          </div>
          <LongText text={h.snippet} lines={8} />
        </div>
      ))}
    </div>
  );
}

function ContextFileReport({ ctx, files }: { ctx: RunContext; files: Array<{ name: string; marker: string; written: boolean }> }) {
  const call = mainCalls(ctx)[0];
  const req = call ? normalizeEntry(call) : null;
  if (!req) return null;
  const found = files.map((f) => ({ ...f, hits: f.written ? findInRequest(req, f.marker, 3) : [] }));
  return (
    <div className="space-y-3">
      {found.map((f) => (
        <div key={f.name} className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <code className="font-mono font-semibold">{f.name}</code>
            {!f.written ? (
              <Badge>{t('書いていない', 'not written')}</Badge>
            ) : f.hits.length ? (
              <Badge color="green">{t(`リクエストに入っている (${f.hits.length} か所)`, `in the request (${f.hits.length} place(s))`)}</Badge>
            ) : (
              <Badge color="amber">{t('リクエストに入っていない', 'not in the request')}</Badge>
            )}
            {f.written && <span className="text-slate-500">{t(`探した文: ${f.marker}`, `searched for: ${f.marker}`)}</span>}
          </div>
          {f.hits.length > 0 && <HitList hits={f.hits} />}
        </div>
      ))}
      {ctx.run && ctx.run.status !== 'running' && (
        <ResultSummary
          ok={found.some((f) => f.hits.length > 0)}
          expectOk
          outcome={found
            .filter((f) => f.written)
            .map((f) => `${f.name}: ${f.hits.length ? f.hits.map((h) => h.where).join(', ') : t('送られていない', 'not sent')}`)
            .join(' / ')}
        >
          {t(
            <>
              ハーネスは起動時に作業ディレクトリのファイルを読み、その中身をそのままリクエストに書き込みます。モデルがファイルを読んだのではありません (ツールは 1 回も呼ばれていません)。上のタブで 3 つのハーネスを実行し、どのファイルが・どこに・どんな前置きと一緒に入るかを比べてください。
            </>,
            <>
              The harness reads the file in the working directory when it starts and writes its contents into the request. The model did not read the file (no tool was called). Run all three harnesses with the tabs above and compare which file goes in, where, and with what wrapper text.
            </>,
          )}
        </ResultSummary>
      )}
    </div>
  );
}

function SkillReport({ ctx, bodyMarker }: { ctx: RunContext; bodyMarker: string }) {
  const calls = mainCalls(ctx);
  const first = calls[0] ? normalizeEntry(calls[0]) : null;
  const last = calls.length > 1 ? normalizeEntry(calls[calls.length - 1]) : null;
  if (!first) return null;
  const listing = findInRequest(first, 'greet', 2);
  const loaded = last ? last.messages.filter((m) => m.blocks.some((b) => b.kind === 'tool_result')) : [];
  const loadedText = loaded.flatMap((m) => m.blocks.map((b) => (b.kind === 'text' || b.kind === 'tool_result' ? b.text : ''))).join('\n');
  const prefix = first.wire === 'responses' ? 'input' : 'messages';
  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <div className="text-xs font-semibold text-slate-600">{t('① 1 回目のリクエスト: 「greet」が出てくる場所 (スキルの一覧)', '① First request: where “greet” appears (the skill list)')}</div>
        {listing.length ? <HitList hits={listing} /> : <div className="text-xs text-slate-600">{t('greet はどこにも出てきません (スキルを作りましたか?)', 'greet appears nowhere (did you create the skills?)')}</div>}
      </div>
      {last && (
        <div className="space-y-1">
          <div className="text-xs font-semibold text-slate-600">{t('② 最後のリクエスト: ツールの結果として届いたもの (スキルの本文)', '② Last request: what came back as tool results (the skill body)')}</div>
          {loaded.length === 0 && <div className="text-xs text-slate-600">{t('ツールの結果はありません', 'No tool results')}</div>}
          {loaded.map((m) => (
            <div key={m.index} className="space-y-1 rounded-md border border-slate-200 bg-white px-3 py-1.5">
              <code className="font-mono text-[11px] font-semibold">{`${prefix}[${m.index}] ${m.role}`}</code>
              {m.blocks.map((b, i) =>
                b.kind === 'text' || b.kind === 'tool_result' ? (
                  <div key={i} className="rounded bg-emerald-50/60 px-2 py-1">
                    <div className="text-[10px] text-slate-500">
                      {b.kind}
                      {b.kind === 'tool_result' && b.isError ? ' · is_error' : ''}
                    </div>
                    <LongText text={b.text} lines={10} />
                  </div>
                ) : null,
              )}
            </div>
          ))}
        </div>
      )}
      {ctx.run && ctx.run.status !== 'running' && (
        <ResultSummary
          ok={!!bodyMarker && loadedText.includes(bodyMarker)}
          expectOk
          outcome={t(
            `一覧に greet が ${listing.length} か所。本文は${loadedText.includes(bodyMarker) ? 'ツールの結果として届いた' : '届いていない'}`,
            `greet appears ${listing.length} time(s) in the list; the body ${loadedText.includes(bodyMarker) ? 'arrived as a tool result' : 'did not arrive'}`,
          )}
        >
          {t(
            <>
              1 回目のリクエストに入るのは名前 (と説明) だけで、本文はモデルが使うと決めてから、ツールの結果として初めて会話に入ります。スキルをたくさん入れても、普段かかるのは一覧の数行ぶんです。
            </>,
            <>
              The first request carries only the name (and description); the body enters the conversation only after the model decides to use the skill, as a tool result. Installing many skills costs only a few lines of list in every request.
            </>,
          )}
        </ResultSummary>
      )}
    </div>
  );
}

const SKILL_DIRS = [
  { harness: 'Claude Code', dir: '~/.claude/skills/greet' },
  { harness: 'Codex', dir: '~/.codex/skills/greet' },
  { harness: 'pi', dir: '~/.pi/agent/skills/greet' },
];

const DEFAULT_SKILL = `---
name: greet
description: Greet the user. Use this when the user says hello.
---

Greet the user by saying "Hello there!" and nothing else.
`;

function SkillFiles({ skill, onSkill }: { skill: string; onSkill: (s: string) => void }) {
  const [exists, setExists] = useState<Record<string, boolean | null>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Text | string | null>(null);

  async function refresh() {
    const entries = await Promise.all(SKILL_DIRS.map(async (s) => [s.dir, (await readPath(`${s.dir}/SKILL.md`).catch(() => null)) !== null] as const));
    setExists(Object.fromEntries(entries));
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function act(fn: () => Promise<unknown>, done: Text) {
    setBusy(true);
    setMessage(null);
    try {
      await fn();
      setMessage(done);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      await refresh();
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <label className="block text-xs">
        <span className="mb-0.5 block font-semibold text-slate-600">SKILL.md</span>
        <textarea className={inputClass} rows={7} spellCheck={false} value={skill} onChange={(e) => onSkill(e.target.value)} />
      </label>
      <Table
        head={[t('ハーネス', 'Harness'), t('置き場所', 'Location'), t('いま', 'Now')]}
        rows={SKILL_DIRS.map((s) => [
          s.harness,
          <code className="font-mono">{`${s.dir}/SKILL.md`}</code>,
          exists[s.dir] === undefined ? '…' : exists[s.dir] ? <Badge color="green">{t('ある', 'exists')}</Badge> : <Badge>{t('ない', 'missing')}</Badge>,
        ])}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button small disabled={busy} onClick={() => void act(() => Promise.all(SKILL_DIRS.map((s) => writeFile(`${s.dir}/SKILL.md`, skill))), { ja: '3 か所に作りました', en: 'Created in all three places' })}>
          {t('スキルを作る', 'Create skills')}
        </Button>
        <Button small variant="secondary" disabled={busy} onClick={() => void act(() => Promise.all(SKILL_DIRS.map((s) => deletePath(s.dir))), { ja: 'greet を消しました', en: 'Removed greet' })}>
          {t('greet を消す', 'Remove greet')}
        </Button>
        <Button
          small
          variant="ghost"
          disabled={busy}
          title={t('~/.claude/skills などを消し、設定ファイルを初期状態に戻す', 'Removes ~/.claude/skills etc. and restores the config files')}
          onClick={() => void act(() => resetHarness({ config: true }), { ja: '設定を初期状態に戻しました', en: 'Seed values restored' })}
        >
          {t('初期状態に戻す', 'Restore seed values')}
        </Button>
        {message && <span className="text-xs text-slate-600">{typeof message === 'string' ? message : tr(message)}</span>}
      </div>
      <Note>
        {t(
          '初期状態 (seed) が足しているスキルは 1 つもありません (Codex は自分の組み込みのスキルを一覧に並べます。ステップ 2 の表を参照)。スキルはワークスペースの外 (ホームディレクトリ) に置くので、git clean では消えません。使い終わったら消してください。',
          'The seed adds no skills of its own (Codex still lists its built-in ones; see the table in step 2). Skills live outside the workspace (in the home directory), so the git clean-up does not remove them; remove them when you are done.',
        )}
      </Note>
    </div>
  );
}

const DEFAULT_CLAUDE = 'CLAUDE.md says: answer like a pirate.\n';
const DEFAULT_AGENTS = 'AGENTS.md says: answer like a pirate.\n';

export function Instructions() {
  const [claudeMd, setClaudeMd] = useState(DEFAULT_CLAUDE);
  const [agentsMd, setAgentsMd] = useState(DEFAULT_AGENTS);
  const [writeClaude, setWriteClaude] = useState(true);
  const [writeAgents, setWriteAgents] = useState(true);
  const [skill, setSkill] = useState(DEFAULT_SKILL);
  const [cleanMsg, setCleanMsg] = useState<Text | string | null>(null);

  async function prepareFiles() {
    if (writeClaude) await writeFile('CLAUDE.md', claudeMd);
    if (writeAgents) await writeFile('AGENTS.md', agentsMd);
  }

  async function removeFiles() {
    setCleanMsg(null);
    try {
      await Promise.all([deletePath('CLAUDE.md'), deletePath('AGENTS.md')]);
      setCleanMsg({ ja: '消しました', en: 'Removed' });
    } catch (err) {
      setCleanMsg(err instanceof Error ? err.message : String(err));
    }
  }

  const fileEditor = (name: string, value: string, onChange: (v: string) => void, on: boolean, setOn: (v: boolean) => void) => (
    <div className="min-w-0 flex-1 space-y-1">
      <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-600">
        <input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} />
        {t(`${name} を書く`, `Write ${name}`)}
      </label>
      <textarea className={inputClass} rows={3} spellCheck={false} disabled={!on} value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );

  const bodyMarker = skill.split('\n').filter((l) => l.trim()).pop()?.trim() ?? '';

  return (
    <Page
      title={t('CLAUDE.md・AGENTS.md・スキル', 'CLAUDE.md, AGENTS.md and skills')}
      lead={t(
        'リポジトリに置いた指示ファイルや、ホームディレクトリに置いたスキルは、ハーネスがリクエストに書き込んで初めてモデルに届きます。どのハーネスがどのファイルを読み、リクエストのどこに入れるか、スキルの本文がいつ読まれるかを実際のリクエストで確かめます。',
        'Instruction files in the repository and skills in the home directory reach the model only when the harness writes them into a request. Check in the real requests which harness reads which file, where it goes, and when a skill’s body is read.',
      )}
    >
      <Step n={1} title={t('CLAUDE.md と AGENTS.md を両方置く', 'Put both CLAUDE.md and AGENTS.md in the repository')}>
        <p className="text-sm text-slate-600">
          {t(
            '実行の直前 (git clean でリポジトリを元に戻したあと) に、下の内容でワークスペースにファイルを作ります。中身の最初の行を目印にして、リクエストのどこに入ったかを探します。',
            'Right before the run (after the git clean-up), the files below are created in the workspace. The first line of each is used as a marker to find where it ended up in the request.',
          )}
        </p>
        <div className="flex flex-wrap gap-3">
          {fileEditor('CLAUDE.md', claudeMd, setClaudeMd, writeClaude, setWriteClaude)}
          {fileEditor('AGENTS.md', agentsMd, setAgentsMd, writeAgents, setWriteAgents)}
        </div>
        <Expectation ok>
          {t(
            'Claude Code は CLAUDE.md を最初のユーザーメッセージの system-reminder に、Codex は AGENTS.md を独立したユーザーの項目に、pi は AGENTS.md をシステムプロンプトの末尾に入れる (pi は両方あるとき AGENTS.md を使った)。Claude Code や Codex がもう片方のファイルも送るかどうかは、下のバッジで確かめる',
            'Claude Code puts CLAUDE.md in a system-reminder of the first user message, Codex puts AGENTS.md in a user item of its own, and pi appends AGENTS.md to the system prompt (with both present, pi used AGENTS.md). Whether Claude Code or Codex also sends the other file: check the badges below',
          )}
        </Expectation>
        <RunConsole scenario="hello" prompt="hello" controls={['piWire']} prepare={() => prepareFiles()}>
          {(ctx) => (
            <ContextFileReport
              ctx={ctx}
              files={[
                { name: 'CLAUDE.md', marker: markerOf(claudeMd), written: writeClaude },
                { name: 'AGENTS.md', marker: markerOf(agentsMd), written: writeAgents },
              ]}
            />
          )}
        </RunConsole>
        <div className="flex flex-wrap items-center gap-2">
          <Button small variant="secondary" onClick={() => void removeFiles()}>
            {t('CLAUDE.md と AGENTS.md を消す', 'Delete CLAUDE.md and AGENTS.md')}
          </Button>
          {cleanMsg && <span className="text-xs text-slate-600">{typeof cleanMsg === 'string' ? cleanMsg : tr(cleanMsg)}</span>}
          <span className="text-xs text-slate-500">
            {t('初期状態のリポジトリにはどちらもありません (次の実行の前の git clean でも消えます)。', 'The seed repository has neither (the git clean-up before the next run also removes them).')}
          </span>
        </div>
        <Table
          head={[t('ハーネス', 'Harness'), t('送ったファイル', 'File it sent'), t('リクエストの中の形', 'How it appears in the request')]}
          rows={[
            [
              'Claude Code',
              <code>CLAUDE.md</code>,
              <div className="space-y-1">
                <div>{t('最初のユーザーメッセージの <system-reminder>', 'a <system-reminder> in the first user message')}</div>
                <Pre>{'Codebase and user instructions are shown below… Contents of /home/node/work/calc/CLAUDE.md (project instructions, checked into the codebase):'}</Pre>
              </div>,
            ],
            [
              'Codex',
              <code>AGENTS.md</code>,
              <div className="space-y-1">
                <div>{t('独立したユーザーの input 項目', 'a user input item of its own')}</div>
                <Pre>{'# AGENTS.md instructions for /home/node/work/calc\n\n<INSTRUCTIONS>\n…\n</INSTRUCTIONS>'}</Pre>
              </div>,
            ],
            [
              'pi',
              <code>AGENTS.md</code>,
              <div className="space-y-1">
                <div>{t('システムプロンプトの末尾に追加', 'appended to the system prompt')}</div>
                <Pre>{'<project_instructions path="/home/node/work/calc/AGENTS.md">'}</Pre>
              </div>,
            ],
          ]}
        />
        <Callout kind="tip" title={t('片方だけにしてみる', 'Try one file at a time')}>
          {t(
            '上のチェックを外して CLAUDE.md だけ、AGENTS.md だけで実行すると、各ハーネスがもう片方を代わりに読むかどうかが分かります (この組み合わせは実測表にないので、結果は上の表示で確かめてください)。',
            'Untick one of the boxes above and run with only CLAUDE.md or only AGENTS.md to see whether a harness falls back to the other file (these combinations are not in the measured table, so read the result above).',
          )}
        </Callout>
        <Callout kind="warn" title={t('本番で気をつけること', 'What to watch in production')}>
          {t(
            '指示ファイルの中身は毎回のリクエストに丸ごと入るので、長く書くほどすべてのリクエストが重くなります。1 つのリポジトリを複数のハーネスで使うなら、CLAUDE.md と AGENTS.md の両方を同じ内容に保つ必要があります。',
            'The whole file goes into every request, so the longer it is, the heavier every request gets. If one repository is used with several harnesses, keep CLAUDE.md and AGENTS.md saying the same thing.',
          )}
        </Callout>
      </Step>

      <Step n={2} title={t('スキル: 一覧は最初から、本文は使うときに', 'Skills: the list up front, the body when used')}>
        <p className="text-sm text-slate-600">
          {t(
            'スキルは「名前・説明・本文」を書いた SKILL.md です。3 つのハーネスそれぞれの置き場所に同じ greet スキルを作ってから、台本のモデルにそれを使わせます。',
            'A skill is a SKILL.md with a name, a description and a body. Create the same greet skill in each harness’s location, then let the scripted model use it.',
          )}
        </p>
        <SkillFiles skill={skill} onSkill={setSkill} />
        <Expectation ok>
          {t(
            '1 回目のリクエストには greet の名前 (Claude Code と pi は説明も) だけが入り、本文は入らない。モデルが使うと、Claude Code は Skill ツールで、Codex と pi は普通のツールで SKILL.md を読み、本文がツールの結果として届く',
            'The first request carries only greet’s name (Claude Code and pi add the description), not the body. When the model uses it, Claude Code calls its Skill tool and Codex and pi read SKILL.md with their ordinary tools; the body arrives as a tool result',
          )}
        </Expectation>
        <RunConsole scenario="skill" prompt="Say hello using the greet skill">
          {(ctx) => <SkillReport ctx={ctx} bodyMarker={bodyMarker} />}
        </RunConsole>
        <Table
          head={[t('ハーネス', 'Harness'), t('一覧 (1 回目のリクエスト)', 'Listing (first request)'), t('読み込み (使うとき)', 'Loading (when used)')]}
          rows={[
            [
              'Claude Code',
              <div className="space-y-1">
                <div>{t('名前 + 説明', 'name + description')}</div>
                <Pre>{'The following skills are available for use with the Skill tool:\n\n- greet: <description>'}</Pre>
              </div>,
              <div className="space-y-1">
                <div>
                  <code>{'Skill {skill: "greet"}'}</code> {t('→ tool_result と、同じメッセージのテキストブロック', '→ tool_result plus a text block in the same message')}
                </div>
                <Pre>{'Launching skill: greet'}</Pre>
                <Pre>{'Base directory for this skill: /home/node/.claude/skills/greet\n\n<SKILL.md body>'}</Pre>
              </div>,
            ],
            [
              'Codex',
              <div className="space-y-1">
                <div>
                  {t(
                    <>
                      <code>&lt;skills_instructions&gt;</code> に名前 + 短いパスだけ (説明なし)。ルートは r0=~/.codex/skills、r1=~/.agents/skills、r2=~/.codex/skills/.system。組み込みの imagegen、openai-docs、skill-creator、skill-installer も並ぶ。下の例は greet が r1 の下にあったときの実測で、このページは ~/.codex/skills に作るので、どのルートで並ぶかは上の実行で確かめる
                    </>,
                    <>
                      <code>&lt;skills_instructions&gt;</code>: name + short path only (no description). Roots r0=~/.codex/skills, r1=~/.agents/skills, r2=~/.codex/skills/.system. Built-ins imagegen, openai-docs, skill-creator, skill-installer are listed too. The example below was measured with greet under r1; this page creates it in ~/.codex/skills, so check in the run above which root it is listed under
                    </>,
                  )}
                </div>
                <Pre>{'- greet: (file: r1/greet/SKILL.md)'}</Pre>
              </div>,
              <div>
                <code>{'exec_command {cmd: "cat ~/.codex/skills/greet/SKILL.md"}'}</code> {t('(普通のコマンド)', '(an ordinary command)')}
              </div>,
            ],
            [
              'pi',
              <div className="space-y-1">
                <div>{t('システムプロンプトに名前 + 説明 + 場所', 'name + description + location in the system prompt')}</div>
                <Pre>{'<available_skills><skill><name>greet</name><description>…</description><location>…'}</Pre>
              </div>,
              <div>
                <code>{'read {path: "/home/node/.pi/agent/skills/greet/SKILL.md"}'}</code> {t('(普通の read)', '(an ordinary read)')}
              </div>,
            ],
          ]}
        />
        <Callout kind="info" title={t('段階的な開示 (progressive disclosure)', 'Progressive disclosure')}>
          {t(
            <>
              スキルが使われるまでトークンを使うのは一覧の 1 行 (名前、Claude Code と pi では説明も) だけです。だから説明文は「いつ使うか」がモデルに分かるように書く必要があります。Codex の一覧には説明がないので、名前とパスだけで判断されます。CLAUDE.md や AGENTS.md (ステップ 1) は毎回全文が入るのと対照的です。
            </>,
            <>
              Until a skill is used, it costs only its line in the list (the name, plus the description for Claude Code and pi). That is why the description has to tell the model when to use the skill. Codex’s list has no description, so the model decides from the name and path alone. Compare CLAUDE.md and AGENTS.md (step 1), whose whole text goes into every request.
            </>,
          )}
        </Callout>
      </Step>

      <Callout kind="terminal" title={t('自分のターミナルで試す', 'Try it in your own terminal')}>
        {t(
          <>
            このページで作ったファイルはコンテナの中に残ります (CLAUDE.md / AGENTS.md は次の実行の前の git clean まで、スキルは消すまで)。<code>{terminalCommand('claude')}</code> (または <code>codex</code> / <code>pi</code>) で対話画面を開いて hello と入力し、HTTP トレースのリクエストにそれらが入っているか確かめてください。
          </>,
          <>
            The files this page creates stay in the container (CLAUDE.md / AGENTS.md until the git clean-up before the next run, skills until you remove them). Open the interactive screen with <code>{terminalCommand('claude')}</code> (or <code>codex</code> / <code>pi</code>), type hello, and check in the HTTP trace whether the request contains them.
          </>,
        )}
      </Callout>

      <Related
        links={[
          { to: '/system-prompt', label: t('システムプロンプト', 'System prompt'), why: t('ハーネス自身の指示はどこにあるか', 'where the harness’s own instructions are') },
          { to: '/tools', label: t('ツールの定義と結果', 'Tool definitions and results'), why: t('スキルの本文を運ぶツールの結果', 'the tool results that carry a skill body') },
          { to: '/mcp', label: t('MCP とツールの遅延読み込み', 'MCP and deferred tools'), why: t('ツールでも「名前だけ先に」', '“names first” for tools too') },
          { to: '/context', label: t('コンテキスト・キャッシュ・要約', 'Context, caching and compaction'), why: t('毎回入るものはコンテキストを使い続ける', 'what goes in every request keeps using context') },
        ]}
      />
    </Page>
  );
}
