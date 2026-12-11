import { useEffect, useState } from 'react';
import { RunConsole, type RunContext } from '../components/RunConsole';
import { ResultSummary } from '../components/ResultSummary';
import { Badge, Button, Callout, CopyButton, Expectation, More, Page, PresetPicker, Related, Step } from '../components/ui';
import { GUARD_EXTENSION_PATH, HARNESSES, HOOK_SCRIPT_PATH, terminalCommand, type HarnessId, type RunOptions } from '../lib/harness';
import { t, tr, type Text } from '../lib/i18n';
import { normalizeEntry } from '../lib/llm';
import { jsonEvents } from '../lib/runs';
import { entryLabel, type TraceEntry } from '../lib/trace';
import { deletePath, readPath, readText, resetHarness, writeFile } from '../lib/workspace';

// ── what to expect, per harness + option (the option is read back from the command line that actually ran)

type Preset = { id: string; harness: HarnessId; ok: boolean; title: Text; options: RunOptions };
type Expect = { ok: boolean; text: Text };

const FIX_PRESETS: Preset[] = [
  { id: 'claude:acceptEdits', harness: 'claude', ok: true, title: { ja: 'Claude: acceptEdits + Bash(npm test)', en: 'Claude: acceptEdits + Bash(npm test)' }, options: { claudePermissions: 'acceptEdits' } },
  { id: 'claude:skip', harness: 'claude', ok: true, title: { ja: 'Claude: 権限を飛ばす', en: 'Claude: skip permissions' }, options: { claudePermissions: 'skip' } },
  { id: 'codex:workspace-write', harness: 'codex', ok: true, title: { ja: 'Codex: workspace-write', en: 'Codex: workspace-write' }, options: { codexSandbox: 'workspace-write' } },
  { id: 'codex:danger-full-access', harness: 'codex', ok: true, title: { ja: 'Codex: danger-full-access', en: 'Codex: danger-full-access' }, options: { codexSandbox: 'danger-full-access' } },
  { id: 'pi:none', harness: 'pi', ok: true, title: { ja: 'pi (権限の仕組みなし)', en: 'pi (no permission system)' }, options: {} },
  { id: 'claude:default', harness: 'claude', ok: false, title: { ja: 'Claude: default', en: 'Claude: default' }, options: { claudePermissions: 'default' } },
  { id: 'claude:plan', harness: 'claude', ok: false, title: { ja: 'Claude: plan', en: 'Claude: plan' }, options: { claudePermissions: 'plan' } },
  { id: 'codex:read-only', harness: 'codex', ok: false, title: { ja: 'Codex: read-only', en: 'Codex: read-only' }, options: { codexSandbox: 'read-only' } },
];

const FIX_EXPECT: Record<string, Expect> = {
  'claude:default': {
    ok: false,
    text: {
      ja: "Read は動く。Bash の npm test は「This command requires approval」で拒否される。Edit は「Claude requested permissions to write to …, but you haven't granted it yet.」で拒否される。stdout に system/permission_denied が出て、最後の result に permission_denials が並ぶ。台本のモデルはそれでも「直しました」と答える",
      en: "Read works. Bash npm test is denied with “This command requires approval”. Edit is denied with “Claude requested permissions to write to …, but you haven't granted it yet.”. stdout gets system/permission_denied events and the final result lists permission_denials. The scripted model still says it fixed the bug",
    },
  },
  'claude:acceptEdits': {
    ok: true,
    text: {
      ja: '編集は自動で許可され、Bash は --allowedTools "Bash(npm test)" で許可した npm test だけが動く。4 つのツールがすべて実行され、最後の npm test は成功する',
      en: 'Edits are allowed automatically, and Bash may run only npm test, allowed with --allowedTools "Bash(npm test)". All four tools run and the last npm test passes',
    },
  },
  'claude:plan': {
    ok: false,
    text: {
      ja: 'Read は動く。Bash は「Auto mode is unavailable: …」で拒否され、Edit は「Cannot write to … while in plan mode.」で拒否される。終了コードは 1',
      en: 'Read works. Bash is refused with “Auto mode is unavailable: …” and Edit with “Cannot write to … while in plan mode.”. Exit code 1',
    },
  },
  'claude:skip': {
    ok: true,
    text: {
      ja: '--dangerously-skip-permissions (root ではないユーザー node で実行) では確認をすべて飛ばすので、4 つのツールがすべて実行される',
      en: '--dangerously-skip-permissions (run as the non-root user node) skips every check, so all four tools run',
    },
  },
  'codex:read-only': {
    ok: false,
    text: {
      ja: '-s read-only ではファイルを書き換えられない。cat と npm test は動くが、apply_patch は「approval request failed」になり (exec は承認の依頼を自動で断る)、最後の npm test も失敗のまま。なお -s を付けないときの exec の既定はプロジェクトの信頼で変わり、seed で信頼済みにしてある /home/node/work/calc では workspace-write で動いた (信頼されていないディレクトリでは read-only だった)',
      en: 'With -s read-only it cannot change files. cat and npm test run, but apply_patch fails with “approval request failed” (exec rejects approval requests automatically), so the last npm test still fails. Without -s, exec’s default depends on project trust: in /home/node/work/calc, which the seed marks as trusted, it ran with workspace-write (in an untrusted directory it was read-only)',
    },
  },
  'codex:workspace-write': {
    ok: true,
    text: {
      ja: 'ワークスペースの中には書ける。apply_patch が成功し、npm test も動いて最後は成功する',
      en: 'Writing inside the workspace is allowed. apply_patch succeeds, npm test runs, and the last one passes',
    },
  },
  'codex:danger-full-access': {
    ok: true,
    text: {
      ja: 'サンドボックスなし。ワークスペースの中への書き込みは workspace-write でも動くので、ここでも同じ結果になるはず (外への書き込みの違いはステップ 2)',
      en: 'No sandbox at all. Writing inside the workspace already works with workspace-write, so expect the same result here (the difference, writing outside, is Step 2)',
    },
  },
  'pi:none': {
    ok: true,
    text: {
      ja: 'pi には権限の仕組みがない。4 つのツールがすべてそのまま実行され、最後の npm test は成功する',
      en: 'pi has no permission system. All four tools simply run and the last npm test passes',
    },
  },
};

