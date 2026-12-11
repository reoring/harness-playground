// Runner: a small HTTP service inside the harness container. The playground server (and only it: the
// container sits on an internal docker network) asks it to start claude / codex / pi, streams their
// stdout and stderr back, and reads or writes files under /home/node (workspace, configs, session files).
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const PORT = Number(process.env.RUNNER_PORT ?? 7070);
const HOME = process.env.HOME ?? '/home/node';
const SEED = process.env.SEED_DIR ?? '/opt/seed';
const WORKSPACE = path.join(HOME, 'work', 'calc');
const ALLOWED_COMMANDS = new Set(['claude', 'codex', 'pi', 'bash']);
const MAX_LINES = 4000;

type Line = { seq: number; ts: number; stream: 'stdout' | 'stderr'; text: string };
type Run = {
  id: string;
  cmd: string;
  args: string[];
  cwd: string;
  startedAt: number;
  child: ChildProcess;
  lines: Line[];
  exit?: { code: number | null; signal: string | null; at: number };
  listeners: Set<ServerResponse>;
};

const runs = new Map<string, Run>();

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

/** Only paths below $HOME. Relative paths are relative to the workspace. */
function safePath(p: string): string {
  const abs = path.resolve(WORKSPACE, p.replace(/^~(?=$|\/)/, HOME));
  if (abs !== HOME && !abs.startsWith(HOME + '/')) throw Object.assign(new Error(`path outside ${HOME}: ${p}`), { status: 400 });
  return abs;
}

function emit(run: Run, event: string, data: unknown) {
  const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const l of run.listeners) l.write(frame);
}

function pushLine(run: Run, stream: 'stdout' | 'stderr', text: string) {
  const line: Line = { seq: run.lines.length ? run.lines[run.lines.length - 1].seq + 1 : 0, ts: Date.now(), stream, text };
  run.lines.push(line);
  if (run.lines.length > MAX_LINES) run.lines.shift();
  emit(run, 'line', line);
}

/** Split a byte stream on LF only (JSONL from pi may contain U+2028 inside strings, see pi docs/json.md). */
function lineSplitter(onLine: (s: string) => void) {
  let buf = '';
  return {
    push(chunk: Buffer) {
      buf += chunk.toString('utf8');
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        onLine(buf.slice(0, i).replace(/\r$/, ''));
        buf = buf.slice(i + 1);
      }
    },
    end() {
      if (buf) onLine(buf);
      buf = '';
    },
  };
}

