// Shared Vitest setup (see vite.config.js's `test` block).
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import store from 'store';
import { API_URL } from '../config';

// Mirrors index.jsx, which is what normally seeds these - components build
// request URLs from store.get('api_url') at call time.
beforeEach(() => {
  store.set('api_url', API_URL);
  store.set('access_key', 'test-access-key');
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

// jsdom has no layout engine, so it ships no ResizeObserver - react-window
// (gallery.jsx) and rotationReviewTool.jsx both construct one on mount.
// A no-op stand-in is enough: tests drive behavior through props/methods,
// not through measured sizes.
if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
