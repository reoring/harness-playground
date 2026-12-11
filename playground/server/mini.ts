// A minimal coding-agent harness, small enough to read in one sitting. It does what Claude Code, Codex and
// pi do at their core: send the conversation and the tool definitions to the model, run the tools the model
// asks for, append the results, and repeat until the model answers without a tool call.
// It talks to the same LLM gateway as the real harnesses (Anthropic Messages format) and runs its tools in
// the harness container through the runner, so its requests show up in the trace like theirs.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { config, PATHS } from './config.ts';
import { setRunOptions, type Mode } from './gateway.ts';
import { traceLabel } from './i18n.ts';
import { runnerApi } from './runs.ts';
import { addEntry } from './trace.ts';

// ── 1. The tools: a name, a description and a JSON schema for the model, and a function for us ──────────
type ToolDef = { name: string; description: string; input_schema: object; run: (input: Record<string, string>) => Promise<string> };

const TOOLS: ToolDef[] = [
  {
    name: 'read_file',
    description: 'Read a text file. Paths are relative to the project directory.',
    input_schema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    run: async ({ path }) => {
      const r = await runnerApi('GET', `/fs?path=${encodeURIComponent(path)}`);
      const file = r.json as { content?: string; error?: string };
      if (r.status !== 200) throw new Error(file.error ?? `cannot read ${path}`);
      return file.content ?? '';
    },
  },
  {
    name: 'run_command',
    description: 'Run a shell command in the project directory and return its exit code and output.',
    input_schema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
    run: async ({ command }) => {
      const r = (await runnerApi('POST', '/exec', { cmd: command, cwd: PATHS.workspace })).json as { code: number; stdout: string; stderr: string };
      return `exit code ${r.code}\n${r.stdout}${r.stderr}`.slice(0, 20000);
    },
  },
  {
    name: 'edit_file',
    description: 'Replace the exact text `old` with `new` in a file. `old` must appear exactly once.',
    input_schema: { type: 'object', properties: { path: { type: 'string' }, old: { type: 'string' }, new: { type: 'string' } }, required: ['path', 'old', 'new'] },
    run: async ({ path, old, new: replacement }) => {
      const content = await TOOLS[0].run({ path });
      const count = content.split(old).length - 1;
      if (count !== 1) throw new Error(`\`old\` appears ${count} times in ${path}; it must appear exactly once`);
      await runnerApi('PUT', `/fs?path=${encodeURIComponent(path)}`, { content: content.replace(old, replacement) });
      return `Edited ${path}`;
    },
  },
  {
    name: 'write_file',
    description: 'Create or overwrite a file with the given content.',
    input_schema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
    run: async ({ path, content }) => {
      await runnerApi('PUT', `/fs?path=${encodeURIComponent(path)}`, { content });
      return `Wrote ${content.length} characters to ${path}`;
    },
  },
];

export const DEFAULT_SYSTEM = 'You are a coding agent. You work in a small JavaScript project. Use the tools to inspect and change files and to run commands. When you are done, answer with a short summary.';

type Block = { type: 'text'; text: string } | { type: 'tool_use'; id: string; name: string; input: Record<string, string> } | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean };
type Message = { role: 'user' | 'assistant'; content: string | Block[] };

export type MiniOptions = { prompt: string; system?: string; tools?: string[]; maxTurns?: number; model?: string };

