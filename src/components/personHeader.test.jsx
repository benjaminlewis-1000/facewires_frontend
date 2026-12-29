// The person header's "Further Images Unlikely" checkbox (AUDIT.md M11/L4)
// and the Rename/Birthday dialogs' Enter key (AUDIT.md L14), plan step 5.
// - The checkbox used to send a bare "flip it" PUT, retried at two layers,
//   so a lost reply could flip it back; it also changed the person object
//   in place and never put it back on failure.
// - Enter in Rename/Birthday ignored `submitting`, so a second Enter sent
//   the request again.
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, act, waitFor, fireEvent, screen } from '@testing-library/react';
import PicasaScreen from './picasaScreen';
import { mockApi } from '../test/mockApi';

const UNASSIGNED = 1;
const IGNORE = 2;
const BOB = 11;
const CAROL = 13;
const TOGGLE = /\/people\/11\/toggle_further_unlikely\/$/;
const RENAME = /\/people\/11\/rename\/$/;
const BIRTHDAY = /\/people\/11\/set_birth_date\/$/;
const PEOPLE = [
  { id: UNASSIGNED, person_name: '_NO_FACE_ASSIGNED_', num_faces: 5 },
  { id: IGNORE, person_name: '.ignore', num_faces: 5 },
  { id: BOB, person_name: 'Bob', num_faces: 30 },
  { id: CAROL, person_name: 'Carol', num_faces: 4, further_images_unlikely: true },
].map(p => ({ url: `u/${p.id}`, num_possibilities: 0, num_unverified_faces: 0, further_images_unlikely: false, ...p }));

afterEach(() => { vi.restoreAllMocks(); });

