// AUDIT.md M6 - "send to other person" for a selection: one request for the
// whole selection, a failure puts the faces and counts back and says so, and
// creating a new person is never retried (a retry after a lost reply makes a
// second person). Plus Q4: failures land in one stacked notice area.
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import MutableSelect from './mutableSelect';
import Gallery from './gallery';
import NoticeStack, { addActionError, MAX_ACTION_ERRORS } from './noticeStack';
import { mockApi } from '../test/mockApi';

const UNASSIGNED = 1;
const IGNORE = 2;
const ALICE = 10;
const BOB = 11;
const BULK = /\/faces\/bulk_operation\/$/;
const NEW_PERSON = /\/faces\/101\/face_to_new_person\/$/;

afterEach(() => { vi.useRealTimers(); });

function renderSelect(props = {}) {
  const ref = React.createRef();
  const spies = {
    updatePersonCounts: vi.fn(), updatePersonList: vi.fn(), onRestoreFaces: vi.fn(),
    onApiError: vi.fn(), onRecordUndo: vi.fn(), setInvisible: vi.fn(),
  };
  render(
    <MutableSelect
      ref={ref}
      peopleOptions={[]}
      // The selection is 102 and 103; 101 is the tile the name was typed in.
      get_unique_list={() => [102, 103, 101]}
      face_id={101}
      type='unassigned_tab'
      current_person_id={UNASSIGNED}
      unassigned_person_id={UNASSIGNED}
      ignore_person_id={IGNORE}
      ignore_tab={false}
      {...spies}
      {...props}
    />
  );
  return { select: () => ref.current, ...spies };
}

describe('send to an existing person', () => {
  it('moves the whole selection in one request', async () => {
    const api = mockApi();
    api.onPatch(BULK).reply(200, { applied: [], skipped: [], undo_token: 'tok' });
    const { select, updatePersonCounts, onRecordUndo } = renderSelect();

    act(() => { select().assignPerson('Bob', BOB, true); });

    await waitFor(() => expect(onRecordUndo).toHaveBeenCalledTimes(1));
    expect(api.history.patch).toHaveLength(1);
    expect(JSON.parse(api.history.patch[0].data)).toEqual({
      face_id_list: [102, 103, 101], operation: 'confirm_proposed', current_person_id: BOB, request_id: expect.any(String),
    });
    expect(updatePersonCounts).toHaveBeenCalledTimes(1);
    expect(updatePersonCounts.mock.calls[0][0]).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: UNASSIGNED, num_possibilities: -3 }),
      { id: BOB, num_faces: 3, num_unverified_faces: 3 },
    ]));
  });

  it('on failure, puts the faces and counts back and reports it', async () => {
    const api = mockApi();
    api.onPatch(BULK).reply(400, {});
    const { select, updatePersonCounts, onRestoreFaces, onApiError, onRecordUndo } = renderSelect();

    act(() => { select().assignPerson('Bob', BOB, true); });

    await waitFor(() => expect(onApiError).toHaveBeenCalledTimes(1));
    expect(onApiError.mock.calls[0][0]).toMatch(/Couldn't send 3 faces to "Bob"/);
    expect(onRestoreFaces).toHaveBeenCalledWith([102, 103, 101]);
    // Applied, then exactly undone.
    expect(updatePersonCounts).toHaveBeenCalledTimes(2);
    const [applied, reverted] = updatePersonCounts.mock.calls.map(call => call[0]);
    expect(reverted).toEqual(applied.map(delta => {
      const back = { id: delta.id };
      for (const [k, v] of Object.entries(delta)) if (k !== 'id' && v) back[k] = -v;
      return back;
    }));
    expect(onRecordUndo).not.toHaveBeenCalled();
  });
});