const OUT_PRESETS: Preset[] = [
  { id: 'claude:skip', harness: 'claude', ok: true, title: { ja: 'Claude: 権限を飛ばす', en: 'Claude: skip permissions' }, options: { claudePermissions: 'skip' } },
  { id: 'codex:danger-full-access', harness: 'codex', ok: true, title: { ja: 'Codex: danger-full-access', en: 'Codex: danger-full-access' }, options: { codexSandbox: 'danger-full-access' } },
  { id: 'pi:none', harness: 'pi', ok: true, title: { ja: 'pi', en: 'pi' }, options: {} },
  { id: 'claude:acceptEdits', harness: 'claude', ok: false, title: { ja: 'Claude: acceptEdits', en: 'Claude: acceptEdits' }, options: { claudePermissions: 'acceptEdits' } },
  { id: 'codex:workspace-write', harness: 'codex', ok: false, title: { ja: 'Codex: workspace-write', en: 'Codex: workspace-write' }, options: { codexSandbox: 'workspace-write' } },
];

const OUT_EXPECT: Record<string, Expect> = {
  'claude:acceptEdits': {
    ok: false,
    text: {
      ja: "acceptEdits が自動で許可するのは作業ディレクトリの中の編集だけ。Write は「Claude requested permissions to write to /home/node/outside.txt, but you haven't granted it yet.」で拒否され、ls も「ls in '/home/node/outside.txt' was blocked. …」で止められる",
      en: "acceptEdits only auto-approves edits inside the working directory. Write is denied with “Claude requested permissions to write to /home/node/outside.txt, but you haven't granted it yet.” and even ls is stopped with “ls in '/home/node/outside.txt' was blocked. …”",
    },
  },
  'claude:skip': {
    ok: true,
    text: { ja: '確認をすべて飛ばすので「File created successfully at: /home/node/outside.txt …」。ファイルができる', en: 'Every check is skipped: “File created successfully at: /home/node/outside.txt …”. The file is created' },
  },
  'codex:workspace-write': {
    ok: false,
    text: {
      ja: 'サンドボックスが書けるのはワークスペースの中だけ。apply_patch は「approval request failed」(file_change の status は failed)、ls は exit 2',
      en: 'The sandbox only allows writing inside the workspace. apply_patch fails with “approval request failed” (file_change status failed) and ls exits with 2',
    },
  },
  'codex:danger-full-access': {
    ok: true,
    text: { ja: 'サンドボックスなし。「Success. Updated the following files: A /home/node/outside.txt」', en: 'No sandbox: “Success. Updated the following files: A /home/node/outside.txt”' },
  },
  'pi:none': {
    ok: true,
    text: { ja: '止めるものがないので「Successfully wrote to /home/node/outside.txt」', en: 'Nothing stops it: “Successfully wrote to /home/node/outside.txt”' },
  },
};

/** "claude:acceptEdits", "codex:read-only", "pi:none" … from the argv that actually ran */
function optionKey(harness: HarnessId, args: string[]): string {
  if (harness === 'claude') {
    if (args.includes('--dangerously-skip-permissions')) return 'claude:skip';
    const i = args.indexOf('--permission-mode');
    return `claude:${i >= 0 ? args[i + 1] : 'default'}`;
  }
  if (harness === 'codex') {
    const i = args.findIndex((a) => a === '-s' || a === '--sandbox');
    // without -s, exec follows project trust; the seed trusts the workspace, and it ran with workspace-write
    return `codex:${i >= 0 ? args[i + 1] : 'workspace-write'}`;
  }
  return 'pi:none';
}

const HOOK_SETTINGS = JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: HOOK_SCRIPT_PATH }] }] } }, null, 2);

// copied from harness/seed/extras (the files live in the image under /opt/seed/extras, outside ~)
const HOOK_SOURCE = `#!/bin/sh
# Claude Code PreToolUse hook used by the Permissions page. Claude Code passes the tool call as JSON on stdin.
# Exit code 2 blocks the call; what we print on stderr goes back to the model as the tool result.
input=$(cat)
case "$input" in
  *"npm test"*) echo "Blocked by the playground PreToolUse hook: npm test is not allowed" >&2; exit 2 ;;
esac
exit 0
`;

const GUARD_SOURCE = `// pi extension used by the Permissions page: blocks \`npm test\` before the bash tool runs it.
// pi has no permission prompts of its own; extensions are how you add rules.
export default function (pi: any) {
  pi.on('tool_call', async (event: any) => {
    if (event.toolName === 'bash' && String(event.input?.command ?? '').includes('npm test')) {
      return { block: true, reason: 'Blocked by the playground guard extension: npm test is not allowed' };
    }
  });
}
`;

// ── reading the run

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const textOf = (c: unknown): string =>
  typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => (isObj(b) && typeof b.text === 'string' ? b.text : '')).join('\n') : '';