async function mountApp() {
  const api = mockApi();
  api.onGet(/\/parameters\/$/).reply(200, { random_access_key: 'k' });
  api.onGet(/\/person_list\//).reply(200, { results: PEOPLE, next: null, count: PEOPLE.length });
  api.onGet(/\/folder_list\//).reply(200, { results: [], next: null, count: 0 });
  api.onGet(/\/paginate_obj_ids\//).reply(200, { id_list: [], has_more: false, video_face_ids: [], cluster_groups: {} });
  const ref = React.createRef();
  render(<PicasaScreen ref={ref} onLogout={() => {}} />);
  await waitFor(() => expect(ref.current.state.counts_fetched).toBe(true));
  api.onGet().reply(200, { results: [], next: null, count: 0 });
  const app = () => ref.current;
  const person = (id) => app().state.people.find(p => p.id === id);
  return { api, app, person };
}

const checkbox = () => screen.getByLabelText('Further Images Unlikely');
// axios sends after a few promise turns, so a duplicate request wouldn't be
// in api.history yet straight after the key press or click.
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });

async function showBob(app) {
  act(() => { app().setApiUrl('person', 'u/11', BOB, 2); });
  await waitFor(() => expect(screen.getByLabelText('Further Images Unlikely')).toBeInTheDocument());
}

describe('"Further Images Unlikely"', () => {
  it('sends the value wanted, shows it at once, and stays disabled until the reply', async () => {
    const { api, app, person } = await mountApp();
    let release;
    api.onPut(TOGGLE).reply(() => new Promise(resolve => { release = resolve; }));
    await showBob(app);
    const before = person(BOB);
    expect(checkbox()).not.toBeChecked();

    fireEvent.click(checkbox());
    await waitFor(() => expect(api.history.put).toHaveLength(1));
    expect(JSON.parse(api.history.put[0].data)).toEqual({ value: true });
    expect(checkbox()).toBeChecked();
    expect(checkbox()).toBeDisabled();
    expect(person(BOB).further_images_unlikely).toBe(true);
    expect(before.further_images_unlikely).toBe(false);  // a new row, not changed in place

    fireEvent.click(checkbox());  // ignored while the first is on its way
    await settle();
    expect(api.history.put).toHaveLength(1);

    await act(async () => { release([200, { success: true, further_images_unlikely: true }]); });
    await waitFor(() => expect(checkbox()).not.toBeDisabled());
    expect(checkbox()).toBeChecked();

    api.resetHandlers();
    api.onPut(TOGGLE).reply(200, { success: true, further_images_unlikely: false });
    fireEvent.click(checkbox());
    await waitFor(() => expect(api.history.put).toHaveLength(2));
    expect(JSON.parse(api.history.put[1].data)).toEqual({ value: false });
    await waitFor(() => expect(checkbox()).not.toBeDisabled());
    expect(checkbox()).not.toBeChecked();
  });

  it('a retry after a lost reply sends the same value again', async () => {
    const { api, app, person } = await mountApp();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      api.onPut(TOGGLE).replyOnce(503).onPut(TOGGLE).reply(200, { success: true, further_images_unlikely: true });
      await showBob(app);
      fireEvent.click(checkbox());
      await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
      await waitFor(() => expect(checkbox()).not.toBeDisabled());
      const sent = api.history.put.map(r => JSON.parse(r.data));
      expect(sent.length).toBeGreaterThan(1);
      sent.forEach(body => expect(body).toEqual({ value: true }));
      expect(person(BOB).further_images_unlikely).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a refused change is put back, with the reason', async () => {
    const { api, app, person } = await mountApp();
    api.onPut(TOGGLE).reply(400, { success: false, error: 'value must be true or false.' });
    await showBob(app);
    fireEvent.click(checkbox());
    await waitFor(() => expect(checkbox()).not.toBeDisabled());
    expect(checkbox()).not.toBeChecked();
    expect(person(BOB).further_images_unlikely).toBe(false);
    expect(app().state.actionErrors.map(n => n.content))
      .toContain('Couldn\'t change "Further Images Unlikely": value must be true or false.');
  });

  it('shows each person\'s own setting', async () => {
    const { app } = await mountApp();
    await showBob(app);
    expect(checkbox()).not.toBeChecked();
    act(() => { app().setApiUrl('person', 'u/13', CAROL, 3); });
    await waitFor(() => expect(checkbox()).toBeChecked());
  });

  it('isn\'t offered on Unassigned', async () => {
    const { app } = await mountApp();
    act(() => { app().setApiUrl('person', 'u/1', UNASSIGNED, -100); });
    await waitFor(() => expect(app().state.api_id).toBe(UNASSIGNED));
    expect(screen.queryByLabelText('Further Images Unlikely')).toBeNull();
  });
});

describe('Rename and Birthday: a second Enter while saving', () => {
  it('Rename sends once', async () => {
    const { api, app, person } = await mountApp();
    let release;
    api.onPut(RENAME).reply(() => new Promise(resolve => { release = resolve; }));
    act(() => { app().openRenameModal(BOB, 'Bob'); });
    const input = screen.getByDisplayValue('Bob');
    fireEvent.change(input, { target: { value: 'Bobby' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(api.history.put).toHaveLength(1));
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.keyDown(input, { key: 'Enter' });
    await settle();
    expect(api.history.put).toHaveLength(1);
    await act(async () => { release([200, { success: true, person_name: 'Bobby' }]); });
    await waitFor(() => expect(app().state.showRenameModal).toBe(false));
    expect(person(BOB).person_name).toBe('Bobby');
  });

  it('Birthday sends once, and Clear can\'t go out alongside it', async () => {
    const { api, app } = await mountApp();
    let release;
    api.onPut(BIRTHDAY).reply(() => new Promise(resolve => { release = resolve; }));
    act(() => { app().openBirthDateModal(BOB, 'Bob', '1990-01-02'); });
    const input = screen.getByDisplayValue('1990-01-02');
    fireEvent.change(input, { target: { value: '1991-03-04' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(api.history.put).toHaveLength(1));
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.click(screen.getByText('Clear'));
    await settle();
    expect(api.history.put).toHaveLength(1);
    expect(JSON.parse(api.history.put[0].data)).toEqual({ birth_date: '1991-03-04' });
    await act(async () => { release([200, { success: true, birth_date: '1991-03-04' }]); });
    await waitFor(() => expect(app().state.showBirthDateModal).toBe(false));
  });
});
