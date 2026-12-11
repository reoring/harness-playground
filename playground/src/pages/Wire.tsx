import { useMemo, useState, type ReactNode } from 'react';
import { HttpExchange } from '../components/HttpExchange';
import { ResultSummary } from '../components/ResultSummary';
import { RunConsole, type RunContext } from '../components/RunConsole';
import { Button, Callout, Expectation, Page, Related, Step } from '../components/ui';
import { config } from '../lib/config';
import { setGateway, useGateway } from '../lib/gateway';
import { HARNESSES, terminalCommand } from '../lib/harness';
import { t, tr, type Text } from '../lib/i18n';
import { WIRE_LABEL } from '../lib/llm';
import type { RequestSpec } from '../lib/http';
import { newRunId, useRunTrace } from '../lib/trace';

const PROMPT = 'Fix the failing test';
const READ_SCHEMA = { type: 'object', properties: { path: { type: 'string', description: 'File path relative to the repository' } }, required: ['path'] };
const READ_DESC = 'Read a file in the repository';
const json = (v: unknown) => JSON.stringify(v, null, 2);

const SPECS: Record<'anthropic' | 'responses' | 'chat', (stream: boolean) => RequestSpec> = {
  anthropic: (stream) => ({
    label: 'Anthropic Messages',
    method: 'POST',
    url: `${config.gatewayUrl}/anthropic/v1/messages`,
    mode: 'script',
    headers: [
      { key: 'content-type', value: 'application/json' },
      { key: 'anthropic-version', value: '2023-06-01' },
      { key: 'x-api-key', value: 'dummy' },
    ],
    body: json({
      model: 'claude-opus-5-5',
      max_tokens: 1024,
      stream,
      tools: [{ name: 'read_file', description: READ_DESC, input_schema: READ_SCHEMA }],
      messages: [{ role: 'user', content: PROMPT }],
    }),
  }),
  responses: (stream) => ({
    label: 'OpenAI Responses',
    method: 'POST',
    url: `${config.gatewayUrl}/openai/v1/responses`,
    mode: 'script',
    headers: [
      { key: 'content-type', value: 'application/json' },
      { key: 'authorization', value: 'Bearer dummy' },
    ],
    body: json({
      model: 'gpt-5.5',
      stream,
      tools: [{ type: 'function', name: 'read_file', description: READ_DESC, parameters: READ_SCHEMA }],
      input: [{ role: 'user', content: PROMPT }],
    }),
  }),
  chat: (stream) => ({
    label: 'OpenAI Chat Completions',
    method: 'POST',
    url: `${config.gatewayUrl}/openai/v1/chat/completions`,
    mode: 'script',
    headers: [
      { key: 'content-type', value: 'application/json' },
      { key: 'authorization', value: 'Bearer dummy' },
    ],
    body: json({
      model: 'gpt-5.5',
      stream,
      tools: [{ type: 'function', function: { name: 'read_file', description: READ_DESC, parameters: READ_SCHEMA } }],
      messages: [{ role: 'user', content: PROMPT }],
    }),
  }),
};

/** one hand-written request in one wire format, with its own run id (the script's position advances per run id) */
function FormatExchange({ format }: { format: keyof typeof SPECS }) {
  const [runId, setRunId] = useState(newRunId);
  const [stream, setStream] = useState(true);
  const spec = useMemo(() => SPECS[format](stream), [format, stream]);
  const sent = useRunTrace(runId).filter((e) => e.kind === 'incoming').length;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <label className="flex items-center gap-1.5 text-slate-700">
          <input type="checkbox" checked={stream} onChange={(e) => setStream(e.target.checked)} />
          <code>stream: true</code>
        </label>
        <span className="text-slate-500">
          {t(`この run id で送った回数: ${sent} (次は台本の ${sent + 1} 番目の答え)`, `Sent with this run id: ${sent} (the next answer is step ${sent + 1} of the script)`)}
        </span>
        <Button small variant="ghost" onClick={() => setRunId(newRunId())}>
          {t('新しい run id でやり直す', 'Start over with a new run id')}
        </Button>
      </div>
      <HttpExchange spec={spec} runId={runId} />
    </div>
  );
}