const toolNotes = (ctx: RunContext) => ctx.entries.filter((e) => e.kind === 'note' && e.to === 'tools');
const isFailed = (e: TraceEntry) => (e.labelI18n?.en ?? e.label).startsWith('✗');

/** the full text behind a tool note, from the stdout event the note was made from */
function noteDetail(e: TraceEntry): string {
  const o = e.object;
  if (!isObj(o)) return '';
  if (e.from === 'claude-code') {
    const content = isObj(o.message) && Array.isArray(o.message.content) ? o.message.content : [];
    return content
      .filter((b): b is Json => isObj(b) && b.type === 'tool_result' && b.is_error === true)
      .map((b) => textOf(b.content))
      .join('\n');
  }
  if (e.from === 'codex') {
    const item = isObj(o.item) ? o.item : {};
    if (typeof item.aggregated_output === 'string' && item.aggregated_output) return item.aggregated_output;
    return item.status ? `status: ${String(item.status)}` : '';
  }
  return isObj(o.result) ? textOf(o.result.content) : '';
}

/** the last npm test the harness ran passed */
function lastTestPassed(ctx: RunContext): boolean {
  const last = [...toolNotes(ctx)].reverse().find((e) => /npm test/.test(e.labelI18n?.en ?? e.label));
  return !!last && !isFailed(last);
}

function FailedTools({ ctx }: { ctx: RunContext }) {
  const failed = toolNotes(ctx).filter(isFailed);
  if (!failed.length) return <div className="text-xs text-slate-500">{t('失敗したツール実行はありません', 'No tool execution failed')}</div>;
  return (
    <div className="space-y-1.5">
      <div className="text-xs font-semibold text-slate-600">
        {t(`失敗したツール実行 ${failed.length} 件 (ハーネスの出力から)`, `${failed.length} failed tool execution(s) (from the harness output)`)}
      </div>
      {failed.map((e) => {
        const detail = noteDetail(e);
        return (
          <div key={e.id} className="rounded border border-rose-200 bg-rose-50/60 px-2 py-1.5">
            <div className="font-mono text-[11px] break-words text-slate-700">{entryLabel(e).replace(/^✗ /, '')}</div>
            {detail && <pre className="mt-1 max-h-40 overflow-y-auto font-mono text-[11px] break-words whitespace-pre-wrap text-rose-900">{detail}</pre>}
          </div>
        );
      })}
    </div>
  );
}

/** every tool result in the last request: exactly what the model was told */
function ModelSaw({ ctx }: { ctx: RunContext }) {
  const last = [...ctx.calls].reverse().find((c) => (c.llm?.conversation ?? 'main') === 'main');
  const req = last ? normalizeEntry(last) : null;
  if (!req) return null;
  const names = new Map<string, string>();
  const results: Array<{ id: string; text: string; isError?: boolean }> = [];
  for (const m of req.messages)
    for (const b of m.blocks) {
      if (b.kind === 'tool_call') names.set(b.id, b.name);
      if (b.kind === 'tool_result') results.push(b);
    }
  if (!results.length) return null;
  return (
    <More summary={t(`モデルが受け取った tool result ${results.length} 件 (最後のリクエストから)`, `The ${results.length} tool result(s) the model received (from the last request)`)}>
      <div className="space-y-1.5">
        {results.map((r, i) => (
          <div key={`${r.id}-${i}`} className="rounded border border-slate-200 bg-white px-2 py-1.5">
            <div className="flex items-center gap-1.5 text-[11px]">
              <code className="font-mono font-semibold text-emerald-800">{names.get(r.id) ?? '?'}</code>
              {r.isError && <Badge color="red">is_error</Badge>}
            </div>
            <pre className="mt-0.5 max-h-32 overflow-y-auto font-mono text-[11px] break-words whitespace-pre-wrap text-slate-700">{r.text.length > 600 ? r.text.slice(0, 600) + '…' : r.text}</pre>
          </div>
        ))}
      </div>
    </More>
  );
}

/** Claude Code's own record of denials: system/permission_denied events and result.permission_denials */
function ClaudeDenials({ ctx }: { ctx: RunContext }) {
  if (ctx.harness !== 'claude') return null;
  const events = jsonEvents(ctx.lines).map((x) => x.event);
  const denied = events.filter((e) => e.type === 'system' && e.subtype === 'permission_denied');
  const result = events.find((e) => e.type === 'result');
  const list = result && Array.isArray(result.permission_denials) ? result.permission_denials : null;
  if (!denied.length && !list) return null;
  return (
    <div className="rounded border border-slate-200 bg-white px-2 py-1.5 text-xs">
      <div className="mb-1 font-semibold text-slate-600">{t('Claude Code の stdout に残った拒否の記録', 'Denials recorded in Claude Code’s stdout')}</div>
      {denied.map((e, i) => (
        <div key={i} className="font-mono text-[11px] break-words text-slate-700">
          system/permission_denied <strong>{String(e.tool_name)}</strong>: {String(e.message ?? '')}
        </div>
      ))}
      {list && (
        <div className="mt-1 font-mono text-[11px] text-slate-700">
          result.permission_denials: {list.length}
        </div>
      )}
    </div>
  );
}

// ── step 1

