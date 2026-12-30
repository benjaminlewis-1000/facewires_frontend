// Real undo/redo (AUDIT.md H1, 2026-12-26): every face action records the
// server's undo bundle, and undo/redo send it back to /faces/restore/,
// which puts each face back exactly as it was - only if nothing about it
// has changed since (django_picasa_dev api/bulk_faces.py restore_faces).
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, act, waitFor } from '@testing-library/react';
import Gallery, { bulkActionLabel } from './gallery';
import MutableSelect, { searchRows } from './mutableSelect';
import PicasaScreen, { negateDeltas, UNDO_RECOUNT_DELAY_MS } from './picasaScreen';
import { bulkFaceOperation, restoreFaceState, createPersonFromFace, faceRequestsInFlight } from './faceActions';
import { mockApi } from '../test/mockApi';

const UNASSIGNED = 1;
const IGNORE = 2;
const ALICE = 10;
const BOB = 11;
const BULK = /\/faces\/bulk_operation\/$/;
const RESTORE = /\/faces\/restore\/$/;
const PEOPLE = [
  { id: UNASSIGNED, person_name: '_NO_FACE_ASSIGNED_', num_faces: 5 },
  { id: IGNORE, person_name: '.ignore', num_faces: 5 },
  { id: ALICE, person_name: 'Alice', num_faces: 3 },
  { id: BOB, person_name: 'Bob', num_faces: 2 },
];

const bodies = (requests) => requests.map(r => JSON.parse(r.data));
const reply = (ids, { skipped = [], token = 'tok' } = {}) => [200, {
  applied: ids.filter(id => !skipped.some(s => s.id === id)).map(id => ({ id, before: {}, after: {} })),
  skipped, undo_token: token,
}];

afterEach(() => { vi.useRealTimers(); });

// --- recording -------------------------------------------------------------

function renderGallery(props = {}) {
  const ref = React.createRef();
  const onRecordUndo = vi.fn();
  const updatePersonCounts = vi.fn();
  render(
    <Gallery ref={ref} tab='People' img_ids={[]} poss_ids={[101, 102, 103]} ignore_review_ids={[]}
      people={PEOPLE} unassigned_person_id={UNASSIGNED} ignore_person_id={IGNORE} current_person_id={ALICE}
      unlabeled={true} only_unverified={false} clusterGroups={{}} videoFaceIds={[]}
      updatePersonCounts={updatePersonCounts} onRecordUndo={onRecordUndo} onApiError={() => {}} {...props} />
  );
  return { gallery: () => ref.current, onRecordUndo, updatePersonCounts };
}

describe('every bulk action is undoable', () => {
  it.each(['confirm_proposed', 'close_unassigned', 'close_assigned', 'verify_face', 'flag_for_review', 'close_ignored'])(
    '%s records its undo bundle once the server has done it', async (action) => {
      const api = mockApi();
      api.onPatch(BULK).reply(...reply([101, 102], { token: `t-${action}` }));
      const { gallery, onRecordUndo, updatePersonCounts } = renderGallery();

      await act(async () => { await gallery().runBulkOperation(action, [101, 102]); });

      expect(onRecordUndo).toHaveBeenCalledTimes(1);
      expect(onRecordUndo.mock.calls[0][0]).toEqual({
        kind: action,
        label: bulkActionLabel(action, 2, 'Alice'),
        faceIds: [101, 102],
        undoTokens: [`t-${action}`],
        context: { currentPersonId: ALICE },
        forwardDeltas: updatePersonCounts.mock.calls[0][0],
      });
    });

  it('labels say what was done', () => {
    expect(bulkActionLabel('confirm_proposed', 1)).toBe('Confirmed 1 face');
    expect(bulkActionLabel('close_assigned', 3, 'Alice')).toBe('Removed 3 faces from Alice');
    expect(bulkActionLabel('close_ignored', 2)).toBe('Hard-ignored 2 faces');
    expect(bulkActionLabel('flag_for_review', 2)).toBe('Flagged 2 faces for review');
  });

  it('leaves out faces the server skipped', async () => {
    const api = mockApi();
    api.onPatch(BULK).reply(...reply([101, 102], { skipped: [{ id: 102, reason: 'not_assigned' }] }));
    const { gallery, onRecordUndo } = renderGallery();
    await act(async () => { await gallery().runBulkOperation('close_assigned', [101, 102]); });
    expect(onRecordUndo.mock.calls[0][0]).toMatchObject({ faceIds: [101], label: 'Removed 1 face from Alice' });
  });

  it('records nothing when no face changed (no undo bundle)', async () => {
    const api = mockApi();
    api.onPatch(BULK).reply(...reply([101], { token: null }));
    const { gallery, onRecordUndo } = renderGallery();
    await act(async () => { await gallery().runBulkOperation('verify_face', [101]); });
    expect(onRecordUndo).not.toHaveBeenCalled();
  });

  it('records nothing when the action failed', async () => {
    const api = mockApi();
    api.onPatch(BULK).reply(400, {});
    const { gallery, onRecordUndo } = renderGallery();
    await act(async () => { await gallery().runBulkOperation('confirm_proposed', [101]); });
    expect(onRecordUndo).not.toHaveBeenCalled();
  });
});

