export type AppConfig = {
  playgroundUrl: string;
  /** the LLM gateway as the harness container sees it (http://playground:4000) */
  gatewayUrl: string;
  versions: { claude: string; codex: string; pi: string };
  paths: { home: string; workspace: string };
  /** whether a real API key is configured for passthrough mode */
  passthrough: { anthropic: boolean; openai: boolean };
};

/** /api/config, loaded by loadConfig() before the first render */
export const config: AppConfig = {
  playgroundUrl: '',
  gatewayUrl: 'http://playground:4000',
  versions: { claude: '', codex: '', pi: '' },
  paths: { home: '/home/node', workspace: '/home/node/work/calc' },
  passthrough: { anthropic: false, openai: false },
};

export async function loadConfig(): Promise<void> {
  const res = await fetch('/api/config');
  if (!res.ok) throw new Error(`/api/config → ${res.status}`);
  Object.assign(config, await res.json());
}
