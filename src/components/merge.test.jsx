// Merging people in one request (AUDIT.md H3/M9, plan step 4, 2026-12-28):
// POST /people/<id>/merge/ does the whole merge on the server - every face,
// verified ones staying verified, suggestions staying suggestions - and
// replies with an undo bundle; undo goes to /people/undo_merge/, redo is a
// fresh merge. (The old merge sent one PATCH per face for the first 2,000
// faces only, un-verifying each one.)
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, act, waitFor, fireEvent, screen } from '@testing-library/react';
import PicasaScreen, { MergeModal, mergeSummary, mergeUndoRecord } from './picasaScreen';
import {
  bulkFaceOperation, mergePeople, undoMergePeople, faceRequestsInFlight, MERGE_TIMEOUT_MS, BULK_TIMEOUT_MS,
} from './faceActions';
import { mockApi } from '../test/mockApi';

const UNASSIGNED = 1;
const IGNORE = 2;
const BOB = 11;
const ROBERT = 12;
const CAROL = 13;
const MERGE = /\/people\/11\/merge\/$/;
const UNDO_MERGE = /\/people\/undo_merge\/$/;
const PREVIEW = /\/people\/11\/merge_preview\/$/;
const PEOPLE = [
  { id: UNASSIGNED, person_name: '_NO_FACE_ASSIGNED_', num_faces: 5 },
  { id: IGNORE, person_name: '.ignore', num_faces: 5 },
  { id: BOB, person_name: 'Bob', num_faces: 30 },
  { id: ROBERT, person_name: 'Robert', num_faces: 100 },
  { id: CAROL, person_name: 'Carol', num_faces: 4 },
].map(p => ({ ...p, url: `u/${p.id}`, num_possibilities: 0, num_unverified_faces: 10, further_images_unlikely: false }));

const mergeReply = (overrides = {}) => ({
  source: { id: BOB, person_name: 'Bob' }, target: { id: ROBERT, person_name: 'Robert' },
  faces: 30, verified: 25, suggestions: 7, rejections: 1, remove_after: '2026-12-30T05:00:00+00:00',
  undo_token: 'merge-tok', ...overrides,
});
const bodies = (requests) => requests.map(r => JSON.parse(r.data));

afterEach(() => { vi.restoreAllMocks(); });

describe('what the dialog says', () => {
  it('summarises what moves', () => {
    expect(mergeSummary(null, 'Bob')).toBe('Counting faces…');
    expect(mergeSummary('error', 'Bob')).toBe("Couldn't count Bob's faces, but the merge moves all of them.");
    expect(mergeSummary({ faces: 1234, verified: 1100, suggestions: 87, rejections: 0 }, 'Bob'))
      .toBe('This moves 1,234 faces (1,100 verified) and 87 suggestions.');
    expect(mergeSummary({ faces: 1, verified: 0, suggestions: 0, rejections: 0 }, 'Bob')).toBe('This moves 1 face (0 verified).');
    expect(mergeSummary({ faces: 0, verified: 0, suggestions: 1, rejections: 0 }, 'Bob')).toBe('This moves 1 suggestion.');
    expect(mergeSummary({ faces: 0, verified: 0, suggestions: 0, rejections: 3 }, 'Bob'))
      .toBe('Bob has no faces or suggestions, so merging just removes them.');
  });

  it('the undo record holds counts, the bundle and the source row', () => {
    const bob = PEOPLE[2];
    expect(mergeUndoRecord(mergeReply(), bob)).toEqual({
      kind: 'merge', label: 'Merged Bob into Robert', faceIds: [], faceCount: 37, undoTokens: ['merge-tok'],
      context: { sourceId: BOB, targetId: ROBERT, targetName: 'Robert', sourcePerson: bob,
        moved: { faces: 30, verified: 25, suggestions: 7 } },
      forwardDeltas: [],
    });
  });
});