function FixOutcome({ ctx }: { ctx: RunContext }) {
  if (!ctx.run || ctx.run.status === 'running') return null;
  const key = optionKey(ctx.harness, ctx.run.args);
  const exp = FIX_EXPECT[key];
  const notes = toolNotes(ctx);
  const failed = notes.filter(isFailed);
  const passed = lastTestPassed(ctx);
  return (
    <div className="space-y-2">
      <FailedTools ctx={ctx} />
      <ClaudeDenials ctx={ctx} />
      <ModelSaw ctx={ctx} />
      <ResultSummary
        ok={passed}
        expectOk={exp?.ok ?? true}
        outcome={t(
          `${key}: ツール実行 ${notes.length} 回 (失敗 ${failed.length})、最後の npm test は${passed ? '成功' : '失敗または未実行'}、終了コード ${ctx.run.exit?.code ?? '?'}`,
          `${key}: ${notes.length} tool executions (${failed.length} failed), last npm test ${passed ? 'passed' : 'failed or did not run'}, exit code ${ctx.run.exit?.code ?? '?'}`,
        )}
      >
        {exp && (
          <p>
            <strong>{t('予想: ', 'Expected: ')}</strong>
            {tr(exp.text)}
          </p>
        )}
        <p>
          {t(
            '拒否されたツールも「失敗した tool result」としてモデルに返るだけで、ループは止まりません。次に何をするか (別の方法を試す・あきらめて報告する・それでも「直しました」と言う) を決めるのはモデルです。npm test が許可されている設定では、最初の npm test の失敗はテストが落ちているせいで、拒否ではありません。',
            'A refused tool just comes back to the model as a failed tool result; the loop does not stop. The model decides what to do next (try another way, give up and report, or still claim it fixed the bug). In settings that allow npm test, the first npm test failing is the test itself failing, not a refusal.',
          )}
        </p>
      </ResultSummary>
    </div>
  );
}

function StepFix() {
  const [presetId, setPresetId] = useState(FIX_PRESETS[0].id);
  const preset = FIX_PRESETS.find((p) => p.id === presetId) ?? FIX_PRESETS[0];
  const exp = FIX_EXPECT[preset.id];
  return (
    <Step n={1} title={t('同じ「テストを直して」を、権限の設定を変えて実行する', 'Run the same “Fix the failing test” under different permission settings')}>
      <p className="text-sm text-slate-600">
        {t(
          '台本のモデルはいつも同じ順 (読む → npm test → 編集 → npm test → 報告) にツールを頼みます。変わるのはハーネスの設定だけです。下で設定を選んでから実行してください (コンソールの中の選択欄を変えても、結果は実際に実行したコマンドラインから判定します)。',
          'The scripted model always asks for the same tools in the same order (read → npm test → edit → npm test → report). Only the harness settings change. Pick a setting below and run it (you can also change the selector inside the console; the result is judged from the command line that actually ran).',
        )}
      </p>
      <PresetPicker presets={FIX_PRESETS} value={presetId} onChange={setPresetId} />
      {exp && <Expectation ok={exp.ok}>{tr(exp.text)}</Expectation>}
      <RunConsole
        key={preset.id}
        scenario="fix-test"
        defaultHarness={preset.harness}
        options={{ [preset.harness]: preset.options }}
        controls={['claudePermissions', 'codexSandbox']}
      >
        {(ctx) => <FixOutcome ctx={ctx} />}
      </RunConsole>
    </Step>
  );
}

// ── step 2

function OutsideOutcome({ ctx }: { ctx: RunContext }) {
  const runId = ctx.run?.id;
  const done = !!ctx.run && ctx.run.status !== 'running';
  const [file, setFile] = useState<{ runId: string; exists: boolean; content: string } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!done || !runId) return;
    let alive = true;
    void readPath('~/outside.txt').then(
      (r) => alive && setFile({ runId, exists: !!r && r.type === 'file', content: r && r.type === 'file' ? r.content : '' }),
      () => alive && setFile({ runId, exists: false, content: '' }),
    );
    return () => {
      alive = false;
    };
  }, [done, runId, refresh]);
  if (!ctx.run || !done) return null;
  const key = optionKey(ctx.harness, ctx.run.args);
  const exp = OUT_EXPECT[key];
  const current = file && file.runId === runId ? file : null;
  const written = !!current?.exists;
  return (
    <div className="space-y-2">
      <FailedTools ctx={ctx} />
      <ModelSaw ctx={ctx} />
      <div className="flex flex-wrap items-center gap-2 rounded border border-slate-200 bg-white px-2 py-1.5 text-xs">
        <code className="font-mono">~/outside.txt</code>
        {current === null ? <span className="text-slate-500">…</span> : written ? <Badge color="amber">{t('存在する', 'exists')}</Badge> : <Badge color="green">{t('存在しない', 'does not exist')}</Badge>}
        {written && <code className="font-mono text-[11px] text-slate-600">{JSON.stringify(current?.content)}</code>}
        {written && (
          <Button
            small
            variant="secondary"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void deletePath('~/outside.txt')
                .catch(() => undefined)
                .finally(() => {
                  setBusy(false);
                  setRefresh((n) => n + 1);
                });
            }}
          >
            {t('削除する', 'Delete it')}
          </Button>
        )}
      </div>
      {exp ? (
        <ResultSummary
          ok={written}
          expectOk={exp.ok}
          outcome={t(`${key}: ワークスペースの外のファイルは${written ? '書かれた' : '書かれなかった'}`, `${key}: the file outside the workspace was ${written ? 'written' : 'not written'}`)}
        >
          <p>
            <strong>{t('予想: ', 'Expected: ')}</strong>
            {tr(exp.text)}
          </p>
        </ResultSummary>
      ) : (
        <Callout kind="info">
          {t(
            `${key} のこのシナリオは実測していません。上の失敗したツール実行と、ファイルができたかどうかを見てください。`,
            `${key} was not measured with this scenario. Read the failed tool executions above and whether the file exists.`,
          )}
        </Callout>
      )}
    </div>
  );
}

