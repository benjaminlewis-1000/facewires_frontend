// Undo/redo of Rotation Review commits (2026-12-31). A "Confirm row" (or a
// single tile's ✓) goes on the app's Undo/Redo history; undo sends its
// undo_token to /rotation_review/restore/, which puts each image back as the
// commit found it unless it's changed since (django_picasa_dev
// api/rotation_review_views.py), and the tiles come back at the top of the
// grid, staged as they were.
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, act, waitFor, screen, fireEvent } from '@testing-library/react';
import store from 'store';
import RotationReviewTool, { rotationCommitLabel, rotationUndoRecord } from './rotationReviewTool';
import ToolsScreen, { LAST_TOOL_KEY } from './toolsScreen';
import PicasaScreen from './picasaScreen';
import { faceRequestsInFlight } from './faceActions';
import { mockApi } from '../test/mockApi';

const LIST = /\/rotation_review\/\?/;
const BULK = /\/rotation_review\/bulk_action\/$/;
const RESTORE = /\/rotation_review\/restore\/$/;
const FACE_RESTORE = /\/faces\/restore\/$/;

const row = (id, proposed = 90) => ({
  id, filename: `/photos/${id}.jpg`, proposed_rotation_degrees: proposed, face_count: 1,
  preview_url: `https://api/keyed_image/rotation_preview/?id=${id}&access_key=k`, sort_key: `k${id}:${id}`,
});
const ROWS = [row(1), row(2, -90), row(3, 180), row(4)];

const bodies = (requests) => requests.map(r => JSON.parse(r.data));
const commitReply = (overrides = {}) => [200, { confirmed: 1, dismissed: 2, rejected: [], undo_token: 'rt1', ...overrides }];

afterEach(() => { vi.restoreAllMocks(); });

function listReply(rows = ROWS, count = rows.length, nextAfter = null) {
  return [200, { count, results: rows, next_after: nextAfter }];
}

async function renderTool(api, props = {}) {
  const ref = props.toolRef || React.createRef();
  const onRecordUndo = props.onRecordUndo || vi.fn();
  render(<RotationReviewTool ref={ref} onRecordUndo={onRecordUndo} />);
  await waitFor(() => expect(ref.current.state.loading).toBe(false));
  return { tool: () => ref.current, onRecordUndo };
}

const tileIds = () => Array.from(document.querySelectorAll('.rotationReviewTile img')).map(img =>
  Number(new URL(img.getAttribute('src')).searchParams.get('id')));
const chipFor = (id) => {
  const img = document.querySelector(`.rotationReviewTile img[src*="id=${id}&"]`);
  return img.closest('.rotationReviewTile').querySelector('.rotationReviewChip').textContent;
};

// --- recording ---------------------------------------------------------------

