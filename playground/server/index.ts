import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { config, PATHS, VERSIONS } from './config.ts';
import { answerPending, gatewaySettings, listPending, resetCursors, startGateway, updateSettings } from './gateway.ts';
import { setLangFromHeader, t } from './i18n.ts';
import { handleMini } from './mini.ts';
import { getRun, listRuns, runnerApi, startRun, stopRun, writeStdin, type Harness } from './runs.ts';
import { addEntry, clearEntries, listEntries, subscribe, type NewTraceEntry } from './trace.ts';
import type { Reply } from './wire.ts';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function serveStatic(res: ServerResponse, pathname: string) {
  const root = path.resolve(config.staticDir);
  let file = path.resolve(root, '.' + decodeURIComponent(pathname));
  if (!file.startsWith(root)) return sendJson(res, 404, { error: 'not found' });
  try {
    if ((await stat(file)).isDirectory()) file = path.join(file, 'index.html');
  } catch {
    // client-side routes (/loop, /tools …) get index.html
    file = path.join(root, 'index.html');
  }
  try {
    const data = await readFile(file);
    const isAsset = file.includes(`${path.sep}assets${path.sep}`);
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream', 'cache-control': isAsset ? 'public, max-age=31536000, immutable' : 'no-cache' });
    res.end(data);
  } catch {
    sendJson(res, 404, { error: t(`フロントエンドがビルドされていません (${root})。npm run build を実行してください`, `The frontend has not been built (${root}). Run npm run build`) });
  }
}

/** POST /api/send: a request written by hand in the UI, sent to the gateway as if a harness had sent it */
async function sendToGateway(input: { method?: string; url: string; headers?: Record<string, string>; body?: string; runId?: string; mode?: string }) {
  if (!input.url.startsWith(config.gatewayPublicUrl + '/')) {
    return { status: 400, body: { error: t(`送信先は LLM ゲートウェイ (${config.gatewayPublicUrl}) に限られます: ${input.url}`, `Requests may only go to the LLM gateway (${config.gatewayPublicUrl}): ${input.url}`) } };
  }
  const local = `http://127.0.0.1:${config.gatewayPort}${input.url.slice(config.gatewayPublicUrl.length)}`;
  const res = await fetch(local, {
    method: input.method ?? 'POST',
    headers: { ...(input.headers ?? {}), 'x-playground-from': 'you', 'x-playground-run': input.runId ?? 'manual', ...(input.mode ? { 'x-playground-mode': input.mode } : {}) },
    body: input.method === 'GET' ? undefined : input.body,
  });
  await res.text();
  const id = res.headers.get('x-playground-trace-id');
  const entry = listEntries().find((e) => e.id === id);
  return { status: 200, body: entry ?? { error: `gateway answered ${res.status} without a trace entry` } };
}

async function route(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const { pathname } = url;
  const method = req.method ?? 'GET';
  setLangFromHeader(req.headers['x-playground-lang']);

  if (!pathname.startsWith('/api/')) {
    if (method !== 'GET' && method !== 'HEAD') return sendJson(res, 405, { error: 'method not allowed' });
    return serveStatic(res, pathname);
  }

  const raw = method === 'GET' || method === 'HEAD' ? '' : await readBody(req);
  const json = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};

  switch (`${method} ${pathname}`) {
    case 'GET /api/config':
      return sendJson(res, 200, {
        playgroundUrl: config.playgroundUrl,
        gatewayUrl: config.gatewayPublicUrl,
        versions: VERSIONS,
        paths: PATHS,
        passthrough: { anthropic: !!config.anthropicKey, openai: !!config.openaiKey },
      });
    case 'GET /api/status': {
      const runner = await runnerApi('GET', '/health').then((r) => r.status === 200).catch(() => false);
      return sendJson(res, 200, { runner, gateway: true, mode: gatewaySettings().mode });
    }
    case 'POST /api/send': {
      const r = await sendToGateway(json as never);
      return sendJson(res, r.status, r.body);
    }
    case 'GET /api/trace':
      return sendJson(res, 200, { entries: listEntries() });
    case 'GET /api/trace/stream':
      return subscribe(res, [
        { event: 'settings', data: gatewaySettings() },
        { event: 'pending', data: listPending() },
        { event: 'runs', data: listRuns() },
      ]);
    case 'POST /api/trace': {
      const e = json as unknown as NewTraceEntry;
      return sendJson(res, 200, addEntry({ ...e, from: e.from || 'you', to: e.to || 'llm', kind: e.kind || 'note', label: e.label || '' }));
    }
    case 'DELETE /api/trace':
      clearEntries();
      return sendJson(res, 200, { cleared: true });
    case 'GET /api/gateway/settings':
      return sendJson(res, 200, gatewaySettings());
    case 'PUT /api/gateway/settings':
      return sendJson(res, 200, updateSettings(json));
    case 'POST /api/gateway/reset-cursors':
      resetCursors();
      return sendJson(res, 200, { ok: true });
    case 'GET /api/llm/pending':
      return sendJson(res, 200, listPending());
    case 'GET /api/runs':
      return sendJson(res, 200, listRuns());
    case 'POST /api/runs': {
      const run = await startRun(json as { harness: Harness; args: string[] });
      const { lines: _lines, ...rest } = run;
      return sendJson(res, run.status === 'failed' ? 502 : 200, rest);
    }
    case 'GET /api/sessions': {
      const r = await runnerApi('GET', '/sessions');
      return sendJson(res, r.status, r.json);
    }
    case 'POST /api/exec':
    case 'POST /api/reset': {
      const r = await runnerApi('POST', pathname.replace('/api', ''), json);
      return sendJson(res, r.status, r.json);
    }
  }

  if (pathname === '/api/fs') {
    const r = await runnerApi(method, `/fs${url.search}`, method === 'PUT' ? json : undefined);
    return sendJson(res, r.status, r.json);
  }

  const pend = pathname.match(/^\/api\/llm\/pending\/([^/]+)$/);
  if (pend && method === 'POST') {
    const reply = json.drop ? 'drop' : (json.reply as Reply);
    return answerPending(pend[1], reply) ? sendJson(res, 200, { ok: true }) : sendJson(res, 404, { error: t('この要求はもう待っていません', 'That request is no longer waiting') });
  }

  const run = pathname.match(/^\/api\/runs\/([^/]+)(\/stdin)?$/);
  if (run) {
    if (method === 'GET' && !run[2]) {
      const r = getRun(run[1]);
      return r ? sendJson(res, 200, r) : sendJson(res, 404, { error: 'no such run' });
    }
    if (method === 'DELETE' && !run[2]) return sendJson(res, 200, { ok: await stopRun(run[1]) });
    if (method === 'POST' && run[2]) return sendJson(res, 200, { ok: await writeStdin(run[1], String(json.text ?? ''), !!json.end) });
  }

  const mini = await handleMini(method, pathname, json);
  if (mini) return sendJson(res, mini.status, mini.body);

  return sendJson(res, 404, { error: 'not_found' });
}

const server = createServer((req, res) => {
  route(req, res).catch((err: unknown) => {
    const status = err instanceof Error && 'status' in err && typeof err.status === 'number' ? err.status : 500;
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[${req.method} ${req.url}]`, message);
    if (!res.headersSent) sendJson(res, status, { error: message });
    else res.end();
  });
});

server.listen(config.port, () => {
  console.log(`Harness Playground: ${config.playgroundUrl} (listening on :${config.port})`);
  console.log(`runner: ${config.runnerUrl}  passthrough keys: anthropic=${!!config.anthropicKey} openai=${!!config.openaiKey}`);
  startGateway();
});
