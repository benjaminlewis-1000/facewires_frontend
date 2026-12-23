// AUDIT.md E2 (unrelated app-level updates re-rendered the people list and
// gallery) and E3 (background refreshes kept polling in hidden tabs).
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import PicasaScreen from './picasaScreen';
import PersonSidebar from './personSidebar';
import ImageScreen from './imageScreen';
import { startVisibleRefresh } from './backgroundRefresh';
import { mockApi } from '../test/mockApi';

const PEOPLE = [
  { id: 1, person_name: '_NO_FACE_ASSIGNED_', url: 'u/1', num_faces: 9, num_possibilities: 4, num_unverified_faces: 9 },
  { id: 2, person_name: '.ignore', url: 'u/2', num_faces: 5, num_possibilities: 0, num_unverified_faces: 0 },
  { id: 10, person_name: 'Alice', url: 'u/10', num_faces: 3, num_possibilities: 1, num_unverified_faces: 2 },
];

function mockBackend() {
  const api = mockApi();
  api.onGet(/\/parameters\/$/).reply(200, { random_access_key: 'k' });
  api.onGet(/\/person_list\//).reply(200, { results: PEOPLE, next: null, count: PEOPLE.length });
  api.onGet(/\/paginate_obj_ids\//).reply(200, { id_list: [], has_more: false, video_face_ids: [], cluster_groups: {} });
  api.onGet().reply(200, { results: [], next: null, count: 0 });
  return api;
}

function mountApp() {
  const ref = React.createRef();
  render(<PicasaScreen ref={ref} onLogout={() => {}} />);
  return () => ref.current;
}

function setHidden(hidden) {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  document.dispatchEvent(new Event('visibilitychange'));
}

afterEach(() => {
  vi.useRealTimers();
  delete document.hidden;
});

describe('app-level updates (E2)', () => {
  it('do not re-render the people list or the image screen', async () => {
    mockBackend();
    const sidebarRenders = vi.spyOn(PersonSidebar.prototype, 'render');
    const imageScreenRenders = vi.spyOn(ImageScreen.prototype, 'render');
    const app = mountApp();
    await screen.findByRole('button', { name: /^Alice/ });
    await waitFor(() => expect(app().state.counts_fetched).toBe(true));
    await new Promise(resolve => setTimeout(resolve, 20));
    const before = { sidebar: sidebarRenders.mock.calls.length, image: imageScreenRenders.mock.calls.length };

    // The kinds of update that fire while you work: upload progress,
    // server stats, notifications.
    for (let i = 0; i < 20; i++) {
      act(() => { app().setState({ uploads: [{ id: 'u', filename: 'a.mp4', status: 'uploading', progress: i / 20 }] }); });
    }
    act(() => { app().setState({ serverStats: { n: 1 } }); });
    act(() => { app().setState({ applicationErrors: [{ id: 1, message: 'x' }] }); });

    // Before: 22 more renders of each (and of every gallery tile under it).
    expect(sidebarRenders.mock.calls.length - before.sidebar).toBe(0);
    expect(imageScreenRenders.mock.calls.length - before.image).toBe(0);

    // ...but they still update when what they show changes.
    act(() => { app().updatePersonCounts([{ id: 10, num_faces: 1 }]); });
    expect(sidebarRenders.mock.calls.length).toBeGreaterThan(before.sidebar);
    expect(screen.getByRole('button', { name: /^Alice/ })).toHaveTextContent('(4)');
  });
});

describe('startVisibleRefresh (E3)', () => {
  function fakeDocument() {
    const doc = new EventTarget();
    doc.hidden = false;
    doc.show = () => { doc.hidden = false; doc.dispatchEvent(new Event('visibilitychange')); };
    doc.hide = () => { doc.hidden = true; doc.dispatchEvent(new Event('visibilitychange')); };
    return doc;
  }

  it('repeats on the interval while visible', () => {
    vi.useFakeTimers();
    const run = vi.fn();
    startVisibleRefresh(run, 1000, fakeDocument());
    vi.advanceTimersByTime(3500);
    expect(run).toHaveBeenCalledTimes(3);
  });

  it('waits while hidden, then catches up once as soon as the tab is shown', () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const doc = fakeDocument();
    startVisibleRefresh(run, 1000, doc);
    doc.hide();
    vi.advanceTimersByTime(10_000);
    expect(run).not.toHaveBeenCalled();

    doc.show();
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(999);
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('does not run early when the tab is shown before anything came due', () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const doc = fakeDocument();
    startVisibleRefresh(run, 1000, doc);
    doc.hide();
    vi.advanceTimersByTime(500);
    doc.show();
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(500);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('stops', () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const doc = fakeDocument();
    const stop = startVisibleRefresh(run, 1000, doc);
    stop();
    doc.hide(); doc.show();
    vi.advanceTimersByTime(5000);
    expect(run).not.toHaveBeenCalled();
  });

  it('is what the app polls with: nothing while hidden, a catch-up on return', async () => {
    vi.useFakeTimers();
    const api = mockBackend();
    mountApp();
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });   // startup + deferred fetches
    const polls = (pattern) => api.history.get.filter(r => pattern.test(r.url)).length;
    const errors0 = polls(/application_errors/), people0 = polls(/person_list\/$/);

    setHidden(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(30 * 60 * 1000); });
    expect(polls(/application_errors/)).toBe(errors0);
    expect(polls(/person_list\/$/)).toBe(people0);

    await act(async () => { setHidden(false); await vi.advanceTimersByTimeAsync(0); });
    expect(polls(/application_errors/)).toBe(errors0 + 1);
    expect(polls(/person_list\/$/)).toBe(people0 + 1);
  });
});