describe('a commit is recorded for undo', () => {
  it('records one entry with the token, the committed rows and how each tile was staged', async () => {
    const api = mockApi();
    api.onGet(LIST).reply(...listReply());
    api.onPatch(BULK).reply(...commitReply());
    const { tool, onRecordUndo } = await renderTool(api);

    act(() => { tool().handleCycleDirection(1, true); });   // 1 -> "cw"
    act(() => { tool().handleToggleDismissed(3); });        // 3 -> not rotated
    const staged = { ...tool().state.tileState };
    await act(async () => { tool().submitRows(ROWS.slice(0, 3)); });
    await waitFor(() => expect(onRecordUndo).toHaveBeenCalledTimes(1));

    expect(bodies(api.history.patch)[0]).toMatchObject({ confirm: [{ id: 1, direction: 'cw' }], dismiss_ids: [2, 3] });
    expect(onRecordUndo.mock.calls[0][0]).toEqual({
      kind: 'rotation',
      label: 'Rotation review: 1 rotated, 2 not rotated',
      faceIds: [],
      imageCount: 3,
      undoTokens: ['rt1'],
      context: { rows: ROWS.slice(0, 3), tileState: { 1: staged[1], 2: staged[2], 3: staged[3] } },
      forwardDeltas: [],
    });
  });

  it('leaves out rows the server rejected', async () => {
    const api = mockApi();
    api.onGet(LIST).reply(...listReply());
    api.onPatch(BULK).reply(...commitReply({ dismissed: 1, rejected: [{ id: 2, reason: 'already corrected' }] }));
    const { tool, onRecordUndo } = await renderTool(api);
    act(() => { tool().handleCycleDirection(1, true); });
    await act(async () => { tool().submitRows(ROWS.slice(0, 3)); });
    await waitFor(() => expect(onRecordUndo).toHaveBeenCalled());
    const record = onRecordUndo.mock.calls[0][0];
    expect(record.context.rows.map(r => r.id)).toEqual([1, 3]);
    expect(record.imageCount).toBe(2);
  });

  it('records nothing when nothing changed (no token) or the commit failed', async () => {
    const api = mockApi();
    api.onGet(LIST).reply(...listReply());
    api.onPatch(BULK).replyOnce(...commitReply({ undo_token: null })).onPatch(BULK).reply(400, {});
    const { tool, onRecordUndo } = await renderTool(api);
    await act(async () => { tool().submitRows(ROWS.slice(0, 1)); });
    await waitFor(() => expect(tool().state.rows.map(r => r.id)).toEqual([2, 3, 4]));
    await act(async () => { tool().submitRows(ROWS.slice(1, 2)); });
    await waitFor(() => expect(tool().state.submitError).toBe("Couldn't submit - try again."));
    expect(onRecordUndo).not.toHaveBeenCalled();
  });

  it('goes through the face request queue, with a request id for a safe retry', async () => {
    const api = mockApi();
    api.onGet(LIST).reply(...listReply());
    let inFlightDuring = null;
    api.onPatch(BULK).reply(() => { inFlightDuring = faceRequestsInFlight(); return commitReply(); });
    const { tool } = await renderTool(api);
    await act(async () => { tool().submitRows(ROWS.slice(0, 1)); });
    await waitFor(() => expect(api.history.patch).toHaveLength(1));
    expect(inFlightDuring).toBe(1);
    expect(typeof bodies(api.history.patch)[0].request_id).toBe('string');
  });

  it('clicking "Confirm row" records it too', async () => {
    const api = mockApi();
    api.onGet(LIST).reply(...listReply());
    api.onPatch(BULK).reply(...commitReply({ confirmed: 0, dismissed: 4 }));
    const { onRecordUndo } = await renderTool(api);
    fireEvent.click(screen.getAllByText('Confirm row')[0]);
    await waitFor(() => expect(onRecordUndo).toHaveBeenCalledTimes(1));
    expect(onRecordUndo.mock.calls[0][0].label).toBe('Rotation review: 4 not rotated');
  });

  it('labels say what was committed', () => {
    expect(rotationCommitLabel(2, 0)).toBe('Rotation review: 2 rotated');
    expect(rotationCommitLabel(0, 5)).toBe('Rotation review: 5 not rotated');
    expect(rotationCommitLabel(1, 1)).toBe('Rotation review: 1 rotated, 1 not rotated');
    expect(rotationUndoRecord([ROWS[0]], {}, { confirmed: 1, dismissed: 0, undo_token: 't' }).context.tileState).toEqual({});
  });

  it('the note no longer says there is no undo', async () => {
    const api = mockApi();
    api.onGet(LIST).reply(...listReply());
    await renderTool(api);
    expect(document.querySelector('.rotationReviewNote').textContent).toMatch(/Undo \(or Ctrl\+Z\) takes a commit back/);
    expect(document.querySelector('.rotationReviewNote').textContent).not.toMatch(/no undo/i);
  });
});

// --- putting tiles back / taking them out ----------------------------------

