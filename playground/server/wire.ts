// The three wire formats the harnesses speak, from the model's side:
//   anthropic  POST /v1/messages              (Claude Code, pi with api "anthropic-messages")
//   responses  POST /v1/responses             (Codex, pi with api "openai-responses")
//   chat       POST /v1/chat/completions      (pi with api "openai-completions")
// decode(): just enough of a request to drive the scripted model. encode(): a model reply as the
// server-sent events (or JSON) the real API would send.

export type Wire = 'anthropic' | 'responses' | 'chat';

export type ReplyBlock =
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string }
  /** a function-style tool call (tool_use / function_call / tool_calls) */
  | { type: 'tool'; name: string; input: unknown; id?: string }
  /** OpenAI Responses "custom" tool call with free-form input (Codex's apply_patch) */
  | { type: 'custom'; name: string; input: string; id?: string };

export type Usage = { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };

export type Reply = {
  blocks: ReplyBlock[];
  /** stop reason override (default: tool_use when there is a tool call, else end_turn) */
  stop?: 'end_turn' | 'tool_use' | 'max_tokens';
  usage?: Partial<Usage>;
  /** answer with an HTTP error instead of a message */
  error?: { status: number; type?: string; message?: string; headers?: Record<string, string> };
};

export type Decoded = {
  wire: Wire;
  model: string;
  stream: boolean;
  systemText: string;
  toolNames: string[];
  /** text of the last user message that is not only tool results */
  lastUserText: string;
  firstUserText: string;
  messageCount: number;
  /** a tool result was the last thing in the request */
  afterToolResult: boolean;
};

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  return arr(content)
    .map((b) => (isObj(b) ? str(b.text) || str(b.input_text) || str(b.output_text) : ''))
    .filter(Boolean)
    .join('\n');
}

export function wireForPath(pathname: string): Wire | null {
  if (/\/v1\/messages$/.test(pathname)) return 'anthropic';
  if (/\/v1\/responses$/.test(pathname)) return 'responses';
  if (/\/v1\/chat\/completions$/.test(pathname)) return 'chat';
  return null;
}

export function decode(wire: Wire, body: Json): Decoded {
  const model = str(body.model);
  const stream = body.stream === true;
  const tools = arr(body.tools).filter(isObj);
  const toolNames = tools.map((t) => str(t.name) || (isObj(t.function) ? str(t.function.name) : '') || str(t.type)).filter(Boolean);
  let systemText = '';
  let userTexts: string[] = [];
  let afterToolResult = false;
  let messageCount = 0;
  if (wire === 'anthropic') {
    systemText = typeof body.system === 'string' ? body.system : arr(body.system).map((b) => (isObj(b) ? str(b.text) : '')).join('\n');
    const messages = arr(body.messages).filter(isObj);
    messageCount = messages.length;
    for (const m of messages) {
      if (m.role !== 'user') continue;
      const blocks = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : arr(m.content).filter(isObj);
      const hasResult = blocks.some((b) => b.type === 'tool_result');
      if (!hasResult) userTexts.push(blocks.map((b) => str(b.text)).join('\n'));
    }
    const last = messages[messages.length - 1];
    afterToolResult = !!last && last.role === 'user' && arr(last.content).some((b) => isObj(b) && b.type === 'tool_result');
  } else if (wire === 'responses') {
    systemText = str(body.instructions);
    const input = typeof body.input === 'string' ? [{ type: 'message', role: 'user', content: body.input }] : arr(body.input).filter(isObj);
    messageCount = input.length;
    for (const item of input) {
      const type = str(item.type) || 'message';
      if (type === 'message' && (item.role === 'system' || item.role === 'developer')) systemText += '\n' + textOf(item.content);
      if (type === 'message' && item.role === 'user') userTexts.push(textOf(item.content));
    }
    const last = input[input.length - 1];
    afterToolResult = !!last && /_output$/.test(str(last.type));
  } else {
    const messages = arr(body.messages).filter(isObj);
    messageCount = messages.length;
    for (const m of messages) {
      if (m.role === 'system' || m.role === 'developer') systemText += '\n' + textOf(m.content);
      if (m.role === 'user') userTexts.push(textOf(m.content));
    }
    const last = messages[messages.length - 1];
    afterToolResult = !!last && last.role === 'tool';
  }
  userTexts = userTexts.filter((s) => s.trim());
  return {
    wire,
    model,
    stream,
    systemText,
    toolNames,
    lastUserText: userTexts[userTexts.length - 1] ?? '',
    firstUserText: userTexts[0] ?? '',
    messageCount,
    afterToolResult,
  };
}

