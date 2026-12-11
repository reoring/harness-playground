// The cast: the three harnesses, the lanes of the sequence diagrams, and how each harness is started in
// headless mode with the options the pages switch. Keep in sync with harness/Dockerfile and harness/seed.
import type { Text } from './i18n';

export type HarnessId = 'claude' | 'codex' | 'pi';

export const HARNESS_IDS: HarnessId[] = ['claude', 'codex', 'pi'];

export type HarnessInfo = {
  id: HarnessId;
  name: string;
  lane: string;
  npm: string;
  license: string;
  runtime: Text;
  wire: Text;
  headless: string;
  color: string;
  summary: Text;
};

export const HARNESSES: Record<HarnessId, HarnessInfo> = {
  claude: {
    id: 'claude',
    name: 'Claude Code',
    lane: 'claude-code',
    npm: '@anthropic-ai/claude-code',
    license: 'Proprietary',
    runtime: { ja: 'ネイティブバイナリ (npm パッケージが配布)', en: 'Native binary (shipped in the npm package)' },
    wire: { ja: 'Anthropic Messages (/v1/messages)', en: 'Anthropic Messages (/v1/messages)' },
    headless: 'claude -p "<prompt>" --output-format stream-json --verbose',
    color: 'border-orange-300 bg-orange-50 text-orange-900',
    summary: {
      ja: 'Anthropic のハーネス。権限モードとフック、サブエージェント (Agent ツール)、MCP、スキル、自動の要約 (compaction) を持つ',
      en: 'Anthropic’s harness. Permission modes and hooks, sub-agents (the Agent tool), MCP, skills and automatic summarization (compaction)',
    },
  },
  codex: {
    id: 'codex',
    name: 'Codex CLI',
    lane: 'codex',
    npm: '@openai/codex',
    license: 'Apache-2.0',
    runtime: { ja: 'Rust のネイティブバイナリ', en: 'Native Rust binary' },
    wire: { ja: 'OpenAI Responses (/v1/responses)', en: 'OpenAI Responses (/v1/responses)' },
    headless: 'codex exec --json "<prompt>"',
    color: 'border-emerald-300 bg-emerald-50 text-emerald-900',
    summary: {
      ja: 'OpenAI のハーネス。OS のサンドボックス (Linux では bubblewrap) の中でコマンドを実行し、編集は apply_patch という独自の差分形式',
      en: 'OpenAI’s harness. Runs commands inside an OS sandbox (bubblewrap on Linux) and edits files with apply_patch, its own diff format',
    },
  },
  pi: {
    id: 'pi',
    name: 'pi',
    lane: 'pi',
    npm: '@earendil-works/pi-coding-agent',
    license: 'MIT',
    runtime: { ja: 'Node.js (TypeScript)', en: 'Node.js (TypeScript)' },
    wire: { ja: 'Anthropic / OpenAI Responses / Chat Completions を切り替え', en: 'Anthropic, OpenAI Responses or Chat Completions, switchable' },
    headless: 'pi --mode json "<prompt>"',
    color: 'border-sky-300 bg-sky-50 text-sky-900',
    summary: {
      ja: '最小構成のハーネス。ツールは read / bash / edit / write の 4 つ、権限の確認はなし。拡張 (TypeScript) で何でも足す設計',
      en: 'A minimal harness: four tools (read, bash, edit, write) and no permission prompts. Everything else is added with TypeScript extensions',
    },
  },
};

/** lanes of the sequence diagrams, in display order */
export const LANES: Record<string, { label: Text; className: string }> = {
  you: { label: { ja: 'あなた (UI)', en: 'You (UI)' }, className: 'border-slate-300 bg-white text-slate-700' },
  'claude-code': { label: { ja: 'Claude Code', en: 'Claude Code' }, className: HARNESSES.claude.color },
  codex: { label: { ja: 'Codex CLI', en: 'Codex CLI' }, className: HARNESSES.codex.color },
  pi: { label: { ja: 'pi', en: 'pi' }, className: HARNESSES.pi.color },
  mini: { label: { ja: '自作ハーネス', en: 'Mini harness' }, className: 'border-violet-300 bg-violet-50 text-violet-900' },
  client: { label: { ja: '不明なクライアント', en: 'Unknown client' }, className: 'border-slate-300 bg-slate-50 text-slate-700' },
  tools: { label: { ja: 'ツール実行', en: 'Tool execution' }, className: 'border-amber-300 bg-amber-50 text-amber-900' },
  llm: { label: { ja: 'LLM (ゲートウェイ)', en: 'LLM (gateway)' }, className: 'border-indigo-300 bg-indigo-50 text-indigo-900' },
  anthropic: { label: { ja: 'api.anthropic.com', en: 'api.anthropic.com' }, className: 'border-rose-300 bg-rose-50 text-rose-900' },
  openai: { label: { ja: 'api.openai.com', en: 'api.openai.com' }, className: 'border-rose-300 bg-rose-50 text-rose-900' },
};

