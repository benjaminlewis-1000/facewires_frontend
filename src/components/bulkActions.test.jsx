// Bulk face actions now that the server applies them inside the request
// (django_picasa_dev api/bulk_faces.py, 2026-12-25): requests go out one at
// a time in order, a retry reuses the request id, a failure puts tiles and
// counts back, and faces the server skipped have their count changes taken
// back. AUDIT.md B2, M12/L1. Undo/redo is in undo.test.jsx.
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, act, waitFor } from '@testing-library/react';
import Gallery from './gallery';
import MutableSelect from './mutableSelect';
import { tileMenuItems } from './lazyImg';
import { bulkFaceOperation, BULK_TIMEOUT_MS } from './faceActions';
import { negateDeltas } from './countDeltas';
import { mockApi } from '../test/mockApi';

const UNASSIGNED = 1;
const IGNORE = 2;
const ALICE = 10;
const BOB = 11;
const BULK = /\/faces\/bulk_operation\/$/;
const PEOPLE = [
  { id: UNASSIGNED, person_name: '_NO_FACE_ASSIGNED_', num_faces: 5 },
  { id: IGNORE, person_name: '.ignore', num_faces: 5 },
  { id: ALICE, person_name: 'Alice', num_faces: 3 },
  { id: BOB, person_name: 'Bob', num_faces: 2 },
];

const sent = (api) => api.history.patch.map(r => JSON.parse(r.data));
const ok = (ids, skipped = []) => [200, {
  operation: 'x', applied: ids.filter(id => !skipped.some(s => s.id === id)).map(id => ({ id, before: {}, after: {} })), skipped,
}];

// A reply the test releases by hand.
function heldReply() {
  let release;
  const promise = new Promise(resolve => { release = resolve; });
  return { handler: () => promise, release: (reply) => release(reply) };
}

