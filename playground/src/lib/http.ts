import { langHeader } from './i18n';
import type { GatewayMode, TraceEntry } from './trace';

/** one editable header / parameter row */
export type Row = {
  key: string;
  value: string;
  /** false: left out (checkbox) */
  enabled?: boolean;
  /** explanation shown under the row */
  hint?: string;
};

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** a request written by hand in the UI and sent to the LLM gateway, as if a harness had sent it */
export type RequestSpec = {
  label: string;
  method: Method;
  /** must start with the gateway URL (http://playground:4000/…) */
  url: string;
  headers?: Row[];
  params?: Row[];
  body?: string;
  /** answer this request with the script (default: the gateway's current mode) or wait for you (manual) */
  mode?: GatewayMode;
};

export type BuiltRequest = { method: string; url: string; headers: Record<string, string>; body?: string };

const active = (rows: Row[] | undefined) => (rows ?? []).filter((r) => r.enabled !== false && r.key);

export function buildRequest(spec: RequestSpec): BuiltRequest {
  const headers = Object.fromEntries(active(spec.headers).map((r) => [r.key, r.value]));
  const query = new URLSearchParams(active(spec.params).map((r) => [r.key, r.value])).toString();
  const url = query ? `${spec.url}${spec.url.includes('?') ? '&' : '?'}${query}` : spec.url;
  return { method: spec.method, url, headers, ...(spec.method !== 'GET' && spec.body !== undefined ? { body: spec.body } : {}) };
}

/** send through the playground server to the gateway; the result is also in the trace */
export async function send(spec: RequestSpec, runId?: string): Promise<TraceEntry> {
  const built = buildRequest(spec);
  const res = await fetch('/api/send', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...langHeader() },
    body: JSON.stringify({ ...built, runId, mode: spec.mode }),
  });
  const json = (await res.json()) as TraceEntry & { error?: string };
  if (!res.ok || !json.id) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json;
}

/** the response body as JSON (undefined when it is not JSON) */
export function responseJson<T = Record<string, unknown>>(entry: TraceEntry | null | undefined): T | undefined {
  const body = entry?.response?.body;
  if (!body) return undefined;
  try {
    return JSON.parse(body) as T;
  } catch {
    return undefined;
  }
}