describe('the dialog', () => {
  function renderModal(props = {}) {
    const onSubmit = vi.fn();
    const onCancel = vi.fn();
    const utils = render(
      <MergeModal people={PEOPLE} sourceId={BOB} sourceName='Bob' unassignedId={UNASSIGNED} ignorePersonId={IGNORE}
        error='' submitting={false} preview={{ faces: 30, verified: 25, suggestions: 7, rejections: 1 }}
        onCancel={onCancel} onSubmit={onSubmit} {...props} />
    );
    return { ...utils, onSubmit, onCancel };
  }

  it('pick a person, see what moves, then merge', () => {
    const { onSubmit } = renderModal();
    const names = [...document.querySelectorAll('.mergeModalList .item')].map(e => e.textContent);
    expect(names).toEqual(['Robert', 'Carol']);  // not Bob himself, Unassigned or .ignore

    fireEvent.change(screen.getByPlaceholderText('Search people...'), { target: { value: 'rob' } });
    expect([...document.querySelectorAll('.mergeModalList .item')].map(e => e.textContent)).toEqual(['Robert']);
    fireEvent.click(screen.getByText('Robert'));

    expect(screen.getByText('Merge "Bob" into "Robert"?')).toBeInTheDocument();
    expect(screen.getByText('This moves 30 faces (25 verified) and 7 suggestions.')).toBeInTheDocument();
    expect(screen.getByText(/Robert keeps\s+their own birthday/)).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('Merge'));
    expect(onSubmit).toHaveBeenCalledWith(ROBERT);
  });

  it('Back goes back to the list', () => {
    renderModal();
    fireEvent.click(screen.getByText('Robert'));
    fireEvent.click(screen.getByText('Back'));
    expect(screen.getByPlaceholderText('Search people...')).toBeInTheDocument();
  });

  it('buttons are disabled while merging', () => {
    const { rerender, onSubmit, onCancel } = renderModal();
    fireEvent.click(screen.getByText('Robert'));
    rerender(<MergeModal people={PEOPLE} sourceId={BOB} sourceName='Bob' unassignedId={UNASSIGNED} ignorePersonId={IGNORE}
      error='' submitting={true} preview={null} onCancel={onCancel} onSubmit={onSubmit} />);
    expect(screen.getByText('Merging…')).toBeInTheDocument();
    expect(screen.getByText('Merge')).toBeDisabled();
    expect(screen.getByText('Back')).toBeDisabled();
  });

  it('keys don\'t reach the gallery or Ctrl+Z behind it; Escape closes it', () => {
    const behind = vi.fn();
    document.addEventListener('keydown', behind);
    const { onCancel, unmount } = renderModal();
    fireEvent.click(screen.getByText('Robert'));
    fireEvent.keyDown(screen.getByText('Merge'), { key: 'v' });
    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    expect(behind).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);

    unmount();
    fireEvent.keyDown(document.body, { key: 'v' });
    expect(behind).toHaveBeenCalledTimes(1);  // the listener went with the dialog
    document.removeEventListener('keydown', behind);
  });
});

describe('the request', () => {
  it('one POST, in the face-action queue behind anything still in flight', async () => {
    const api = mockApi();
    let release;
    api.onPatch(/\/faces\/bulk_operation\/$/).replyOnce(() => new Promise(resolve => { release = resolve; }));
    api.onPost(MERGE).reply(200, mergeReply());

    const action = bulkFaceOperation('verify_face', [1], BOB);
    const merge = mergePeople(BOB, ROBERT);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(api.history.post).toHaveLength(0);
    expect(faceRequestsInFlight()).toBe(2);

    release([200, { applied: [], skipped: [], undo_token: null }]);
    await action;
    expect(await merge).toEqual(mergeReply());
    expect(bodies(api.history.post)).toEqual([{ target_id: ROBERT, request_id: expect.any(String) }]);
  });

  it('a retry after a lost reply reuses the request id, so the server sends back the first reply', async () => {
    const api = mockApi();
    api.onPost(MERGE).replyOnce(500).onPost(MERGE).reply(200, mergeReply());
    await mergePeople(BOB, ROBERT);
    const [first, second] = bodies(api.history.post);
    expect(second.request_id).toBe(first.request_id);
  });

  it('merge and undo get longer than a face action (the biggest person took 20s on prod), axios-retry off', async () => {
    const api = mockApi();
    api.onPost(MERGE).reply(200, mergeReply());
    api.onPost(UNDO_MERGE).reply(200, { applied: 0, skipped: [] });
    await mergePeople(BOB, ROBERT);
    await undoMergePeople('tok');
    expect(api.history.post).toHaveLength(2);
    for (const request of api.history.post) {
      expect(request.timeout).toBe(MERGE_TIMEOUT_MS);
      expect(request['axios-retry']).toMatchObject({ retries: 0 });
    }
    expect(MERGE_TIMEOUT_MS).toBeGreaterThan(BULK_TIMEOUT_MS);
  });
});

