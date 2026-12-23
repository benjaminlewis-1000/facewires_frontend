import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ command }) => ({
  plugins: [react()],
  // Prod builds drop console.log/console.debug calls (AUDIT.md E5): the app
  // logs heavily - whole people lists, every API response - and every logged
  // object stays reachable from devtools, so memory grew over a long session.
  // console.info/warn/error are kept; anything meant to be seen in prod (a
  // diagnostic) should use console.warn. Dev and tests keep everything.
  esbuild: command === 'build' ? { pure: ['console.log', 'console.debug'] } : undefined,
  server: {
    port: 3000,
    host: true,
    // This replaces CHOKIDAR_USEPOLLING for Vite
    watch: {
      usePolling: true,
    },
    // Vite 5.4.x added DNS-rebinding protection: by default it only
    // accepts requests whose Host header is localhost/127.0.0.1/an IP,
    // rejecting anything else with a plain-text "Blocked request" page -
    // including the real domain this dev server is actually reached
    // through (facewire_dev.exploretheworld.tech, proxied in from
    // outside the container). Explicitly allowlisting it here restores
    // the pre-5.4 behavior for these known-safe hosts, without disabling
    // the protection outright (`true`). facewire.exploretheworld.tech
    // (prod) is included too per the user, though it's not actually
    // needed today - Dockerfile.prod never runs this dev server at all,
    // it does a one-time `vite build` and serves the static output with
    // the separate `serve` npm package instead - only harmless to have
    // listed here in case that ever changes.
    allowedHosts: ['facewire_dev.exploretheworld.tech', 'facewire.exploretheworld.tech'],
  },
  // Vitest (npm test). jsdom stands in for the browser; API calls are
  // faked per-test with axios-mock-adapter on the shared axiosInstance, so
  // no test ever reaches the real backend. Dockerfile.prod runs this before
  // building, so a failing test blocks a prod deploy.
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.js'],
    include: ['src/**/*.test.{js,jsx}'],
    restoreMocks: true,
    // The app logs heavily via console.log (AUDIT.md E5) - drop those so
    // test output stays readable, but keep console.warn/error (React
    // warnings, real failures).
    onConsoleLog: (_log, type) => (type === 'stdout' ? false : undefined),
  },
}));