/** chunk a string so the client sees a real stream */
function chunks(s: string, size: number): string[] {
  if (!s) return [''];
  const out: string[] = [];
  for (let i = 0; i < s.length; i += size) out.push(s.slice(i, i + size));
  return out;
}

export type Frame = { event?: string; data: string };

export type Encoded = { status: number; headers: Record<string, string>; frames?: Frame[]; json?: unknown; summary: string; stopReason: string; usage: Usage };

let counter = 0;
const rid = (prefix: string) => `${prefix}${Date.now().toString(36)}${(counter++).toString(36)}`;

export function replySummary(reply: Reply): string {
  if (reply.error) return `error ${reply.error.status}`;
  const parts = reply.blocks.map((b) => (b.type === 'tool' || b.type === 'custom' ? `${b.type === 'custom' ? 'custom_tool_call' : 'tool_use'} ${b.name}` : b.type));
  return parts.join(' + ') || 'empty';
}

function errorBody(wire: Wire, e: NonNullable<Reply['error']>): unknown {
  const type = e.type ?? (e.status === 429 ? 'rate_limit_error' : e.status === 529 ? 'overloaded_error' : e.status >= 500 ? 'api_error' : 'invalid_request_error');
  const message = e.message ?? (e.status === 429 ? 'Rate limited' : e.status === 529 ? 'Overloaded' : e.status >= 500 ? 'Internal server error' : 'Bad request');
  if (wire === 'anthropic') return { type: 'error', error: { type, message } };
  return { error: { type, code: type, message } };
}