describe('the grid on undo and redo', () => {
  it('an undo puts the tiles back at the top, staged as they were committed', async () => {
    const api = mockApi();
    api.onGet(LIST).reply(...listReply());
    api.onPatch(BULK).reply(...commitReply());
    const { tool, onRecordUndo } = await renderTool(api);
    act(() => { tool().handleCycleDirection(1, true); });
    act(() => { tool().handleToggleDismissed(2); });
    await act(async () => { tool().submitRows(ROWS.slice(0, 2)); });
    await waitFor(() => expect(tileIds()).toEqual([3, 4]));
    expect(tool().state.count).toBe(1);  // 4 - (1 confirmed + 2 dismissed), as the reply said

    const { rows, tileState } = onRecordUndo.mock.calls[0][0].context;
    act(() => { tool().restoreCommittedRows(rows, tileState); });

    expect(tileIds()).toEqual([1, 2, 3, 4]);
    expect(chipFor(1)).toBe('Counter-clockwise');
    expect(chipFor(2)).toBe('Not rotated');
    expect(tool().state.count).toBe(3);
  });

  it('a tile already on screen is not doubled', async () => {
    const api = mockApi();
    api.onGet(LIST).reply(...listReply());
    const { tool } = await renderTool(api);
    act(() => { tool().restoreCommittedRows([ROWS[1]], {}); });
    expect(tileIds()).toEqual([1, 2, 3, 4]);
    expect(tool().state.count).toBe(4);
  });

  it('a page that brings a put-back tile round again keeps the one on screen and its staging', async () => {
    const api = mockApi();
    api.onGet(LIST).replyOnce(...listReply(ROWS.slice(1), 3, 'k4:4')).onGet(LIST).reply(...listReply([ROWS[0], row(5)], 5));
    const { tool } = await renderTool(api);
    act(() => { tool().restoreCommittedRows([ROWS[0]], { 1: { dismissed: false, visualDeg: -90 - 90 } }); });
    await act(async () => { tool().fetchMore(); });
    await waitFor(() => expect(tileIds()).toEqual([1, 2, 3, 4, 5]));
    expect(tool().state.tileState[1].visualDeg).toBe(-180);
  });

  it('a redo takes them out again', async () => {
    const api = mockApi();
    api.onGet(LIST).reply(...listReply());
    const { tool } = await renderTool(api);
    act(() => { tool().removeCommittedRows([1, 3]); });
    expect(tileIds()).toEqual([2, 4]);
    expect(tool().state.count).toBe(2);
    act(() => { tool().removeCommittedRows([99]); });
    expect(tool().state.count).toBe(2);
  });

  it('putting tiles back into an emptied queue shows the grid again', async () => {
    const api = mockApi();
    api.onGet(LIST).reply(...listReply([], 0));
    const { tool } = await renderTool(api);
    expect(screen.getByText('Nothing left to review.')).toBeInTheDocument();
    act(() => { tool().restoreCommittedRows([ROWS[0]], {}); });
    expect(tileIds()).toEqual([1]);
    expect(screen.queryByText('Nothing left to review.')).toBeNull();
  });
});

describe('ToolsScreen', () => {
  it('hands the Rotation Review tool the app\'s ref and undo recorder', async () => {
    const api = mockApi();
    api.onGet(LIST).reply(...listReply());
    store.set(LAST_TOOL_KEY, 'rotation-review');
    const ref = React.createRef();
    const onRecordUndo = vi.fn();
    render(<ToolsScreen uploads={[]} serverStatsLoading={true} rotationReviewRef={ref} onRecordUndo={onRecordUndo} />);
    await waitFor(() => expect(ref.current).toBeInstanceOf(RotationReviewTool));
    expect(ref.current.props.onRecordUndo).toBe(onRecordUndo);
  });
});

// --- undo / redo in the app --------------------------------------------------

const PEOPLE = [
  { id: 1, person_name: '_NO_FACE_ASSIGNED_', num_faces: 5 },
  { id: 2, person_name: '.ignore', num_faces: 5 },
  { id: 10, person_name: 'Alice', num_faces: 3 },
].map(p => ({ ...p, url: `u/${p.id}`, num_possibilities: 0, num_unverified_faces: 0 }));