function renderSelect(props = {}) {
  const ref = React.createRef();
  const onRecordUndo = vi.fn();
  render(
    <MutableSelect ref={ref} peopleOptions={[]} get_unique_list={() => [101, 102]} face_id={101}
      type='proposed' startExpanded={false} current_person_id={ALICE} unassigned_person_id={UNASSIGNED}
      ignore_person_id={IGNORE} ignore_tab={false} setInvisible={() => {}} updatePersonCounts={() => {}}
      updatePersonList={() => {}} onRestoreFaces={() => {}} onApiError={() => {}} onRecordUndo={onRecordUndo} {...props} />
  );
  return { select: ref.current, onRecordUndo };
}

describe('send to other person is undoable from every tab', () => {
  it.each([
    ['the Unassigned tab', { current_person_id: UNASSIGNED, type: 'unassigned_tab' }, UNASSIGNED],
    ['a suggested face on Alice\'s gallery', { current_person_id: ALICE, type: 'proposed' }, ALICE],
    ['a confirmed face on Alice\'s gallery', { current_person_id: ALICE, type: 'defined' }, ALICE],
    ['a candidate on the .ignore tab', { current_person_id: IGNORE, ignore_tab: true, type: 'proposed' }, IGNORE],
  ])('from %s', async (_label, props, priorPersonId) => {
    const api = mockApi();
    api.onPatch(BULK).reply(...reply([101, 102], { token: 'send-tok' }));
    const { select, onRecordUndo } = renderSelect(props);

    select.assignPerson('Bob', BOB, true);

    await waitFor(() => expect(onRecordUndo).toHaveBeenCalledTimes(1));
    expect(onRecordUndo.mock.calls[0][0]).toMatchObject({
      kind: 'assign_to_person', label: 'Sent 2 faces to Bob', faceIds: [101, 102],
      undoTokens: ['send-tok'], context: { priorPersonId, targetPersonId: BOB },
    });
  });

  it('to a new person: both requests\' bundles, in order', async () => {
    const api = mockApi();
    api.onPut(/\/faces\/101\/face_to_new_person\/$/).reply(200, { success: true, new_id: 50, undo_token: 'create-tok' });
    api.onPatch(BULK).reply(...reply([102], { token: 'rest-tok' }));
    const { select, onRecordUndo } = renderSelect();

    select.assignPerson('Dora', -1, false);

    await waitFor(() => expect(onRecordUndo).toHaveBeenCalledTimes(1));
    expect(onRecordUndo.mock.calls[0][0]).toMatchObject({
      faceIds: [101, 102], undoTokens: ['create-tok', 'rest-tok'], context: { priorPersonId: ALICE, targetPersonId: 50 },
    });
  });

  it('to a new person when the rest fail to move: the one face that moved can be undone', async () => {
    const api = mockApi();
    api.onPut(/\/faces\/101\/face_to_new_person\/$/).reply(200, { success: true, new_id: 50, undo_token: 'create-tok' });
    api.onPatch(BULK).reply(400, {});
    const { select, onRecordUndo } = renderSelect();

    select.assignPerson('Dora', -1, false);

    await waitFor(() => expect(onRecordUndo).toHaveBeenCalledTimes(1));
    expect(onRecordUndo.mock.calls[0][0]).toMatchObject({ faceIds: [101], undoTokens: ['create-tok'], label: 'Sent 1 face to Dora' });
  });
});

