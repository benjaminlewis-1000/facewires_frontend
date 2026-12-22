// AUDIT.md H4 (regex characters crashed the app) and M7 (Enter could
// create a junk person from half-typed text).
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import MutableSelect, { nameMatches, searchRows } from './mutableSelect';

const PEOPLE_OPTIONS = [
  { key: 0, text: 'Anna Smith', api_key: 10 },
  { key: 1, text: 'Bob', api_key: 11 },
  { key: 2, text: 'J. (Jr) Doe', api_key: 12 },
];

describe('nameMatches / searchRows', () => {
  it('matches case-insensitively as plain text, regex characters included', () => {
    expect(nameMatches('Anna Smith', 'ann')).toBe(true);
    expect(nameMatches('J. (Jr) Doe', '(jr')).toBe(true);
    expect(nameMatches('Bob', '.*')).toBe(false);
    expect(() => nameMatches('Bob', '([')).not.toThrow();
  });

  it('appends a Create row for new text, after the matches', () => {
    const rows = searchRows(PEOPLE_OPTIONS, 'Ann');
    expect(rows.map(r => r.text)).toEqual(['Anna Smith', 'Ann']);
    expect(rows[1].create).toBe(true);
  });

  it('offers no Create row for blank text or an exact (case-insensitive) existing name', () => {
    expect(searchRows(PEOPLE_OPTIONS, '   ').some(r => r.create)).toBe(false);
    expect(searchRows(PEOPLE_OPTIONS, 'bob').some(r => r.create)).toBe(false);
  });

  it('trims the name a Create row would use', () => {
    expect(searchRows(PEOPLE_OPTIONS, '  Carol ').at(-1)).toMatchObject({ create: true, text: 'Carol' });
  });
});

function renderSearch() {
  const ref = React.createRef();
  render(
    <MutableSelect
      ref={ref}
      peopleOptions={PEOPLE_OPTIONS}
      get_unique_list={() => [101]}
      face_id={101}
      type='unassigned_tab'
      startExpanded={true}
      current_person_id={1}
      unassigned_person_id={1}
      ignore_person_id={2}
      ignore_tab={false}
      setInvisible={() => {}}
      updatePersonCounts={() => {}}
      updatePersonList={() => {}}
    />
  );
  const select = ref.current;
  const assignPerson = vi.spyOn(select, 'assignPerson').mockImplementation(() => {});
  return { input: screen.getByRole('textbox'), assignPerson };
}

const typeInto = (input, value) => fireEvent.change(input, { target: { value } });
const pressEnter = input => fireEvent.keyPress(input, { key: 'Enter', code: 'Enter', charCode: 13 });

describe('MutableSelect search box', () => {
  it.each(['(', '[', '*', '+', '?', '\\', 'a(b'])('typing %s does not crash', (text) => {
    const { input } = renderSearch();
    expect(() => typeInto(input, text)).not.toThrow();
    expect(screen.getByRole('listbox')).toBeInTheDocument();
  });

  it('finds a name containing regex characters literally', () => {
    const { input } = renderSearch();
    typeInto(input, '(jr');
    expect(screen.getByText('J. (Jr) Doe')).toBeInTheDocument();
  });

  it('Enter picks the highlighted match, not the typed text', () => {
    const { input, assignPerson } = renderSearch();
    typeInto(input, 'Ann');
    pressEnter(input);
    expect(assignPerson).toHaveBeenCalledWith('Anna Smith', 10, true);
  });

  it('creating a new person requires choosing the Create row', () => {
    const { input, assignPerson } = renderSearch();
    typeInto(input, 'Ann');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    pressEnter(input);
    expect(assignPerson).toHaveBeenCalledWith('Ann', -1, false);
  });

  it('a stale highlight is reset by typing, so Enter can\'t create junk', () => {
    const { input, assignPerson } = renderSearch();
    // Arrow down through the unfiltered list to the 3rd person...
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    // ...then narrow it to one match. Before the fix, the old index pointed
    // past the end of the list and Enter created a person named "Anna".
    typeInto(input, 'Anna');
    pressEnter(input);
    expect(assignPerson).toHaveBeenCalledWith('Anna Smith', 10, true);
  });

  it('clicking the Create row creates the person', () => {
    const { input, assignPerson } = renderSearch();
    typeInto(input, 'Carol');
    fireEvent.click(screen.getByText(/Create new person/));
    expect(assignPerson).toHaveBeenCalledWith('Carol', -1, false);
  });
});
