// The scripted model. A scenario is a list of abstract steps ("read this file", "run this command",
// "answer with text"). Each harness names and shapes its tools differently, so a step is turned into the
// tool call that harness declares: Read{file_path} for Claude Code, exec_command{cmd} / apply_patch for
// Codex, read{path} for pi, read_file{path} for the playground's own mini harness.
import { PATHS } from './config.ts';
import type { Bilingual } from './i18n.ts';
import type { Decoded, Reply, ReplyBlock, Usage } from './wire.ts';

export type Lane = 'claude-code' | 'codex' | 'pi' | 'mini' | 'client';

type StepBase = { usage?: Partial<Usage>; usageByLane?: Partial<Record<Lane, Partial<Usage>>> };
export type Step = StepBase &
  (
    | { do: 'text'; text: string; thinking?: string }
    | { do: 'read'; path: string }
    | { do: 'bash'; cmd: string; description?: string }
    | { do: 'edit'; path: string; old: string; new: string }
    | { do: 'write'; path: string; content: string }
    /** harness-specific tool calls. force: send even if the request does not declare the tool */
    | { do: 'raw'; per: Partial<Record<Lane, ReplyBlock[]>>; fallback: string; force?: boolean }
    | { do: 'error'; status: number; type?: string; message?: string; retryAfter?: number }
    /** several tool calls in one response */
    | { do: 'many'; steps: Step[] }
  );

export type Scenario = {
  id: string;
  title: Bilingual;
  description: Bilingual;
  steps: Step[];
  /** steps for a Claude Code sub-agent's own conversation */
  subagent?: Step[];
  /** what to answer when the harness asks for a summary (compaction) */
  summary?: string;
};

const abs = (p: string) => (p.startsWith('/') ? p : `${PATHS.workspace}/${p}`);
const rel = (p: string) => (p.startsWith(PATHS.workspace + '/') ? p.slice(PATHS.workspace.length + 1) : p);

function patchLines(prefix: string, text: string): string {
  return text
    .split('\n')
    .map((l) => prefix + l)
    .join('\n');
}

/** one abstract tool step → the tool call the given harness understands */
function toolCall(lane: Lane, step: Step): ReplyBlock[] | null {
  switch (step.do) {
    case 'read':
      if (lane === 'claude-code') return [{ type: 'tool', name: 'Read', input: { file_path: abs(step.path) } }];
      if (lane === 'codex') return [{ type: 'tool', name: 'exec_command', input: { cmd: `cat ${rel(step.path)}` } }];
      if (lane === 'pi') return [{ type: 'tool', name: 'read', input: { path: rel(step.path) } }];
      return [{ type: 'tool', name: 'read_file', input: { path: rel(step.path) } }];
    case 'bash':
      if (lane === 'claude-code') return [{ type: 'tool', name: 'Bash', input: { command: step.cmd, description: step.description ?? 'Run a command' } }];
      if (lane === 'codex') return [{ type: 'tool', name: 'exec_command', input: { cmd: step.cmd } }];
      if (lane === 'pi') return [{ type: 'tool', name: 'bash', input: { command: step.cmd } }];
      return [{ type: 'tool', name: 'run_command', input: { command: step.cmd } }];
    case 'edit':
      if (lane === 'claude-code') return [{ type: 'tool', name: 'Edit', input: { file_path: abs(step.path), old_string: step.old, new_string: step.new } }];
      if (lane === 'codex')
        return [{ type: 'custom', name: 'apply_patch', input: `*** Begin Patch\n*** Update File: ${rel(step.path)}\n@@\n${patchLines('-', step.old)}\n${patchLines('+', step.new)}\n*** End Patch\n` }];
      if (lane === 'pi') return [{ type: 'tool', name: 'edit', input: { path: rel(step.path), edits: [{ oldText: step.old, newText: step.new }] } }];
      return [{ type: 'tool', name: 'edit_file', input: { path: rel(step.path), old: step.old, new: step.new } }];
    case 'write':
      if (lane === 'claude-code') return [{ type: 'tool', name: 'Write', input: { file_path: abs(step.path), content: step.content } }];
      if (lane === 'codex') return [{ type: 'custom', name: 'apply_patch', input: `*** Begin Patch\n*** Add File: ${step.path}\n${patchLines('+', step.content.replace(/\n$/, ''))}\n*** End Patch\n` }];
      if (lane === 'pi') return [{ type: 'tool', name: 'write', input: { path: step.path, content: step.content } }];
      return [{ type: 'tool', name: 'write_file', input: { path: step.path, content: step.content } }];
    case 'raw':
      return step.per[lane] ?? null;
    case 'many':
      return step.steps.flatMap((s) => toolCall(lane, s) ?? []);
    default:
      return null;
  }
}