function ScenarioCheck() {
  const gateway = useGateway();
  if (gateway.scenario === 'fix-test') return null;
  const current = gateway.scenarios.find((s) => s.id === gateway.scenario);
  return (
    <Callout kind="warn">
      <div className="flex flex-wrap items-center gap-2">
        <span>
          {t(
            `手で送ったリクエストには、ヘッダーで選んだ台本のシナリオ (いまは「${current ? tr(current.title) : gateway.scenario}」) が答えます。下の説明は「テストを直す」のときのものです。`,
            `Hand-written requests are answered by the scripted scenario chosen in the header (now “${current ? tr(current.title) : gateway.scenario}”). The explanations below assume “Fix the failing test”.`,
          )}
        </span>
        <Button small variant="secondary" onClick={() => void setGateway({ scenario: 'fix-test' })}>
          {t('「テストを直す」にする', 'Use “Fix the failing test”')}
        </Button>
      </div>
    </Callout>
  );
}

/** an SSE event sequence, one event per line */
function Events({ items }: { items: string[] }) {
  return (
    <ol className="space-y-0.5 rounded-md bg-slate-50 p-2 font-mono text-[11px] text-slate-700">
      {items.map((x, i) => (
        <li key={i}>
          <span className="mr-2 text-slate-400">{i + 1}.</span>
          {x}
        </li>
      ))}
    </ol>
  );
}

type Compare = { aspect: Text; anthropic: string; responses: string; chat: string };

const COMPARE: Compare[] = [
  {
    aspect: { ja: 'ツールの定義', en: 'Tool definition' },
    anthropic: 'tools: [{name, description, input_schema}]',
    responses: "tools: [{type: 'function', name, description, parameters}]  (Codex apply_patch: {type: 'custom', format: grammar})",
    chat: "tools: [{type: 'function', function: {name, description, parameters}}]",
  },
  {
    aspect: { ja: 'ツール呼び出し (ストリーム)', en: 'Tool call (streamed)' },
    anthropic: 'content_block_start {type: tool_use, id, name, input: {}} + content_block_delta {input_json_delta, partial_json}',
    responses: 'output_item.added {type: function_call, call_id, name} + response.function_call_arguments.delta; custom_tool_call + response.custom_tool_call_input.delta (apply_patch)',
    chat: 'delta.tool_calls[{index, id, function: {name, arguments: ""}}], then tool_calls[{index, function: {arguments: "…"}}] deltas',
  },
  {
    aspect: { ja: '止まった理由', en: 'Why it stopped' },
    anthropic: 'message_delta.delta.stop_reason: "tool_use" | "end_turn" | "max_tokens"',
    responses: 'response.completed (response.status "completed"; a function_call item in output means “run it”)',
    chat: 'choices[0].finish_reason: "tool_calls" | "stop" | "length"',
  },
  {
    aspect: { ja: '結果の返し方 (次のリクエスト)', en: 'Result goes back as (next request)' },
    anthropic: "user message: content [{type: 'tool_result', tool_use_id, content, is_error}]",
    responses: "input item {type: 'function_call_output', call_id, output} / {type: 'custom_tool_call_output', call_id, output}",
    chat: "{role: 'tool', tool_call_id, content}",
  },
  {
    aspect: { ja: 'システムプロンプトの場所', en: 'Where the system prompt goes' },
    anthropic: 'top-level system (Claude Code also adds a role "system" message mid-conversation)',
    responses: 'instructions, or input items with role "developer" (Codex) / "system" (pi)',
    chat: 'messages[0] with role "system"',
  },
  {
    aspect: { ja: 'usage の名前', en: 'Usage field names' },
    anthropic: 'input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens (message_start; output_tokens again in message_delta)',
    responses: 'input_tokens, input_tokens_details.cached_tokens, output_tokens, output_tokens_details.reasoning_tokens, total_tokens (in response.completed)',
    chat: 'prompt_tokens, completion_tokens, total_tokens (a last chunk with choices: []; pi asks for it with stream_options.include_usage)',
  },
  {
    aspect: { ja: 'ストリームの終わり', en: 'End of the stream' },
    anthropic: 'event: message_stop',
    responses: 'event: response.completed',
    chat: 'data: [DONE]',
  },
];

