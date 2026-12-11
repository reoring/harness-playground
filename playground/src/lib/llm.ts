// Read an LLM request or response in any of the three wire formats as one common shape, so the pages can
// show "system prompt / tools / conversation" side by side for Claude Code (Anthropic Messages), Codex
// (OpenAI Responses) and pi (any of the three).
import type { TraceEntry, Wire } from './trace';

export type NormBlock =
  | { kind: 'text'; text: string; cache?: boolean }
  | { kind: 'thinking'; text: string }
  | { kind: 'tool_call'; name: string; id: string; input: unknown; custom?: boolean }
  | { kind: 'tool_result'; id: string; text: string; isError?: boolean; cache?: boolean }
  | { kind: 'other'; type: string; raw: unknown };

export type NormRole = 'system' | 'developer' | 'user' | 'assistant' | 'tool';
export type NormMessage = { index: number; role: NormRole; blocks: NormBlock[]; raw: unknown };
export type NormTool = { name: string; type: string; description: string; schema: unknown; deferred?: boolean; raw: unknown };

export type NormRequest = {
  wire: Wire;
  model: string;
  stream: boolean;
  /** top-level system prompt (Anthropic `system`, Responses `instructions`) */
  system: Array<{ text: string; cache?: boolean }>;
  tools: NormTool[];
  messages: NormMessage[];
  /** every other top-level field (max_tokens, thinking, reasoning, metadata …) */
  params: Record<string, unknown>;
  bytes: number;
};

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === 'string' ? v : v === undefined || v === null ? '' : JSON.stringify(v));

export const approxTokens = (chars: number) => Math.round(chars / 4);

function contentText(c: unknown): string {
  if (typeof c === 'string') return c;
  return arr(c)
    .map((b) => (isObj(b) ? (typeof b.text === 'string' ? b.text : JSON.stringify(b)) : String(b)))
    .join('\n');
}

function anthropicBlocks(content: unknown): NormBlock[] {
  if (typeof content === 'string') return [{ kind: 'text', text: content }];
  return arr(content).map((b): NormBlock => {
    if (!isObj(b)) return { kind: 'other', type: typeof b, raw: b };
    const cache = !!b.cache_control;
    if (b.type === 'text') return { kind: 'text', text: str(b.text), cache };
    if (b.type === 'thinking') return { kind: 'thinking', text: str(b.thinking) };
    if (b.type === 'tool_use') return { kind: 'tool_call', name: str(b.name), id: str(b.id), input: b.input };
    if (b.type === 'tool_result') return { kind: 'tool_result', id: str(b.tool_use_id), text: contentText(b.content), isError: b.is_error === true, cache };
    return { kind: 'other', type: str(b.type), raw: b };
  });
}