// --- requests ----------------------------------------------------------------

describe('restoreFaceState', () => {
  it('sends the bundles and the direction, queued behind a face action in flight', async () => {
    const api = mockApi();
    let release;
    api.onPatch(BULK).replyOnce(() => new Promise(resolve => { release = resolve; }));
    api.onPatch(RESTORE).reply(200, { applied: [], skipped: [] });

    const action = bulkFaceOperation('verify_face', [1], ALICE);
    const undo = restoreFaceState(['a', 'b'], 'undo');
    await waitFor(() => expect(api.history.patch).toHaveLength(1));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(api.history.patch).toHaveLength(1);
    expect(faceRequestsInFlight()).toBe(2);

    release(reply([1]));
    await action;
    await undo;
    expect(bodies(api.history.patch)[1]).toEqual({ undo_tokens: ['a', 'b'], direction: 'undo', request_id: expect.any(String) });
    expect(faceRequestsInFlight()).toBe(0);
  });

  it('creating a person waits its turn too', async () => {
    const api = mockApi();
    let release;
    api.onPatch(BULK).replyOnce(() => new Promise(resolve => { release = resolve; }));
    api.onPut(/face_to_new_person\/$/).reply(200, { success: true, new_id: 5 });

    const action = bulkFaceOperation('verify_face', [1], ALICE);
    const create = createPersonFromFace(2, 'Dora');
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(api.history.put).toHaveLength(0);
    release(reply([1]));
    await action;
    expect((await create).data.new_id).toBe(5);
  });
});

// --- undo / redo in the app ---------------------------------------------------
//
// A deferred undo waits on a setState callback, which React holds until an
// act() scope ends - so those tests wait with waitFor, never by awaiting the
// undo inside act().

const APP_PEOPLE = PEOPLE.map(p => ({ ...p, url: `u/${p.id}`, num_possibilities: 0, num_unverified_faces: 0 }));