export const LANE_ORDER = ['you', 'claude-code', 'codex', 'pi', 'mini', 'client', 'tools', 'llm', 'anthropic', 'openai'];

export const MCP_SERVER_PATH = '/opt/seed/extras/weather-mcp.mjs';
export const GUARD_EXTENSION_PATH = '/opt/seed/extras/guard-extension.ts';
export const HOOK_SCRIPT_PATH = '/opt/seed/extras/block-npm-test-hook.sh';

/** Options the pages can switch. Every one maps to command-line flags shown before the run starts */
export type RunOptions = {
  /** Claude Code: --permission-mode / --allowedTools / --dangerously-skip-permissions */
  claudePermissions?: 'default' | 'acceptEdits' | 'skip' | 'plan';
  /** Codex: -s / --sandbox */
  codexSandbox?: 'read-only' | 'workspace-write' | 'danger-full-access';
  /** Codex: -m (the model slug changes the prompt and tools Codex sends) */
  codexModel?: string;
  /** pi: which provider entry of ~/.pi/agent/models.json, i.e. which wire format */
  piWire?: 'anthropic' | 'responses' | 'chat';
  /** pi: -e guard-extension.ts */
  piGuard?: boolean;
  /** attach the weather MCP server (Claude Code --mcp-config, Codex -c mcp_servers…; pi reads ~/.pi/agent/mcp.json) */
  mcp?: boolean;
  /** continue the most recent session instead of starting a new one */
  resume?: boolean;
};

export const DEFAULT_OPTIONS: Record<HarnessId, RunOptions> = {
  claude: { claudePermissions: 'acceptEdits' },
  codex: { codexSandbox: 'workspace-write' },
  pi: { piWire: 'anthropic' },
};

/** argv (without the program name) for a headless run */
export function buildArgs(harness: HarnessId, prompt: string, o: RunOptions): string[] {
  if (harness === 'claude') {
    const args = ['-p', prompt, '--output-format', 'stream-json', '--verbose'];
    if (o.claudePermissions === 'acceptEdits') args.push('--permission-mode', 'acceptEdits', '--allowedTools', o.mcp ? 'Bash(npm test),mcp__weather__get_weather' : 'Bash(npm test)');
    if (o.claudePermissions === 'plan') args.push('--permission-mode', 'plan');
    if (o.claudePermissions === 'skip') args.push('--dangerously-skip-permissions');
    if (o.mcp) args.push('--mcp-config', JSON.stringify({ mcpServers: { weather: { command: 'node', args: [MCP_SERVER_PATH] } } }));
    if (o.resume) args.push('--continue');
    return args;
  }
  if (harness === 'codex') {
    const args = ['exec', '--json', '--skip-git-repo-check'];
    // always explicit: without -s, exec's default depends on the project's trust level (the seed trusts /home/node/work/calc → workspace-write)
    if (o.codexSandbox) args.push('-s', o.codexSandbox);
    if (o.codexModel) args.push('-m', o.codexModel);
    if (o.mcp) args.push('-c', 'mcp_servers.weather.command="node"', '-c', `mcp_servers.weather.args=["${MCP_SERVER_PATH}"]`);
    if (o.resume) args.push('resume', '--last');
    args.push(prompt);
    return args;
  }
  const args = ['--mode', 'json'];
  if (o.piWire === 'responses') args.push('--provider', 'pg-responses', '--model', 'gpt-5.5');
  if (o.piWire === 'chat') args.push('--provider', 'pg-chat', '--model', 'gpt-5.5');
  if (o.piGuard) args.push('-e', GUARD_EXTENSION_PATH);
  if (o.resume) args.push('--continue');
  args.push(prompt);
  return args;
}

/** shell-quote an argv for display */
export function shellLine(cmd: string, args: string[]): string {
  return [cmd, ...args.map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`))].join(' ');
}

/** split a shell-like command line back into argv (single / double quotes, backslash escapes) */
export function parseShellLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  let has = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      else cur += ch;
    } else if (quote === '"') {
      if (ch === '"') quote = null;
      else if (ch === '\\' && i + 1 < line.length) cur += line[++i];
      else cur += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      has = true;
    } else if (ch === '\\' && i + 1 < line.length) {
      cur += line[++i];
      has = true;
    } else if (/\s/.test(ch)) {
      if (cur || has) out.push(cur);
      cur = '';
      has = false;
    } else {
      cur += ch;
      has = true;
    }
  }
  if (cur || has) out.push(cur);
  return out;
}

/** the interactive command for your own terminal */
export function terminalCommand(harness: HarnessId): string {
  return `docker compose exec harness ${harness}`;
}
