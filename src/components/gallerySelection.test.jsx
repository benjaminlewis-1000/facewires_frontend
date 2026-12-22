// AUDIT.md M3 (cluster-mode shift-click swept in hidden faces), M4 (the
// viewer acted on a different face after a page arrived), L13 (column count
// on cluster toggle), L16 (filter-bar layout on Folders).
import React from 'react';
import { describe, it, expect, beforeAll } from 'vitest';
import { render, fireEvent, waitFor, act } from '@testing-library/react';
import Modal from 'react-modal';
import Gallery from './gallery';
import { mockApi } from '../test/mockApi';

beforeAll(() => { Modal.setAppElement(document.body); });

const UNASSIGNED = 1;
const IGNORE = 2;
const ALICE = 10;
const PEOPLE = [
  { id: UNASSIGNED, person_name: '_NO_FACE_ASSIGNED_', num_faces: 5 },
  { id: IGNORE, person_name: '.ignore', num_faces: 5 },
  { id: ALICE, person_name: 'Alice', num_faces: 3 },
];

function galleryProps(props = {}) {
  return {
    tab: 'People', img_ids: [], poss_ids: [], ignore_review_ids: [], people: PEOPLE,
    unassigned_person_id: UNASSIGNED, ignore_person_id: IGNORE, current_person_id: ALICE,
    unlabeled: false, only_unverified: false, groupByCluster: false, clusterGroups: {}, videoFaceIds: [],
    updatePersonCounts: () => {}, onRecordUndo: () => {},
    ...props,
  };
}

function renderGallery(props = {}) {
  const ref = React.createRef();
  const utils = render(<Gallery ref={ref} {...galleryProps(props)} />);
  const rerender = (more) => utils.rerender(<Gallery ref={ref} {...galleryProps({ ...props, ...more })} />);
  return { ...utils, gallery: () => ref.current, rerender };
}

const click = (gallery, faceId, mods = {}) => act(() => {
  gallery.clickHandler({ shiftKey: false, ctrlKey: false, preventDefault() {}, ...mods }, faceId, 0);
});

describe('shift-click in "Group by cluster" mode', () => {
  // Faces in fetch order 1..7. Clusters: g1 = {2, 3} (opened automatically
  // on mount - it's first among the largest), g2 = {5, 6} (collapsed to a
  // single "×2" tile). The main grid therefore shows 1, 4, [g2], 7.
  const clusterProps = {
    only_unverified: true, groupByCluster: true,
    img_ids: [1, 2, 3, 4, 5, 6, 7],
    clusterGroups: { 2: 'g1', 3: 'g1', 5: 'g2', 6: 'g2' },
  };

  it('selects only the tiles shown between the two clicks', () => {
    const { gallery } = renderGallery(clusterProps);
    expect(gallery().selectableDisplayIds()).toEqual([1, 4, 7]);

    click(gallery(), 1);
    click(gallery(), 7, { shiftKey: true });

    // Before the fix: [1, 2, 3, 4, 5, 6, 7] - the open cluster's faces and
    // the collapsed cluster's faces were swept in by fetch position.
    expect([...gallery().state.imgsSelected].sort()).toEqual([1, 4, 7]);
  });

  it('starts a new selection when the anchor face is no longer on screen', () => {
    const { gallery } = renderGallery(clusterProps);
    click(gallery(), 4);
    act(() => { gallery().setState({ hidden: [4] }); });   // e.g. it was just verified

    click(gallery(), 7, { shiftKey: true });

    expect(gallery().state.imgsSelected).toEqual([7]);
    expect(gallery().state.lastClickedId).toBe(7);
  });

  it('still ranges normally outside cluster mode, skipping actioned faces', () => {
    const { gallery } = renderGallery({ img_ids: [1, 2, 3, 4, 5] });
    act(() => { gallery().setState({ hidden: [3] }); });
    click(gallery(), 2);
    click(gallery(), 5, { shiftKey: true });
    expect([...gallery().state.imgsSelected].sort()).toEqual([2, 4, 5]);
  });
});

describe('image viewer after a page of faces arrives', () => {
  it('C confirms the face on screen, not whatever now sits at its old position', async () => {
    const api = mockApi();
    api.onGet(/keyed_image\/face_source\//).reply(200, { date_taken: '2020-01-01', filename: 'x.jpg' });
    api.onPatch(/\/faces\/bulk_operation\/$/).reply(200, {});
    const { gallery, rerender } = renderGallery({
      unlabeled: true, poss_ids: [201, 202], ignore_review_ids: [301, 302],
    });

    act(() => { gallery().doubleClickHandler({ preventDefault() {} }, 301); });
    expect(gallery().state.modalFaceId).toBe(301);

    // A background page of suggestions lands ahead of the ignore-review
    // group, shifting 301 from position 2 to position 4.
    rerender({ unlabeled: true, poss_ids: [201, 202, 203, 204], ignore_review_ids: [301, 302] });
    expect(gallery().modalIndex()).toBe(4);

    fireEvent.keyDown(document.body, { key: 'c' });

    await waitFor(() => expect(api.history.patch).toHaveLength(1));
    expect(JSON.parse(api.history.patch[0].data)).toMatchObject({
      operation: 'confirm_proposed', face_id_list: [301],
    });
    // ...and auto-advance moves on to the next face after 301, not after 203.
    expect(gallery().state.modalFaceId).toBe(302);
  });
});

describe('grid layout', () => {
  it('recomputes the column count when "Group by cluster" removes the Verify row button', () => {
    const { gallery, rerender } = renderGallery({ only_unverified: true, img_ids: [1, 2] });
    act(() => { gallery().handleListResize({ width: 1050 }); });
    expect(gallery().state.columnCount).toBe(6);   // floor((1050 - 28) / 150)

    rerender({ only_unverified: true, img_ids: [1, 2], groupByCluster: true });
    expect(gallery().state.columnCount).toBe(7);   // no button: floor(1050 / 150)

    rerender({ only_unverified: true, img_ids: [1, 2], groupByCluster: false });
    expect(gallery().state.columnCount).toBe(6);
  });

  it('uses the filter-bar layout only on the People tab', () => {
    const people = renderGallery({ unlabeled: true });
    expect(people.container.querySelector('.imageScreen')).toHaveClass('imageScreenWithFilterBar');
    people.unmount();

    const folders = renderGallery({ unlabeled: true, tab: 'Folders' });
    expect(folders.container.querySelector('.imageScreen')).not.toHaveClass('imageScreenWithFilterBar');
  });
});