// ── 2. The loop ───────────────────────────────────────────────────────────────────────────────────────
async function agentLoop(runId: string, o: MiniOptions, messages: Message[]): Promise<string> {
  const tools = TOOLS.filter((t) => !o.tools || o.tools.includes(t.name));
  messages.push({ role: 'user', content: o.prompt });

  for (let turn = 0; turn < (o.maxTurns ?? 8); turn++) {
    // 2a. One request = the whole conversation so far + the tool definitions. The model keeps no state.
    const res = await fetch(`http://127.0.0.1:${config.gatewayPort}/anthropic/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': 'mini-dummy-key', 'user-agent': 'harness-playground-mini/1.0', 'x-playground-run': runId },
      body: JSON.stringify({
        model: o.model ?? 'claude-opus-5-5',
        max_tokens: 4096,
        system: o.system ?? DEFAULT_SYSTEM,
        tools: tools.map(({ name, description, input_schema }) => ({ name, description, input_schema })),
        messages,
      }),
    });
    if (!res.ok) return `stopped: the model API answered ${res.status} ${await res.text()}`; // a real harness would retry here
    const reply = (await res.json()) as { content: Block[]; stop_reason: string };
    messages.push({ role: 'assistant', content: reply.content });

    // 2b. No tool call → the model is done; its text is the answer.
    const calls = reply.content.filter((b): b is Extract<Block, { type: 'tool_use' }> => b.type === 'tool_use');
    if (calls.length === 0) return reply.content.map((b) => (b.type === 'text' ? b.text : '')).join('');

    // 2c. Run every requested tool and send the results back in one user message.
    const results: Block[] = [];
    for (const call of calls) {
      const tool = tools.find((t) => t.name === call.name);
      let content: string;
      let isError = false;
      try {
        if (!tool) throw new Error(`unknown tool: ${call.name}`);
        content = await tool.run(call.input);
      } catch (err) {
        content = `Error: ${err instanceof Error ? err.message : String(err)}`;
        isError = true;
      }
      addEntry({ runId, from: 'mini', to: 'tools', kind: 'note', ...traceLabel(`${call.name} ${JSON.stringify(call.input).slice(0, 60)}`, `${call.name} ${JSON.stringify(call.input).slice(0, 60)}`), object: { input: call.input, content, isError } });
      results.push({ type: 'tool_result', tool_use_id: call.id, content, ...(isError ? { is_error: true } : {}) });
    }
    messages.push({ role: 'user', content: results });
  }
  return `stopped after ${o.maxTurns ?? 8} turns`; // a guard every harness needs in some form
}

// ── 3. Plumbing for the playground UI (not part of the harness) ──────────────────────────────────────────
type MiniRun = { id: string; status: 'running' | 'done'; answer?: string; messages: Message[]; options: MiniOptions };
const miniRuns = new Map<string, MiniRun>();

export async function handleMini(method: string, pathname: string, body: Record<string, unknown>): Promise<{ status: number; body: unknown } | null> {
  if (method === 'GET' && pathname === '/api/mini/source') {
    return { status: 200, body: { source: await readFile(new URL(import.meta.url), 'utf8'), tools: TOOLS.map((t) => t.name), defaultSystem: DEFAULT_SYSTEM } };
  }
  if (method === 'POST' && pathname === '/api/mini/runs') {
    const options = body as MiniOptions & { scenario?: string; mode?: Mode };
    const run: MiniRun = { id: randomUUID(), status: 'running', messages: [], options };
    miniRuns.set(run.id, run);
    setRunOptions(run.id, { scenario: options.scenario, mode: options.mode });
    addEntry({ runId: run.id, from: 'you', to: 'mini', kind: 'note', ...traceLabel(`起動: mini "${options.prompt.slice(0, 60)}"`, `start: mini "${options.prompt.slice(0, 60)}"`) });
    void agentLoop(run.id, options, run.messages)
      .catch((err: unknown) => `crashed: ${err instanceof Error ? err.message : String(err)}`)
      .then((answer) => {
        run.status = 'done';
        run.answer = answer;
        addEntry({ runId: run.id, from: 'mini', to: 'you', kind: 'note', ...traceLabel(`終了: ${answer.slice(0, 80)}`, `done: ${answer.slice(0, 80)}`) });
      });
    return { status: 200, body: { id: run.id } };
  }
  const m = pathname.match(/^\/api\/mini\/runs\/([^/]+)$/);
  if (method === 'GET' && m) {
    const run = miniRuns.get(m[1]);
    return run ? { status: 200, body: run } : { status: 404, body: { error: 'no such run' } };
  }
  return null;
}
