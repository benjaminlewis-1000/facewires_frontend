// AUDIT.md H1 stopgap: until undo restores real snapshots, nothing whose
// reverse call damages data may be recorded on the undo stack. The proof
// that the old reverses were wrong is django_picasa_dev's
// api/tests/test_undo_reversals.py.
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import Gallery, { UNDOABLE_BULK_ACTIONS } from './gallery';
import MutableSelect from './mutableSelect';
import { negateDeltas } from './picasaScreen';
import { mockApi } from '../test/mockApi';

const UNASSIGNED = 1;
const IGNORE = 2;
const ALICE = 10;
const BOB = 11;
const PEOPLE = [
  { id: UNASSIGNED, person_name: '_NO_FACE_ASSIGNED_', num_faces: 5 },
  { id: IGNORE, person_name: '.ignore', num_faces: 5 },
  { id: ALICE, person_name: 'Alice', num_faces: 3 },
  { id: BOB, person_name: 'Bob', num_faces: 2 },
];

function renderGallery(props = {}) {
  const ref = React.createRef();
  const onRecordUndo = vi.fn();
  const updatePersonCounts = vi.fn();
  render(
    <Gallery
      ref={ref}
      tab='People'
      img_ids={[]}
      poss_ids={[101, 102]}
      ignore_review_ids={[]}
      people={PEOPLE}
      unassigned_person_id={UNASSIGNED}
      ignore_person_id={IGNORE}
      current_person_id={ALICE}
      unlabeled={true}
      only_unverified={false}
      clusterGroups={{}}
      videoFaceIds={[]}
      updatePersonCounts={updatePersonCounts}
      onRecordUndo={onRecordUndo}
      {...props}
    />
  );
  return { gallery: ref.current, onRecordUndo, updatePersonCounts };
}

describe('Gallery bulk actions (undo stopgap)', () => {
  it('records no bulk action kind as undoable', () => {
    expect(UNDOABLE_BULK_ACTIONS.size).toBe(0);
  });

  it.each(['confirm_proposed', 'close_unassigned', 'close_assigned', 'verify_face', 'flag_for_review', 'close_ignored'])(
    '%s still applies (counts + PATCH) but is not pushed onto the undo stack',
    async (action) => {
      const api = mockApi();
      api.onPatch(/\/faces\/bulk_operation\/$/).reply(200, {});
      const { gallery, onRecordUndo, updatePersonCounts } = renderGallery();

      gallery.runBulkOperation(action, [101]);

      await waitFor(() => expect(api.history.patch).toHaveLength(1));
      expect(JSON.parse(api.history.patch[0].data)).toEqual({
        face_id_list: [101], operation: action, current_person_id: ALICE, request_id: expect.any(String),
      });
      expect(updatePersonCounts).toHaveBeenCalledTimes(1);
      expect(onRecordUndo).not.toHaveBeenCalled();
    }
  );
});

function renderSelect(props = {}) {
  const ref = React.createRef();
  const onRecordUndo = vi.fn();
  render(
    <MutableSelect
      ref={ref}
      peopleOptions={[]}
      get_unique_list={() => [101]}
      face_id={101}
      type='proposed'
      startExpanded={false}
      current_person_id={ALICE}
      unassigned_person_id={UNASSIGNED}
      ignore_person_id={IGNORE}
      ignore_tab={false}
      setInvisible={() => {}}
      updatePersonCounts={() => {}}
      updatePersonList={() => {}}
      onRecordUndo={onRecordUndo}
      {...props}
    />
  );
  return { select: ref.current, onRecordUndo };
}

describe('Send to other person (undo stopgap)', () => {
  const BULK = /\/faces\/bulk_operation\/$/;

  it('is undoable when the face came from the Unassigned tab', async () => {
    const api = mockApi();
    api.onPatch(BULK).reply(200, {});
    const { select, onRecordUndo } = renderSelect({ current_person_id: UNASSIGNED, type: 'unassigned_tab' });

    select.assignPerson('Bob', BOB, true);

    // Recorded once the server has accepted the move (AUDIT.md M6).
    await waitFor(() => expect(onRecordUndo).toHaveBeenCalledTimes(1));
    expect(onRecordUndo.mock.calls[0][0]).toMatchObject({
      kind: 'assign_to_person', faceIds: [101],
      context: { priorPersonId: UNASSIGNED, targetPersonId: BOB },
    });
  });

  it.each([
    ['a suggested face on Alice\'s gallery', { current_person_id: ALICE, type: 'proposed' }],
    ['a confirmed face on Alice\'s gallery', { current_person_id: ALICE, type: 'defined' }],
    ['a candidate on the .ignore tab', { current_person_id: IGNORE, ignore_tab: true, type: 'proposed' }],
  ])('is not undoable for %s', async (_label, props) => {
    const api = mockApi();
    api.onPatch(BULK).reply(200, {});
    const { select, onRecordUndo } = renderSelect(props);

    select.assignPerson('Bob', BOB, true);

    await waitFor(() => expect(api.history.patch).toHaveLength(1));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(onRecordUndo).not.toHaveBeenCalled();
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
