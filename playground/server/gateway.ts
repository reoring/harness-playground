// The LLM gateway: every harness in the harness container is configured to send its model requests here
// (http://playground:4000/anthropic/v1/messages, /openai/v1/responses, /openai/v1/chat/completions).
// Each request is recorded in the trace and answered in one of three ways:
//   script       the scripted model (scenarios.ts) answers at once
//   manual       the request waits until you answer it in the UI ("You are the model")
//   passthrough  relayed to the real API with the key from .env (the harness only ever has a dummy key)
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { config } from './config.ts';
import { t, traceLabel } from './i18n.ts';
import { scenarioById, scriptedReply, SCENARIOS, type Lane } from './scenarios.ts';
import { addEntry, broadcast, headersOf, now, truncate, updateEntry, type LlmMeta, type TraceEntry } from './trace.ts';
import { decode, encode, frameText, replySummary, wireForPath, type Decoded, type Encoded, type Reply, type Wire } from './wire.ts';

export type Mode = 'script' | 'manual' | 'passthrough';
export type GatewaySettings = { mode: Mode; scenario: string; delayMs: number };

const settings: GatewaySettings = { mode: 'script', scenario: 'fix-test', delayMs: 8 };
/** per-run overrides set when the UI starts a run */
const runOptions = new Map<string, { mode?: Mode; scenario?: string }>();
/** how many requests each conversation of each run has made so far */
const cursors = new Map<string, number>();

type Json = Record<string, unknown>;

export type PendingInfo = {
  id: string;
  runId: string;
  lane: Lane | 'you';
  wire: Wire;
  conversation: LlmMeta['conversation'];
  turn: number;
  model: string;
  toolNames: string[];
  suggestion: Reply;
  createdAt: number;
};
type Pending = PendingInfo & { decoded: Decoded; resolve: (r: Reply | 'drop') => void };
const pending = new Map<string, Pending>();

export function gatewaySettings() {
  return { ...settings, passthrough: { anthropic: !!config.anthropicKey, openai: !!config.openaiKey }, scenarios: SCENARIOS.map((s) => ({ id: s.id, title: s.title, description: s.description })) };
}

export function updateSettings(patch: Partial<GatewaySettings>) {
  if (patch.mode && ['script', 'manual', 'passthrough'].includes(patch.mode)) settings.mode = patch.mode;
  if (typeof patch.scenario === 'string' && SCENARIOS.some((s) => s.id === patch.scenario)) {
    if (patch.scenario !== settings.scenario) resetCursors('interactive:');
    settings.scenario = patch.scenario;
  }
  if (typeof patch.delayMs === 'number' && patch.delayMs >= 0 && patch.delayMs <= 1000) settings.delayMs = patch.delayMs;
  broadcast('settings', gatewaySettings());
  return gatewaySettings();
}

export function resetCursors(prefix = '') {
  for (const k of [...cursors.keys()]) if (k.startsWith(prefix)) cursors.delete(k);
}

export function setRunOptions(runId: string, opts: { mode?: Mode; scenario?: string }) {
  runOptions.set(runId, opts);
  if (runOptions.size > 200) runOptions.delete(runOptions.keys().next().value!);
}

export function listPending(): PendingInfo[] {
  return [...pending.values()].map(({ decoded: _d, resolve: _r, ...info }) => info);
}

const emitPending = () => broadcast('pending', listPending());

export function answerPending(id: string, reply: Reply | 'drop'): boolean {
  const p = pending.get(id);
  if (!p) return false;
  pending.delete(id);
  emitPending();
  p.resolve(reply);
  return true;
}

function laneOf(req: IncomingMessage): Lane | 'you' {
  if (req.headers['x-playground-from'] === 'you') return 'you';
  const ua = String(req.headers['user-agent'] ?? '');
  if (ua.startsWith('claude-cli') || ua.startsWith('claude-code')) return 'claude-code';
  if (ua.startsWith('codex')) return 'codex';
  if (ua.startsWith('pi/')) return 'pi';
  if (ua.startsWith('harness-playground-mini')) return 'mini';
  return 'client';
}