function PiWireResult({ ctx }: { ctx: RunContext }) {
  if (!ctx.run || ctx.run.status === 'running' || ctx.calls.length === 0) return null;
  const first = ctx.calls[0];
  const wire = first.llm?.wire;
  const sizes = ctx.calls.map((c) => c.request?.body?.length ?? 0);
  const headers = Object.entries(first.request?.headers ?? {}).filter(([k]) => !['content-length', 'host', 'connection', 'accept-encoding'].includes(k));
  const tools = ctx.entries.filter((e) => e.kind === 'note' && e.to === 'tools').length;
  return (
    <div className="space-y-3">
      <ResultSummary
        ok={ctx.calls.length === 5 && ctx.run.exit?.code === 0}
        expectOk
        outcome={t(
          `${wire ? WIRE_LABEL[wire] : '?'}: LLM リクエスト ${ctx.calls.length} 回、ツール実行 ${tools} 回、サイズ ${sizes.map((s) => (s / 1000).toFixed(1)).join(' → ')} KB`,
          `${wire ? WIRE_LABEL[wire] : '?'}: ${ctx.calls.length} LLM requests, ${tools} tool executions, sizes ${sizes.map((s) => (s / 1000).toFixed(1)).join(' → ')} KB`,
        )}
      >
        {t(
          <>
            ループもツールも同じで、変わったのは封筒だけです。システムプロンプトは{' '}
            {wire === 'anthropic' ? <code>system</code> : wire === 'responses' ? <code>input[0] (role system)</code> : <code>messages[0] (role system)</code>} に入っていました。API を切り替えてもう一度実行し、「LLM リクエスト」タブで各リクエストの「生の HTTP」を比べてください。
          </>,
          <>
            Same loop, same tools; only the envelope changed. The system prompt went into{' '}
            {wire === 'anthropic' ? <code>system</code> : wire === 'responses' ? <code>input[0] (role system)</code> : <code>messages[0] (role system)</code>}. Switch the API, run again and compare the “Raw HTTP” view of the requests in the “LLM requests” tab.
          </>,
        )}
      </ResultSummary>
      <details className="text-xs">
        <summary className="cursor-pointer font-semibold text-slate-500 hover:text-slate-800">{t('pi が 1 回目に送ったヘッダー', 'Headers pi sent with the first request')}</summary>
        <table className="mt-1 w-full font-mono text-[11px]">
          <tbody>
            {headers.map(([k, v]) => (
              <tr key={k} className="border-b border-slate-100 align-top">
                <td className="py-0.5 pr-2 font-semibold whitespace-nowrap">{k}</td>
                <td className="py-0.5 break-all">{v}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}

type Who = { harness: 'claude' | 'codex' | 'pi'; wire: Text; endpoint: string; headers: string[] };

const WHO: Who[] = [
  {
    harness: 'claude',
    wire: { ja: 'Anthropic Messages だけ', en: 'Anthropic Messages only' },
    endpoint: 'POST /v1/messages?beta=true',
    headers: [
      'x-api-key',
      'user-agent: claude-cli/2.1.341 (external, sdk-cli)',
      'x-claude-code-session-id',
      'anthropic-beta: claude-code-20250219, interleaved-thinking-2025-05-14, context-management-2025-06-27, per-turn-control-2026-07-01, mid-conversation-tool-changes-2026-07-01, thinking-token-count-2026-05-13, advanced-tool-use-2025-11-20, effort-2025-11-24, thinking-display-updates-2026-08-18',
      'x-stainless-retry-count',
      'x-stainless-timeout: 600',
    ],
  },
  {
    harness: 'codex',
    wire: { ja: 'OpenAI Responses (config.toml の wire_api = "responses")', en: 'OpenAI Responses (wire_api = "responses" in config.toml)' },
    endpoint: 'POST /v1/responses',
    headers: ['authorization: Bearer <key>', 'accept: text/event-stream', 'originator: codex_exec', 'session-id', 'thread-id', 'x-codex-turn-metadata (JSON: sandbox, sandbox_mode …)', 'x-codex-beta-features: remote_compaction_v2'],
  },
  {
    harness: 'pi',
    wire: { ja: '3 つのどれでも (models.json の api: anthropic-messages / openai-responses / openai-completions)', en: 'Any of the three (api in models.json: anthropic-messages / openai-responses / openai-completions)' },
    endpoint: 'POST /v1/messages?beta=true · /v1/responses · /v1/chat/completions',
    headers: ['x-api-key (anthropic-messages)', 'user-agent', 'x-playground-run ("$PLAYGROUND_RUN_ID" in models.json)'],
  },
];

function Para({ children }: { children: ReactNode }) {
  return <p className="text-sm text-slate-600">{children}</p>;
}

export function Wire() {
  return (
    <Page
      title={t('ワイヤ形式とストリーミング', 'Wire formats and streaming')}
      lead={t(
        'ハーネスと LLM のあいだの会話は、3 つの API 形式 (Anthropic Messages、OpenAI Responses、OpenAI Chat Completions) のどれかで運ばれます。同じ「ファイルを読みたい」というツール呼び出しを 3 つの形式で手で送り、ストリーミングの各イベントを読みます。',
        'The conversation between a harness and the LLM travels in one of three API formats: Anthropic Messages, OpenAI Responses or OpenAI Chat Completions. Send the same “I want to read a file” exchange by hand in all three and read every streamed event.',
      )}
    >
      <Callout kind="info" title={t('このページの前提', 'What this page relies on')}>
        {t(
          <>
            ここで送るリクエストはゲートウェイの台本が答えます。手で送ったリクエストには、台本は最小のハーネス用のツール名 (<code>read_file</code>、<code>run_command</code>、<code>edit_file</code>、<code>write_file</code>) で答えるので、「テストを直す」の 1 回目の答えは <code>read_file {'{"path": "src/calc.js"}'}</code> の呼び出しです。台本の位置は run id ごとに進みます: 同じ id でもう一度送ると 2 番目の手順 (<code>run_command</code>) になり、リクエストがそのツールを宣言していないので台本はテキストで答えます (テキストのストリームが見られます)。ゲートウェイの組み立て方は公開されている API の形をまねたもので、確かめたのは「3 つのハーネスがそれを受け付けて動いた」ことです。
          </>,
          <>
            The gateway’s script answers the requests sent here. For hand-written requests it uses the minimal harness’s tool names (<code>read_file</code>, <code>run_command</code>, <code>edit_file</code>, <code>write_file</code>), so the first answer of “Fix the failing test” is a call to <code>read_file {'{"path": "src/calc.js"}'}</code>. The script’s position advances per run id: send again with the same id and you get step 2 (<code>run_command</code>), which your request does not declare, so the script answers with text (and you get to see a text stream). The gateway’s encoder is modeled on the public APIs; what was verified is that all three harnesses accepted it and worked.
          </>,
        )}
      </Callout>
      <ScenarioCheck />

      <Step n={1} title="Anthropic Messages (/v1/messages)">
        <Para>
          {t(
            <>
              Claude Code と、pi の <code>anthropic-messages</code> が使う形式です。ヘッダー <code>anthropic-version</code> と <code>x-api-key</code>、ボディの <code>tools[].input_schema</code> に注目してください。
            </>,
            <>
              The format of Claude Code and of pi’s <code>anthropic-messages</code>. Note the <code>anthropic-version</code> and <code>x-api-key</code> headers and <code>tools[].input_schema</code> in the body.
            </>,
          )}
        </Para>
        <Expectation ok>
          {t(
            '200 で text/event-stream が返る。イベントをつなぐと read_file の tool_use が 1 つになり、stop_reason は "tool_use"',
            '200 with text/event-stream. Put together, the events make one read_file tool_use, and stop_reason is "tool_use"',
          )}
        </Expectation>
        <FormatExchange format="anthropic" />
        <Events
          items={[
            'event: message_start   {message: {id, role: "assistant", content: [], usage}}',
            'event: ping',
            'event: content_block_start   {index: 0, content_block: {type: "tool_use", id, name: "read_file", input: {}}}',
            'event: content_block_delta   {index: 0, delta: {type: "input_json_delta", partial_json: "{\\"path\\":…"}}   × n',
            'event: content_block_stop   {index: 0}',
            'event: message_delta   {delta: {stop_reason: "tool_use"}, usage: {output_tokens}}',
            'event: message_stop',
          ]}
        />
        <Para>
          {t(
            <>
              引数の JSON は <code>partial_json</code> の断片として届き、クライアントは <code>content_block_stop</code> まで連結してから JSON として読みます。テキストなら <code>text_delta</code>、考えている途中なら <code>thinking_delta</code> が同じ枠で流れます。
            </>,
            <>
              The arguments arrive as <code>partial_json</code> fragments; the client concatenates them until <code>content_block_stop</code> and only then parses the JSON. Text would stream as <code>text_delta</code>, and thinking as <code>thinking_delta</code>, in the same frame.
            </>,
          )}
        </Para>
      </Step>

      <Step n={2} title="OpenAI Responses (/v1/responses)">
        <Para>
          {t(
            <>
              Codex と、pi の <code>openai-responses</code> が使う形式です。会話は <code>messages</code> ではなく <code>input</code> の項目の並びで、ツール呼び出しも結果も独立した項目になります。
            </>,
            <>
              The format of Codex and of pi’s <code>openai-responses</code>. The conversation is a list of <code>input</code> items rather than <code>messages</code>, and tool calls and results are items of their own.
            </>,
          )}
        </Para>
        <Expectation ok>
          {t(
            '200 で text/event-stream が返る。output に function_call の項目 (name "read_file"、arguments は JSON の文字列) が 1 つでき、最後は response.completed',
            '200 with text/event-stream. The output gets one function_call item (name "read_file", arguments as a JSON string), and the stream ends with response.completed',
          )}
        </Expectation>
        <FormatExchange format="responses" />
        <Events
          items={[
            'event: response.created   {response: {status: "in_progress", output: []}}',
            'event: response.in_progress',
            'event: response.output_item.added   {output_index: 0, item: {type: "function_call", call_id, name: "read_file", arguments: ""}}',
            'event: response.function_call_arguments.delta   {delta: "{\\"path\\":…"}   × n',
            'event: response.function_call_arguments.done   {arguments}',
            'event: response.output_item.done   {item}',
            'event: response.completed   {response: {status: "completed", output, usage}}',
          ]}
        />
        <Para>
          {t(
            <>
              どのイベントの <code>data</code> にも <code>type</code> と <code>sequence_number</code> が入ります。Codex の <code>apply_patch</code> は JSON ではなく差分の文字列を引数に取る <code>custom</code> ツールで、<code>custom_tool_call</code> の項目と <code>response.custom_tool_call_input.delta</code> で流れます。
            </>,
            <>
              Every event’s <code>data</code> carries <code>type</code> and <code>sequence_number</code>. Codex’s <code>apply_patch</code> is a <code>custom</code> tool that takes a patch string instead of JSON; it streams as a <code>custom_tool_call</code> item with <code>response.custom_tool_call_input.delta</code>.
            </>,
          )}
        </Para>
      </Step>

      <Step n={3} title="OpenAI Chat Completions (/v1/chat/completions)">
        <Para>
          {t(
            <>
              pi の <code>openai-completions</code> が使う、いちばん古い形式です。ツールの定義は <code>{"{type: 'function', function: {…}}"}</code> と 1 段深くなります。
            </>,
            <>
              The oldest of the three, used by pi’s <code>openai-completions</code>. Tool definitions are nested one level deeper: <code>{"{type: 'function', function: {…}}"}</code>.
            </>,
          )}
        </Para>
        <Expectation ok>
          {t(
            '200 で text/event-stream が返る。event: の行はなく、data: の chat.completion.chunk が続き、finish_reason "tool_calls" のあと data: [DONE] で終わる',
            '200 with text/event-stream. There are no event: lines, only data: chat.completion.chunk frames, ending with finish_reason "tool_calls" and then data: [DONE]',
          )}
        </Expectation>
        <FormatExchange format="chat" />
        <Events
          items={[
            'data: {object: "chat.completion.chunk", choices: [{delta: {role: "assistant", content: ""}}]}',
            'data: {choices: [{delta: {tool_calls: [{index: 0, id, type: "function", function: {name: "read_file", arguments: ""}}]}}]}',
            'data: {choices: [{delta: {tool_calls: [{index: 0, function: {arguments: "{\\"path\\":…"}}]}}]}   × n',
            'data: {choices: [{delta: {}, finish_reason: "tool_calls"}]}',
            'data: {choices: [], usage: {prompt_tokens, completion_tokens, total_tokens}}',
            'data: [DONE]',
          ]}
        />
        <Para>
          {t(
            <>
              複数のツール呼び出しは <code>tool_calls[].index</code> で見分けます。2 つ目以降の断片には名前も id もなく、index だけを頼りに連結します。
            </>,
            <>
              Several tool calls are told apart by <code>tool_calls[].index</code>: later fragments carry neither the name nor the id, only the index to append to.
            </>,
          )}
        </Para>
        <Callout kind="tip" title={t('ストリーミングをやめてみる', 'Turn streaming off')}>
          {t(
            <>
              どれか 1 つで <code>stream: true</code> のチェックを外して送ってください (台本の位置を戻すには「新しい run id でやり直す」)。ゲートウェイはストリーミングなしにも対応していて、答え全体が 1 つの JSON で返ります: Anthropic は <code>{'{type: "message", content: [tool_use…], stop_reason}'}</code>、Responses は <code>{'{object: "response", status: "completed", output}'}</code>、Chat は <code>{'{object: "chat.completion", choices: [{message: {tool_calls}}]}'}</code>。ハーネスがストリーミングを使うのは、長い答えを生成しながら画面に出せるからです。
            </>,
            <>
              Uncheck <code>stream: true</code> on one of them and send (use “Start over with a new run id” to rewind the script). The gateway supports non-streaming too, and the whole answer comes back as one JSON: Anthropic <code>{'{type: "message", content: [tool_use…], stop_reason}'}</code>, Responses <code>{'{object: "response", status: "completed", output}'}</code>, Chat <code>{'{object: "chat.completion", choices: [{message: {tool_calls}}]}'}</code>. Harnesses stream so they can show a long answer while it is being generated.
            </>,
          )}
        </Callout>
      </Step>

      <Step n={4} title={t('3 つの形式の対応表', 'The three formats side by side')}>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-left text-slate-500">
                <th className="py-1 pr-2" />
                <th className="py-1 pr-2">Anthropic Messages</th>
                <th className="py-1 pr-2">OpenAI Responses</th>
                <th className="py-1">Chat Completions</th>
              </tr>
            </thead>
            <tbody>
              {COMPARE.map((r) => (
                <tr key={r.aspect.en} className="border-b border-slate-100 align-top">
                  <td className="py-1.5 pr-2 font-semibold">{tr(r.aspect)}</td>
                  <td className="py-1.5 pr-2 font-mono text-[11px] break-words">{r.anthropic}</td>
                  <td className="py-1.5 pr-2 font-mono text-[11px] break-words">{r.responses}</td>
                  <td className="py-1.5 font-mono text-[11px] break-words">{r.chat}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Step>

      <Step n={5} title={t('同じ仕事を pi で 3 つの API に切り替えて', 'The same task through pi, in all three APIs')}>
        <Para>
          {t(
            <>
              pi は <code>~/.pi/agent/models.json</code> のプロバイダーごとに API を選べます (<code>playground</code> = anthropic-messages、<code>pg-responses</code> = openai-responses、<code>pg-chat</code> = openai-completions)。下の「API (ワイヤ形式)」を切り替えて 3 回実行してください。
            </>,
            <>
              pi picks the API per provider in <code>~/.pi/agent/models.json</code> (<code>playground</code> = anthropic-messages, <code>pg-responses</code> = openai-responses, <code>pg-chat</code> = openai-completions). Switch “API (wire format)” below and run three times.
            </>,
          )}
        </Para>
        <Expectation ok>
          {t(
            'どの API でも同じ 5 回のループ (読む → npm test → 直す → npm test → 報告) になる。anthropic-messages のリクエストは 5.6 KB から 7.2 KB へ増えた (実測)。Responses ではシステムプロンプトが input[0] (role system) に入り、prompt_cache_key、store false、max_output_tokens が付く。Chat では messages[0] (role system)、stream_options.include_usage、max_completion_tokens',
            'Every API gives the same five-request loop (read → npm test → fix → npm test → report). With anthropic-messages the requests grew from 5.6 KB to 7.2 KB (measured). With Responses the system prompt is input[0] (role system), plus prompt_cache_key, store false and max_output_tokens. With Chat it is messages[0] (role system), plus stream_options.include_usage and max_completion_tokens',
          )}
        </Expectation>
        <RunConsole harnesses={['pi']} controls={['piWire']}>
          {(ctx) => <PiWireResult ctx={ctx} />}
        </RunConsole>
      </Step>

      <Step n={6} title={t('どのハーネスが何を話すか、どんなヘッダーを付けるか', 'Who speaks what, with which headers')}>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-left text-slate-500">
                <th className="py-1 pr-2">{t('ハーネス', 'Harness')}</th>
                <th className="py-1 pr-2">{t('形式', 'Format')}</th>
                <th className="py-1 pr-2">{t('送り先', 'Endpoint')}</th>
                <th className="py-1">{t('主なヘッダー (実測)', 'Notable headers (measured)')}</th>
              </tr>
            </thead>
            <tbody>
              {WHO.map((w) => (
                <tr key={w.harness} className="border-b border-slate-100 align-top">
                  <td className="py-1.5 pr-2 font-semibold whitespace-nowrap">{HARNESSES[w.harness].name}</td>
                  <td className="py-1.5 pr-2">{tr(w.wire)}</td>
                  <td className="py-1.5 pr-2 font-mono text-[11px]">{w.endpoint}</td>
                  <td className="py-1.5 font-mono text-[11px] break-all">
                    <ul className="space-y-0.5">
                      {w.headers.map((h) => (
                        <li key={h}>{h}</li>
                      ))}
                    </ul>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Para>
          {t(
            <>
              <code>anthropic-beta</code> は、Claude Code が使う API の新しい機能 (名前のとおり interleaved-thinking、context-management、advanced-tool-use、effort など) を一覧で宣言するものです。ゲートウェイを自作するときは、こうしたヘッダーを上流に通すか、意味を理解して扱う必要があります。pi の実際の user-agent は上の pi の実行で「pi が 1 回目に送ったヘッダー」を開くと見られます。
            </>,
            <>
              <code>anthropic-beta</code> declares, as a list, the newer API features Claude Code relies on (as the names say: interleaved-thinking, context-management, advanced-tool-use, effort …). A gateway you build has to pass such headers upstream or understand what they mean. pi’s actual user-agent is under “Headers pi sent with the first request” in the pi run above.
            </>,
          )}
        </Para>
      </Step>

      <Callout kind="terminal" title={t('自分のターミナルで送る', 'Send it from your own terminal')}>
        {t(
          <>
            自分のターミナルでも同じ切り替えができます: <code>{terminalCommand('pi')} --provider pg-chat --model gpt-5.5</code> (または <code>pg-responses</code>) で pi を開いて何か頼むと、同じ会話が Chat Completions (または Responses) の形式で右の HTTP トレースに流れます。
          </>,
          <>
            You can switch the same way in your own terminal: open pi with <code>{terminalCommand('pi')} --provider pg-chat --model gpt-5.5</code> (or <code>pg-responses</code>) and ask something; the same conversation shows up in the Chat Completions (or Responses) format in the HTTP trace on the right.
          </>,
        )}
      </Callout>

      <Related
        links={[
          { to: '/loop', label: t('ループを 1 周ずつ見る', 'The loop, turn by turn'), why: t('このリクエストが 5 回繰り返される', 'these requests, five times over') },
          { to: '/tools', label: t('ツールの定義と結果', 'Tool definitions and results'), why: t('ハーネスごとのツールの形', 'each harness’s tool shapes') },
          { to: '/errors', label: t('API エラーと再試行', 'API errors and retries'), why: t('200 以外が返ったとき', 'when the answer is not a 200') },
          { to: '/mini', label: t('最小のハーネス', 'A minimal harness'), why: t('read_file を宣言しているハーネス', 'the harness that declares read_file') },
        ]}
      />
    </Page>
  );
}
