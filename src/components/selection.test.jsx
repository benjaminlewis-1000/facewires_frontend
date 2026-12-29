// AUDIT.md M1 (selection lost/blank gallery after a tab switch), M10
// (sidebar highlight by id, not row position), L12 (re-sort after rename),
// L7 (folder list edge cases).
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { tabSwitchState, renamePerson } from './picasaScreen';
import PersonSidebar from './personSidebar';
import FolderSidebar from './folderSidebar';

const UNASSIGNED = { id: 1, person_name: '_NO_FACE_ASSIGNED_', url: 'u/1', num_faces: 9, num_possibilities: 4, num_unverified_faces: 9 };
const IGNORE = { id: 2, person_name: '.ignore', url: 'u/2', num_faces: 5, num_possibilities: 0, num_unverified_faces: 0 };
const ALICE = { id: 10, person_name: 'Alice', url: 'u/10', num_faces: 3, num_possibilities: 1, num_unverified_faces: 2 };
const BOB = { id: 11, person_name: 'Bob', url: 'u/11', num_faces: 2, num_possibilities: 0, num_unverified_faces: 0 };
const PEOPLE = [IGNORE, UNASSIGNED, ALICE, BOB];

describe('tabSwitchState', () => {
  const onAliceFlagged = {
    tab: 'People', api_id: 2, api_source: 'u/2', selectedIndex: 0,
    reviewFlaggedOnly: true, reviewFlaggedUnverifiedOnly: false, reviewFlaggedNoProposalOnly: false,
  };

  it('restores the People selection (and .ignore sub-view) after visiting Tools', () => {
    const toTools = tabSwitchState(onAliceFlagged, 'Tools');
    const afterTools = { ...onAliceFlagged, ...toTools };
    const back = { ...afterTools, ...tabSwitchState(afterTools, 'People') };
    expect(back).toMatchObject({ tab: 'People', api_id: 2, reviewFlaggedOnly: true });
  });

  it('starts Folders with nothing selected, then remembers each tab separately', () => {
    let state = { ...onAliceFlagged };
    state = { ...state, ...tabSwitchState(state, 'Folders') };
    expect(state).toMatchObject({ tab: 'Folders', api_id: null, reviewFlaggedOnly: false });

    state = { ...state, api_id: 7, api_source: 'd/7', selectedIndex: 3 };   // FolderSidebar picks folder 7
    state = { ...state, ...tabSwitchState(state, 'People') };
    expect(state).toMatchObject({ tab: 'People', api_id: 2, reviewFlaggedOnly: true });

    state = { ...state, ...tabSwitchState(state, 'Folders') };
    expect(state).toMatchObject({ tab: 'Folders', api_id: 7, api_source: 'd/7' });
  });

  it('is a no-op when re-selecting the current tab', () => {
    expect(tabSwitchState(onAliceFlagged, 'People')).toBe(null);
  });
});

describe('renamePerson', () => {
  it('renames and keeps the list in name order', () => {
    const renamed = renamePerson([ALICE, BOB], 10, 'Zed');
    expect(renamed.map(p => p.person_name)).toEqual(['Bob', 'Zed']);
  });
});

function renderSidebar(props = {}) {
  const setSource = vi.fn();
  const utils = render(
    <PersonSidebar
      people={PEOPLE}
      selectedId={BOB.id}
      setSource={setSource}
      unlabeled={false}
      only_unverified={false}
      possMediaFilter='all'
      countsLoaded={true}
      showIgnoreReview={false}
      reviewFlaggedOnly={false}
      reviewFlaggedUnverifiedOnly={false}
      reviewFlaggedNoProposalOnly={false}
      {...props}
    />
  );
  return { ...utils, setSource };
}

const rowFor = (name) => screen.getByRole('button', { name: new RegExp(`^${name}\\b`) });

