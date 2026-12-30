// AUDIT.md E9: pages streaming into a big queue used to rebuild every tile
// table per page (O(n^2) per load). Gallery now only adds the new page's
// tiles when a page just extends a group. After every step here, the
// streamed gallery's tables must match a gallery built fresh from the same
// ids in one go.
import React from 'react';
import { describe, it, expect, beforeAll } from 'vitest';
import { render } from '@testing-library/react';
import Modal from 'react-modal';
import Gallery, { startsWith } from './gallery';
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

const range = (from, to) => Array.from({ length: to - from }, (_, i) => from + i);

function tables(g) {
  return {
    items: g.itemsRef.map(item => [...item]),
    typeById: { ...g._typeById },
    idToIndex: { ...g._idToIndex },
    clusterOrder: [...g._clusterOrder],
    clusterMembers: JSON.parse(JSON.stringify(g._clusterMembers)),
    groupIdByFace: { ...g._groupIdByFace },
  };
}

// The gallery fed `steps` one after another, checked after each against a
// fresh gallery given that step's props directly.
function streamAndCompare(steps) {
  mockApi().onAny().reply(200, {});
  const ref = React.createRef();
  const utils = render(<Gallery ref={ref} {...galleryProps(steps[0])} />);
  const fresh = React.createRef();
  for (let i = 0; i < steps.length; i++) {
    if (i > 0) utils.rerender(<Gallery ref={ref} {...galleryProps(steps[i])} />);
    const other = render(<Gallery ref={fresh} {...galleryProps(steps[i])} />);
    expect(tables(ref.current), `step ${i}`).toEqual(tables(fresh.current));
    other.unmount();
  }
  return ref.current;
}

describe('streaming pages into a gallery', () => {
  it('matches a full rebuild whichever group grows, including the middle one', () => {
    const img1 = [1, 2];
    const img2 = [1, 2, 3, 4];
    const poss1 = range(100, 110);
    const poss2 = range(100, 125);
    const review = [900, 901];
    streamAndCompare([
      { img_ids: img1 },
      { img_ids: img1, poss_ids: poss1 },
      { img_ids: img2, poss_ids: poss1 },                          // confirmed faces grow: suggestions move along
      { img_ids: img2, poss_ids: poss1, ignore_review_ids: review },
      { img_ids: img2, poss_ids: poss2, ignore_review_ids: review }, // suggestions grow: ignore-review moves along
      { img_ids: img2, poss_ids: [], ignore_review_ids: review },    // sort or filter change empties the group...
      { img_ids: img2, poss_ids: [500, 501], ignore_review_ids: review }, // ...then page 1 of the new order
      { img_ids: img2, poss_ids: [500, 501], ignore_review_ids: review, current_person_id: UNASSIGNED },
    ]);
  });

  it('two groups growing in the same update', () => {
    streamAndCompare([
      { img_ids: [1], poss_ids: [100], ignore_review_ids: [900] },
      { img_ids: [1, 2, 3], poss_ids: [100, 101], ignore_review_ids: [900, 901, 902] },
    ]);
  });

  it('a list that changes without just growing is rebuilt', () => {
    streamAndCompare([
      { img_ids: [1, 2, 3], poss_ids: [100, 101] },
      { img_ids: [1, 3], poss_ids: [100, 101] },        // shrank
      { img_ids: [1, 3], poss_ids: [101, 100] },        // reordered
      { img_ids: [1, 3], poss_ids: [101, 100, 102] },
    ]);
  });

  it('clusters build up page by page on the verify screen', () => {
    const g = streamAndCompare([
      { only_unverified: true, img_ids: [1, 2, 3], clusterGroups: { 1: 'a', 2: 'a' } },
      { only_unverified: true, img_ids: [1, 2, 3, 4, 5, 6], clusterGroups: { 1: 'a', 2: 'a', 4: 'b', 5: 'b', 6: 'b' } },
      { only_unverified: true, img_ids: [1, 2, 3, 4, 5, 6, 7], clusterGroups: { 1: 'a', 2: 'a', 4: 'b', 5: 'b', 6: 'b', 7: 'a' } },
    ]);
    expect(g._clusterOrder).toEqual(['a', 'b']);  // same size: a's first face comes first
    expect(g._clusterMembers).toEqual({ a: [1, 2, 7], b: [4, 5, 6] });
  });

  it('a long stream: 40 pages of suggestions after some confirmed faces', () => {
    const steps = [];
    let img = [];
    let poss = [];
    for (let page = 0; page < 40; page++) {
      if (page % 10 === 3) img = img.concat(range(10000 + page * 10, 10000 + page * 10 + 10));
      poss = poss.concat(range(page * 50, page * 50 + 50));
      steps.push({ img_ids: img, poss_ids: poss });
    }
    const g = streamAndCompare(steps);
    expect(g.itemsRef).toHaveLength(img.length + poss.length);
    expect(g.itemsRef.map(([position]) => position)).toEqual(range(0, img.length + poss.length));
  });

  it('a tile that moved gets a new array; one that didn\'t keeps its own', () => {
    mockApi().onAny().reply(200, {});
    const ref = React.createRef();
    const utils = render(<Gallery ref={ref} {...galleryProps({ img_ids: [1], poss_ids: [100, 101] })} />);
    const [first, second] = ref.current.itemsRef;
    utils.rerender(<Gallery ref={ref} {...galleryProps({ img_ids: [1, 2], poss_ids: [100, 101] })} />);
    expect(ref.current.itemsRef[0]).toBe(first);       // face 1 stayed at 0
    expect(ref.current.itemsRef[2]).not.toBe(second);  // face 100 moved from 1 to 2
    expect(second).toEqual([1, 100, 'proposed']);      // and the old array wasn't changed
  });
});

describe('startsWith', () => {
  it('compares element by element', () => {
    expect(startsWith([1, 2, 3], [1, 2])).toBe(true);
    expect(startsWith([1, 2, 3], [])).toBe(true);
    expect(startsWith([1, 2], [1, 2, 3])).toBe(false);
    expect(startsWith([1, 3, 2], [1, 2])).toBe(false);
    const same = [4, 5];
    expect(startsWith(same, same)).toBe(true);
  });
});