// --- in the app ---------------------------------------------------------------

async function mountApp() {
  const api = mockApi();
  api.onGet(/\/parameters\/$/).reply(200, { random_access_key: 'k' });
  api.onGet(/\/person_list\//).reply(200, { results: PEOPLE, next: null, count: PEOPLE.length });
  api.onGet(/\/folder_list\//).reply(200, { results: [], next: null, count: 0 });
  api.onGet(/\/paginate_obj_ids\//).reply(200, { id_list: [], has_more: false, video_face_ids: [], cluster_groups: {} });
  api.onGet(PREVIEW).reply(200, { faces: 30, verified: 25, suggestions: 7, rejections: 1 });
  const ref = React.createRef();
  render(<PicasaScreen ref={ref} onLogout={() => {}} />);
  await waitFor(() => expect(ref.current.state.counts_fetched).toBe(true));
  api.onGet().reply(200, { results: [], next: null, count: 0 });
  const app = () => ref.current;
  const person = (id) => app().state.people.find(p => p.id === id);
  return { api, app, person };
}

async function mergeBobIntoRobert(app) {
  act(() => { app().openMergeModal(BOB, 'Bob'); });
  await waitFor(() => expect(app().state.mergePreview).toEqual({ faces: 30, verified: 25, suggestions: 7, rejections: 1 }));
  await act(async () => { await app().submitMerge(ROBERT); });
}

describe('merging in the app', () => {
  it('moves the counts, drops Bob, records the undo, and re-reads the people list', async () => {
    const { api, app, person } = await mountApp();
    api.onPost(MERGE).reply(200, mergeReply());
    const recount = vi.spyOn(app(), 'fetchPeopleList').mockResolvedValue();

    await mergeBobIntoRobert(app);

    expect(person(BOB)).toBeUndefined();
    expect(person(ROBERT)).toMatchObject({ num_faces: 130, num_unverified_faces: 15 });
    expect(app().state.showMergeModal).toBe(false);
    expect(app().state.undoStack).toHaveLength(1);
    expect(app().state.undoStack[0]).toMatchObject({ kind: 'merge', label: 'Merged Bob into Robert', undoTokens: ['merge-tok'] });
    expect(recount).toHaveBeenCalledTimes(1);
    expect(api.history.post).toHaveLength(1);
    expect(api.history.patch).toHaveLength(0);  // no more one-PATCH-per-face
  });

  it('looking at Bob: switches to Robert', async () => {
    const { api, app } = await mountApp();
    api.onPost(MERGE).reply(200, mergeReply());
    vi.spyOn(app(), 'fetchPeopleList').mockResolvedValue();
    act(() => { app().setApiUrl('person', 'u/11', BOB, 2); });
    await mergeBobIntoRobert(app);
    expect(app().state.api_id).toBe(ROBERT);
  });

  it('looking at Robert: his gallery reloads with the faces that came over (and again on undo)', async () => {
    const { api, app } = await mountApp();
    api.onPost(MERGE).reply(200, mergeReply());
    api.onPost(UNDO_MERGE).reply(200, { applied: 38, skipped: [] });
    vi.spyOn(app(), 'fetchPeopleList').mockResolvedValue();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    act(() => { app().setApiUrl('person', 'u/12', ROBERT, 3); });
    const before = app().state.refreshVersion;
    await mergeBobIntoRobert(app);
    expect(app().state.refreshVersion).toBe(before + 1);
    await act(async () => { await app().performUndo(); });
    expect(app().state.refreshVersion).toBe(before + 2);
  });

  it('looking at someone else: their gallery is left alone', async () => {
    const { api, app } = await mountApp();
    api.onPost(MERGE).reply(200, mergeReply());
    vi.spyOn(app(), 'fetchPeopleList').mockResolvedValue();
    act(() => { app().setApiUrl('person', 'u/13', CAROL, 4); });
    const before = app().state.refreshVersion;
    await mergeBobIntoRobert(app);
    expect(app().state.refreshVersion).toBe(before);
  });

  it('the dialog shows the preview for the person it\'s open for, and says so if counting failed', async () => {
    const { api, app } = await mountApp();
    let releaseBob;
    api.resetHandlers();
    api.onGet(PREVIEW).reply(() => new Promise(resolve => { releaseBob = resolve; }));
    api.onGet(/\/people\/13\/merge_preview\/$/).reply(404);
    api.onGet().reply(200, { results: [], next: null, count: 0 });
    act(() => { app().openMergeModal(BOB, 'Bob'); });
    await waitFor(() => expect(releaseBob).toBeDefined());
    act(() => { app().closeMergeModal(); app().openMergeModal(CAROL, 'Carol'); });
    await waitFor(() => expect(app().state.mergePreview).toBe('error'));
    // Bob's count arriving late isn't shown as Carol's.
    await act(async () => {
      releaseBob([200, { faces: 30, verified: 25, suggestions: 7, rejections: 1 }]);
      await new Promise(resolve => setTimeout(resolve, 20));
    });
    expect(app().state.mergePreview).toBe('error');
    expect(app().state.mergeSourceId).toBe(CAROL);
  });

  it('a second Merge click while the first is on its way sends nothing more', async () => {
    const { api, app } = await mountApp();
    let release;
    api.onPost(MERGE).reply(() => new Promise(resolve => { release = resolve; }));
    vi.spyOn(app(), 'fetchPeopleList').mockResolvedValue();
    act(() => { app().openMergeModal(BOB, 'Bob'); });
    let first;
    act(() => { first = app().submitMerge(ROBERT); });
    act(() => { app().submitMerge(ROBERT); });
    await waitFor(() => expect(release).toBeDefined());
    await act(async () => {
      release([200, mergeReply()]);
      await first;
      await new Promise(resolve => setTimeout(resolve, 20));
    });
    expect(api.history.post).toHaveLength(1);
    expect(app().state.undoStack).toHaveLength(1);
  });

  it('a people-list page from before the merge doesn\'t bring Bob back', async () => {
    const { api, app, person } = await mountApp();
    api.onPost(MERGE).reply(200, mergeReply());
    vi.spyOn(app(), 'fetchPeopleList').mockResolvedValue();
    await mergeBobIntoRobert(app);
    act(() => { app().mergePeoplePage(PEOPLE); });
    expect(person(BOB)).toBeUndefined();
  });

  it('a refused merge shows the server\'s reason and changes nothing', async () => {
    const { api, app, person } = await mountApp();
    api.onPost(MERGE).reply(400, { error: '".ignore" is a special bucket, not a person, so it can\'t be merged.' });
    await mergeBobIntoRobert(app);
    expect(app().state.mergeError).toBe('".ignore" is a special bucket, not a person, so it can\'t be merged.');
    expect(app().state.showMergeModal).toBe(true);
    expect(person(BOB)).toBeDefined();
    expect(person(ROBERT).num_faces).toBe(100);
    expect(app().state.undoStack).toHaveLength(0);
  });

  it('no reply at all: says the merge may or may not have happened', async () => {
    const { api, app } = await mountApp();
    api.onPost(MERGE).networkError();
    act(() => { app().openMergeModal(BOB, 'Bob'); });
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      await act(async () => {
        const merging = app().submitMerge(ROBERT);
        await vi.runAllTimersAsync();  // withRetry's backoff between tries
        await merging;
      });
    } finally {
      vi.useRealTimers();
    }
    // It really was the merge that failed, every try, not some other request.
    expect(api.history.post.filter(r => r.url.endsWith(`/people/${BOB}/merge/`)).length).toBeGreaterThan(1);
    expect(app().state.mergeError).toMatch(/may or may not have gone through/);
    expect(app().state.showMergeModal).toBe(true);
  });

  it('the dialog can\'t be closed mid-merge', async () => {
    const { api, app } = await mountApp();
    let release;
    api.onPost(MERGE).reply(() => new Promise(resolve => { release = resolve; }));
    act(() => { app().openMergeModal(BOB, 'Bob'); });
    let done;
    act(() => { done = app().submitMerge(ROBERT); });
    act(() => { app().closeMergeModal(); });
    expect(app().state.showMergeModal).toBe(true);
    await waitFor(() => expect(release).toBeDefined());
    release([200, mergeReply()]);
    vi.spyOn(app(), 'fetchPeopleList').mockResolvedValue();
    await act(async () => { await done; });
  });
});

describe('undo and redo of a merge', () => {
  async function merged() {
    const ctx = await mountApp();
    ctx.api.onPost(MERGE).replyOnce(200, mergeReply());
    ctx.recount = vi.spyOn(ctx.app(), 'fetchPeopleList').mockResolvedValue();
    await mergeBobIntoRobert(ctx.app);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    return ctx;
  }

  it('undo: Bob comes back, Robert\'s counts go back, the history steps back', async () => {
    const { api, app, person, recount } = await merged();
    api.onPost(UNDO_MERGE).reply(200, { source: { id: BOB }, target: { id: ROBERT }, applied: 38, skipped: [] });

    await act(async () => { await app().performUndo(); });

    expect(bodies(api.history.post).at(-1)).toEqual({ undo_token: 'merge-tok', request_id: expect.any(String) });
    expect(person(BOB)).toMatchObject({ num_faces: 30 });
    expect(person(ROBERT)).toMatchObject({ num_faces: 100, num_unverified_faces: 10 });
    const people = app().state.people;
    expect([...people].sort(app().compareNames)).toEqual(people);  // Bob back in name order
    expect(app().state.undoPointer).toBe(-1);
    expect(app().state.undoNotice).toBe('');
    expect(recount).toHaveBeenCalledTimes(2);
    // A people-list page now may list Bob again.
    act(() => { app().mergePeoplePage([{ ...PEOPLE[2], num_faces: 31 }]); });
    expect(person(BOB).num_faces).toBe(31);
  });

  it('asks first, with the number of faces', async () => {
    const { api, app } = await merged();
    window.confirm.mockReturnValue(false);
    await act(async () => { await app().performUndo(); });
    expect(window.confirm).toHaveBeenCalledWith('Undo "Merged Bob into Robert"? This affects 37 faces.');
    expect(api.history.post).toHaveLength(1);
  });

  it('faces changed since are left with Robert, and the user is told', async () => {
    const { api, app } = await merged();
    api.onPost(UNDO_MERGE).reply(200, { applied: 36, skipped: [{ id: 5, reason: 'changed_since' }, { id: 6, reason: 'changed_since' }] });
    await act(async () => { await app().performUndo(); });
    expect(app().state.undoNotice).toBe('2 of 38 faces had changed since "Merged Bob into Robert", so they were left with Robert.');
  });

  it('a refused undo shows why and changes nothing', async () => {
    const { api, app, person } = await merged();
    api.onPost(UNDO_MERGE).reply(409, { error: 'Someone else is now named "Bob". Rename them, then try again.' });
    await act(async () => { await app().performUndo(); });
    expect(app().state.undoError).toBe('Couldn\'t undo "Merged Bob into Robert": Someone else is now named "Bob". Rename them, then try again.');
    expect(person(BOB)).toBeUndefined();
    expect(app().state.undoPointer).toBe(0);
  });

  it('redo merges again, and its reply replaces the record', async () => {
    const { api, app, person } = await merged();
    api.onPost(UNDO_MERGE).reply(200, { applied: 38, skipped: [] });
    await act(async () => { await app().performUndo(); });
    api.onPost(MERGE).reply(200, mergeReply({ faces: 31, verified: 25, undo_token: 'merge-tok-2' }));

    await act(async () => { await app().performRedo(); });

    expect(bodies(api.history.post).at(-1)).toEqual({ target_id: ROBERT, request_id: expect.any(String) });
    expect(person(BOB)).toBeUndefined();
    expect(person(ROBERT).num_faces).toBe(131);
    expect(app().state.undoPointer).toBe(0);
    expect(app().state.undoStack[0]).toMatchObject({ undoTokens: ['merge-tok-2'], faceCount: 38 });

    // ...so the next undo sends the new bundle.
    await act(async () => { await app().performUndo(); });
    expect(bodies(api.history.post).at(-1)).toMatchObject({ undo_token: 'merge-tok-2' });
  });
});