describe('PersonSidebar selection', () => {
  it('highlights the selected person by id, and keeps it there when a person is added above', () => {
    const { rerender, setSource } = renderSidebar();
    expect(rowFor('Bob')).toHaveClass('click-state');

    const aaron = { id: 12, person_name: 'Aaron', url: 'u/12', num_faces: 1, num_possibilities: 0, num_unverified_faces: 1 };
    rerender(
      <PersonSidebar people={[IGNORE, UNASSIGNED, aaron, ALICE, BOB]} selectedId={BOB.id} setSource={setSource}
        unlabeled={false} only_unverified={false} possMediaFilter='all' countsLoaded={true} showIgnoreReview={false} />
    );
    expect(rowFor('Bob')).toHaveClass('click-state');
    expect(rowFor('Aaron')).toHaveClass('base-state');
    expect(rowFor('Alice')).toHaveClass('base-state');
  });

  it('does not pick a selection of its own on mount when the current one is visible', () => {
    const { setSource } = renderSidebar();
    expect(setSource).not.toHaveBeenCalled();
  });

  it('moves to the next visible person when the restored selection is filtered out', () => {
    // "Only Unverified" hides Unassigned and anyone with nothing to verify.
    const { setSource } = renderSidebar({ selectedId: UNASSIGNED.id, only_unverified: true });
    expect(setSource).toHaveBeenCalledWith('person', ALICE.url, ALICE.id, expect.any(Number));
  });
});

describe('PersonSidebar right-click menu', () => {
  const menuItems = () => [...document.querySelectorAll('.contexify_item')].map(e => e.textContent.trim());

  it('offers rename and merge for a person, and calls back with who it was', async () => {
    const onRenamePerson = vi.fn();
    const onMergePerson = vi.fn();
    renderSidebar({ onRenamePerson, onMergePerson });
    fireEvent.contextMenu(rowFor('Alice'));
    await waitFor(() => expect(menuItems()).toEqual(['Rename person', 'Merge into...']));
    fireEvent.click(screen.getByText('Merge into...'));
    expect(onMergePerson).toHaveBeenCalledWith(ALICE.id, 'Alice');
  });

  it('offers nothing for Unassigned or .ignore, which can be neither renamed nor merged (AUDIT.md Q16)', async () => {
    renderSidebar({ onRenamePerson: vi.fn(), onMergePerson: vi.fn() });
    fireEvent.contextMenu(rowFor('Unassigned'));
    fireEvent.contextMenu(rowFor('.ignore'));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(menuItems()).toEqual([]);
  });
});

describe('FolderSidebar', () => {
  const FOLDERS = [
    { id: 7, url: 'd/7', top_level_name: 'Beach', num_images: 12, year: 2021 },
    { id: 8, url: 'd/8', top_level_name: 'Hike', num_images: 4, year: 2021 },
    { id: 2021, url: 'd/2021', top_level_name: 'Old', num_images: 3, year: 2014 },
  ];

  it('selects the first folder on a first visit (nothing selected yet)', () => {
    const setSource = vi.fn();
    render(<FolderSidebar folders={FOLDERS} selectedId={null} setSource={setSource} />);
    expect(setSource).toHaveBeenCalledWith('folder', 'd/7', 7, 0);
  });

  it('keeps a remembered folder and highlights it', () => {
    const setSource = vi.fn();
    render(<FolderSidebar folders={FOLDERS} selectedId={8} setSource={setSource} />);
    expect(setSource).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /^Hike/ })).toHaveClass('click-state');
    expect(screen.getByRole('button', { name: /^Beach/ })).toHaveClass('base-state');
  });

  it('renders an empty folder list without crashing', () => {
    render(<FolderSidebar folders={[]} selectedId={null} setSource={vi.fn()} />);
    expect(screen.getByText('No folders yet')).toBeInTheDocument();
  });

  it('shows each year divider once, even when a folder id equals a year', () => {
    render(<FolderSidebar folders={FOLDERS} selectedId={7} setSource={vi.fn()} />);
    expect(screen.getAllByText('2021')).toHaveLength(1);
    expect(screen.getAllByText('2014')).toHaveLength(1);
  });
});
