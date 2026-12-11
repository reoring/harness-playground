// Development: starts the playground server (3201) and Vite (3200) together.
// The harness container must be running (docker compose up -d harness) and reachable; see README (Development).
// The server reaches the runner at RUNNER_URL (default http://localhost:7070 in dev mode).
import { spawn } from 'node:child_process';

const backendPort = process.env.BACKEND_PORT ?? '3201';
const children = [
  spawn(process.execPath, ['--watch', 'server/index.ts'], {
    stdio: 'inherit',
    env: {
      ...process.env,
      PORT: backendPort,
      PLAYGROUND_URL: process.env.PLAYGROUND_URL ?? 'http://localhost:3200',
    },
  }),
  spawn('npx', ['vite'], { stdio: 'inherit', env: { ...process.env, BACKEND_PORT: backendPort } }),
];

const stop = () => children.forEach((c) => c.kill('SIGTERM'));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (const c of children) c.on('exit', stop);
