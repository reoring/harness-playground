// Files in the harness container (through the runner): the demo repository, the harnesses' config files and
// the session files they write. Paths are relative to the workspace (/home/node/work/calc) or start with ~/.
import { langHeader } from './i18n';

export type FileResult = { type: 'file'; path: string; size: number; mtime: number; truncated: boolean; content: string };
export type DirEntry = { name: string; type: 'dir' | 'file' | 'missing'; size: number; mtime: number };
export type DirResult = { type: 'dir'; path: string; entries: DirEntry[] };
export type SessionFile = { harness: 'claude' | 'codex' | 'pi'; path: string; size: number; mtime: number };

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...langHeader() },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json;
}

/** null when the path does not exist */
export async function readPath(path: string): Promise<FileResult | DirResult | null> {
  const res = await fetch(`/api/fs?path=${encodeURIComponent(path)}`, { headers: langHeader() });
  if (res.status === 404) return null;
  const json = (await res.json()) as FileResult | DirResult | { error: string };
  if (!res.ok || 'error' in json) throw new Error('error' in json ? json.error : `HTTP ${res.status}`);
  return json;
}

export async function readText(path: string): Promise<string | null> {
  const r = await readPath(path);
  return r && r.type === 'file' ? r.content : null;
}

export const writeFile = (path: string, content: string, executable = false) => call<{ ok: true }>('PUT', `/api/fs?path=${encodeURIComponent(path)}`, { content, executable });

export const deletePath = (path: string) => call<{ ok: true }>('DELETE', `/api/fs?path=${encodeURIComponent(path)}`);

export const exec = (cmd: string) => call<{ code: number | null; stdout: string; stderr: string }>('POST', '/api/exec', { cmd });

/** back to the seed: the demo repository, the harness config files, the session files */
export const resetHarness = (opts: { workspace?: boolean; config?: boolean; sessions?: boolean }) => call<{ reset: string[] }>('POST', '/api/reset', opts);

export const listSessions = () => call<SessionFile[]>('GET', '/api/sessions');

/** `git status --short` and `git diff` of the demo repository */
export async function gitDiff(): Promise<{ status: string; diff: string }> {
  const r = await exec('git status --short && echo "----" && git diff');
  const [status, ...rest] = r.stdout.split('----\n');
  return { status: status.trim(), diff: rest.join('----\n') };
}
