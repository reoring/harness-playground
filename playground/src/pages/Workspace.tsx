import { useEffect, useState, type ReactNode } from 'react';
import { JsonView } from '../components/JsonView';
import { Badge, Button, Callout, inputBase, inputClass, Page, Related, Section } from '../components/ui';
import { config } from '../lib/config';
import { setGateway, useGateway } from '../lib/gateway';
import { t, tr, type Text } from '../lib/i18n';
import { gitDiff, readPath, resetHarness, type DirResult, type FileResult } from '../lib/workspace';

// ── config files of the three harnesses, as seeded for this playground

const CONFIG_FILES: Array<{ path: string; who: string; what: Text }> = [
  {
    path: '~/.codex/config.toml',
    who: 'Codex',
    what: {
      ja: 'model = gpt-5.5、model_provider = playground (base_url は http://playground:4000/openai/v1、wire_api = responses)。env_key の PLAYGROUND_API_KEY はダミーの鍵。env_http_headers で環境変数 PLAYGROUND_RUN_ID を x-playground-run ヘッダーとして送り、ゲートウェイはそれで実行ごとにリクエストをまとめる。[notice.model_migrations] で gpt-5.5 → gpt-6-sol の移行案内を「表示済み」にしてある',
      en: 'model = gpt-5.5, model_provider = playground (base_url http://playground:4000/openai/v1, wire_api = responses). env_key PLAYGROUND_API_KEY is a dummy key. env_http_headers sends the PLAYGROUND_RUN_ID variable as the x-playground-run header, which the gateway uses to group requests by run. [notice.model_migrations] marks the gpt-5.5 → gpt-6-sol migration notice as seen',
    },
  },
  {
    path: '~/.pi/agent/models.json',
    who: 'pi',
    what: {
      ja: 'プロバイダー playground (anthropic-messages)・pg-responses (openai-responses)・pg-chat (openai-completions)。どれも baseUrl はゲートウェイ、apiKey は "$PLAYGROUND_API_KEY" (ダミー)、headers で x-playground-run に "$PLAYGROUND_RUN_ID" を入れる',
      en: 'Providers playground (anthropic-messages), pg-responses (openai-responses) and pg-chat (openai-completions). All point baseUrl at the gateway, use apiKey "$PLAYGROUND_API_KEY" (a dummy) and set x-playground-run to "$PLAYGROUND_RUN_ID" in headers',
    },
  },
  {
    path: '~/.pi/agent/settings.json',
    who: 'pi',
    what: {
      ja: 'defaultProvider = playground、defaultModel = claude-opus-5-5、defaultProjectTrust = always。radiusIntroShown = true で、対話画面の初回に出る Radius の案内を飛ばす。pi のコンパクションの設定 ({"compaction":{"keepRecentTokens":1}} など) もここに書く',
      en: 'defaultProvider = playground, defaultModel = claude-opus-5-5, defaultProjectTrust = always. radiusIntroShown = true skips the Radius intro the interactive screen shows on first start. pi’s compaction settings (e.g. {"compaction":{"keepRecentTokens":1}}) also go here',
    },
  },
  {
    path: '~/.claude/settings.json',
    who: 'Claude Code',
    what: {
      ja: '種の状態は {}。PreToolUse などのフックはここに書く。Claude Code のゲートウェイの向き先はファイルではなく環境変数 (ANTHROPIC_BASE_URL=http://playground:4000/anthropic、ダミーの ANTHROPIC_API_KEY)',
      en: 'The seed is {}. Hooks such as PreToolUse go here. Claude Code finds the gateway through environment variables, not a file (ANTHROPIC_BASE_URL=http://playground:4000/anthropic, a dummy ANTHROPIC_API_KEY)',
    },
  },
  {
    path: '~/.claude.json',
    who: 'Claude Code',
    what: {
      ja: 'hasCompletedOnboarding = true で初回の案内を飛ばし、ダミーの API キーを承認済み (customApiKeyResponses)、/home/node/work/calc を信頼済みにしてある',
      en: 'hasCompletedOnboarding = true skips onboarding, the dummy API key is approved (customApiKeyResponses), and /home/node/work/calc is marked as trusted',
    },
  },
  {
    path: '~/.pi/agent/mcp.json',
    who: 'pi',
    what: {
      ja: '種にはない。pi はここから MCP サーバー (weather など) を読む',
      en: 'Not in the seed. pi reads its MCP servers (such as weather) from here',
    },
  },
];

