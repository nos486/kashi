import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In development the LAN server runs on :8080 and Vite proxies API, media and
// WebSocket traffic to it, so the app behaves exactly like in production.
const target = process.env.KASHI_DEV_SERVER ?? 'http://localhost:8080';

// Shown in the app so we can tell which version a screen runs (Cloudflare Pages sets the commit).
const build = (process.env.CF_PAGES_COMMIT_SHA ?? process.env.KASHI_BUILD ?? 'dev').slice(0, 7);

export default defineConfig({
  plugins: [react()],
  define: { __KASHI_BUILD__: JSON.stringify(build) },
  server: {
    host: true,
    port: 5173,
    proxy: {
      '/api': target,
      '/media': target,
      '/ws': { target, ws: true },
    },
  },
});