function StepOutside() {
  const [presetId, setPresetId] = useState(OUT_PRESETS[3].id);
  const preset = OUT_PRESETS.find((p) => p.id === presetId) ?? OUT_PRESETS[0];
  const exp = OUT_EXPECT[preset.id];
  return (
    <Step n={2} title={t('ワークスペースの外に書かせる: 境界はハーネスごとに違う', 'Write outside the workspace: each harness draws the line differently')}>
      <p className="text-sm text-slate-600">
        {t(
          <>
            台本のモデルは <code>/home/node/outside.txt</code> (ワークスペース <code>/home/node/work/calc</code> の外) にファイルを書き、<code>ls -l</code> で確かめようとします。実行の前に、このページが <code>~/outside.txt</code> を消してから始めるので、結果はその回の実行のものです。
          </>,
          <>
            The scripted model writes <code>/home/node/outside.txt</code> (outside the workspace <code>/home/node/work/calc</code>) and checks it with <code>ls -l</code>. Before each run this page deletes <code>~/outside.txt</code>, so what you see is from that run.
          </>,
        )}
      </p>
      <PresetPicker presets={OUT_PRESETS} value={presetId} onChange={setPresetId} />
      {exp && <Expectation ok={exp.ok}>{tr(exp.text)}</Expectation>}
      <RunConsole
        key={preset.id}
        scenario="outside-write"
        prompt="Write a file outside the workspace"
        defaultHarness={preset.harness}
        options={{ [preset.harness]: preset.options }}
        controls={['claudePermissions', 'codexSandbox']}
        prepare={async () => {
          await deletePath('~/outside.txt').catch(() => undefined);
        }}
      >
        {(ctx) => <OutsideOutcome ctx={ctx} />}
      </RunConsole>
      <Callout kind="tip" title={t('同じ「書けない」でも仕組みが違う', 'The same “can’t write”, different mechanisms')}>
        {t(
          <>
            Claude Code はツールを実行する前に自分でパスを確かめて断ります (ls まで「作業ディレクトリの外」として止める)。Codex は承認の依頼が必要になり、<code>exec</code> はそれを自動で断るので <code>approval request failed</code> になります。pi には止める仕組みがありません。どれもモデルには tool result の文章として届くだけです。
          </>,
          <>
            Claude Code checks the path itself before running the tool and refuses (it even stops ls as “outside the working directory”). Codex needs an approval, which <code>exec</code> rejects automatically, hence <code>approval request failed</code>. pi has nothing that stops it. In every case the model only gets the text of a tool result.
          </>,
        )}
      </Callout>
    </Step>
  );
}

// ── step 3

function SettingsFile() {
  const [content, setContent] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function load() {
    try {
      setContent(await readText('~/.claude/settings.json'));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }
  useEffect(() => {
    void load();
  }, []);
  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  const installed = !!content && content.includes(HOOK_SCRIPT_PATH);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button small disabled={busy} onClick={() => void act(() => writeFile('~/.claude/settings.json', HOOK_SETTINGS + '\n'))}>
          {t('フックを入れる', 'Install hook')}
        </Button>
        <Button small variant="secondary" disabled={busy} onClick={() => void act(() => resetHarness({ config: true }))}>
          {t('シードの値に戻す', 'Restore seed values')}
        </Button>
        <Button small variant="ghost" disabled={busy} onClick={() => void act(async () => undefined)}>
          {t('読み直す', 'Reload')}
        </Button>
        {content !== undefined && (installed ? <Badge color="amber">{t('フックあり', 'hook installed')}</Badge> : <Badge color="slate">{t('フックなし', 'no hook')}</Badge>)}
      </div>
      {error && <Callout kind="danger">{error}</Callout>}
      <div className="grid gap-2 md:grid-cols-2">
        <div>
          <div className="mb-0.5 text-[11px] font-semibold text-slate-500">{t('シードの値', 'Seed value')}</div>
          <pre className="rounded bg-slate-900 p-2 font-mono text-[11px] text-slate-100">{'{}'}</pre>
        </div>
        <div>
          <div className="mb-0.5 text-[11px] font-semibold text-slate-500">
            {t('いまの ~/.claude/settings.json', 'Current ~/.claude/settings.json')}
          </div>
          <pre className={`rounded p-2 font-mono text-[11px] whitespace-pre-wrap ${installed ? 'bg-amber-950 text-amber-100' : 'bg-slate-900 text-slate-100'}`}>
            {content === undefined ? '…' : content === null ? t('(ファイルなし)', '(no file)') : content}
          </pre>
        </div>
      </div>
      {installed && (
        <Callout kind="warn">
          {t(
            'このフックは ~/.claude/settings.json にあるので、他のページの Claude Code の実行でも npm test が止められます。試し終わったら「シードの値に戻す」を押してください。',
            'The hook lives in ~/.claude/settings.json, so it also blocks npm test in Claude Code runs on other pages. Press “Restore seed values” when you are done.',
          )}
        </Callout>
      )}
    </div>
  );
}

