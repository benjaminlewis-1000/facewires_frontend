// AUDIT.md H2 (hotkeys must not fire while typing) and Q1 (Delete asks
// before hard-ignoring).
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent, waitFor, act } from '@testing-library/react';
import Gallery, { isTypingTarget } from './gallery';
import { mockApi } from '../test/mockApi';

const UNASSIGNED = 1;
const IGNORE = 2;
const ALICE = 10;
const PEOPLE = [
  { id: UNASSIGNED, person_name: '_NO_FACE_ASSIGNED_', num_faces: 5 },
  { id: IGNORE, person_name: '.ignore', num_faces: 5 },
  { id: ALICE, person_name: 'Alice', num_faces: 3 },
];

function renderGalleryWithSelection(props = {}) {
  const ref = React.createRef();
  render(
    <Gallery
      ref={ref}
      tab='People'
      img_ids={[101, 102]}
      poss_ids={[]}
      ignore_review_ids={[]}
      people={PEOPLE}
      unassigned_person_id={UNASSIGNED}
      ignore_person_id={IGNORE}
      current_person_id={ALICE}
      unlabeled={false}
      only_unverified={false}
      clusterGroups={{}}
      videoFaceIds={[]}
      updatePersonCounts={() => {}}
      onRecordUndo={() => {}}
      {...props}
    />
  );
  act(() => { ref.current.setState({ imgsSelected: [101, 102] }); });
  return ref.current;
}

// A real text box elsewhere on the page - the person search, the Rename
// modal, etc. Gallery's listener is on `document`, so keystrokes typed here
// reach it by bubbling.
function addTextBox() {
  const input = document.createElement('input');
  document.body.appendChild(input);
  input.focus();
  return input;
}

describe('isTypingTarget', () => {
  it('recognizes text-entry elements', () => {
    expect(isTypingTarget(document.createElement('input'))).toBe(true);
    expect(isTypingTarget(document.createElement('textarea'))).toBe(true);
    expect(isTypingTarget(document.createElement('select'))).toBe(true);
    expect(isTypingTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true);
    expect(isTypingTarget(document.body)).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });
});

describe('Shift+R (remove from person)', () => {
  it('does nothing while typing a capital R in a text box', async () => {
    const api = mockApi();
    api.onPatch(/\/faces\/bulk_operation\/$/).reply(200, {});
    const gallery = renderGalleryWithSelection();
    const input = addTextBox();

    fireEvent.keyDown(input, { key: 'R', shiftKey: true });

    await new Promise(resolve => setTimeout(resolve, 20));
    expect(api.history.patch).toHaveLength(0);
    expect(gallery.state.imgsSelected).toEqual([101, 102]);
    input.remove();
  });

  it('still works as a hotkey outside text boxes', async () => {
    const api = mockApi();
    api.onPatch(/\/faces\/bulk_operation\/$/).reply(200, {});
    renderGalleryWithSelection();

    fireEvent.keyDown(document.body, { key: 'R', shiftKey: true });

    await waitFor(() => expect(api.history.patch).toHaveLength(1));
    expect(JSON.parse(api.history.patch[0].data)).toMatchObject({
      operation: 'close_assigned', face_id_list: [101, 102],
    });
  });
});

describe('Delete (hard ignore) on the .ignore tab', () => {
  it('does nothing while typing in a text box - no prompt, no request', async () => {
    const api = mockApi();
    api.onPatch(/\/faces\/bulk_operation\/$/).reply(200, {});
    const confirm = vi.spyOn(window, 'confirm');
    renderGalleryWithSelection({ current_person_id: IGNORE });
    const input = addTextBox();

    fireEvent.keyDown(input, { key: 'Delete' });

    await new Promise(resolve => setTimeout(resolve, 20));
    expect(confirm).not.toHaveBeenCalled();
    expect(api.history.patch).toHaveLength(0);
    input.remove();
  });

  it('asks first, and cancelling sends nothing', async () => {
    const api = mockApi();
    api.onPatch(/\/faces\/bulk_operation\/$/).reply(200, {});
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const gallery = renderGalleryWithSelection({ current_person_id: IGNORE });

    fireEvent.keyDown(document.body, { key: 'Delete' });

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0][0]).toMatch(/Hard-ignore 2 faces/);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(api.history.patch).toHaveLength(0);
    expect(gallery.state.imgsSelected).toEqual([101, 102]);
  });

  it('hard-ignores the selection once confirmed', async () => {
    const api = mockApi();
    api.onPatch(/\/faces\/bulk_operation\/$/).reply(200, {});
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderGalleryWithSelection({ current_person_id: IGNORE });

    fireEvent.keyDown(document.body, { key: 'Delete' });

    await waitFor(() => expect(api.history.patch).toHaveLength(1));
    expect(JSON.parse(api.history.patch[0].data)).toMatchObject({
      operation: 'close_ignored', face_id_list: [101, 102], current_person_id: IGNORE,
    });
  });

  it('never prompts when nothing is selected', () => {
    mockApi();
    const confirm = vi.spyOn(window, 'confirm');
    const gallery = renderGalleryWithSelection({ current_person_id: IGNORE });
    act(() => { gallery.setState({ imgsSelected: [] }); });

    fireEvent.keyDown(document.body, { key: 'Delete' });

    expect(confirm).not.toHaveBeenCalled();
  });
});
