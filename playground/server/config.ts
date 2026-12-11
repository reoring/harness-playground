import { fileURLToPath } from 'node:url';

const trimSlash = (s: string) => s.replace(/\/+$/, '');

export const config = {
  /** UI + API (published on 127.0.0.1) */
  port: Number(process.env.PORT ?? 3200),
  /** LLM gateway the harnesses talk to (only on the internal docker network) */
  gatewayPort: Number(process.env.GATEWAY_PORT ?? 4000),
  /** The playground's URL as the browser sees it */
  playgroundUrl: trimSlash(process.env.PLAYGROUND_URL ?? 'http://localhost:3200'),
  /** The gateway's URL as the harness container sees it (what the harnesses are configured with, and what the trace shows) */
  gatewayPublicUrl: trimSlash(process.env.GATEWAY_PUBLIC_URL ?? 'http://playground:4000'),
  /** The runner inside the harness container */
  runnerUrl: trimSlash(process.env.RUNNER_URL ?? 'http://harness:7070'),
  /** Real APIs for passthrough mode. Empty key = passthrough unavailable for that API */
  anthropicUpstream: trimSlash(process.env.ANTHROPIC_UPSTREAM_URL ?? 'https://api.anthropic.com'),
  openaiUpstream: trimSlash(process.env.OPENAI_UPSTREAM_URL ?? 'https://api.openai.com'),
  anthropicKey: process.env.ANTHROPIC_API_KEY ?? '',
  openaiKey: process.env.OPENAI_API_KEY ?? '',
  /** Optional: replace the model name the harness sends when relaying (e.g. pi's model id) */
  anthropicModelOverride: process.env.PASSTHROUGH_ANTHROPIC_MODEL ?? '',
  openaiModelOverride: process.env.PASSTHROUGH_OPENAI_MODEL ?? '',
  staticDir: process.env.STATIC_DIR ?? fileURLToPath(new URL('../dist', import.meta.url)),
};

/** Versions installed in harness/Dockerfile */
export const VERSIONS = { claude: '2.1.341', codex: '0.177.0', pi: '1.9.1' } as const;

/** Paths inside the harness container */
export const PATHS = {
  home: '/home/node',
  workspace: '/home/node/work/calc',
} as const;