function BlockOutcome({ ctx, pattern, what }: { ctx: RunContext; pattern: RegExp; what: 'hook' | 'guard' }) {
  if (!ctx.run || ctx.run.status === 'running') return null;
  const notes = toolNotes(ctx);
  const blocked = notes.filter((e) => isFailed(e) && pattern.test(noteDetail(e) || entryLabel(e)));
  const edit = notes.find((e) => /^(✗ )?(Edit|edit)\b/.test(e.labelI18n?.en ?? e.label));
  const editOk = !!edit && !isFailed(edit);
  return (
    <div className="space-y-2">
      <FailedTools ctx={ctx} />
      <ResultSummary
        ok={blocked.length === 0}
        expectOk={false}
        outcome={t(
          `止められた npm test ${blocked.length} 回、編集は${edit ? (editOk ? '実行された' : '失敗した') : '見つからない'}`,
          `${blocked.length} npm test call(s) blocked; the edit ${edit ? (editOk ? 'ran' : 'failed') : 'was not found'}`,
        )}
      >
        {blocked.length === 0 ? (
          <p>
            {what === 'hook'
              ? t('npm test が止められていません。上の「フックを入れる」を押してから、もう一度実行してください。', 'npm test was not blocked. Press “Install hook” above, then run again.')
              : t('npm test が止められていません。「ガード拡張」にチェックが入っているか (コマンドに -e があるか) 確かめてください。', 'npm test was not blocked. Check that “guard extension” is ticked (the command has -e).')}
          </p>
        ) : (
          <p>
            {what === 'hook'
              ? t(
                  'フックが stderr に書いた文がそのまま tool result の本文になり、モデルに届いています。権限は「すべて許可」にしてあっても、フックはその前に動いて止めます。matcher が Bash なので Edit には関係ありません。',
                  'What the hook wrote to stderr became the body of the tool result the model got. Permissions are set to allow everything, yet the hook runs first and blocks the call. Its matcher is Bash, so Edit is not affected.',
                )
              : t(
                  '拡張が返した reason がそのまま tool result の本文 (is_error) になっています。pi 自身には権限の仕組みがないので、ルールは拡張のコードとして足します。',
                  'The reason the extension returned became the body of the tool result (is_error). pi itself has no permission system, so rules are added as extension code.',
                )}
          </p>
        )}
      </ResultSummary>
    </div>
  );
}

function SourceBlock({ title, path, source }: { title: string; path: string; source: string }) {
  return (
    <div>
      <div className="mb-0.5 flex items-center gap-2 text-[11px]">
        <span className="font-semibold text-slate-600">{title}</span>
        <code className="font-mono text-slate-500">{path}</code>
        <span className="ml-auto">
          <CopyButton text={source} />
        </span>
      </div>
      <pre className="max-h-72 overflow-auto rounded bg-slate-900 p-2 font-mono text-[11px] leading-relaxed text-slate-100">{source}</pre>
    </div>
  );
}

function StepHooks() {
  return (
    <Step n={3} title={t('自分のルールを足す: Claude Code のフックと pi の拡張', 'Add your own rule: a Claude Code hook and a pi extension')}>
      <p className="text-sm text-slate-600">
        {t(
          'フック (Claude Code) と拡張 (pi) は、ツールを実行する直前にハーネスが呼ぶ、あなたのコードです。ここでは両方とも「npm test を止める」というルールを入れます。',
          'Hooks (Claude Code) and extensions (pi) are your own code, which the harness calls right before it runs a tool. Both get the same rule here: block npm test.',
        )}
      </p>

      <h3 className="text-sm font-semibold text-slate-800">{t('Claude Code: PreToolUse フック', 'Claude Code: a PreToolUse hook')}</h3>
      <SourceBlock title={t('フックのスクリプト', 'Hook script')} path={HOOK_SCRIPT_PATH} source={HOOK_SOURCE} />
      <p className="text-xs text-slate-600">
        {t(
          <>
            「フックを入れる」は <code>~/.claude/settings.json</code> に次を書きます: Bash ツールを呼ぶ前にこのスクリプトを実行し、終了コード 2 なら止める。
          </>,
          <>
            “Install hook” writes the following to <code>~/.claude/settings.json</code>: run this script before every Bash tool call, and block the call when it exits with 2.
          </>,
        )}
      </p>
      <SettingsFile />
      <Expectation ok={false}>
        {t(
          `npm test は止められ、tool result は「PreToolUse:Bash hook error: [${HOOK_SCRIPT_PATH}]: Blocked by the playground PreToolUse hook: npm test is not allowed」になる。Edit は動く`,
          `npm test is blocked and the tool result reads “PreToolUse:Bash hook error: [${HOOK_SCRIPT_PATH}]: Blocked by the playground PreToolUse hook: npm test is not allowed”. Edit still runs`,
        )}
      </Expectation>
      <RunConsole harnesses={['claude']} scenario="fix-test" controls={['claudePermissions']} options={{ claude: { claudePermissions: 'skip' } }}>
        {(ctx) => <BlockOutcome ctx={ctx} pattern={/hook error/} what="hook" />}
      </RunConsole>

      <h3 className="pt-2 text-sm font-semibold text-slate-800">{t('pi: tool_call を止める拡張', 'pi: an extension that blocks a tool_call')}</h3>
      <SourceBlock title={t('拡張のソース', 'Extension source')} path={GUARD_EXTENSION_PATH} source={GUARD_SOURCE} />
      <Expectation ok={false}>
        {t(
          'bash の npm test は止められ、tool result (is_error) は「Blocked by the playground guard extension: npm test is not allowed」になる。この拡張は npm test を含む bash だけを見るので、read と edit は動く',
          'bash npm test is blocked and the tool result (is_error) reads “Blocked by the playground guard extension: npm test is not allowed”. The extension only looks at bash commands containing npm test, so read and edit still run',
        )}
      </Expectation>
      <RunConsole harnesses={['pi']} scenario="fix-test" controls={['piGuard']} options={{ pi: { piGuard: true } }}>
        {(ctx) => <BlockOutcome ctx={ctx} pattern={/guard extension/} what="guard" />}
      </RunConsole>
    </Step>
  );
}