const fmtSize = (n: number) => `${n.toLocaleString('en-US')} B`;

/** pretty-printed JSON when the file parses as JSON (with or without a .json name) */
function parseJson(content: string): unknown {
  const s = content.trim();
  if (!s.startsWith('{') && !s.startsWith('[')) return undefined;
  try {
    return JSON.parse(s) as unknown;
  } catch {
    return undefined;
  }
}

function FileView({ path, file }: { path: string; file: FileResult | null }) {
  const [raw, setRaw] = useState(false);
  if (!file) {
    return (
      <div className="text-xs text-slate-600">
        <code className="font-mono">{path}</code> {t('はまだありません。', 'does not exist (yet).')}
      </div>
    );
  }
  const json = parseJson(file.content);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <code className="font-mono font-semibold text-slate-800">{file.path}</code>
        <span className="font-mono text-slate-500">{fmtSize(file.size)}</span>
        <span className="text-slate-500">{new Date(file.mtime).toLocaleString(t('ja-JP', 'en-US'))}</span>
        {file.truncated && <Badge color="amber">{t('先頭だけ表示', 'truncated')}</Badge>}
        {json !== undefined && (
          <button type="button" className="ml-auto text-indigo-600 hover:text-indigo-800" onClick={() => setRaw(!raw)}>
            {raw ? t('整形して表示', 'Pretty') : t('そのまま表示', 'Raw')}
          </button>
        )}
      </div>
      {json !== undefined && !raw ? (
        <JsonView value={json} className="max-h-[480px] overflow-y-auto text-[11px]" />
      ) : (
        <pre className="max-h-[480px] overflow-auto rounded-md bg-slate-900 p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-slate-100">{file.content || ' '}</pre>
      )}
    </div>
  );
}