function conversationOf(lane: string, wire: Wire, body: Json, decoded: Decoded): { conversation: LlmMeta['conversation']; key: string } {
  if (lane === 'you') return { conversation: 'manual-request', key: 'manual' };
  if (decoded.systemText.startsWith('You are a context summarization assistant')) return { conversation: 'compaction', key: 'compaction' };
  const list = wire === 'responses' ? body.input : body.messages;
  const last = Array.isArray(list) ? list[list.length - 1] : undefined;
  // Claude Code appends its summary instructions to the last user message; Codex sends a checkpoint request without tools
  const lastText = last ? JSON.stringify(last) : '';
  if (lastText.includes('Your task is to create a detailed summary of the conversation') || lastText.includes('You are performing a CONTEXT CHECKPOINT COMPACTION')) return { conversation: 'compaction', key: 'compaction' };
  if (decoded.lastUserText.startsWith('Generate a concise, single-line task title')) return { conversation: 'side', key: 'side' };
  if (decoded.systemText.includes('cc_is_subagent=true')) return { conversation: 'subagent', key: `subagent:${decoded.firstUserText.slice(0, 200)}` };
  return { conversation: 'main', key: 'main' };
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

function sleep(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

function convLabel(c: LlmMeta['conversation']): { ja: string; en: string } {
  if (c === 'subagent') return { ja: 'サブエージェントの', en: 'sub-agent ' };
  if (c === 'compaction') return { ja: '要約の', en: 'summary ' };
  if (c === 'side') return { ja: '脇の', en: 'side ' };
  if (c === 'manual-request') return { ja: '手で送った', en: 'hand-made ' };
  return { ja: '', en: '' };
}

function labelFor(meta: LlmMeta, state: 'waiting' | 'manual' | 'done', extra = '') {
  const c = convLabel(meta.conversation);
  const n = meta.turn + 1;
  if (state === 'manual') return traceLabel(`${c.ja}リクエスト #${n} (あなたの応答を待っています)`, `${c.en}request #${n} (waiting for your answer)`);
  if (state === 'waiting') return traceLabel(`${c.ja}リクエスト #${n} …`, `${c.en}request #${n} …`);
  return traceLabel(`${c.ja}リクエスト #${n} → ${extra}`, `${c.en}request #${n} → ${extra}`);
}

/** Write an encoded reply to the harness, frame by frame, and return the text that was sent */
async function writeReply(res: ServerResponse, enc: Encoded, entry: TraceEntry, closed: () => boolean): Promise<string> {
  res.writeHead(enc.status, enc.headers);
  if (!enc.frames) {
    const text = JSON.stringify(enc.json);
    res.end(text);
    return text;
  }
  let text = '';
  let lastFlush = performance.now();
  for (const f of enc.frames) {
    if (closed()) break;
    const s = frameText(f);
    res.write(s);
    text += s;
    if (performance.now() - lastFlush > 250) {
      lastFlush = performance.now();
      updateEntry(entry.id, { response: { status: enc.status, statusText: 'OK', headers: enc.headers, body: truncate(text) } });
    }
    if (settings.delayMs) await sleep(settings.delayMs);
  }
  res.end();
  return text;
}

/** usage and a one-line summary from a streamed (or JSON) upstream response */
function summarizeUpstream(wire: Wire, text: string): { summary: string; usage?: { input_tokens: number; output_tokens: number }; stopReason?: string } {
  const datas: Json[] = [];
  if (text.trimStart().startsWith('{')) {
    try {
      datas.push(JSON.parse(text) as Json);
    } catch {
      /* not JSON */
    }
  } else {
    for (const line of text.split('\n')) {
      if (!line.startsWith('data: ') || line === 'data: [DONE]') continue;
      try {
        datas.push(JSON.parse(line.slice(6)) as Json);
      } catch {
        /* partial line */
      }
    }
  }
  const parts: string[] = [];
  let input = 0;
  let output = 0;
  let stopReason: string | undefined;
  for (const d of datas) {
    const type = String(d.type ?? '');
    if (wire === 'anthropic') {
      const cb = d.content_block as Json | undefined;
      if (type === 'content_block_start' && cb) parts.push(cb.type === 'tool_use' ? `tool_use ${String(cb.name)}` : String(cb.type));
      const msg = d.message as Json | undefined;
      const u = (type === 'message_start' ? msg?.usage : d.usage) as Json | undefined;
      if (u?.input_tokens !== undefined) input = Number(u.input_tokens) + Number(u.cache_read_input_tokens ?? 0) + Number(u.cache_creation_input_tokens ?? 0);
      if (u?.output_tokens !== undefined) output = Number(u.output_tokens);
      const delta = d.delta as Json | undefined;
      if (delta?.stop_reason) stopReason = String(delta.stop_reason);
      if (type === 'message' && Array.isArray(d.content)) for (const b of d.content as Json[]) parts.push(b.type === 'tool_use' ? `tool_use ${String(b.name)}` : String(b.type));
    } else if (wire === 'responses') {
      const item = d.item as Json | undefined;
      if (type === 'response.output_item.added' && item) parts.push(item.type === 'function_call' || item.type === 'custom_tool_call' ? `${String(item.type)} ${String(item.name)}` : String(item.type));
      const r = (type === 'response.completed' ? d.response : type === 'response' ? d : undefined) as Json | undefined;
      const u = r?.usage as Json | undefined;
      if (u) {
        input = Number(u.input_tokens ?? 0);
        output = Number(u.output_tokens ?? 0);
      }
    } else {
      const choices = (d.choices as Json[] | undefined) ?? [];
      for (const ch of choices) {
        const delta = (ch.delta ?? ch.message) as Json | undefined;
        if (delta?.content && !parts.includes('text')) parts.push('text');
        for (const tc of (delta?.tool_calls as Json[] | undefined) ?? []) {
          const fn = tc.function as Json | undefined;
          if (fn?.name) parts.push(`tool_calls ${String(fn.name)}`);
        }
        if (ch.finish_reason) stopReason = String(ch.finish_reason);
      }
      const u = d.usage as Json | undefined;
      if (u) {
        input = Number(u.prompt_tokens ?? 0);
        output = Number(u.completion_tokens ?? 0);
      }
    }
  }
  return { summary: parts.join(' + ') || 'response', usage: input || output ? { input_tokens: input, output_tokens: output } : undefined, stopReason };
}

async function passthrough(req: IncomingMessage, res: ServerResponse, ctx: { wire: Wire; raw: string; body: Json; entry: TraceEntry; meta: LlmMeta; runId: string; closed: () => boolean }) {
  const isAnthropic = ctx.wire === 'anthropic';
  const key = isAnthropic ? config.anthropicKey : config.openaiKey;
  const url = new URL(req.url ?? '/', 'http://gateway');
  const path = url.pathname.replace(/^\/(anthropic|openai)/, '');
  const upstream = (isAnthropic ? config.anthropicUpstream : config.openaiUpstream) + path + url.search;
  if (!key) {
    const reply: Reply = {
      blocks: [],
      error: {
        status: 401,
        type: 'authentication_error',
        message: `harness-playground passthrough: set ${isAnthropic ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY'} in .env and recreate the playground container to relay to the real API`,
      },
    };
    const enc = encode(ctx.wire, decode(ctx.wire, ctx.body), reply);
    const text = await writeReply(res, enc, ctx.entry, ctx.closed);
    const meta = { ...ctx.meta, reply: enc.summary, stopReason: 'error' };
    updateEntry(ctx.entry.id, { streaming: false, durationMs: now() - ctx.entry.ts, response: { status: enc.status, statusText: 'Unauthorized', headers: enc.headers, body: text }, llm: meta, ...labelFor(meta, 'done', `401 (${t('API キー未設定', 'no API key')})`) });
    return;
  }
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (typeof v !== 'string') continue;
    if (['host', 'content-length', 'connection', 'x-api-key', 'authorization', 'accept-encoding'].includes(k) || k.startsWith('x-playground')) continue;
    headers[k] = v;
  }
  if (isAnthropic) headers['x-api-key'] = key;
  else headers.authorization = `Bearer ${key}`;
  headers['accept-encoding'] = 'identity';
  let body = ctx.raw;
  const override = isAnthropic ? config.anthropicModelOverride : config.openaiModelOverride;
  if (override) body = JSON.stringify({ ...ctx.body, model: override });
  const t0 = now();
  const upEntryBase = {
    runId: ctx.runId,
    from: 'llm',
    to: isAnthropic ? 'anthropic' : 'openai',
    kind: 'http' as const,
    ...traceLabel(`実際の API へ中継`, `relayed to the real API`),
    request: { method: 'POST', url: upstream, headers: { ...headers, ...(isAnthropic ? { 'x-api-key': '(from .env)' } : { authorization: 'Bearer (from .env)' }) }, body: truncate(body) },
  };
  let upRes: Response;
  try {
    upRes = await fetch(upstream, { method: 'POST', headers, body });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    addEntry({ ...upEntryBase, ts: t0, durationMs: now() - t0, error: message });
    const enc = encode(ctx.wire, decode(ctx.wire, ctx.body), { blocks: [], error: { status: 502, type: 'api_error', message: `harness-playground passthrough: ${message}` } });
    const text = await writeReply(res, enc, ctx.entry, ctx.closed);
    updateEntry(ctx.entry.id, { streaming: false, durationMs: now() - ctx.entry.ts, response: { status: 502, statusText: 'Bad Gateway', headers: enc.headers, body: text } });
    return;
  }
  const resHeaders = headersOf(upRes.headers);
  const forward: Record<string, string> = {};
  for (const [k, v] of Object.entries(resHeaders)) if (!['content-length', 'content-encoding', 'transfer-encoding', 'connection'].includes(k)) forward[k] = v;
  res.writeHead(upRes.status, forward);
  let text = '';
  const decoder = new TextDecoder();
  if (upRes.body) {
    for await (const chunk of upRes.body as unknown as AsyncIterable<Uint8Array>) {
      res.write(chunk);
      text += decoder.decode(chunk, { stream: true });
      if (ctx.closed()) break;
    }
  }
  res.end();
  const s = summarizeUpstream(ctx.wire, text);
  const response = { status: upRes.status, statusText: upRes.statusText, headers: resHeaders, body: truncate(text) };
  addEntry({ ...upEntryBase, ts: t0, durationMs: now() - t0, response });
  const meta: LlmMeta = { ...ctx.meta, reply: upRes.ok ? s.summary : `error ${upRes.status}`, stopReason: s.stopReason, usage: s.usage, upstream };
  updateEntry(ctx.entry.id, { streaming: false, durationMs: now() - ctx.entry.ts, response, llm: meta, ...labelFor(meta, 'done', meta.reply ?? '') });
}

async function handleLlm(req: IncomingMessage, res: ServerResponse, wire: Wire, raw: string) {
  let body: Json;
  try {
    body = raw ? (JSON.parse(raw) as Json) : {};
  } catch {
    return sendJson(res, 400, { error: { type: 'invalid_request_error', message: 'request body is not JSON' } });
  }
  const lane = laneOf(req);
  const runHeader = String(req.headers['x-playground-run'] ?? '').trim();
  // runs started from the UI send their id; your own terminal sessions send "interactive" (or nothing)
  const runId = runHeader && runHeader !== 'interactive' ? runHeader : `interactive:${lane}`;
  const opts = runOptions.get(runId) ?? {};
  const mode: Mode = lane === 'you' && req.headers['x-playground-mode'] ? (String(req.headers['x-playground-mode']) as Mode) : (opts.mode ?? settings.mode);
  const scenario = scenarioById(opts.scenario ?? settings.scenario);
  const decoded = decode(wire, body);
  const conv = conversationOf(lane, wire, body, decoded);
  const cursorKey = `${runId}|${conv.key}`;
  const turn = cursors.get(cursorKey) ?? 0;
  cursors.set(cursorKey, turn + 1);
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers[k] = v;
  const meta: LlmMeta = { wire, mode, conversation: conv.conversation, turn };
  const entry = addEntry({
    runId,
    from: lane,
    to: 'llm',
    kind: 'incoming',
    ...labelFor(meta, mode === 'manual' ? 'manual' : 'waiting'),
    request: { method: req.method ?? 'POST', url: config.gatewayPublicUrl + (req.url ?? ''), headers, body: truncate(raw) },
    streaming: true,
    llm: meta,
  });
  res.setHeader('x-playground-trace-id', entry.id);
  let closed = false;
  res.on('close', () => {
    closed = true;
    if (pending.has(entry.id)) {
      pending.delete(entry.id);
      emitPending();
      updateEntry(entry.id, { streaming: false, error: t('ハーネスが応答を待たずに接続を切りました', 'The harness closed the connection before you answered'), durationMs: now() - entry.ts });
    }
  });

  if (mode === 'passthrough') return passthrough(req, res, { wire, raw, body, entry, meta, runId, closed: () => closed });

  const inputTokens = Math.max(1, Math.round(raw.length / 4));
  const suggestion = scriptedReply({ scenario, lane: lane === 'you' ? 'mini' : lane, conversation: conv.conversation === 'manual-request' ? 'main' : conv.conversation, cursor: turn, decoded, inputTokens });
  let reply: Reply | 'drop' = suggestion;
  if (mode === 'manual') {
    const { promise, resolve } = Promise.withResolvers<Reply | 'drop'>();
    pending.set(entry.id, { id: entry.id, runId, lane, wire, conversation: conv.conversation, turn, model: decoded.model, toolNames: decoded.toolNames, suggestion, createdAt: Date.now(), decoded, resolve });
    emitPending();
    reply = await promise;
    if (closed) return;
  }
  if (reply === 'drop') {
    res.destroy();
    updateEntry(entry.id, { streaming: false, error: t('接続を切りました (あなたの操作)', 'Connection dropped (by you)'), durationMs: now() - entry.ts, ...labelFor(meta, 'done', t('接続を切断', 'connection dropped')) });
    return;
  }
  if (reply.usage?.input_tokens === undefined) reply = { ...reply, usage: { ...(reply.usage ?? {}), input_tokens: inputTokens } };
  const enc = encode(wire, decoded, reply);
  const text = await writeReply(res, enc, entry, () => closed);
  const done: LlmMeta = { ...meta, reply: replySummary(reply), stopReason: enc.stopReason, usage: { input_tokens: enc.usage.input_tokens, output_tokens: enc.usage.output_tokens } };
  updateEntry(entry.id, {
    streaming: false,
    durationMs: now() - entry.ts,
    response: { status: enc.status, statusText: enc.status === 200 ? 'OK' : 'Error', headers: enc.headers, body: truncate(text) },
    llm: done,
    ...labelFor(done, 'done', done.reply ?? ''),
  });
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

async function route(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://gateway');
  const raw = req.method === 'POST' ? await readBody(req) : '';
  const wire = req.method === 'POST' ? wireForPath(url.pathname) : null;
  if (wire) return handleLlm(req, res, wire, raw);
  if (req.method === 'POST' && url.pathname.endsWith('/v1/messages/count_tokens')) {
    addEntry({
      runId: String(req.headers['x-playground-run'] ?? '') || `interactive:${laneOf(req)}`,
      from: laneOf(req),
      to: 'llm',
      kind: 'incoming',
      ...traceLabel('トークン数を数える (count_tokens)', 'count tokens (count_tokens)'),
      request: { method: 'POST', url: config.gatewayPublicUrl + url.pathname, headers: {}, body: truncate(raw) },
      response: { status: 200, statusText: 'OK', headers: {}, body: JSON.stringify({ input_tokens: Math.round(raw.length / 4) }) },
    });
    return sendJson(res, 200, { input_tokens: Math.round(raw.length / 4) });
  }
  if (req.method === 'GET' && url.pathname.endsWith('/v1/models')) {
    return sendJson(res, 200, { object: 'list', data: [{ id: 'claude-opus-5-5', type: 'model', object: 'model' }, { id: 'gpt-5.5', object: 'model' }] });
  }
  if (req.method === 'GET' && url.pathname === '/health') return sendJson(res, 200, { ok: true, mode: settings.mode });
  addEntry({
    runId: `interactive:${laneOf(req)}`,
    from: laneOf(req),
    to: 'llm',
    kind: 'incoming',
    ...traceLabel(`未対応のパス ${url.pathname} (404)`, `unsupported path ${url.pathname} (404)`),
    request: { method: req.method ?? 'GET', url: config.gatewayPublicUrl + (req.url ?? ''), headers: Object.fromEntries(Object.entries(req.headers).filter(([, v]) => typeof v === 'string')) as Record<string, string>, body: truncate(raw) },
    response: { status: 404, statusText: 'Not Found', headers: {}, body: '{"error":{"type":"not_found_error","message":"harness-playground gateway: not found"}}' },
  });
  return sendJson(res, 404, { type: 'error', error: { type: 'not_found_error', message: 'harness-playground gateway: not found' } });
}

export function startGateway() {
  createServer((req, res) => {
    route(req, res).catch((err: unknown) => {
      console.error('[gateway]', err);
      if (!res.headersSent) sendJson(res, 500, { error: { type: 'api_error', message: err instanceof Error ? err.message : String(err) } });
      else res.end();
    });
  }).listen(config.gatewayPort, () => console.log(`LLM gateway listening on :${config.gatewayPort} (harnesses use ${config.gatewayPublicUrl})`));
}