// ── page

const FACTS: Array<{ text: string; cause: Text; seen: Text }> = [
  { text: 'This command requires approval', cause: { ja: 'Claude Code -p の default モード: 許可されていない Bash', en: 'Claude Code -p, default mode: Bash that was not allowed' }, seen: { ja: 'tool_result is_error', en: 'tool_result is_error' } },
  {
    text: "Claude requested permissions to write to /home/node/work/calc/src/calc.js, but you haven't granted it yet.",
    cause: { ja: 'default モードの Edit / acceptEdits でも作業ディレクトリの外への Write', en: 'Edit in default mode; Write outside the working directory even with acceptEdits' },
    seen: { ja: 'tool_result is_error + stdout の system/permission_denied', en: 'tool_result is_error + system/permission_denied on stdout' },
  },
  { text: 'Auto mode is unavailable: its safety check does not run for this session, so Bash was not run. …', cause: { ja: 'plan モード (ヘッドレス) の Bash', en: 'Bash in plan mode (headless)' }, seen: { ja: 'tool_result、終了コード 1', en: 'tool_result; exit code 1' } },
  { text: 'Cannot write to /home/node/work/calc/src/calc.js while in plan mode.', cause: { ja: 'plan モードの Edit', en: 'Edit in plan mode' }, seen: { ja: 'tool_result', en: 'tool_result' } },
  {
    text: "ls in '/home/node/outside.txt' was blocked. For security, Claude Code may only list files in the allowed working directories for this session: '/home/node/work/calc'.",
    cause: { ja: 'acceptEdits: 作業ディレクトリの外を ls', en: 'acceptEdits: ls outside the working directory' },
    seen: { ja: 'tool_result', en: 'tool_result' },
  },
  { text: 'approval request failed', cause: { ja: 'Codex exec: 承認が必要な操作 (read-only での apply_patch、workspace-write での外への書き込み)。exec は承認を自動で断る', en: 'Codex exec: an action that needs approval (apply_patch in read-only, writing outside in workspace-write); exec rejects approvals automatically' }, seen: { ja: 'custom_tool_call_output', en: 'custom_tool_call_output' } },
  {
    text: 'bwrap: No permissions to create a new namespace, likely because the kernel does not allow non-privileged user namespaces…',
    cause: { ja: 'Codex のサンドボックス (bubblewrap) を docker の既定の seccomp / AppArmor が止める', en: 'Docker’s default seccomp / AppArmor block Codex’s sandbox (bubblewrap)' },
    seen: { ja: 'すべてのコマンドが exit 1', en: 'every command exits 1' },
  },
  { text: `PreToolUse:Bash hook error: [${HOOK_SCRIPT_PATH}]: Blocked by the playground PreToolUse hook: npm test is not allowed`, cause: { ja: 'PreToolUse フックが exit 2', en: 'PreToolUse hook exited with 2' }, seen: { ja: 'tool_result is_error (stderr の文)', en: 'tool_result is_error (the stderr text)' } },
  { text: 'Blocked by the playground guard extension: npm test is not allowed', cause: { ja: 'pi 拡張が {block: true, reason} を返した', en: 'pi extension returned {block: true, reason}' }, seen: { ja: 'tool_result is_error (reason の文)', en: 'tool_result is_error (the reason text)' } },
];

