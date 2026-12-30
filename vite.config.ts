import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { toastOrigin } from './scripts/toast-origin.mjs';

// Dev only: `pnpm dev` serves src/ui with HMR and forwards the API to a Hive already running (run:headless or hive).
const API_ROUTES = ['/events', '/setup', '/ptys', '/tasks', '/config', '/signal', '/board', '/api'];
const HIVE_PORT = process.env.HIVE_PORT ?? '47821';
const page = (name: string): string => fileURLToPath(new URL(`./src/ui/${name}`, import.meta.url));

export default defineConfig({
  root: 'src/ui',
  base: './', // #1321: the start failure page loads from disk, where /assets/… is the disk's root
  plugins: [toastOrigin(), react(), tailwindcss()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src/ui', import.meta.url)) } },
  // Two pages: the dashboard (#552), which a detached window loads too, in window mode (?window=…), and the start failure window's (#1321).
  // They land under dist/src/ui, where express.static serves the first; tsc writes i18n.js, highlight.js and lib/*.js in the same dir
  build: { outDir: '../../dist/src/ui', emptyOutDir: false, rolldownOptions: { input: [page('index.html'), page('start-failure.html')] } },
  server: { proxy: Object.fromEntries(API_ROUTES.map((route) => [route, `http://127.0.0.1:${HIVE_PORT}`])) },
});