function FileBrowser() {
  const [dir, setDir] = useState<DirResult | null>(null);
  const [open, setOpen] = useState<{ path: string; file: FileResult | null } | null>(null);
  const [input, setInput] = useState('.');
  const [error, setError] = useState<string | null>(null);

  async function go(path: string) {
    setError(null);
    try {
      const r = await readPath(path);
      if (r === null) setOpen({ path, file: null });
      else if (r.type === 'dir') {
        setDir(r);
        setInput(r.path);
      } else setOpen({ path, file: r });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  useEffect(() => {
    void go('.');
  }, []);

  const entries = [...(dir?.entries ?? [])].sort((a, b) => (a.type === 'dir') !== (b.type === 'dir') ? (a.type === 'dir' ? -1 : 1) : a.name.localeCompare(b.name));
  const atHome = !dir || dir.path === config.paths.home;
  const parent = dir ? dir.path.replace(/\/[^/]+$/, '') || '/' : '.';

  return (
    <div className="space-y-3">
      <div>
        <div className="mb-1 text-xs font-semibold text-slate-600">{t('ハーネスの設定ファイル', 'Harness config files')}</div>
        <div className="space-y-1">
          {CONFIG_FILES.map((f) => (
            <div key={f.path} className="flex flex-wrap items-baseline gap-x-2 text-xs">
              <button type="button" className="font-mono font-semibold text-indigo-700 hover:text-indigo-900" onClick={() => void go(f.path)}>
                {f.path}
              </button>
              <Badge>{f.who}</Badge>
              <span className="min-w-0 flex-1 basis-80 text-slate-600">{tr(f.what)}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="grid gap-3 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="space-y-2">
          <form
            className="flex gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              void go(input.trim() || '.');
            }}
          >
            <input className={inputClass} value={input} onChange={(e) => setInput(e.target.value)} spellCheck={false} />
            <Button small type="submit">
              {t('開く', 'Open')}
            </Button>
          </form>
          <div className="flex flex-wrap gap-1.5">
            <Button small variant="secondary" disabled={atHome} onClick={() => void go(parent)}>
              ↑ {t('上へ', 'Up')}
            </Button>
            <Button small variant="secondary" onClick={() => void go('.')}>
              {t('ワークスペース', 'Workspace')}
            </Button>
            <Button small variant="secondary" onClick={() => void go('~')}>
              ~
            </Button>
            {dir && (
              <Button small variant="ghost" onClick={() => void go(dir.path)}>
                {t('再読み込み', 'Reload')}
              </Button>
            )}
          </div>
          {error && <Callout kind="danger">{error}</Callout>}
          {dir && (
            <div className="max-h-[420px] overflow-auto rounded border border-slate-200">
              <table className="w-full text-xs">
                <tbody>
                  {entries.map((e) => {
                    const full = `${dir.path}/${e.name}`;
                    return (
                      <tr key={e.name} className={`border-b border-slate-100 ${open?.path === full ? 'bg-indigo-50' : 'hover:bg-slate-50'}`}>
                        <td className="px-2 py-1">
                          <button type="button" className={`font-mono ${e.type === 'dir' ? 'font-semibold text-slate-800' : 'text-indigo-700'} hover:underline`} onClick={() => void go(full)}>
                            {e.type === 'dir' ? `${e.name}/` : e.name}
                          </button>
                        </td>
                        <td className="px-2 py-1 text-right font-mono whitespace-nowrap text-slate-500">{e.type === 'file' ? fmtSize(e.size) : ''}</td>
                      </tr>
                    );
                  })}
                  {entries.length === 0 && (
                    <tr>
                      <td className="px-2 py-1 text-slate-500">{t('(空)', '(empty)')}</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
        <div className="min-w-0">
          {open ? <FileView key={open.path + (open.file?.mtime ?? '')} path={open.path} file={open.file} /> : <div className="text-xs text-slate-500">{t('ファイルを選ぶと中身が出ます。', 'Pick a file to see its content.')}</div>}
        </div>
      </div>
    </div>
  );
}

function GitPanel() {
  const [diff, setDiff] = useState<{ status: string; diff: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function refresh() {
    setLoading(true);
    setError(null);
    try {
      setDiff(await gitDiff());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  let body: ReactNode = <div className="text-xs text-slate-500">…</div>;
  if (error) body = <Callout kind="danger">{error}</Callout>;
  else if (diff && !diff.status) body = <div className="text-xs text-slate-500">{t('変更なし (git status がきれい)', 'No changes (git status is clean)')}</div>;
  else if (diff)
    body = (
      <div className="space-y-1">
        <pre className="font-mono text-[11px] text-slate-700">{diff.status}</pre>
        {diff.diff.trim() ? (
          <pre className="max-h-96 overflow-auto rounded bg-slate-900 p-2 font-mono text-[11px] leading-relaxed">
            {diff.diff.split('\n').map((l, i) => (
              <div
                key={i}
                className={
                  l.startsWith('+') && !l.startsWith('+++') ? 'text-emerald-300' : l.startsWith('-') && !l.startsWith('---') ? 'text-rose-300' : l.startsWith('@@') ? 'text-sky-300' : 'text-slate-300'
                }
              >
                {l || ' '}
              </div>
            ))}
          </pre>
        ) : (
          <div className="text-[11px] text-slate-500">{t('git diff は空 (新しいファイル ?? は git diff に出ません)', 'git diff is empty (new files, marked ??, do not appear in git diff)')}</div>
        )}
      </div>
    );

  return (
    <Section
      title={t('リポジトリの変更 (git status / git diff)', 'Repository changes (git status / git diff)')}
      aside={
        <Button small variant="secondary" disabled={loading} onClick={() => void refresh()}>
          {t('更新', 'Refresh')}
        </Button>
      }
    >
      <p className="text-xs text-slate-600">
        {t(
          'ハーネスが /home/node/work/calc に加えた変更です。ほとんどのページは実行の前に git checkout . && git clean -fd で元に戻します。',
          'What the harnesses changed in /home/node/work/calc. Most pages restore it with git checkout . && git clean -fd before each run.',
        )}
      </p>
      {body}
    </Section>
  );
}

type ResetKind = 'workspace' | 'config' | 'sessions';

const RESETS: Array<{ kind: ResetKind; label: Text; deletes: Text }> = [
  {
    kind: 'workspace',
    label: { ja: 'デモのリポジトリを元に戻す', en: 'Restore the demo repository' },
    deletes: {
      ja: '~/work を丸ごと消して種からコピーし直し、git init と最初のコミットを作り直す。変更・新しいファイル (CLAUDE.md、AGENTS.md など)・コミットの履歴がすべて消える',
      en: 'Deletes ~/work entirely, copies it again from the seed, and re-creates the git repository with a fresh initial commit. All changes, new files (CLAUDE.md, AGENTS.md …) and commit history are gone',
    },
  },
  {
    kind: 'config',
    label: { ja: 'ハーネスの設定を種に戻す', en: 'Restore harness config to the seed' },
    deletes: {
      ja: '~/.claude/settings.json、~/.claude.json、~/.codex/config.toml、~/.pi/agent/models.json・settings.json・mcp.json・extensions/、各ハーネスの skills フォルダ (~/.claude/skills、~/.codex/skills、~/.agents/skills、~/.pi/agent/skills) を消して、種の設定ファイルをコピーし直す',
      en: 'Deletes ~/.claude/settings.json, ~/.claude.json, ~/.codex/config.toml, ~/.pi/agent/models.json, settings.json, mcp.json and extensions/, and the skills folders (~/.claude/skills, ~/.codex/skills, ~/.agents/skills, ~/.pi/agent/skills), then copies the seed config files back',
    },
  },
  {
    kind: 'sessions',
    label: { ja: 'セッションのファイルを消す', en: 'Delete session files' },
    deletes: {
      ja: '~/.claude/projects、~/.claude/todos、~/.codex/sessions、~/.codex/history.jsonl、~/.pi/agent/sessions を消す。--continue / resume で再開できる会話がなくなる',
      en: 'Deletes ~/.claude/projects, ~/.claude/todos, ~/.codex/sessions, ~/.codex/history.jsonl and ~/.pi/agent/sessions. No conversation is left for --continue / resume',
    },
  },
];

function ResetPanel() {
  const [busy, setBusy] = useState<ResetKind | null>(null);
  const [done, setDone] = useState<Partial<Record<ResetKind, string>>>({});

  async function reset(kind: ResetKind, label: string) {
    if (!window.confirm(t(`「${label}」を実行します。よろしいですか?`, `${label}?`))) return;
    setBusy(kind);
    try {
      const r = await resetHarness({ [kind]: true });
      setDone((d) => ({ ...d, [kind]: t(`完了 (${r.reset.join(', ')})`, `Done (${r.reset.join(', ')})`) }));
    } catch (err) {
      setDone((d) => ({ ...d, [kind]: err instanceof Error ? err.message : String(err) }));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Section title={t('元に戻す', 'Reset')}>
      <div className="space-y-3">
        {RESETS.map((r) => (
          <div key={r.kind} className="flex flex-wrap items-start gap-3">
            <div className="w-56 shrink-0">
              <Button small variant="danger" disabled={busy !== null} onClick={() => void reset(r.kind, tr(r.label))}>
                {busy === r.kind ? '…' : tr(r.label)}
              </Button>
            </div>
            <div className="min-w-0 flex-1 basis-80 text-xs text-slate-600">
              {tr(r.deletes)}
              {done[r.kind] && <div className="mt-0.5 font-medium text-emerald-700">{done[r.kind]}</div>}
            </div>
          </div>
        ))}
      </div>
      <Callout kind="info">
        {t(
          <>
            ハーネスのコンテナのホームディレクトリはボリュームではないので、<code>docker compose down</code> でコンテナを作り直すとすべて (リポジトリ・設定・セッション) が最初の状態に戻ります。
          </>,
          <>
            The harness container’s home directory is not a volume, so <code>docker compose down</code> (and starting again) resets everything: repository, config and sessions.
          </>,
        )}
      </Callout>
    </Section>
  );
}

function GatewayPanel() {
  const gateway = useGateway();
  const [delay, setDelay] = useState<number | null>(null);
  const [cursorsReset, setCursorsReset] = useState(false);
  const shown = delay ?? gateway.delayMs;

  useEffect(() => {
    if (delay === null || delay === gateway.delayMs) return;
    const timer = window.setTimeout(() => void setGateway({ delayMs: delay }), 200);
    return () => window.clearTimeout(timer);
  }, [delay, gateway.delayMs]);

  async function resetCursors() {
    await fetch('/api/gateway/reset-cursors', { method: 'POST' });
    setCursorsReset(true);
    window.setTimeout(() => setCursorsReset(false), 2000);
  }

  return (
    <Section title={t('ゲートウェイの設定', 'Gateway settings')}>
      <div className="space-y-4">
        <label className="block text-xs">
          <span className="mb-1 flex items-baseline gap-2">
            <span className="font-semibold text-slate-600">{t('ストリームの遅延', 'Stream delay')}</span>
            <code className="font-mono text-slate-800">{shown} ms</code>
          </span>
          <input type="range" min={0} max={200} step={1} value={Math.min(200, shown)} onChange={(e) => setDelay(Number(e.target.value))} className="w-full max-w-md" />
          <span className="block text-slate-500">
            {t(
              '台本・手動の答えをストリーミングで返すとき、イベント (SSE のフレーム) 1 つごとに待つ時間。大きくすると答えが少しずつ届く様子が見やすくなる。',
              'How long the gateway waits between events (SSE frames) when it streams a scripted or manual answer. Raise it to watch the answer arrive bit by bit.',
            )}
          </span>
        </label>

        <label className="block max-w-md text-xs">
          <span className="mb-1 block font-semibold text-slate-600">{t('ターミナルのセッションで使う台本', 'Scenario for your terminal sessions')}</span>
          <select className={`${inputBase} w-full`} value={gateway.scenario} onChange={(e) => void setGateway({ scenario: e.target.value })}>
            {gateway.scenarios.map((s) => (
              <option key={s.id} value={s.id}>
                {tr(s.title)}
              </option>
            ))}
          </select>
          <span className="mt-1 block text-slate-500">
            {t(
              <>
                <code>docker compose exec harness claude</code> などで自分で動かしたハーネスに使われる。UI の実行はそれぞれのフォームで選んだ台本を使う。変えるとターミナル用の台本の位置も最初に戻る。
              </>,
              <>
                Used for harnesses you start yourself (<code>docker compose exec harness claude</code> …). Runs started from the UI use the scenario picked in their own form. Changing it also rewinds the terminal sessions’ script positions.
              </>,
            )}
          </span>
        </label>

        <div className="flex flex-wrap items-start gap-3">
          <Button small variant="secondary" onClick={() => void resetCursors()}>
            {t('台本の位置をリセット', 'Reset script positions')}
          </Button>
          <span className="min-w-0 flex-1 basis-80 text-xs text-slate-500">
            {t(
              '台本は実行ごと・会話ごとに 1 歩ずつ進む。ターミナルのセッションはハーネスごとに 1 つの位置を共有するので、途中で止めたら次のプロンプトは続きの手順から答えられる。リセットするとすべて最初の手順からになる。',
              'The script advances one step per request, separately for each run and conversation. Terminal sessions share one position per harness, so after an interrupted session the next prompt is answered from where it stopped. Reset puts everything back at the first step.',
            )}
            {cursorsReset && <span className="ml-2 font-medium text-emerald-700">{t('リセットしました', 'Reset')}</span>}
          </span>
        </div>
      </div>
    </Section>
  );
}

export function Workspace() {
  return (
    <Page
      title={t('ワークスペースとファイル', 'Workspace and files')}
      lead={t(
        'ハーネスのコンテナの中を見ます: デモのリポジトリ、3 つのハーネスをゲートウェイにつなぐ設定ファイル、ハーネスが加えた変更。実験で散らかったら、ここから元に戻せます。',
        'Look inside the harness container: the demo repository, the config files that point the three harnesses at the gateway, and what the harnesses changed. When experiments leave a mess, reset it from here.',
      )}
    >
      <Section title={t('ファイル', 'Files')}>
        <p className="text-xs text-slate-600">
          {t(
            <>
              ワークスペースは <code>{config.paths.workspace}</code>、<code>~</code> は <code>{config.paths.home}</code> です。鍵はすべてダミーで、本物の API キー (中継モード用) はプレイグラウンドのコンテナにだけあります。
            </>,
            <>
              The workspace is <code>{config.paths.workspace}</code> and <code>~</code> is <code>{config.paths.home}</code>. Every key here is a dummy; real API keys (for relay mode) live only in the playground container.
            </>,
          )}
        </p>
        <FileBrowser />
      </Section>

      <GitPanel />
      <ResetPanel />
      <GatewayPanel />

      <Related
        links={[
          { to: '/inspect/requests', label: t('LLM リクエスト', 'LLM requests'), why: t('ゲートウェイに届いたもの', 'what reached the gateway') },
          { to: '/sessions', label: t('セッションと再開', 'Sessions and resume'), why: t('セッションのファイルの中身', 'what is in the session files') },
          { to: '/instructions', label: t('コンテキストファイルとスキル', 'Context files and skills'), why: t('CLAUDE.md / AGENTS.md', 'CLAUDE.md / AGENTS.md') },
        ]}
      />
    </Page>
  );
}
