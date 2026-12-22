// AUDIT.md M1 (fetch on first appearance) and M8 (loading race).
import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, waitFor, act } from '@testing-library/react';
import ImageScreen from './imageScreen';
import { mockApi } from '../test/mockApi';

const UNASSIGNED = 1;
const IGNORE = 2;
const ALICE = 10;
const PEOPLE = [
  { id: UNASSIGNED, person_name: '_NO_FACE_ASSIGNED_', num_faces: 5 },
  { id: IGNORE, person_name: '.ignore', num_faces: 5 },
  { id: ALICE, person_name: 'Alice', num_faces: 3 },
];

function renderScreen(props = {}) {
  return render(
    <ImageScreen
      tab='People'
      api_id={ALICE}
      people={PEOPLE}
      unassigned_person_id={UNASSIGNED}
      ignore_person_id={IGNORE}
      unlabeled={false}
      only_unverified={false}
      possMediaFilter='all'
      showIgnoreReview={false}
      onToggleShowIgnoreReview={() => {}}
      refreshVersion={0}
      galleryRef={React.createRef()}
      updatePersonCounts={() => {}}
      onRecordUndo={() => {}}
      {...props}
    />
  );
}

const page = (ids) => ({ id_list: ids, has_more: false, video_face_ids: [], cluster_groups: {} });
const galleryShown = (container) => container.querySelector('.galleryGrid');

describe('ImageScreen', () => {
  it('fetches and shows the gallery when it first appears with a person already selected', async () => {
    const api = mockApi();
    api.onGet(/paginate_obj_ids\/10\/face_declared$/).reply(200, page([101]));
    api.onGet(/paginate_obj_ids\/10\/face_poss$/).reply(200, page([102]));
    api.onGet(/paginate_obj_ids\/10\/face_ignore_review$/).reply(200, page([]));

    const { container } = renderScreen();

    await waitFor(() => expect(galleryShown(container)).not.toBeNull());
    expect(api.history.get.map(r => r.url)).toEqual(expect.arrayContaining([
      expect.stringMatching(/face_declared$/), expect.stringMatching(/face_poss$/),
    ]));
  });

  it('fetches nothing while no selection exists yet (first visit to Folders)', async () => {
    const api = mockApi();
    const { container } = renderScreen({ tab: 'Folders', api_id: null });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(api.history.get).toHaveLength(0);
    expect(galleryShown(container)).toBeNull();
  });

  it('still finishes loading when all three replies land at the same moment', async () => {
    // All three replies wait on one shared release, so their callbacks run
    // back-to-back before React applies any of their state updates - the
    // exact timing that used to leave `loading` stuck true forever.
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const api = mockApi();
    api.onGet(/face_declared$/).reply(() => gate.then(() => [200, page([101])]));
    api.onGet(/face_poss$/).reply(() => gate.then(() => [200, page([102])]));
    api.onGet(/face_ignore_review$/).reply(() => gate.then(() => [200, page([])]));

    const { container } = renderScreen();
    await act(async () => { release(); await gate; });

    await waitFor(() => expect(galleryShown(container)).not.toBeNull());
  });

  it('refetches on a tab change even when the numeric id is the same', async () => {
    const api = mockApi();
    api.onGet(/paginate_obj_ids\/10\//).reply(200, page([101]));
    const { rerender } = renderScreen();
    await waitFor(() => expect(api.history.get.length).toBeGreaterThan(0));

    rerender(
      <ImageScreen tab='Folders' api_id={ALICE} people={PEOPLE} folders={[{ id: ALICE, top_level_name: 'X', year: 2020 }]}
        unassigned_person_id={UNASSIGNED} ignore_person_id={IGNORE} unlabeled={false} only_unverified={false}
        showIgnoreReview={false} onToggleShowIgnoreReview={() => {}} />
    );
    await waitFor(() => expect(api.history.get.some(r => /paginate_obj_ids\/10\/directory$/.test(r.url))).toBe(true));
  });
});