export function encode(wire: Wire, decoded: Decoded, reply: Reply): Encoded {
  const hasTool = reply.blocks.some((b) => b.type === 'tool' || b.type === 'custom');
  const stopReason = reply.stop ?? (hasTool ? 'tool_use' : 'end_turn');
  const outChars = reply.blocks.reduce((n, b) => n + (b.type === 'tool' ? JSON.stringify(b.input).length : b.type === 'custom' ? b.input.length : b.text.length), 0);
  const usage: Usage = {
    input_tokens: reply.usage?.input_tokens ?? 0,
    output_tokens: reply.usage?.output_tokens ?? Math.max(1, Math.ceil(outChars / 4)),
    cache_read_input_tokens: reply.usage?.cache_read_input_tokens ?? 0,
    cache_creation_input_tokens: reply.usage?.cache_creation_input_tokens ?? 0,
  };
  const summary = replySummary(reply);
  if (reply.error) {
    return { status: reply.error.status, headers: { 'content-type': 'application/json', ...(reply.error.headers ?? {}) }, json: errorBody(wire, reply.error), summary, stopReason: 'error', usage };
  }
  const sse = { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' };
  const blocks = reply.blocks.map((b) => ({ ...b, id: 'id' in b && b.id ? b.id : undefined }));

  if (wire === 'anthropic') {
    const id = rid('msg_pg');
    const content = blocks.map((b) => {
      if (b.type === 'text') return { type: 'text', text: b.text };
      if (b.type === 'thinking') return { type: 'thinking', thinking: b.text, signature: '' };
      const toolId = b.id ?? rid('toolu_pg');
      b.id = toolId;
      return { type: 'tool_use', id: toolId, name: b.name, input: b.type === 'tool' ? b.input : { input: b.input } };
    });
    const message = { id, type: 'message', role: 'assistant', model: decoded.model, content, stop_reason: stopReason, stop_sequence: null, usage };
    if (!decoded.stream) return { status: 200, headers: { 'content-type': 'application/json' }, json: message, summary, stopReason, usage };
    const frames: Frame[] = [];
    const ev = (event: string, data: unknown) => frames.push({ event, data: JSON.stringify(data) });
    ev('message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null, usage: { ...usage, output_tokens: 1 } } });
    ev('ping', { type: 'ping' });
    content.forEach((c, index) => {
      if (c.type === 'text') {
        ev('content_block_start', { type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
        for (const part of chunks(String(c.text), 24)) ev('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'text_delta', text: part } });
      } else if (c.type === 'thinking') {
        ev('content_block_start', { type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } });
        for (const part of chunks(String(c.thinking), 24)) ev('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: part } });
        ev('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: '' } });
      } else {
        ev('content_block_start', { type: 'content_block_start', index, content_block: { type: 'tool_use', id: c.id, name: c.name, input: {} } });
        for (const part of chunks(JSON.stringify(c.input), 40)) ev('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: part } });
      }
      ev('content_block_stop', { type: 'content_block_stop', index });
    });
    ev('message_delta', { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: usage.output_tokens } });
    ev('message_stop', { type: 'message_stop' });
    return { status: 200, headers: sse, frames, summary, stopReason, usage };
  }

  if (wire === 'responses') {
    const id = rid('resp_pg');
    const created = Math.floor(Date.now() / 1000);
    const output = blocks.map((b) => {
      if (b.type === 'text') return { type: 'message', id: rid('msg_pg'), role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: b.text, annotations: [] }] };
      if (b.type === 'thinking') return { type: 'reasoning', id: rid('rs_pg'), summary: [{ type: 'summary_text', text: b.text }] };
      if (b.type === 'custom') return { type: 'custom_tool_call', id: rid('ctc_pg'), call_id: b.id ?? rid('call_pg'), name: b.name, input: b.input, status: 'completed' };
      return { type: 'function_call', id: rid('fc_pg'), call_id: b.id ?? rid('call_pg'), name: b.name, arguments: JSON.stringify(b.input), status: 'completed' };
    });
    const respUsage = {
      input_tokens: usage.input_tokens,
      input_tokens_details: { cached_tokens: usage.cache_read_input_tokens ?? 0 },
      output_tokens: usage.output_tokens,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: usage.input_tokens + usage.output_tokens,
    };
    const base = { id, object: 'response', created_at: created, model: decoded.model, status: 'in_progress', output: [] as unknown[] };
    const done = { ...base, status: 'completed', output, usage: respUsage };
    if (!decoded.stream) return { status: 200, headers: { 'content-type': 'application/json' }, json: done, summary, stopReason, usage };
    const frames: Frame[] = [];
    let seq = 0;
    const ev = (type: string, data: Json) => frames.push({ event: type, data: JSON.stringify({ type, sequence_number: seq++, ...data }) });
    ev('response.created', { response: base });
    ev('response.in_progress', { response: base });
    output.forEach((item, output_index) => {
      if (item.type === 'message') {
        const text = String((item.content as Array<{ text: string }>)[0].text);
        ev('response.output_item.added', { output_index, item: { ...item, status: 'in_progress', content: [] } });
        ev('response.content_part.added', { output_index, item_id: item.id, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } });
        for (const delta of chunks(text, 24)) ev('response.output_text.delta', { output_index, item_id: item.id, content_index: 0, delta });
        ev('response.output_text.done', { output_index, item_id: item.id, content_index: 0, text });
        ev('response.content_part.done', { output_index, item_id: item.id, content_index: 0, part: { type: 'output_text', text, annotations: [] } });
      } else if (item.type === 'reasoning') {
        const text = String((item.summary as Array<{ text: string }>)[0].text);
        ev('response.output_item.added', { output_index, item: { ...item, summary: [] } });
        ev('response.reasoning_summary_part.added', { output_index, item_id: item.id, summary_index: 0, part: { type: 'summary_text', text: '' } });
        for (const delta of chunks(text, 24)) ev('response.reasoning_summary_text.delta', { output_index, item_id: item.id, summary_index: 0, delta });
        ev('response.reasoning_summary_text.done', { output_index, item_id: item.id, summary_index: 0, text });
        ev('response.reasoning_summary_part.done', { output_index, item_id: item.id, summary_index: 0, part: { type: 'summary_text', text } });
      } else if (item.type === 'custom_tool_call') {
        ev('response.output_item.added', { output_index, item: { ...item, input: '', status: 'in_progress' } });
        for (const delta of chunks(String(item.input), 40)) ev('response.custom_tool_call_input.delta', { output_index, item_id: item.id, delta });
        ev('response.custom_tool_call_input.done', { output_index, item_id: item.id, input: item.input });
      } else {
        ev('response.output_item.added', { output_index, item: { ...item, arguments: '', status: 'in_progress' } });
        for (const delta of chunks(String(item.arguments), 40)) ev('response.function_call_arguments.delta', { output_index, item_id: item.id, delta });
        ev('response.function_call_arguments.done', { output_index, item_id: item.id, arguments: item.arguments });
      }
      ev('response.output_item.done', { output_index, item });
    });
    ev('response.completed', { response: done });
    return { status: 200, headers: sse, frames, summary, stopReason, usage };
  }

  // chat completions
  const id = rid('chatcmpl-pg');
  const created = Math.floor(Date.now() / 1000);
  const text = blocks.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('');
  const calls = blocks
    .filter((b) => b.type === 'tool' || b.type === 'custom')
    .map((b) => ({ id: b.id ?? rid('call_pg'), type: 'function', function: { name: (b as { name: string }).name, arguments: b.type === 'tool' ? JSON.stringify(b.input) : JSON.stringify({ input: (b as { input: string }).input }) } }));
  const finish = calls.length ? 'tool_calls' : stopReason === 'max_tokens' ? 'length' : 'stop';
  const chatUsage = { prompt_tokens: usage.input_tokens, completion_tokens: usage.output_tokens, total_tokens: usage.input_tokens + usage.output_tokens };
  if (!decoded.stream) {
    const message = { role: 'assistant', content: text || null, ...(calls.length ? { tool_calls: calls } : {}) };
    return { status: 200, headers: { 'content-type': 'application/json' }, json: { id, object: 'chat.completion', created, model: decoded.model, choices: [{ index: 0, message, finish_reason: finish }], usage: chatUsage }, summary, stopReason, usage };
  }
  const frames: Frame[] = [];
  const chunk = (delta: Json, finish_reason: string | null = null) =>
    frames.push({ data: JSON.stringify({ id, object: 'chat.completion.chunk', created, model: decoded.model, choices: [{ index: 0, delta, finish_reason }] }) });
  chunk({ role: 'assistant', content: '' });
  if (text) for (const part of chunks(text, 24)) chunk({ content: part });
  calls.forEach((c, index) => {
    chunk({ tool_calls: [{ index, id: c.id, type: 'function', function: { name: c.function.name, arguments: '' } }] });
    for (const part of chunks(c.function.arguments, 40)) chunk({ tool_calls: [{ index, function: { arguments: part } }] });
  });
  chunk({}, finish);
  frames.push({ data: JSON.stringify({ id, object: 'chat.completion.chunk', created, model: decoded.model, choices: [], usage: chatUsage }) });
  frames.push({ data: '[DONE]' });
  return { status: 200, headers: sse, frames, summary, stopReason, usage };
}

export function frameText(f: Frame): string {
  return `${f.event ? `event: ${f.event}\n` : ''}data: ${f.data}\n\n`;
}
