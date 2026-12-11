import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// npm run dev: Vite (3200) serves the UI and proxies /api to the playground server (3201).
const backend = `http://localhost:${process.env.BACKEND_PORT ?? 3201}`;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // a local learning tool: one bundle is fine
  build: { chunkSizeWarningLimit: 1024 },
  server: {
    port: 3200,
    strictPort: true,
    proxy: { '/api': backend },
  },
});