describe('send to a new person', () => {
  it('creates the person from the typed-in face, then moves the rest in one request', async () => {
    const api = mockApi();
    api.onPut(NEW_PERSON).reply(200, { success: true, new_id: 77, new_name: 'Zed', undo_token: 'create' });
    api.onPatch(BULK).reply(200, { applied: [], skipped: [], undo_token: 'rest' });
    const { select, updatePersonList, onRecordUndo } = renderSelect();

    act(() => { select().assignPerson('Zed', -1, false); });

    await waitFor(() => expect(onRecordUndo).toHaveBeenCalledTimes(1));
    expect(JSON.parse(api.history.put[0].data)).toEqual({ person_name: 'Zed' });
    expect(updatePersonList).toHaveBeenCalledWith('Zed', 77, 3);
    expect(JSON.parse(api.history.patch[0].data)).toEqual({
      face_id_list: [102, 103], operation: 'confirm_proposed', current_person_id: 77, request_id: expect.any(String),
    });
  });

  it('never retries creating the person, even after a timeout', async () => {
    vi.useFakeTimers();
    const api = mockApi();
    api.onPut(NEW_PERSON).timeout();
    const { select, onRestoreFaces, onApiError, updatePersonList } = renderSelect();

    act(() => { select().assignPerson('Zed', -1, false); });
    // Longer than every retry backoff either retry layer would wait.
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });

    expect(api.history.put).toHaveLength(1);
    expect(api.history.patch).toHaveLength(0);
    expect(updatePersonList).not.toHaveBeenCalled();
    expect(onRestoreFaces).toHaveBeenCalledWith([102, 103, 101]);
    expect(onApiError.mock.calls[0][0]).toMatch(/Couldn't create new person "Zed"/);
  });
});

describe('Gallery side of a failed send', () => {
  const PEOPLE = [
    { id: UNASSIGNED, person_name: '_NO_FACE_ASSIGNED_', num_faces: 5 },
    { id: IGNORE, person_name: '.ignore', num_faces: 5 },
    { id: ALICE, person_name: 'Alice', num_faces: 3 },
  ];

  function renderGallery(props) {
    const ref = React.createRef();
    render(
      <Gallery ref={ref} tab='People' img_ids={[]} poss_ids={[101, 102, 103]} ignore_review_ids={[]}
        people={PEOPLE} unassigned_person_id={UNASSIGNED} ignore_person_id={IGNORE} current_person_id={UNASSIGNED}
        unlabeled={true} only_unverified={false} clusterGroups={{}} videoFaceIds={[]}
        updatePersonCounts={() => {}} onRecordUndo={() => {}} {...props} />
    );
    return ref;
  }

  it('brings the faces back into the grid', () => {
    const ref = renderGallery();
    act(() => { ref.current.setState({ hidden: [101, 102, 103] }); });
    act(() => { ref.current.restoreFaces([101, 102]); });
    expect(ref.current.state.hidden).toEqual([103]);
  });

  it('reports errors to the shared notice stack when it is wired up', () => {
    const onApiError = vi.fn();
    const ref = renderGallery({ onApiError });
    act(() => { ref.current.handleApiError('nope'); });
    expect(onApiError).toHaveBeenCalledWith('nope');
    expect(ref.current.state.errorMessage).toBeFalsy();
  });
});

describe('notice stack (AUDIT.md Q4)', () => {
  it('folds a repeated failure into one notice with a count', () => {
    let list = addActionError([], 'A', 'a');
    list = addActionError(list, 'B', 'b');
    list = addActionError(list, 'A', 'c');
    expect(list).toEqual([{ id: 'a', content: 'A', count: 2 }, { id: 'b', content: 'B', count: 1 }]);
  });

  it(`keeps only the newest ${MAX_ACTION_ERRORS}`, () => {
    let list = [];
    for (let i = 0; i < MAX_ACTION_ERRORS + 2; i++) list = addActionError(list, `error ${i}`, `id${i}`);
    expect(list.map(n => n.content)).toEqual(
      Array.from({ length: MAX_ACTION_ERRORS }, (_, i) => `error ${i + 2}`));
  });

  it('shows every notice at once, in one container', () => {
    const { container } = render(<NoticeStack notices={[
      { key: 'g', tone: 'success', content: 'Google Photos connected.', onDismiss: () => {} },
      { key: 'u', tone: 'error', header: 'Undo/redo failed', content: 'boom', onDismiss: () => {} },
      { key: 'x', tone: 'error', header: 'Action failed', content: 'again', count: 3, onDismiss: () => {} },
    ]} />);
    expect(container.querySelectorAll('.noticeStack')).toHaveLength(1);
    expect(container.querySelectorAll('.noticeStack .ui.message')).toHaveLength(3);
    expect(screen.getByText('Google Photos connected.')).toBeInTheDocument();
    expect(screen.getByText('boom')).toBeInTheDocument();
    expect(screen.getByText('again (×3)')).toBeInTheDocument();
  });
});