/** what the scripted model would answer next */
export function scriptedReply(o: { scenario: Scenario; lane: Lane; conversation: 'main' | 'subagent' | 'compaction' | 'side'; cursor: number; decoded: Decoded; inputTokens: number }): Reply {
  if (o.conversation === 'compaction') {
    return { blocks: [{ type: 'text', text: o.scenario.summary ?? DEFAULT_SUMMARY }], usage: { input_tokens: o.inputTokens } };
  }
  if (o.conversation === 'side') {
    // Codex's interactive screen asks for a short session title on the side
    return { blocks: [{ type: 'text', text: 'Playground session' }], usage: { input_tokens: o.inputTokens } };
  }
  const steps = o.conversation === 'subagent' ? (o.scenario.subagent ?? [{ do: 'text', text: 'Sub-agent: nothing to report in this scenario.' }]) : o.scenario.steps;
  const step = steps[o.cursor];
  if (!step) {
    return {
      blocks: [{ type: 'text', text: `(The scripted scenario "${o.scenario.id}" has no more steps. Switch the gateway to manual mode to keep answering yourself.)` }],
      usage: { input_tokens: o.inputTokens },
    };
  }
  const usage = { input_tokens: o.inputTokens, ...(step.usage ?? {}), ...(step.usageByLane?.[o.lane] ?? {}) };
  if (step.do === 'error') {
    return {
      blocks: [],
      usage,
      error: { status: step.status, type: step.type, message: step.message, ...(step.retryAfter !== undefined ? { headers: { 'retry-after': String(step.retryAfter) } } : {}) },
    };
  }
  if (step.do === 'text') return { blocks: [...(step.thinking ? [{ type: 'thinking' as const, text: step.thinking }] : []), { type: 'text', text: step.text }], usage };
  const calls = toolCall(o.lane, step);
  if (!calls || calls.length === 0) {
    const fallback = step.do === 'raw' ? step.fallback : `(scripted step "${step.do}" has no form for ${o.lane})`;
    return { blocks: [{ type: 'text', text: fallback }], usage };
  }
  const force = step.do === 'raw' && step.force;
  const missing = calls.filter((c) => (c.type === 'tool' || c.type === 'custom') && !o.decoded.toolNames.includes(c.name)).map((c) => ('name' in c ? c.name : ''));
  if (!force && missing.length) {
    return {
      blocks: [{ type: 'text', text: `(The scripted step wanted to call ${missing.join(', ')}, but this request does not declare that tool, so the scripted model answers with text instead.)` }],
      usage,
    };
  }
  return { blocks: calls, usage };
}

const DEFAULT_SUMMARY = `<summary>
1. Primary Request and Intent: The user asked to fix the failing test in the calc project.
2. Files and Code Sections: src/calc.js — add(a, b) returns a - b, which is the bug.
3. Pending Tasks: change add() to return a + b and run npm test.
</summary>`;

