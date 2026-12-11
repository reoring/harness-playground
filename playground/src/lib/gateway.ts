import { useSyncExternalStore } from 'react';
import { langHeader, type Text } from './i18n';
import { onServerEvent, type GatewayMode, type LlmMeta, type Wire } from './trace';

// same shapes as server/wire.ts
export type ReplyBlock =
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'tool'; name: string; input: unknown; id?: string }
  | { type: 'custom'; name: string; input: string; id?: string };

export type Reply = {
  blocks: ReplyBlock[];
  stop?: 'end_turn' | 'tool_use' | 'max_tokens';
  usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
  error?: { status: number; type?: string; message?: string; headers?: Record<string, string> };
};

export type ScenarioInfo = { id: string; title: Text; description: Text };

export type GatewaySettings = {
  mode: GatewayMode;
  scenario: string;
  delayMs: number;
  passthrough: { anthropic: boolean; openai: boolean };
  scenarios: ScenarioInfo[];
};

/** a harness request waiting for you to answer (manual mode) */
export type PendingRequest = {
  id: string;
  runId: string;
  lane: string;
  wire: Wire;
  conversation: LlmMeta['conversation'];
  turn: number;
  model: string;
  toolNames: string[];
  /** what the scripted model would answer */
  suggestion: Reply;
  createdAt: number;
};

function store<T>(event: string, initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  let started = false;
  const subscribe = (cb: () => void) => {
    if (!started) {
      started = true;
      onServerEvent(event, (v) => {
        value = v as T;
        listeners.forEach((l) => l());
      });
    }
    listeners.add(cb);
    return () => listeners.delete(cb);
  };
  return { subscribe, get: () => value };
}

const settingsStore = store<GatewaySettings>('settings', { mode: 'script', scenario: 'fix-test', delayMs: 8, passthrough: { anthropic: false, openai: false }, scenarios: [] });
const pendingStore = store<PendingRequest[]>('pending', []);

export function useGateway(): GatewaySettings {
  return useSyncExternalStore(settingsStore.subscribe, settingsStore.get);
}

export function usePending(): PendingRequest[] {
  return useSyncExternalStore(pendingStore.subscribe, pendingStore.get);
}

export async function setGateway(patch: Partial<Pick<GatewaySettings, 'mode' | 'scenario' | 'delayMs'>>) {
  await fetch('/api/gateway/settings', { method: 'PUT', headers: { 'content-type': 'application/json', ...langHeader() }, body: JSON.stringify(patch) });
}

export async function answer(id: string, reply: Reply | 'drop') {
  const res = await fetch(`/api/llm/pending/${id}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...langHeader() },
    body: JSON.stringify(reply === 'drop' ? { drop: true } : { reply }),
  });
  if (!res.ok) throw new Error(((await res.json()) as { error?: string }).error ?? `HTTP ${res.status}`);
}

export const MODE_INFO: Record<GatewayMode, { label: Text; hint: Text }> = {
  script: {
    label: { ja: '台本', en: 'Script' },
    hint: { ja: '台本のモデル (シナリオ) がすぐに答える。API キー不要', en: 'The scripted model (a scenario) answers at once. No API key needed' },
  },
  manual: {
    label: { ja: '手動 (あなたがモデル)', en: 'Manual (you are the model)' },
    hint: { ja: 'リクエストはあなたが答えるまで待つ。答えは台本の案から編集できる', en: 'Each request waits until you answer it, starting from the script’s suggestion' },
  },
  passthrough: {
    label: { ja: '本物の API に中継', en: 'Relay to the real API' },
    hint: { ja: '.env の API キーで api.anthropic.com / api.openai.com に中継する (課金される)', en: 'Relays to api.anthropic.com / api.openai.com with the key from .env (billed)' },
  },
};
