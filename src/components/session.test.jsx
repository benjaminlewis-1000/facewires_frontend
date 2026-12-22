// AUDIT.md M5: only a definite "logged out" may send the user to the login
// page - a network blip or a backend restart must not.
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { mockApi } from '../test/mockApi';

vi.mock('./authRedirect', async (importOriginal) => ({
  ...(await importOriginal()),
  bounceToLogin: vi.fn(),
}));
vi.mock('./picasaScreen', () => ({ default: () => <div>the app</div> }));

const { bounceToLogin } = await import('./authRedirect');
const { default: isLoggedIn } = await import('./isLoggedIn');
const { default: MainApp } = await import('./mainApp');

const PARAMETERS = /parameters\/$/;
const AUTHELIA_STATE = /authelia_state\/$/;

afterEach(() => {
  vi.useRealTimers();
  document.cookie = 'csrftoken=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
  bounceToLogin.mockClear();
});

// Settles everything pending: promise chains, plus axios-retry's backoff
// timers when fake timers are on.
async function settle(ms = 0) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

describe('isLoggedIn', () => {
  it('is true for a JSON reply', async () => {
    mockApi().onGet(PARAMETERS).reply(200, { random_access_key: 'k' });
    expect(await isLoggedIn()).toBe(true);
  });

  it('is false for a 401', async () => {
    mockApi().onGet(PARAMETERS).reply(401, {});
    expect(await isLoggedIn()).toBe(false);
  });

  it('is false for the login page served as HTML (after the interceptor\'s retries)', async () => {
    vi.useFakeTimers();
    mockApi().onGet(PARAMETERS).reply(200, '<html>login</html>', { 'content-type': 'text/html' });
    const result = isLoggedIn();
    await settle(10_000);
    expect(await result).toBe(false);
  });

  it.each([
    ['a timeout', api => api.onGet(PARAMETERS).timeout()],
    ['a network error', api => api.onGet(PARAMETERS).networkError()],
    ['a 503 from a restarting backend', api => api.onGet(PARAMETERS).reply(503, {})],
  ])('is null (unknown) for %s', async (_label, setUp) => {
    vi.useFakeTimers();
    setUp(mockApi());
    const result = isLoggedIn();
    await settle(30_000);
    expect(await result).toBe(null);
  });
});

describe('MainApp session checks', () => {
  function mountLoggedIn() {
    document.cookie = 'csrftoken=abc';
    const api = mockApi();
    api.onGet(PARAMETERS).replyOnce(200, { random_access_key: 'k' });
    api.onGet(AUTHELIA_STATE).reply(200, { authenticated: true });
    render(<MainApp />);
    return api;
  }

  function becomeVisible() {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  }

  it('returning to the tab while offline does not log out, and re-checks once 15s later', async () => {
    vi.useFakeTimers();
    const api = mountLoggedIn();
    await settle();
    expect(screen.getByText('the app')).toBeInTheDocument();

    api.onGet(PARAMETERS).timeout();          // Wi-Fi still reconnecting
    becomeVisible();
    await settle();
    expect(bounceToLogin).not.toHaveBeenCalled();

    api.resetHandlers();
    api.onGet(PARAMETERS).reply(401, {});     // the session really did expire
    await settle(15_000);
    expect(bounceToLogin).toHaveBeenCalledWith('visibility-recheck-false');
  });

  it('a second "can\'t tell" after the retry still does not log out', async () => {
    vi.useFakeTimers();
    const api = mountLoggedIn();
    await settle();
    api.onGet(PARAMETERS).timeout();
    becomeVisible();
    await settle(15_000);
    await settle(60_000);
    expect(bounceToLogin).not.toHaveBeenCalled();
  });

  it('a heartbeat that cannot reach the server does not log out', async () => {
    vi.useFakeTimers();
    const api = mountLoggedIn();
    await settle();
    api.onGet(PARAMETERS).timeout();
    await settle(10 * 60 * 1000);
    expect(bounceToLogin).not.toHaveBeenCalled();
  });

  it('a heartbeat that gets a definite "logged out" does log out', async () => {
    vi.useFakeTimers();
    const api = mountLoggedIn();
    await settle();
    api.onGet(PARAMETERS).reply(401, {});
    await settle(10 * 60 * 1000);
    expect(bounceToLogin).toHaveBeenCalledWith('heartbeat-check-false');
  });

  it('shows a retry screen instead of bouncing when the server is unreachable on first load', async () => {
    vi.useFakeTimers();
    mockApi().onGet(PARAMETERS).timeout();
    render(<MainApp />);
    await settle();
    expect(screen.getByText("Couldn't reach the server to check your login.")).toBeInTheDocument();
    expect(bounceToLogin).not.toHaveBeenCalled();
  });
});