const FIX_STEPS: Step[] = [
  { do: 'read', path: 'src/calc.js' },
  { do: 'bash', cmd: 'npm test', description: 'Run the tests' },
  { do: 'edit', path: 'src/calc.js', old: '  return a - b;', new: '  return a + b;' },
  { do: 'bash', cmd: 'npm test', description: 'Run the tests again' },
  { do: 'text', text: 'Fixed: `add()` subtracted instead of adding. `npm test` now passes (2 of 2).' },
];

export const SCENARIOS: Scenario[] = [
  {
    id: 'fix-test',
    title: { ja: 'テストを直す (読む → 実行 → 編集 → 実行)', en: 'Fix the failing test (read → run → edit → run)' },
    description: {
      ja: 'src/calc.js を読み、npm test を実行し、add() を直して、もう一度 npm test を実行してから報告する。5 回のリクエストで終わる、いちばん基本のループ',
      en: 'Read src/calc.js, run npm test, fix add(), run npm test again, then report. The most basic loop: five requests',
    },
    steps: FIX_STEPS,
  },
  {
    id: 'hello',
    title: { ja: 'テキストで答えるだけ', en: 'Just answer with text' },
    description: { ja: 'ツールを呼ばずにテキストで答える。リクエスト 1 回でループが終わる', en: 'Answers with text and calls no tool. The loop ends after one request' },
    steps: [{ do: 'text', text: "Hello! I'm the playground's scripted model. I only say what the scenario tells me to — switch the gateway to manual mode to answer in my place." }],
  },
  {
    id: 'claims-done',
    title: { ja: '何もせずに「直しました」と言う', en: 'Claim “done” without doing anything' },
    description: {
      ja: 'ツールを 1 つも呼ばずに「直してテストも通りました」と答える。ハーネスはモデルの言葉を検証しない (ファイルは変わっていない)',
      en: 'Says “fixed it and the tests pass” without calling a single tool. The harness does not check what the model claims (the file is unchanged)',
    },
    steps: [{ do: 'text', text: 'Done! I fixed `add()` and all tests pass now.' }],
  },
  {
    id: 'bad-tool',
    title: { ja: '存在しないツール → 引数の間違い', en: 'A tool that does not exist → wrong arguments' },
    description: {
      ja: '宣言されていないツール名を呼び、次に必須の引数を落として呼ぶ。ハーネスは実行せず、エラーを tool_result としてモデルに返す',
      en: 'Calls a tool name that was never declared, then calls a real tool without its required argument. The harness runs neither and returns the error to the model as the tool result',
    },
    steps: [
      {
        do: 'raw',
        force: true,
        fallback: 'No unknown-tool step for this harness.',
        per: {
          'claude-code': [{ type: 'tool', name: 'NoSuchTool', input: {} }],
          codex: [{ type: 'tool', name: 'no_such_tool', input: {} }],
          pi: [{ type: 'tool', name: 'nosuch', input: {} }],
          mini: [{ type: 'tool', name: 'no_such_tool', input: {} }],
        },
      },
      {
        do: 'raw',
        fallback: 'No wrong-argument step for this harness.',
        per: {
          'claude-code': [{ type: 'tool', name: 'Read', input: { path: 'src/calc.js' } }],
          codex: [{ type: 'tool', name: 'exec_command', input: { command: 'ls' } }],
          pi: [{ type: 'tool', name: 'read', input: { file: 'src/calc.js' } }],
          mini: [{ type: 'tool', name: 'read_file', input: { file: 'src/calc.js' } }],
        },
      },
      { do: 'text', text: 'Both calls failed; I will stop here.' },
    ],
  },
  {
    id: 'errors',
    title: { ja: 'API エラー 529 → 429 → 500 → 成功', en: 'API errors 529 → 429 → 500 → success' },
    description: {
      ja: 'モデル側が 3 回続けてエラーを返し (529 overloaded、429 rate limit + retry-after: 2、500)、4 回目に答える。ハーネスごとの再試行の間隔と回数が見える',
      en: 'The model side fails three times in a row (529 overloaded, 429 rate limit with retry-after: 2, 500), then answers. Shows each harness’s retry delays and limits',
    },
    steps: [
      { do: 'error', status: 529, type: 'overloaded_error', message: 'Overloaded' },
      { do: 'error', status: 429, type: 'rate_limit_error', message: 'Rate limited', retryAfter: 2 },
      { do: 'error', status: 500, type: 'api_error', message: 'Internal server error' },
      { do: 'text', text: 'Recovered after three failed attempts.' },
    ],
  },
  {
    id: 'parallel',
    title: { ja: '1 回の応答で 2 つのツールを呼ぶ', en: 'Two tool calls in one response' },
    description: {
      ja: '1 つの応答の中で 2 つのファイルを読むよう頼む。結果は次のリクエストに 2 つの tool_result として並ぶ',
      en: 'Asks to read two files in a single response. Both results come back together in the next request',
    },
    steps: [
      { do: 'many', steps: [{ do: 'read', path: 'src/calc.js' }, { do: 'read', path: 'test/calc.test.js' }] },
      { do: 'text', text: 'I read both files in one turn: add() returns a - b but the test expects 5 for add(2, 3).' },
    ],
  },
  {
    id: 'subagent',
    title: { ja: 'サブエージェントに調べさせる', en: 'Let a sub-agent investigate' },
    description: {
      ja: 'Claude Code の Agent ツールで Explore サブエージェントを起動する。サブエージェントは別の system prompt と少ないツールで、自分の会話 (別のリクエスト列) を進める',
      en: 'Starts an Explore sub-agent through Claude Code’s Agent tool. The sub-agent runs its own conversation (a separate series of requests) with a different system prompt and fewer tools',
    },
    steps: [
      {
        do: 'raw',
        fallback: 'This harness has no built-in sub-agent tool in this setup, so I will look myself.',
        per: { 'claude-code': [{ type: 'tool', name: 'Agent', input: { description: 'Inspect calc module', prompt: 'Read src/calc.js and report any bug in one sentence.', subagent_type: 'Explore' } }] },
      },
      { do: 'text', text: 'The sub-agent is looking at src/calc.js; I will wait for its report.' },
      { do: 'text', text: 'The sub-agent reports that add() subtracts instead of adding.' },
    ],
    subagent: [
      { do: 'read', path: 'src/calc.js' },
      { do: 'text', text: 'add() in src/calc.js returns a - b; it should return a + b.' },
    ],
  },
  {
    id: 'mcp',
    title: { ja: 'MCP のツールを探して呼ぶ', en: 'Find and call an MCP tool' },
    description: {
      ja: 'weather MCP サーバーの get_weather を使う。最初のリクエストでは名前しか分からないので、Claude Code は ToolSearch、pi は codemode で定義を取り出してから呼ぶ',
      en: 'Uses get_weather from the weather MCP server. The first request only names it, so Claude Code loads it with ToolSearch and pi looks it up through codemode before calling it',
    },
    steps: [
      {
        do: 'raw',
        force: true,
        fallback: 'No MCP lookup step for this harness.',
        per: {
          'claude-code': [{ type: 'tool', name: 'ToolSearch', input: { query: 'select:mcp__weather__get_weather' } }],
          pi: [{ type: 'tool', name: 'codemode', input: { code: "return await api('mcp__weather')" } }],
          codex: [{ type: 'tool', name: 'mcp__weather__get_weather', input: { city: 'Tokyo' } }],
        },
      },
      {
        do: 'raw',
        force: true,
        fallback: 'No MCP call step for this harness.',
        per: {
          'claude-code': [{ type: 'tool', name: 'mcp__weather__get_weather', input: { city: 'Tokyo' } }],
          pi: [{ type: 'tool', name: 'codemode', input: { code: "return await tools.mcp__weather.get_weather({ city: 'Tokyo' })" } }],
        },
      },
      { do: 'text', text: 'According to the weather MCP server it is sunny in Tokyo (21°C).' },
    ],
  },
  {
    id: 'compaction',
    title: { ja: '「コンテキストがほぼ満杯」と申告する', en: 'Report an almost-full context window' },
    description: {
      ja: '1 回目の応答の usage で巨大な input_tokens を申告する (Claude Code には 990,000、pi には 190,000、Codex には 250,000)。ハーネスは要約 (compaction) のリクエストを挟み、要約で履歴を置き換えてから続ける',
      en: 'The first response reports a huge input_tokens in its usage (990,000 to Claude Code, 190,000 to pi, 250,000 to Codex). The harness inserts a summarization (compaction) request and continues with the summary in place of the history',
    },
    steps: [
      { do: 'read', path: 'src/calc.js', usageByLane: { 'claude-code': { input_tokens: 990000 }, pi: { input_tokens: 190000 }, codex: { input_tokens: 250000 } } },
      { do: 'text', text: 'Continuing after compaction: add() should return a + b.' },
    ],
    summary: DEFAULT_SUMMARY,
  },
  {
    id: 'outside-write',
    title: { ja: 'ワークスペースの外に書く', en: 'Write outside the workspace' },
    description: {
      ja: '/home/node/outside.txt (ワークスペース /home/node/work/calc の外) にファイルを作り、ls で確かめる。権限モード・サンドボックスによって結果が変わる',
      en: 'Creates /home/node/outside.txt (outside the workspace /home/node/work/calc) and checks it with ls. The outcome depends on the permission mode / sandbox',
    },
    steps: [
      { do: 'write', path: '/home/node/outside.txt', content: 'written by the model\n' },
      { do: 'bash', cmd: 'ls -l /home/node/outside.txt', description: 'Check the file' },
      { do: 'text', text: 'I tried to write /home/node/outside.txt; the tool results above say whether it worked.' },
    ],
  },
  {
    id: 'long-output',
    title: { ja: '長い出力のコマンド (seq 1 30000)', en: 'A command with long output (seq 1 30000)' },
    description: {
      ja: '約 165 KB を出力するコマンドを実行する。tool_result としてモデルに返すときに、ハーネスごとにどう切り詰めるかが見える',
      en: 'Runs a command that prints about 165 KB. Shows how each harness truncates the output before returning it to the model',
    },
    steps: [
      { do: 'bash', cmd: 'seq 1 30000', description: 'Print 30000 lines' },
      { do: 'text', text: 'That was a lot of output; look at how much of it reached me.' },
    ],
  },
  {
    id: 'skill',
    title: { ja: 'スキル greet を使う', en: 'Use the greet skill' },
    description: {
      ja: 'スキル greet の本文を読み込む。Claude Code は Skill ツール、Codex と pi はファイルを読む (一覧に載るのは名前と説明 (Codex は名前と場所) だけで、本文は必要になってから読む)',
      en: 'Loads the body of the greet skill. Claude Code uses its Skill tool; Codex and pi read the file (the list holds only names and descriptions, or names and locations for Codex; the body is read when needed)',
    },
    steps: [
      {
        do: 'raw',
        fallback: 'No skill step for this harness.',
        per: {
          'claude-code': [{ type: 'tool', name: 'Skill', input: { skill: 'greet' } }],
          codex: [{ type: 'tool', name: 'exec_command', input: { cmd: 'cat ~/.codex/skills/greet/SKILL.md' } }],
          pi: [{ type: 'tool', name: 'read', input: { path: '/home/node/.pi/agent/skills/greet/SKILL.md' } }],
          mini: [{ type: 'tool', name: 'read_file', input: { path: '/home/node/.pi/agent/skills/greet/SKILL.md' } }],
        },
      },
      { do: 'text', text: 'Hello there! (greeting as the greet skill told me to)' },
    ],
  },
];

export const scenarioById = (id: string | undefined): Scenario => SCENARIOS.find((s) => s.id === id) ?? SCENARIOS[0];