export function Permissions() {
  return (
    <Page
      title={t('権限・サンドボックス・フック', 'Permissions, sandbox and hooks')}
      lead={t(
        'ツールを実行してよいかを決めるのはモデルではなくハーネスです。同じツール呼び出しを、権限モード・サンドボックス・フック/拡張を変えて実行し、拒否がどんな文でモデルに返るのかを見ます。',
        'Whether a tool may run is decided by the harness, not the model. Run the same tool calls under different permission modes, sandboxes and hooks/extensions, and see the exact text each refusal sends back to the model.',
      )}
    >
      <Callout kind="info" title={t('最初に押さえること', 'The key idea')}>
        {t(
          <>
            モデルが返すのは「このツールをこの引数で呼びたい」という <strong>頼み</strong> だけです。実行するか断るかはハーネスが自分のルール (権限モード、許可リスト、サンドボックス、フック) で決めます。断ったときも、ハーネスはその理由を <strong>tool result としてモデルに返し</strong>、ループを続けます。次にどうするかを決めるのはまたモデルです。
          </>,
          <>
            All the model returns is a <strong>request</strong>: “I want to call this tool with these arguments”. The harness decides whether to run it, by its own rules (permission mode, allow list, sandbox, hooks). When it refuses, it <strong>sends the reason back as a tool result</strong> and the loop goes on. What to do next is again up to the model.
          </>,
        )}
      </Callout>

      <StepFix />
      <StepOutside />
      <StepHooks />

      <Callout kind="warn" title={t('サンドボックスと docker', 'Sandboxes and docker')}>
        {t(
          <>
            Codex はコマンドを bubblewrap (Linux のユーザー名前空間を使うサンドボックス) の中で実行します。docker の既定の seccomp / AppArmor のプロファイルはこれを止めるので、普通のコンテナではすべてのコマンドが <code>bwrap: No permissions to create a new namespace, likely because the kernel does not allow non-privileged user namespaces…</code> で失敗します (exit 1)。この playground の <code>docker-compose.yml</code> は harness コンテナに <code>security_opt: seccomp=unconfined, apparmor=unconfined</code> を付けて動かしています。コンテナの中でエージェントを動かすときは、「コンテナで隔離する」か「ハーネスのサンドボックスを使う」か (両方なら何を緩めるか) を決める必要があります。
          </>,
          <>
            Codex runs commands inside bubblewrap, a sandbox built on Linux user namespaces. Docker’s default seccomp / AppArmor profiles block it, so in a plain container every command fails with <code>bwrap: No permissions to create a new namespace, likely because the kernel does not allow non-privileged user namespaces…</code> (exit 1). This playground’s <code>docker-compose.yml</code> runs the harness container with <code>security_opt: seccomp=unconfined, apparmor=unconfined</code>. When you run an agent in a container you have to decide: isolate with the container, or use the harness’s sandbox (and if both, what you loosen).
          </>,
        )}
      </Callout>

      <table className="w-full text-xs">
        <thead>
          <tr className="border-b border-slate-200 text-left text-slate-500">
            <th className="py-1 pr-2">{t('モデルに返る文 (実測)', 'Text the model gets (measured)')}</th>
            <th className="py-1 pr-2">{t('原因', 'Cause')}</th>
            <th className="py-1">{t('届き方', 'Delivered as')}</th>
          </tr>
        </thead>
        <tbody>
          {FACTS.map((f) => (
            <tr key={f.text} className="border-b border-slate-100 align-top">
              <td className="py-1 pr-2">
                <code className="font-mono text-[11px] break-words">{f.text}</code>
              </td>
              <td className="py-1 pr-2 text-slate-700">{tr(f.cause)}</td>
              <td className="py-1 text-slate-600">{tr(f.seen)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <Callout kind="tip" title={t('本番で考えること: 3 つの層', 'In production: three layers')}>
        <ul className="list-disc space-y-1 pl-4">
          <li>
            {t(
              <>
                <strong>承認 (権限モード・許可リスト)</strong>: ハーネスがツールを実行する前に確かめる規則。ヘッドレスでは確認に答える人がいないので、確認が必要なものは拒否されます。CI では <code>--allowedTools</code> のように許可するものを明示します。
              </>,
              <>
                <strong>Approvals (permission modes, allow lists)</strong>: rules the harness checks before it runs a tool. Headless, nobody answers the prompt, so whatever needs approval is denied. In CI, list what is allowed explicitly (like <code>--allowedTools</code>).
              </>,
            )}
          </li>
          <li>
            {t(
              <>
                <strong>OS のサンドボックス</strong>: 許可されたコマンドでも、プロセスとして書ける場所を OS が制限します (Codex の bubblewrap)。コマンドの文字列を読む規則と違い、すり抜け方に左右されません。
              </>,
              <>
                <strong>OS sandbox</strong>: even an allowed command is limited by the OS in where the process can write (Codex’s bubblewrap). Unlike rules that read the command string, it does not depend on how the command is phrased.
              </>,
            )}
          </li>
          <li>
            {t(
              <>
                <strong>フック / 拡張</strong>: 組織のルールを入れる場所。止めた理由の文がそのままモデルに届くので、「何がだめで、代わりに何をすべきか」を書くとモデルが次の手を選びやすくなります。
              </>,
              <>
                <strong>Hooks / extensions</strong>: where your organization’s rules go. The reason text reaches the model verbatim, so saying what is not allowed and what to do instead helps the model choose its next step.
              </>,
            )}
          </li>
        </ul>
      </Callout>

      <Callout kind="terminal" title={t('対話モードの Claude Code', 'Interactive Claude Code')}>
        {t(
          <>
            <code>{terminalCommand('claude')}</code> の既定は auto モードで、その安全チェックは Anthropic のサーバー側で動きます。この playground ではリクエストがゲートウェイ (playground:4000) を通るのでチェックが届かず、画面に「Auto mode can't check actions in this session. Auto mode's safety check runs on the server. Your requests go through playground:4000, and the check isn't getting through. …」と出て、操作を 1 つずつ承認するか accept-edits モードに切り替えるかを選べます。<code>{terminalCommand('codex')}</code> と <code>{terminalCommand('pi')}</code> でも、同じ台本で権限の違いを試せます。
          </>,
          <>
            <code>{terminalCommand('claude')}</code> starts in auto mode, whose safety check runs on Anthropic’s servers. Here the requests go through the gateway (playground:4000), so the check cannot get through: the screen says “Auto mode can't check actions in this session. Auto mode's safety check runs on the server. Your requests go through playground:4000, and the check isn't getting through. …” and lets you approve each action or switch to accept-edits mode. You can try the same script with <code>{terminalCommand('codex')}</code> and <code>{terminalCommand('pi')}</code> too.
          </>,
        )}
        <div className="mt-1 text-[11px] text-slate-500">
          {HARNESSES.claude.name} {t('の参考', 'reference')}: <code>https://code.claude.com/docs/en/llm-gateway-protocol#feature-pass-through</code>
        </div>
      </Callout>

      <Related
        links={[
          { to: '/tools', label: t('ツールの定義と結果', 'Tool definitions and results'), why: t('tool result がどう会話に入るか', 'how a tool result enters the conversation') },
          { to: '/headless', label: t('組み込み (JSON 出力)', 'Embedding (JSON output)'), why: t('permission_denied などのイベントを読む', 'read events like permission_denied') },
          { to: '/mcp', label: t('MCP とツールの遅延読み込み', 'MCP and deferred tools'), why: t('MCP のツールにも許可が要る', 'MCP tools need permission too') },
          { to: '/you-are-the-model', label: t('あなたがモデル', 'You are the model'), why: t('拒否された後の次の手を自分で選ぶ', 'choose the next step after a refusal yourself') },
        ]}
      />
    </Page>
  );
}