async function mountApp() {
  const api = mockApi();
  api.onGet(/\/parameters\/$/).reply(200, { random_access_key: 'k' });
  api.onGet(/\/person_list\//).reply(200, { results: APP_PEOPLE, next: null, count: APP_PEOPLE.length });
  api.onGet(/\/paginate_obj_ids\//).reply(200, { id_list: [], has_more: false, video_face_ids: [], cluster_groups: {} });
  api.onGet().reply(200, { results: [], next: null, count: 0 });
  const ref = React.createRef();
  render(<PicasaScreen ref={ref} onLogout={() => {}} />);
  await waitFor(() => expect(ref.current.state.counts_fetched).toBe(true));
  const app = () => ref.current;
  const aliceFaces = () => app().state.people.find(p => p.id === ALICE).num_faces;
  return { api, app, aliceFaces };
}

// What gallery.jsx records for confirming 2 faces onto Alice.
const confirmRecord = (token = 'tok', faceIds = [101, 102]) => ({
  kind: 'confirm_proposed', label: `Confirmed ${faceIds.length} faces`, faceIds, undoTokens: [token],
  context: { currentPersonId: ALICE }, forwardDeltas: [{ id: ALICE, num_faces: faceIds.length }],
});

describe('undo and redo', () => {
  it('send the bundle back each way, move the counts, and step the history', async () => {
    const { api, app, aliceFaces } = await mountApp();
    api.onPatch(RESTORE).reply(200, { applied: [], skipped: [] });
    act(() => { app().updatePersonCounts(confirmRecord().forwardDeltas); app().pushUndoable(confirmRecord('t1')); });
    expect(aliceFaces()).toBe(5);

    await act(async () => { await app().performUndo(); });
    expect(aliceFaces()).toBe(3);
    expect(app().state.undoPointer).toBe(-1);

    await act(async () => { await app().performRedo(); });
    expect(aliceFaces()).toBe(5);
    expect(app().state.undoPointer).toBe(0);

    expect(bodies(api.history.patch).map(b => [b.undo_tokens, b.direction])).toEqual([[['t1'], 'undo'], [['t1'], 'redo']]);
  });

  it('faces that changed since are left alone: only the rest reappear, the user is told, counts are re-read', async () => {
    const { api, app } = await mountApp();
    api.onPatch(RESTORE).reply(200, { applied: [{ id: 101, before: {}, after: {} }], skipped: [{ id: 102, reason: 'changed_since' }] });
    act(() => { app().pushUndoable(confirmRecord()); });
    const patch = vi.spyOn(app(), 'tryGalleryVisibilityPatch');
    const recount = vi.spyOn(app(), 'fetchPeopleList').mockResolvedValue();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    await act(async () => { await app().performUndo(); });

    expect(patch).toHaveBeenCalledWith(expect.anything(), [101], false);
    expect(app().state.undoNotice).toMatch(/1 of 2 faces had changed since "Confirmed 2 faces"/);
    // Not straight away: the server's people list is cached for 25s.
    expect(UNDO_RECOUNT_DELAY_MS).toBeGreaterThan(25000);
    vi.advanceTimersByTime(UNDO_RECOUNT_DELAY_MS - 1);
    expect(recount).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(recount).toHaveBeenCalledTimes(1);
  });

  it('says so when every face had changed', async () => {
    const { api, app } = await mountApp();
    api.onPatch(RESTORE).reply(200, { applied: [], skipped: [{ id: 101, reason: 'changed_since' }, { id: 102, reason: 'not_found' }] });
    act(() => { app().pushUndoable(confirmRecord()); });
    vi.spyOn(app(), 'fetchPeopleList').mockResolvedValue();
    const patch = vi.spyOn(app(), 'tryGalleryVisibilityPatch');
    await act(async () => { await app().performUndo(); });
    expect(app().state.undoNotice).toBe('Nothing to undo: all 2 faces have changed since "Confirmed 2 faces".');
    expect(patch).not.toHaveBeenCalled();
  });

  it('a refused undo shows the server\'s reason and puts the counts back', async () => {
    const { api, app, aliceFaces } = await mountApp();
    api.onPatch(RESTORE).reply(400, { error: 'That action is more than a day old, so it can no longer be undone.' });
    act(() => { app().pushUndoable(confirmRecord()); });

    await act(async () => { await app().performUndo(); });

    expect(app().state.undoError).toBe('Couldn\'t undo "Confirmed 2 faces": That action is more than a day old, so it can no longer be undone.');
    expect(aliceFaces()).toBe(3);
    expect(app().state.undoPointer).toBe(0);
  });

  it('a failed undo with no reason says nothing changed', async () => {
    const { api, app } = await mountApp();
    api.onPatch(RESTORE).reply(400, {});
    act(() => { app().pushUndoable(confirmRecord()); });
    await act(async () => { await app().performUndo(); });
    expect(app().state.undoError).toBe('Couldn\'t undo "Confirmed 2 faces" - nothing was changed. Please try again.');
  });
});

// The server hides a person an undone action had created (reply.hidden_people)
// and frees their name; the app's list has to let go of them too.
describe('undoing a send to a new person', () => {
  const ABBY = 50;
  // What mutableSelect.jsx records for sending 2 of Alice's faces to new person Abby.
  const newPersonRecord = () => ({
    kind: 'assign_to_person', label: 'Sent 2 faces to Abby', faceIds: [101, 102], undoTokens: ['create-tok', 'rest-tok'],
    context: { priorPersonId: ALICE, targetPersonId: ABBY },
    forwardDeltas: [{ id: ALICE, num_faces: -2 }, { id: ABBY, num_faces: 2, num_unverified_faces: 2 }],
  });
  const abby = (app) => app().state.people.find(p => p.id === ABBY);
  const offered = (app, typed) => searchRows(app().state.people.map(p => ({ text: p.person_name })), typed);

  async function sentToAbby() {
    const ctx = await mountApp();
    act(() => { ctx.app().updatePersonList('Abby', ABBY, 2); });
    act(() => { ctx.app().updatePersonCounts([{ id: ALICE, num_faces: -2 }]); ctx.app().pushUndoable(newPersonRecord()); });
    expect(abby(ctx.app)).toMatchObject({ num_faces: 2 });
    return ctx;
  }

  it('Abby leaves the list, so typing her name offers "Create new person" again', async () => {
    const { api, app, aliceFaces } = await sentToAbby();
    api.onPatch(RESTORE).reply(200, { applied: [], skipped: [], hidden_people: [ABBY] });

    await act(async () => { await app().performUndo(); });

    expect(abby(app)).toBeUndefined();
    expect(aliceFaces()).toBe(3);
    expect(offered(app, 'Abby')).toEqual([{ create: true, text: 'Abby', key: '__create__' }]);
    // A people-list page from before the undo doesn't bring her back.
    act(() => { app().mergePeoplePage([{ ...APP_PEOPLE[2], id: ABBY, person_name: 'Abby', num_faces: 2 }]); });
    expect(abby(app)).toBeUndefined();
  });

  it('redo brings her back with her faces', async () => {
    const { api, app, aliceFaces } = await sentToAbby();
    api.onPatch(RESTORE).replyOnce(200, { applied: [], skipped: [], hidden_people: [ABBY] });
    await act(async () => { await app().performUndo(); });
    api.onPatch(RESTORE).replyOnce(200, { applied: [], skipped: [] });

    await act(async () => { await app().performRedo(); });

    expect(abby(app)).toMatchObject({ person_name: 'Abby', num_faces: 2, num_unverified_faces: 2 });
    expect(aliceFaces()).toBe(1);
    const people = app().state.people;
    expect([...people].sort(app().compareNames)).toEqual(people);  // back in name order
    // And she's kept in the list from then on.
    act(() => { app().mergePeoplePage([{ ...APP_PEOPLE[2], id: ABBY, person_name: 'Abby', num_faces: 7 }]); });
    expect(abby(app)).toMatchObject({ num_faces: 7 });
  });

  it('a refused redo (someone else has her name now) leaves her out', async () => {
    const { api, app } = await sentToAbby();
    api.onPatch(RESTORE).replyOnce(200, { applied: [], skipped: [], hidden_people: [ABBY] });
    await act(async () => { await app().performUndo(); });
    api.onPatch(RESTORE).replyOnce(409, { error: 'Someone else is now named "Abby". Rename them, then try again.' });

    await act(async () => { await app().performRedo(); });

    expect(abby(app)).toBeUndefined();
    expect(app().state.undoError).toBe('Couldn\'t redo "Sent 2 faces to Abby": Someone else is now named "Abby". Rename them, then try again.');
  });

  it('an undo that hides nobody (she had other faces too) keeps her', async () => {
    const { api, app } = await sentToAbby();
    api.onPatch(RESTORE).reply(200, { applied: [], skipped: [], hidden_people: [] });
    await act(async () => { await app().performUndo(); });
    expect(abby(app)).toMatchObject({ num_faces: 0 });
  });
});

describe('undo pressed while an action is still on its way', () => {
  // As gallery.jsx does it: the undo entry is recorded when the reply lands.
  function startAction(app) {
    return bulkFaceOperation('confirm_proposed', [101, 102], ALICE)
      .then(r => { if (r.undo_token) app().pushUndoable(confirmRecord(r.undo_token)); })
      .catch(() => {});
  }

  it('undoes that action once it lands, not the one before it', async () => {
    const { api, app } = await mountApp();
    act(() => { app().pushUndoable(confirmRecord('older')); });
    let release;
    api.onPatch(BULK).replyOnce(() => new Promise(resolve => { release = resolve; }));
    api.onPatch(RESTORE).reply(200, { applied: [], skipped: [] });

    startAction(app);
    act(() => { app().performUndo(); });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(api.history.patch).toHaveLength(1);  // only the action so far

    release(reply([101, 102], { token: 'newest' }));

    await waitFor(() => {
      expect(api.history.patch).toHaveLength(2);
      expect(app().state.undoBusy).toBe(false);
    });
    expect(bodies(api.history.patch)[1]).toMatchObject({ undo_tokens: ['newest'], direction: 'undo' });
    expect(app().state.undoStack.map(r => r.undoTokens[0])).toEqual(['older', 'newest']);
    expect(app().state.undoPointer).toBe(0);  // "older" is still there to undo
  });

  it('does nothing if that action failed', async () => {
    const { api, app } = await mountApp();
    act(() => { app().pushUndoable(confirmRecord('older')); });
    let release;
    api.onPatch(BULK).replyOnce(() => new Promise(resolve => { release = resolve; }));

    startAction(app);
    let undone;
    act(() => { undone = app().performUndo(); });
    await waitFor(() => expect(api.history.patch).toHaveLength(1));
    release([400, {}]);
    let settled = false;
    undone.then(() => { settled = true; });
    await waitFor(() => expect(settled).toBe(true));

    expect(api.history.patch).toHaveLength(1);
    expect(app().state.undoPointer).toBe(0);
  });

  // AUDIT.md L2: an action made while an undo is on its way used to leave
  // the history pointer off by one. It's sent after the undo (one queue),
  // so it's recorded after the undo has stepped back: the undone entry is
  // gone from the history and the new action sits on top, with nothing to
  // redo.
  it('an action made while an undo is on its way goes on top of the history afterwards', async () => {
    const { api, app } = await mountApp();
    act(() => { app().pushUndoable(confirmRecord('first')); app().pushUndoable(confirmRecord('second')); });
    let releaseUndo;
    api.onPatch(RESTORE).replyOnce(() => new Promise(resolve => { releaseUndo = resolve; }));
    api.onPatch(BULK).reply(...reply([101, 102], { token: 'new' }));

    act(() => { app().performUndo(); });
    await waitFor(() => expect(api.history.patch).toHaveLength(1));
    startAction(app);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(api.history.patch).toHaveLength(1);  // the action waits behind the undo

    releaseUndo([200, { applied: [], skipped: [] }]);
    await waitFor(() => expect(app().state.undoStack.map(r => r.undoTokens[0])).toEqual(['first', 'new']));
    expect(bodies(api.history.patch).map(b => b.undo_tokens || 'action')).toEqual([['second'], 'action']);
    expect(app().state.undoPointer).toBe(1);
    expect(app().state.undoBusy).toBe(false);
  });

  it('pressing undo twice quickly undoes two steps, in order', async () => {
    const { api, app } = await mountApp();
    act(() => { app().pushUndoable(confirmRecord('first')); app().pushUndoable(confirmRecord('second')); });
    api.onPatch(RESTORE).reply(200, { applied: [], skipped: [] });

    act(() => { app().performUndo(); app().performUndo(); });

    await waitFor(() => expect(app().state.undoPointer).toBe(-1));
    expect(bodies(api.history.patch).map(body => body.undo_tokens[0])).toEqual(['second', 'first']);
  });
});

describe('negateDeltas', () => {
  it('negates every present count field and drops zero/absent ones', () => {
    expect(negateDeltas([
      { id: 1, num_faces: 3, num_possibilities: -2 },
      { id: 2, num_unverified_faces: 0 },
    ])).toEqual([
      { id: 1, num_faces: -3, num_possibilities: 2 },
      { id: 2 },
    ]);
  });
});