describe('bulkFaceOperation', () => {
  it('sends one request at a time, in the order they were made', async () => {
    const api = mockApi();
    const first = heldReply();
    api.onPatch(BULK).replyOnce(first.handler).onPatch(BULK).reply(200, { applied: [], skipped: [] });

    const a = bulkFaceOperation('confirm_proposed', [1], ALICE);
    const b = bulkFaceOperation('close_assigned', [1], ALICE);

    await waitFor(() => expect(api.history.patch).toHaveLength(1));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(api.history.patch).toHaveLength(1);  // the undo waits for the action

    first.release([200, { applied: [], skipped: [] }]);
    await a;
    await b;
    expect(sent(api).map(body => body.operation)).toEqual(['confirm_proposed', 'close_assigned']);
  });

  it('a failed request does not hold up the next one', async () => {
    const api = mockApi();
    api.onPatch(BULK).replyOnce(400, {}).onPatch(BULK).reply(200, { applied: [], skipped: [] });

    const a = bulkFaceOperation('verify_face', [1], ALICE);
    const b = bulkFaceOperation('verify_face', [2], ALICE);
    await expect(a).rejects.toBeTruthy();
    await expect(b).resolves.toEqual({ applied: [], skipped: [] });
  });

  it('retries a 5xx with the same request id, and only at one layer', async () => {
    const api = mockApi();
    api.onPatch(BULK).replyOnce(503, {}).onPatch(BULK).reply(200, { applied: [{ id: 1, before: {}, after: {} }], skipped: [] });

    const reply = await bulkFaceOperation('verify_face', [1], ALICE);

    expect(reply.applied).toHaveLength(1);
    expect(api.history.patch).toHaveLength(2);
    const [try1, try2] = sent(api);
    expect(try1.request_id).toEqual(expect.any(String));
    expect(try2.request_id).toBe(try1.request_id);
    // Two calls get different ids.
    await bulkFaceOperation('verify_face', [1], ALICE);
    expect(sent(api)[2].request_id).not.toBe(try1.request_id);
  });

  it('gives up after 3 tries on a network error', async () => {
    vi.useFakeTimers();
    try {
      const api = mockApi();
      api.onPatch(BULK).networkError();
      const result = bulkFaceOperation('verify_face', [1], ALICE);
      result.catch(() => {});
      await vi.advanceTimersByTimeAsync(120_000);
      await expect(result).rejects.toBeTruthy();
      expect(api.history.patch).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('allows longer than the default timeout, and turns axios-retry off', async () => {
    const api = mockApi();
    api.onPatch(BULK).reply(200, { applied: [], skipped: [] });
    await bulkFaceOperation('verify_face', [1], ALICE);
    expect(api.history.patch[0].timeout).toBe(BULK_TIMEOUT_MS);
    // withRetry's tries are the only ones (axios-retry would multiply them).
    expect(api.history.patch[0]['axios-retry']).toMatchObject({ retries: 0 });
  });
});

function renderGallery(props = {}) {
  const ref = React.createRef();
  const spies = { updatePersonCounts: vi.fn(), onApiError: vi.fn(), onRecordUndo: vi.fn() };
  render(
    <Gallery ref={ref} tab='People' img_ids={[]} poss_ids={[101, 102, 103]} ignore_review_ids={[]}
      people={PEOPLE} unassigned_person_id={UNASSIGNED} ignore_person_id={IGNORE} current_person_id={ALICE}
      unlabeled={true} only_unverified={false} clusterGroups={{}} videoFaceIds={[]}
      {...spies} {...props} />
  );
  return { gallery: () => ref.current, ...spies };
}

describe('Gallery bulk action outcome', () => {
  it('on failure, puts the tiles and counts back and says so (AUDIT.md M12/L1)', async () => {
    const api = mockApi();
    api.onPatch(BULK).reply(400, {});
    const { gallery, updatePersonCounts, onApiError } = renderGallery();

    await act(async () => { await gallery().runBulkOperation('confirm_proposed', [101, 102]); });

    expect(gallery().state.hidden).toEqual([]);
    expect(updatePersonCounts).toHaveBeenCalledTimes(2);
    const [applied, reverted] = updatePersonCounts.mock.calls.map(call => call[0]);
    expect(reverted).toEqual(negateDeltas(applied));
    expect(onApiError).toHaveBeenCalledTimes(1);
    expect(onApiError.mock.calls[0][0]).toMatch(/didn't go through for 2 faces/);
    expect(onApiError.mock.calls[0][0]).toMatch(/Please try again\.$/);
  });

  it('on a refusal with a reason, says the server\'s reason instead of "try again"', async () => {
    const api = mockApi();
    const reason = 'That person was merged into someone else. Reload the page to see the merged person.';
    api.onPatch(BULK).reply(409, { error: reason });
    const { gallery, onApiError } = renderGallery();

    await act(async () => { await gallery().runBulkOperation('confirm_proposed', [101, 102]); });

    expect(gallery().state.hidden).toEqual([]);
    expect(onApiError.mock.calls[0][0]).toBe(
      `"confirm proposed" didn't go through for 2 faces - they're back in the grid. ${reason}`);
  });

  it('keeps tiles hidden on success', async () => {
    const api = mockApi();
    api.onPatch(BULK).reply(...ok([101, 102]));
    const { gallery, updatePersonCounts, onApiError } = renderGallery();

    await act(async () => { await gallery().runBulkOperation('confirm_proposed', [101, 102]); });

    expect(gallery().state.hidden).toEqual([101, 102]);
    expect(updatePersonCounts).toHaveBeenCalledTimes(1);
    expect(onApiError).not.toHaveBeenCalled();
  });

  it('takes back the count changes for faces the server skipped, and says so', async () => {
    const api = mockApi();
    api.onPatch(BULK).reply(...ok([101, 102, 103], [{ id: 103, reason: 'not_assigned' }]));
    const { gallery, updatePersonCounts, onApiError } = renderGallery();

    await act(async () => { await gallery().runBulkOperation('close_assigned', [101, 102, 103]); });

    // The skipped face changed since the gallery loaded it - its tile
    // doesn't belong here any more, so it stays hidden.
    expect(gallery().state.hidden).toEqual([101, 102, 103]);
    expect(updatePersonCounts).toHaveBeenCalledTimes(2);
    expect(updatePersonCounts.mock.calls[1][0]).toEqual(negateDeltas(gallery().buildCountDeltas('close_assigned', [103])));
    expect(onApiError.mock.calls[0][0]).toMatch(/1 face of 3 had already changed/);
  });

  it('says so when every face was skipped', async () => {
    const api = mockApi();
    api.onPatch(BULK).reply(...ok([101], [{ id: 101, reason: 'not_found' }]));
    const { gallery, onApiError } = renderGallery();
    await act(async () => { await gallery().runBulkOperation('verify_face', [101]); });
    expect(onApiError.mock.calls[0][0]).toMatch(/That face had already changed/);
  });
});

describe('creating a person the server refuses', () => {
  it('shows the server\'s reason', async () => {
    const api = mockApi();
    api.onPut(/\/faces\/101\/face_to_new_person\/$/).reply(400, { success: false, error: 'Someone named "Bob" already exists.' });
    const ref = React.createRef();
    const onApiError = vi.fn();
    render(
      <MutableSelect ref={ref} peopleOptions={[]} get_unique_list={() => [101]} face_id={101}
        type='unassigned_tab' current_person_id={UNASSIGNED} unassigned_person_id={UNASSIGNED}
        ignore_person_id={IGNORE} ignore_tab={false} setInvisible={() => {}}
        updatePersonCounts={() => {}} updatePersonList={() => {}} onRestoreFaces={() => {}}
        onApiError={onApiError} onRecordUndo={() => {}} />
    );
    act(() => { ref.current.assignPerson('bob', -1, false); });
    await waitFor(() => expect(onApiError).toHaveBeenCalledTimes(1));
    expect(onApiError.mock.calls[0][0]).toBe(
      'Couldn\'t create new person "bob": Someone named "Bob" already exists. The face is back in the grid.');
  });
});

describe('sending to a person the server refuses', () => {
  function renderSend(onApiError, onRestoreFaces) {
    const ref = React.createRef();
    render(
      <MutableSelect ref={ref} peopleOptions={[]} get_unique_list={() => [101, 102]} face_id={101}
        type='unassigned_tab' current_person_id={UNASSIGNED} unassigned_person_id={UNASSIGNED}
        ignore_person_id={IGNORE} ignore_tab={false} setInvisible={() => {}}
        updatePersonCounts={() => {}} updatePersonList={() => {}} onRestoreFaces={onRestoreFaces}
        onApiError={onApiError} onRecordUndo={() => {}} />
    );
    return ref;
  }

  it('shows the server\'s reason, e.g. that person was merged away in another tab', async () => {
    const api = mockApi();
    const reason = 'That person was merged into someone else or removed. Reload the page to see the current list of people.';
    api.onPatch(BULK).reply(409, { error: reason });
    const onApiError = vi.fn();
    const onRestoreFaces = vi.fn();
    const ref = renderSend(onApiError, onRestoreFaces);
    act(() => { ref.current.assignPerson('Bob', BOB, true); });
    await waitFor(() => expect(onApiError).toHaveBeenCalledTimes(1));
    expect(onApiError.mock.calls[0][0]).toBe(`Couldn't send 2 faces to "Bob": ${reason} They're back in the grid.`);
    expect(onRestoreFaces).toHaveBeenCalledWith([101, 102]);
  });

  it('with no reason, says to try again', async () => {
    const api = mockApi();
    api.onPatch(BULK).reply(400, {});
    const onApiError = vi.fn();
    const ref = renderSend(onApiError, () => {});
    act(() => { ref.current.assignPerson('Bob', BOB, true); });
    await waitFor(() => expect(onApiError).toHaveBeenCalledTimes(1));
    expect(onApiError.mock.calls[0][0]).toBe('Couldn\'t send 2 faces to "Bob". They\'re back in the grid - please try again.');
  });
});

// AUDIT.md L20: right-click actions that don't make sense on a tile aren't
// offered, and aren't applied to selected faces they'd be wrong for.
describe('right-click actions by tile', () => {
  it('offers each action only where it makes sense', () => {
    expect(tileMenuItems('defined', false)).toEqual({ remove: true, sendToIgnore: true, sendToOther: true, verify: true, highlight: true });
    // Only suggested for this person: the face is still Unassigned's.
    for (const type of ['proposed', 'ignore_review']) {
      expect(tileMenuItems(type, false)).toEqual({ remove: true, sendToIgnore: true, sendToOther: true, verify: false, highlight: false });
    }
    expect(tileMenuItems('unassigned_tab', false)).toEqual({ remove: false, sendToIgnore: true, sendToOther: true, verify: false, highlight: false });
    // .ignore's own gallery: already-ignored faces can't be "sent to ignore".
    expect(tileMenuItems('defined', true)).toEqual({ remove: true, sendToIgnore: false, sendToOther: true, verify: true, highlight: true });
    expect(tileMenuItems('proposed', true)).toEqual({ remove: true, sendToIgnore: true, sendToOther: true, verify: false, highlight: false });
  });

  it('Verify leaves out selected faces that are only suggested', async () => {
    const api = mockApi();
    api.onPatch(BULK).reply(...ok([1]));
    const { gallery } = renderGallery({ img_ids: [1, 2], poss_ids: [101], unlabeled: false });
    act(() => { gallery().setState({ imgsSelected: [2, 101] }); });
    await act(async () => { gallery().api_action('verify_face', 1); });
    await waitFor(() => expect(api.history.patch).toHaveLength(1));
    expect(JSON.parse(api.history.patch[0].data).face_id_list.sort()).toEqual([1, 2]);
  });

  it('a selection of only suggested faces sends nothing', async () => {
    const api = mockApi();
    const { gallery } = renderGallery({ img_ids: [1], poss_ids: [101, 102], unlabeled: false });
    act(() => { gallery().setState({ imgsSelected: [101] }); });
    await act(async () => { gallery().api_action('verify_face', 102); });
    expect(api.history.patch).toHaveLength(0);
  });

  it('Send to ignore in .ignore\'s gallery leaves out faces already there', async () => {
    const api = mockApi();
    api.onPatch(BULK).reply(...ok([101]));
    const { gallery } = renderGallery({ current_person_id: IGNORE, img_ids: [1, 2], poss_ids: [101], unlabeled: false });
    act(() => { gallery().setState({ imgsSelected: [1, 2] }); });
    await act(async () => { gallery().api_action('close_unassigned', 101); });
    await waitFor(() => expect(api.history.patch).toHaveLength(1));
    expect(JSON.parse(api.history.patch[0].data).face_id_list).toEqual([101]);
  });

  it('elsewhere, Send to ignore still goes to the whole selection', async () => {
    const api = mockApi();
    api.onPatch(BULK).reply(...ok([1, 101]));
    const { gallery } = renderGallery({ img_ids: [1], poss_ids: [101], unlabeled: false });
    act(() => { gallery().setState({ imgsSelected: [1] }); });
    await act(async () => { gallery().api_action('close_unassigned', 101); });
    await waitFor(() => expect(api.history.patch).toHaveLength(1));
    expect(JSON.parse(api.history.patch[0].data).face_id_list.sort()).toEqual([1, 101]);
  });
});

// AUDIT.md L27: acting on a tile that isn't selected, while others are,
// used to drop the last selected face (splice(-1, 1)).
describe('an action on an unselected tile', () => {
  it('goes to every selected face plus that tile', async () => {
    const api = mockApi();
    api.onPatch(BULK).reply(...ok([101, 102, 103]));
    const { gallery } = renderGallery();
    act(() => { gallery().setState({ imgsSelected: [101, 102] }); });
    await act(async () => { gallery().api_action('confirm_proposed', 103); });
    await waitFor(() => expect(api.history.patch).toHaveLength(1));
    expect(JSON.parse(api.history.patch[0].data).face_id_list.sort()).toEqual([101, 102, 103]);
  });

  it('a selected tile is sent once', async () => {
    const api = mockApi();
    api.onPatch(BULK).reply(...ok([101, 102]));
    const { gallery } = renderGallery();
    act(() => { gallery().setState({ imgsSelected: [101, 102] }); });
    await act(async () => { gallery().api_action('confirm_proposed', 102); });
    await waitFor(() => expect(api.history.patch).toHaveLength(1));
    expect(JSON.parse(api.history.patch[0].data).face_id_list).toEqual([101, 102]);
  });
});