function startRun(input: { cmd: string; args?: string[]; env?: Record<string, string>; cwd?: string; stdin?: string; keepStdinOpen?: boolean }): Run {
  if (!ALLOWED_COMMANDS.has(input.cmd)) throw Object.assign(new Error(`command not allowed: ${input.cmd}`), { status: 400 });
  const args = (input.args ?? []).map(String);
  const cwd = safePath(input.cwd ?? WORKSPACE);
  const child = spawn(input.cmd, args, {
    cwd,
    env: { ...process.env, ...(input.env ?? {}), FORCE_COLOR: '0', NO_COLOR: '1' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const run: Run = { id: randomUUID(), cmd: input.cmd, args, cwd, startedAt: Date.now(), child, lines: [], listeners: new Set() };
  runs.set(run.id, run);
  // keep the 30 most recent runs
  if (runs.size > 30) {
    const oldest = [...runs.values()].filter((r) => r.exit).sort((a, b) => a.startedAt - b.startedAt)[0];
    if (oldest) runs.delete(oldest.id);
  }
  const out = lineSplitter((s) => pushLine(run, 'stdout', s));
  const err = lineSplitter((s) => pushLine(run, 'stderr', s));
  child.stdout!.on('data', (c: Buffer) => out.push(c));
  child.stderr!.on('data', (c: Buffer) => err.push(c));
  child.on('error', (e) => {
    pushLine(run, 'stderr', `[runner] ${e.message}`);
  });
  child.on('close', (code, signal) => {
    out.end();
    err.end();
    run.exit = { code, signal, at: Date.now() };
    emit(run, 'exit', run.exit);
    for (const l of run.listeners) l.end();
    run.listeners.clear();
  });
  if (input.stdin !== undefined) child.stdin!.write(input.stdin);
  // codex exec reads extra input from stdin until EOF ("Reading additional input from stdin..."): close it unless asked not to
  if (!input.keepStdinOpen) child.stdin!.end();
  return run;
}

const summary = (r: Run) => ({ id: r.id, cmd: r.cmd, args: r.args, cwd: r.cwd, startedAt: r.startedAt, exit: r.exit ?? null, pid: r.child.pid ?? null, lines: r.lines.length });

async function listDir(abs: string) {
  const names = await readdir(abs);
  const entries = await Promise.all(
    names.map(async (name) => {
      try {
        const s = await stat(path.join(abs, name));
        return { name, type: s.isDirectory() ? 'dir' : 'file', size: s.size, mtime: s.mtimeMs };
      } catch {
        return { name, type: 'missing', size: 0, mtime: 0 };
      }
    }),
  );
  return entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
}

function exec(cmd: string, cwd: string, timeoutMs = 30000): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const { promise, resolve } = Promise.withResolvers<{ code: number | null; stdout: string; stderr: string }>();
  const child = spawn('bash', ['-lc', cmd], { cwd, env: { ...process.env, NO_COLOR: '1' } });
  let stdout = '';
  let stderr = '';
  const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
  child.stdout.on('data', (c: Buffer) => (stdout += c.toString('utf8')));
  child.stderr.on('data', (c: Buffer) => (stderr += c.toString('utf8')));
  child.on('close', (code) => {
    clearTimeout(timer);
    resolve({ code, stdout: stdout.slice(0, 512 * 1024), stderr: stderr.slice(0, 64 * 1024) });
  });
  return promise;
}

/** Back to the seed: the demo repository (fresh git history) and/or the harness config files, and optionally the session files. */
async function reset(opts: { workspace?: boolean; config?: boolean; sessions?: boolean }) {
  const done: string[] = [];
  if (opts.workspace) {
    await rm(path.join(HOME, 'work'), { recursive: true, force: true });
    await mkdir(path.join(HOME, 'work'), { recursive: true });
    await cp(path.join(SEED, 'work'), path.join(HOME, 'work'), { recursive: true });
    await exec('git init -q -b main && git add -A && git -c user.name=playground -c user.email=playground@localhost commit -qm "Initial commit"', WORKSPACE);
    done.push('workspace');
  }
  if (opts.config) {
    // files the pages may add on top of the seed
    for (const p of ['.claude/settings.json', '.claude/skills', '.agents/skills', '.pi/agent/skills', '.pi/agent/mcp.json', '.pi/agent/extensions', '.pi/agent/settings.json', '.codex/config.toml', '.pi/agent/models.json', '.claude.json'])
      await rm(path.join(HOME, p), { recursive: true, force: true });
    // ~/.codex/skills/.system holds Codex's own built-in skills: keep it, remove what was added next to it
    const codexSkills = path.join(HOME, '.codex', 'skills');
    for (const name of await readdir(codexSkills).catch(() => [] as string[])) if (name !== '.system') await rm(path.join(codexSkills, name), { recursive: true, force: true });
    await cp(path.join(SEED, 'home'), HOME, { recursive: true });
    done.push('config');
  }
  if (opts.sessions) {
    for (const p of ['.claude/projects', '.codex/sessions', '.pi/agent/sessions', '.claude/todos', '.codex/history.jsonl'])
      await rm(path.join(HOME, p), { recursive: true, force: true });
    done.push('sessions');
  }
  return done;
}

/** Session files each harness writes, newest first */
async function sessions() {
  const roots: Array<{ harness: string; dir: string }> = [
    { harness: 'claude', dir: path.join(HOME, '.claude', 'projects') },
    { harness: 'codex', dir: path.join(HOME, '.codex', 'sessions') },
    { harness: 'pi', dir: path.join(HOME, '.pi', 'agent', 'sessions') },
  ];
  const out: Array<{ harness: string; path: string; size: number; mtime: number }> = [];
  async function walk(harness: string, dir: string, depth: number) {
    let names: string[] = [];
    try {
      names = await readdir(dir);
    } catch {
      return;
    }
    for (const name of names) {
      const p = path.join(dir, name);
      const s = await stat(p).catch(() => null);
      if (!s) continue;
      if (s.isDirectory() && depth < 5) await walk(harness, p, depth + 1);
      else if (s.isFile() && name.endsWith('.jsonl')) out.push({ harness, path: p, size: s.size, mtime: s.mtimeMs });
    }
  }
  for (const r of roots) await walk(r.harness, r.dir, 0);
  return out.sort((a, b) => b.mtime - a.mtime);
}

async function route(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://runner');
  const method = req.method ?? 'GET';
  const m = url.pathname.match(/^\/runs\/([^/]+)(\/events|\/stdin)?$/);

  if (method === 'GET' && url.pathname === '/health') return sendJson(res, 200, { ok: true, home: HOME, workspace: WORKSPACE });
  if (method === 'POST' && url.pathname === '/runs') {
    const body = await readBody(req);
    const run = startRun(body as never);
    return sendJson(res, 200, summary(run));
  }
  if (method === 'GET' && url.pathname === '/runs') return sendJson(res, 200, [...runs.values()].map(summary));
  if (m) {
    const run = runs.get(m[1]);
    if (!run) return sendJson(res, 404, { error: 'no such run' });
    if (method === 'GET' && m[2] === '/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      const since = Number(url.searchParams.get('since') ?? -1);
      for (const l of run.lines) if (l.seq > since) res.write(`event: line\ndata: ${JSON.stringify(l)}\n\n`);
      if (run.exit) {
        res.write(`event: exit\ndata: ${JSON.stringify(run.exit)}\n\n`);
        return res.end();
      }
      run.listeners.add(res);
      res.on('close', () => run.listeners.delete(res));
      return;
    }
    if (method === 'POST' && m[2] === '/stdin') {
      const body = await readBody(req);
      if (typeof body.text === 'string') run.child.stdin?.write(body.text);
      if (body.end) run.child.stdin?.end();
      return sendJson(res, 200, { ok: true });
    }
    if (method === 'DELETE' && !m[2]) {
      if (!run.exit) run.child.kill('SIGTERM');
      setTimeout(() => !run.exit && run.child.kill('SIGKILL'), 3000);
      return sendJson(res, 200, { ok: true });
    }
    if (method === 'GET' && !m[2]) return sendJson(res, 200, { ...summary(run), output: run.lines });
  }
  if (url.pathname === '/fs') {
    const p = safePath(url.searchParams.get('path') ?? '.');
    if (method === 'GET') {
      const s = await stat(p).catch(() => null);
      if (!s) return sendJson(res, 404, { error: 'not found', path: p });
      if (s.isDirectory()) return sendJson(res, 200, { type: 'dir', path: p, entries: await listDir(p) });
      const max = Number(url.searchParams.get('max') ?? 512 * 1024);
      const buf = await readFile(p);
      return sendJson(res, 200, { type: 'file', path: p, size: s.size, mtime: s.mtimeMs, truncated: buf.length > max, content: buf.subarray(0, max).toString('utf8') });
    }
    if (method === 'PUT') {
      const body = await readBody(req);
      await mkdir(path.dirname(p), { recursive: true });
      await writeFile(p, String(body.content ?? ''), { mode: body.executable ? 0o755 : 0o644 });
      return sendJson(res, 200, { ok: true, path: p });
    }
    if (method === 'DELETE') {
      await rm(p, { recursive: true, force: true });
      return sendJson(res, 200, { ok: true, path: p });
    }
  }
  if (method === 'POST' && url.pathname === '/exec') {
    const body = await readBody(req);
    return sendJson(res, 200, await exec(String(body.cmd ?? 'true'), safePath(String(body.cwd ?? WORKSPACE)), Number(body.timeoutMs ?? 30000)));
  }
  if (method === 'POST' && url.pathname === '/reset') {
    const body = await readBody(req);
    return sendJson(res, 200, { reset: await reset(body as never) });
  }
  if (method === 'GET' && url.pathname === '/sessions') return sendJson(res, 200, await sessions());
  return sendJson(res, 404, { error: 'not found' });
}

createServer((req, res) => {
  route(req, res).catch((err: unknown) => {
    const status = err instanceof Error && 'status' in err && typeof err.status === 'number' ? err.status : 500;
    if (!res.headersSent) sendJson(res, status, { error: err instanceof Error ? err.message : String(err) });
    else res.end();
  });
}).listen(PORT, async () => {
  // first start: no demo repository yet (the image only has an empty WORKDIR), so lay down the seed
  const fresh = !(await stat(path.join(WORKSPACE, '.git')).catch(() => null));
  if (fresh) await reset({ workspace: true, config: true });
  console.log(`runner listening on :${PORT} (workspace ${WORKSPACE}${fresh ? ', seeded' : ''})`);
});