function parseArgs(s: unknown): unknown {
  if (typeof s !== 'string') return s;
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

export function normalizeRequest(wire: Wire, bodyText: string | undefined): NormRequest | null {
  if (!bodyText) return null;
  let body: Json;
  try {
    body = JSON.parse(bodyText) as Json;
  } catch {
    return null;
  }
  const known = new Set(['system', 'instructions', 'tools', 'messages', 'input', 'model', 'stream']);
  const params = Object.fromEntries(Object.entries(body).filter(([k]) => !known.has(k)));
  const tools: NormTool[] = arr(body.tools)
    .filter(isObj)
    .map((t) => {
      const fn = isObj(t.function) ? t.function : null;
      return {
        name: str(t.name) || str(fn?.name) || str(t.type),
        type: str(t.type) || 'function',
        description: str(t.description) || str(fn?.description),
        schema: t.input_schema ?? t.parameters ?? fn?.parameters ?? t.format ?? null,
        deferred: t.defer_loading === true,
        raw: t,
      };
    });
  const req: NormRequest = { wire, model: str(body.model), stream: body.stream === true, system: [], tools, messages: [], params, bytes: bodyText.length };

  if (wire === 'anthropic') {
    if (typeof body.system === 'string') req.system.push({ text: body.system });
    else for (const b of arr(body.system)) if (isObj(b)) req.system.push({ text: str(b.text), cache: !!b.cache_control });
    arr(body.messages).forEach((m, index) => {
      if (!isObj(m)) return;
      req.messages.push({ index, role: (str(m.role) || 'user') as NormRole, blocks: anthropicBlocks(m.content), raw: m });
    });
    return req;
  }

  if (wire === 'responses') {
    if (body.instructions) req.system.push({ text: str(body.instructions) });
    const input = typeof body.input === 'string' ? [{ type: 'message', role: 'user', content: body.input }] : arr(body.input);
    input.forEach((item, index) => {
      if (!isObj(item)) return;
      const type = str(item.type) || 'message';
      if (type === 'message') {
        const role = (str(item.role) || 'user') as NormRole;
        const blocks: NormBlock[] =
          typeof item.content === 'string'
            ? [{ kind: 'text', text: item.content }]
            : arr(item.content).map((c): NormBlock => (isObj(c) && typeof c.text === 'string' ? { kind: 'text', text: c.text } : { kind: 'other', type: isObj(c) ? str(c.type) : 'part', raw: c }));
        req.messages.push({ index, role, blocks, raw: item });
      } else if (type === 'function_call') {
        req.messages.push({ index, role: 'assistant', blocks: [{ kind: 'tool_call', name: str(item.name), id: str(item.call_id), input: parseArgs(item.arguments) }], raw: item });
      } else if (type === 'custom_tool_call') {
        req.messages.push({ index, role: 'assistant', blocks: [{ kind: 'tool_call', name: str(item.name), id: str(item.call_id), input: item.input, custom: true }], raw: item });
      } else if (type === 'function_call_output' || type === 'custom_tool_call_output') {
        req.messages.push({ index, role: 'tool', blocks: [{ kind: 'tool_result', id: str(item.call_id), text: contentText(item.output) }], raw: item });
      } else if (type === 'reasoning') {
        req.messages.push({ index, role: 'assistant', blocks: [{ kind: 'thinking', text: arr(item.summary).map((s) => (isObj(s) ? str(s.text) : '')).join('\n') || '(encrypted reasoning)' }], raw: item });
      } else {
        req.messages.push({ index, role: (str(item.role) || 'developer') as NormRole, blocks: [{ kind: 'other', type, raw: item }], raw: item });
      }
    });
    return req;
  }

  // chat completions
  arr(body.messages).forEach((m, index) => {
    if (!isObj(m)) return;
    const role = (str(m.role) || 'user') as NormRole;
    const blocks: NormBlock[] = [];
    if (role === 'tool') blocks.push({ kind: 'tool_result', id: str(m.tool_call_id), text: contentText(m.content) });
    else if (m.content) blocks.push(...(typeof m.content === 'string' ? [{ kind: 'text' as const, text: m.content }] : arr(m.content).map((c): NormBlock => (isObj(c) && typeof c.text === 'string' ? { kind: 'text', text: c.text, cache: !!c.cache_control } : { kind: 'other', type: 'part', raw: c }))));
    for (const tc of arr(m.tool_calls)) {
      if (!isObj(tc)) continue;
      const fn = isObj(tc.function) ? tc.function : {};
      blocks.push({ kind: 'tool_call', name: str(fn.name), id: str(tc.id), input: parseArgs(fn.arguments) });
    }
    req.messages.push({ index, role, blocks, raw: m });
  });
  return req;
}

/** system prompt as the model sees it: the top-level system plus system / developer messages anywhere in the conversation */
export function systemParts(req: NormRequest): Array<{ where: string; text: string; cache?: boolean }> {
  const parts: Array<{ where: string; text: string; cache?: boolean }> = req.system.map((s, i) => ({ where: req.wire === 'anthropic' ? `system[${i}]` : 'instructions', text: s.text, cache: s.cache }));
  for (const m of req.messages) {
    if (m.role !== 'system' && m.role !== 'developer') continue;
    m.blocks.forEach((b, i) => {
      if (b.kind === 'text') parts.push({ where: `${req.wire === 'anthropic' ? 'messages' : req.wire === 'responses' ? 'input' : 'messages'}[${m.index}] ${m.role}${m.blocks.length > 1 ? ` #${i}` : ''}`, text: b.text, cache: b.cache });
    });
  }
  return parts;
}

export const blockChars = (b: NormBlock): number =>
  b.kind === 'text' || b.kind === 'thinking' || b.kind === 'tool_result' ? b.text.length : b.kind === 'tool_call' ? JSON.stringify(b.input ?? '').length : JSON.stringify(b.raw ?? '').length;

export const toolChars = (t: NormTool): number => JSON.stringify(t.raw).length;

// ── responses (server-sent events or JSON)

export type SseEvent = { event?: string; data: unknown; raw: string };

export function parseSse(text: string): SseEvent[] {
  const out: SseEvent[] = [];
  for (const frame of text.split(/\n\n+/)) {
    if (!frame.trim()) continue;
    const event = frame.match(/^event: ?(.*)$/m)?.[1];
    const dataLines = [...frame.matchAll(/^data: ?(.*)$/gm)].map((m) => m[1]);
    if (!dataLines.length) continue;
    const dataText = dataLines.join('\n');
    let data: unknown = dataText;
    try {
      data = JSON.parse(dataText);
    } catch {
      // [DONE] and other plain text
    }
    out.push({ event, data, raw: frame });
  }
  return out;
}

export type NormResponse = { blocks: NormBlock[]; stopReason?: string; usage?: Record<string, unknown>; events: SseEvent[]; isStream: boolean };

/** rebuild the model's answer from what the gateway (or the real API) sent back */
export function normalizeResponse(wire: Wire, text: string | undefined): NormResponse | null {
  if (!text) return null;
  const trimmed = text.trimStart();
  if (trimmed.startsWith('{')) {
    let j: Json;
    try {
      j = JSON.parse(trimmed) as Json;
    } catch {
      return null;
    }
    if (wire === 'anthropic') return { blocks: anthropicBlocks(j.content), stopReason: str(j.stop_reason), usage: isObj(j.usage) ? j.usage : undefined, events: [], isStream: false };
    if (wire === 'responses') {
      const blocks = arr(j.output).flatMap((item): NormBlock[] => {
        if (!isObj(item)) return [];
        if (item.type === 'message') return arr(item.content).map((c) => ({ kind: 'text' as const, text: isObj(c) ? str(c.text) : '' }));
        if (item.type === 'function_call') return [{ kind: 'tool_call', name: str(item.name), id: str(item.call_id), input: parseArgs(item.arguments) }];
        if (item.type === 'custom_tool_call') return [{ kind: 'tool_call', name: str(item.name), id: str(item.call_id), input: item.input, custom: true }];
        return [{ kind: 'other', type: str(item.type), raw: item }];
      });
      return { blocks, usage: isObj(j.usage) ? j.usage : undefined, events: [], isStream: false };
    }
    const choice = isObj(arr(j.choices)[0]) ? (arr(j.choices)[0] as Json) : {};
    const msg = isObj(choice.message) ? choice.message : {};
    const blocks: NormBlock[] = [];
    if (msg.content) blocks.push({ kind: 'text', text: str(msg.content) });
    for (const tc of arr(msg.tool_calls)) if (isObj(tc) && isObj(tc.function)) blocks.push({ kind: 'tool_call', name: str(tc.function.name), id: str(tc.id), input: parseArgs(tc.function.arguments) });
    return { blocks, stopReason: str(choice.finish_reason), usage: isObj(j.usage) ? j.usage : undefined, events: [], isStream: false };
  }
  const events = parseSse(text);
  const blocks: NormBlock[] = [];
  let stopReason: string | undefined;
  let usage: Record<string, unknown> | undefined;
  if (wire === 'anthropic') {
    const partial = new Map<number, { type: string; text: string; name?: string; id?: string }>();
    for (const e of events) {
      if (!isObj(e.data)) continue;
      const d = e.data;
      if (d.type === 'message_start' && isObj(d.message) && isObj(d.message.usage)) usage = { ...d.message.usage };
      if (d.type === 'content_block_start' && isObj(d.content_block)) partial.set(Number(d.index), { type: str(d.content_block.type), text: str(d.content_block.text ?? ''), name: str(d.content_block.name), id: str(d.content_block.id) });
      if (d.type === 'content_block_delta' && isObj(d.delta)) {
        const p = partial.get(Number(d.index));
        if (p) p.text += str(d.delta.text ?? d.delta.thinking ?? d.delta.partial_json ?? '');
      }
      if (d.type === 'message_delta') {
        if (isObj(d.delta) && d.delta.stop_reason) stopReason = str(d.delta.stop_reason);
        if (isObj(d.usage)) usage = { ...(usage ?? {}), ...d.usage };
      }
    }
    for (const [, p] of [...partial.entries()].sort((a, b) => a[0] - b[0])) {
      if (p.type === 'text') blocks.push({ kind: 'text', text: p.text });
      else if (p.type === 'thinking') blocks.push({ kind: 'thinking', text: p.text });
      else if (p.type === 'tool_use') blocks.push({ kind: 'tool_call', name: p.name ?? '', id: p.id ?? '', input: parseArgs(p.text) });
      else blocks.push({ kind: 'other', type: p.type, raw: p });
    }
  } else if (wire === 'responses') {
    for (const e of events) {
      if (!isObj(e.data)) continue;
      const d = e.data;
      if (d.type === 'response.output_item.done' && isObj(d.item)) {
        const item = d.item;
        if (item.type === 'message') for (const c of arr(item.content)) blocks.push({ kind: 'text', text: isObj(c) ? str(c.text) : '' });
        else if (item.type === 'function_call') blocks.push({ kind: 'tool_call', name: str(item.name), id: str(item.call_id), input: parseArgs(item.arguments) });
        else if (item.type === 'custom_tool_call') blocks.push({ kind: 'tool_call', name: str(item.name), id: str(item.call_id), input: item.input, custom: true });
        else if (item.type === 'reasoning') blocks.push({ kind: 'thinking', text: arr(item.summary).map((s) => (isObj(s) ? str(s.text) : '')).join('\n') });
        else blocks.push({ kind: 'other', type: str(item.type), raw: item });
      }
      if (d.type === 'response.completed' && isObj(d.response)) {
        if (isObj(d.response.usage)) usage = d.response.usage;
        stopReason = str(d.response.status);
      }
    }
  } else {
    let textAcc = '';
    const calls = new Map<number, { id: string; name: string; args: string }>();
    for (const e of events) {
      if (!isObj(e.data)) continue;
      const d = e.data;
      if (isObj(d.usage)) usage = d.usage;
      const ch = arr(d.choices)[0];
      if (!isObj(ch)) continue;
      const delta = isObj(ch.delta) ? ch.delta : {};
      if (typeof delta.content === 'string') textAcc += delta.content;
      for (const tc of arr(delta.tool_calls)) {
        if (!isObj(tc)) continue;
        const i = Number(tc.index ?? 0);
        const fn = isObj(tc.function) ? tc.function : {};
        const cur = calls.get(i) ?? { id: '', name: '', args: '' };
        if (tc.id) cur.id = str(tc.id);
        if (fn.name) cur.name = str(fn.name);
        if (fn.arguments) cur.args += str(fn.arguments);
        calls.set(i, cur);
      }
      if (ch.finish_reason) stopReason = str(ch.finish_reason);
    }
    if (textAcc) blocks.push({ kind: 'text', text: textAcc });
    for (const [, c] of [...calls.entries()].sort((a, b) => a[0] - b[0])) blocks.push({ kind: 'tool_call', name: c.name, id: c.id, input: parseArgs(c.args) });
  }
  return { blocks, stopReason, usage, events, isStream: true };
}

export const normalizeEntry = (e: TraceEntry) => (e.llm ? normalizeRequest(e.llm.wire, e.request?.body) : null);
export const normalizeEntryResponse = (e: TraceEntry) => (e.llm ? normalizeResponse(e.llm.wire, e.response?.body) : null);

export const WIRE_LABEL: Record<Wire, string> = {
  anthropic: 'Anthropic Messages',
  responses: 'OpenAI Responses',
  chat: 'OpenAI Chat Completions',
};