async function mountApp() {
  const api = mockApi();
  api.onGet(LIST).reply(...listReply());
  api.onGet(/\/parameters\/$/).reply(200, { random_access_key: 'k' });
  api.onGet(/\/person_list\//).reply(200, { results: PEOPLE, next: null, count: PEOPLE.length });
  api.onGet(/\/paginate_obj_ids\//).reply(200, { id_list: [], has_more: false, video_face_ids: [], cluster_groups: {} });
  api.onGet().reply(200, { results: [], next: null, count: 0 });
  const ref = React.createRef();
  render(<PicasaScreen ref={ref} onLogout={() => {}} />);
  await waitFor(() => expect(ref.current.state.counts_fetched).toBe(true));
  return { api, app: () => ref.current };
}

const rotationRecord = (token = 'rt1', rows = ROWS.slice(0, 2), tileState = {}) => ({
  kind: 'rotation', label: rotationCommitLabel(1, rows.length - 1), faceIds: [], imageCount: rows.length,
  undoTokens: [token], context: { rows, tileState }, forwardDeltas: [],
});

describe('undo and redo of a commit', () => {
  it('send the token back each way and step the history', async () => {
    const { api, app } = await mountApp();
    api.onPatch(RESTORE).reply(config => [200, { direction: JSON.parse(config.data).direction, applied: [1, 2], skipped: [] }]);
    act(() => { app().pushUndoable(rotationRecord('rt1')); });

    await act(async () => { await app().performUndo(); });
    expect(app().state.undoPointer).toBe(-1);
    await act(async () => { await app().performRedo(); });
    expect(app().state.undoPointer).toBe(0);

    expect(bodies(api.history.patch).map(b => [b.undo_token, b.direction])).toEqual([['rt1', 'undo'], ['rt1', 'redo']]);
    expect(api.history.patch.every(r => RESTORE.test(r.url))).toBe(true);
    expect(app().state.undoError).toBe('');
  });

  it('with the tool open, undo puts the tiles back and redo takes them out', async () => {
    const { api, app } = await mountApp();
    api.onPatch(BULK).reply(...commitReply({ confirmed: 1, dismissed: 1 }));
    api.onPatch(RESTORE).reply(config => [200, { direction: JSON.parse(config.data).direction, applied: [1, 2], skipped: [] }]);
    const { tool } = await renderTool(api, { toolRef: app().rotationReviewRef, onRecordUndo: app().pushUndoable });

    act(() => { tool().handleCycleDirection(1, true); });
    await act(async () => { tool().handleRowAction(2); });   // the first two tiles
    await waitFor(() => expect(app().state.undoStack).toHaveLength(1));
    expect(tileIds()).toEqual([3, 4]);

    await act(async () => { await app().performUndo(); });
    expect(tileIds()).toEqual([1, 2, 3, 4]);
    expect(chipFor(1)).toBe('Counter-clockwise');

    await act(async () => { await app().performRedo(); });
    expect(tileIds()).toEqual([3, 4]);
  });

  it('images changed since are left where they are, and the user is told', async () => {
    const { api, app } = await mountApp();
    api.onPatch(RESTORE).reply(200, { direction: 'undo', applied: [2], skipped: [{ id: 1, reason: 'changed_since' }] });
    const { tool } = await renderTool(api, { toolRef: app().rotationReviewRef });
    act(() => { tool().removeCommittedRows([1, 2]); });
    act(() => { app().pushUndoable(rotationRecord()); });

    await act(async () => { await app().performUndo(); });

    expect(tileIds()).toEqual([2, 3, 4]);
    expect(app().state.undoNotice).toBe(
      '1 of 2 images had changed since "Rotation review: 1 rotated, 1 not rotated", so it was left as it is.');
  });

  it('says so when every image had changed', async () => {
    const { api, app } = await mountApp();
    api.onPatch(RESTORE).reply(200, { direction: 'undo', applied: [], skipped: [{ id: 1, reason: 'changed_since' }, { id: 2, reason: 'not_found' }] });
    act(() => { app().pushUndoable(rotationRecord()); });
    await act(async () => { await app().performUndo(); });
    expect(app().state.undoNotice).toBe('Nothing to undo: all 2 images have changed since "Rotation review: 1 rotated, 1 not rotated".');
  });

  it('a refused undo shows the server\'s reason and leaves the history where it was', async () => {
    const { api, app } = await mountApp();
    api.onPatch(RESTORE).reply(400, { error: 'That action is more than a day old, so it can no longer be undone.' });
    act(() => { app().pushUndoable(rotationRecord()); });
    await act(async () => { await app().performUndo(); });
    expect(app().state.undoError).toBe(
      'Couldn\'t undo "Rotation review: 1 rotated, 1 not rotated": That action is more than a day old, so it can no longer be undone.');
    expect(app().state.undoPointer).toBe(0);
    expect(app().state.undoBusy).toBe(false);
  });

  it('a failed undo with no reason says nothing changed', async () => {
    const { api, app } = await mountApp();
    api.onPatch(RESTORE).reply(400, {});
    act(() => { app().pushUndoable(rotationRecord()); });
    await act(async () => { await app().performUndo(); });
    expect(app().state.undoError).toBe('Couldn\'t undo "Rotation review: 1 rotated, 1 not rotated" - nothing was changed. Please try again.');
  });

  it('works with the tool closed (it fetches the images when it next opens)', async () => {
    const { api, app } = await mountApp();
    api.onPatch(RESTORE).reply(200, { direction: 'undo', applied: [1, 2], skipped: [] });
    act(() => { app().pushUndoable(rotationRecord()); });
    expect(app().rotationReviewRef.current).toBeNull();
    await act(async () => { await app().performUndo(); });
    expect(app().state.undoPointer).toBe(-1);
    expect(app().state.undoError).toBe('');
  });

  it('asks first for more than 10 images, in images', async () => {
    const { api, app } = await mountApp();
    api.onPatch(RESTORE).reply(200, { direction: 'undo', applied: [], skipped: [] });
    const many = Array.from({ length: 11 }, (_, i) => row(100 + i));
    act(() => { app().pushUndoable(rotationRecord('big', many)); });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await act(async () => { await app().performUndo(); });
    expect(confirm).toHaveBeenCalledWith('Undo "Rotation review: 1 rotated, 10 not rotated"? This affects 11 images.');
    expect(api.history.patch).toHaveLength(0);
    confirm.mockReturnValue(true);
    await act(async () => { await app().performUndo(); });
    expect(api.history.patch).toHaveLength(1);
  });

  it('Ctrl+Z pressed while a commit is on its way undoes that commit once it lands', async () => {
    const { api, app } = await mountApp();
    let land;
    api.onPatch(BULK).reply(() => new Promise(resolve => { land = () => resolve(commitReply({ undo_token: 'landing' })); }));
    api.onPatch(RESTORE).reply(200, { direction: 'undo', applied: [1], skipped: [] });
    const { tool } = await renderTool(api, { toolRef: app().rotationReviewRef, onRecordUndo: app().pushUndoable });

    act(() => { tool().submitRows(ROWS.slice(0, 1)); });
    await waitFor(() => expect(api.history.patch).toHaveLength(1));
    let undone;
    act(() => { undone = app().performUndo(); });
    expect(api.history.patch).toHaveLength(1);   // waiting, not undoing something else
    await act(async () => { land(); });
    await waitFor(() => expect(api.history.patch).toHaveLength(2));
    await act(async () => { await undone; });
    expect(bodies(api.history.patch)[1]).toMatchObject({ undo_token: 'landing', direction: 'undo' });
    expect(tileIds()).toEqual([1, 2, 3, 4]);
  });

  it('the Tools tab gives the open tool the app\'s ref and recorder, so undo reaches its grid', async () => {
    store.set(LAST_TOOL_KEY, 'rotation-review');
    const { api, app } = await mountApp();
    api.onPatch(BULK).reply(...commitReply({ confirmed: 0, dismissed: 1 }));
    api.onPatch(RESTORE).reply(200, { direction: 'undo', applied: [1], skipped: [] });
    act(() => { app().tabSelectCallback('Tools'); });
    await waitFor(() => expect(app().rotationReviewRef.current).toBeInstanceOf(RotationReviewTool));
    const tool = app().rotationReviewRef.current;
    await waitFor(() => expect(tool.state.loading).toBe(false));
    expect(tool.props.onRecordUndo).toBe(app().pushUndoable);

    await act(async () => { tool.submitRows(ROWS.slice(0, 1)); });
    await waitFor(() => expect(app().state.undoStack).toHaveLength(1));
    expect(tileIds()).toEqual([2, 3, 4]);
    await act(async () => { await app().performUndo(); });
    expect(tileIds()).toEqual([1, 2, 3, 4]);
  });

  it('an undo waits its turn in the request queue, behind a commit still on its way', async () => {
    const { api, app } = await mountApp();
    let land;
    api.onPatch(BULK).reply(() => new Promise(resolve => { land = () => resolve(commitReply()); }));
    api.onPatch(RESTORE).reply(200, { direction: 'undo', applied: [], skipped: [] });
    const { reviewRotations, restoreRotations } = await import('./faceActions');
    let committed, restored;
    act(() => {
      committed = reviewRotations([], [1]);
      restored = restoreRotations('earlier', 'undo');
    });
    await waitFor(() => expect(api.history.patch).toHaveLength(1));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(api.history.patch).toHaveLength(1);
    await act(async () => { land(); await committed; await restored; });
    expect(api.history.patch.map(r => (BULK.test(r.url) ? 'commit' : 'restore'))).toEqual(['commit', 'restore']);
    expect(typeof bodies(api.history.patch)[1].request_id).toBe('string');
  });

  it('rotation commits and face actions undo in the order they were made', async () => {
    const { api, app } = await mountApp();
    api.onPatch(RESTORE).reply(200, { direction: 'undo', applied: [1, 2], skipped: [] });
    api.onPatch(FACE_RESTORE).reply(200, { applied: [], skipped: [] });
    act(() => {
      app().pushUndoable({ kind: 'verify_face', label: 'Verified 1 face', faceIds: [501], undoTokens: ['face'],
        context: { currentPersonId: 10 }, forwardDeltas: [] });
      app().pushUndoable(rotationRecord('rot'));
    });
    await act(async () => { await app().performUndo(); });
    await act(async () => { await app().performUndo(); });
    expect(api.history.patch.map(r => (RESTORE.test(r.url) ? 'rotation' : 'face'))).toEqual(['rotation', 'face']);
  });
});
