// Fix Geocoding (AUDIT.md L8, L17):
// - L8: "X of Y validated" never moved after Validate/Save/Use-locality.
// - L17: a correction could give a row the same (locality, country, metro)
//   as another row; the two then shared a React key and an edit box until
//   the next reload, where the server shows them as one group.
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import GeocodeReviewTool, { applyGroupChange, reviewMetrics, rowKey } from './geocodeReviewTool';
import { mockApi } from '../test/mockApi';

const LIST = /\/geocode_review\/$/;
const ACTION = /\/geocode_review\/action\/$/;

const group = (overrides) => ({
  locality: 'Pisa', locality_is_approximate: false, state: null, country: 'Italy',
  metro_name: 'Livorno', metro_state: null, metro_distance_km: 20, lat: 43.7, lon: 10.4,
  metro_validated: false, metro_override: false, num_coords: 3, num_images: 30, ...overrides,
});
const PISA_LIVORNO = group({});
const PISA_FLORENCE = group({ metro_name: 'Florence', metro_distance_km: 70, num_coords: 2, num_images: 12, metro_validated: true, metro_override: true });
const BOTHELL = group({ locality: 'Bothell', country: 'United States', state: 'WA', metro_name: 'Seattle', num_images: 7 });

afterEach(() => { vi.restoreAllMocks(); });

describe('applyGroupChange', () => {
  it('patches the row in place when its key stays unique', () => {
    const rows = [PISA_LIVORNO, BOTHELL];
    const next = applyGroupChange(rows, rowKey(BOTHELL), { metro_validated: true });
    expect(next).toEqual([PISA_LIVORNO, { ...BOTHELL, metro_validated: true }]);
    expect(rows[1].metro_validated).toBe(false);   // not mutated
  });

  it('merges a corrected row into the row that already has its new key, where the edited row was', () => {
    const rows = [PISA_LIVORNO, BOTHELL, PISA_FLORENCE];
    const patch = { metro_name: 'Florence', metro_state: null, metro_distance_km: 69, metro_validated: true, metro_override: true };
    const next = applyGroupChange(rows, rowKey(PISA_LIVORNO), patch);
    expect(next.map(rowKey)).toEqual([rowKey(PISA_FLORENCE), rowKey(BOTHELL)]);
    expect(next[0]).toMatchObject({ metro_name: 'Florence', num_images: 42, num_coords: 5, metro_validated: true, metro_override: true, metro_distance_km: 69 });
    expect(new Set(next.map(rowKey)).size).toBe(next.length);
  });

  it('a merged group is validated only if both parts were', () => {
    const rows = [PISA_LIVORNO, { ...PISA_FLORENCE, metro_validated: false, metro_override: false }];
    const next = applyGroupChange(rows, rowKey(PISA_LIVORNO), { metro_name: 'Florence', metro_validated: true, metro_override: true });
    expect(next).toHaveLength(1);
    expect(next[0].metro_validated).toBe(false);
    expect(next[0].metro_override).toBe(true);
  });

  it('only merges rows of the same locality and country', () => {
    const elsewhere = group({ locality: 'Lucca', metro_name: 'Florence' });
    const next = applyGroupChange([PISA_LIVORNO, elsewhere], rowKey(PISA_LIVORNO), { metro_name: 'Florence', metro_validated: true });
    expect(next).toHaveLength(2);
  });

  it('leaves the rows alone if the row is gone', () => {
    const rows = [BOTHELL];
    expect(applyGroupChange(rows, rowKey(PISA_LIVORNO), { metro_validated: true })).toBe(rows);
  });

  it('counts like the server: groups, and validated groups', () => {
    expect(reviewMetrics([PISA_LIVORNO, PISA_FLORENCE, BOTHELL])).toEqual({ total: 3, validated: 1 });
    expect(reviewMetrics([])).toEqual({ total: 0, validated: 0 });
  });
});

async function renderTool(rows) {
  const api = mockApi();
  api.onGet(LIST).reply(200, { results: rows, metrics: reviewMetrics(rows) });
  api.onGet(/\/geocode_review\/search_places\//).reply(200, { results: [] });
  render(<GeocodeReviewTool />);
  await waitFor(() => expect(screen.getByText(/validated$/)).toBeInTheDocument());
  return api;
}
const metricsText = () => document.querySelector('.geocodeMetrics').textContent.trim();
const rowOf = (locality, metro) => Array.from(document.querySelectorAll('tbody tr')).find(tr =>
  tr.textContent.includes(locality) && tr.querySelector('input')?.value === metro);

describe('the Fix Geocoding table', () => {
  it('"X of Y validated" moves with Validate and Use-locality', async () => {
    const api = await renderTool([PISA_LIVORNO, BOTHELL, PISA_FLORENCE]);
    expect(metricsText()).toBe('1 of 3 validated');
    api.onPatch(ACTION).replyOnce(200, { success: true })
      .onPatch(ACTION).replyOnce(200, { success: true, metro_name: 'Bothell', metro_state: null, metro_distance_km: 0 });

    fireEvent.click(within(rowOf('Pisa', 'Livorno')).getByText('Validate'));
    await waitFor(() => expect(metricsText()).toBe('2 of 3 validated'));
    fireEvent.click(within(rowOf('Bothell', 'Seattle')).getByText('Use Bothell instead'));
    await waitFor(() => expect(metricsText()).toBe('3 of 3 validated'));
  });

  it('a correction onto another row\'s place leaves one row, with both counts and no duplicate keys', async () => {
    const errors = vi.spyOn(console, 'error');
    const api = await renderTool([PISA_LIVORNO, BOTHELL, PISA_FLORENCE]);
    api.onPatch(ACTION).reply(200, { success: true, metro_name: 'Florence', metro_state: null, metro_distance_km: 69 });

    const livorno = rowOf('Pisa', 'Livorno');
    fireEvent.change(livorno.querySelector('input'), { target: { value: 'Florence' } });
    fireEvent.click(within(livorno).getByText('Save correction'));

    // Pisa (now Florence, validated) and Bothell (not yet).
    await waitFor(() => expect(metricsText()).toBe('1 of 2 validated'));
    const pisaRows = Array.from(document.querySelectorAll('tbody tr')).filter(tr => tr.textContent.includes('Pisa'));
    expect(pisaRows).toHaveLength(1);
    expect(pisaRows[0].querySelector('input').value).toBe('Florence');
    expect(within(pisaRows[0]).getByText('42')).toBeInTheDocument();
    expect(errors.mock.calls.some(args => String(args[0]).includes('same key'))).toBe(false);
    expect(JSON.parse(api.history.patch[0].data)).toMatchObject({ locality: 'Pisa', metro_name: 'Livorno', action: 'correct', metro_name_correction: 'Florence' });
  });

  it('a failed action leaves the count and rows as they were', async () => {
    const api = await renderTool([PISA_LIVORNO, BOTHELL]);
    api.onPatch(ACTION).reply(400, { error: '"Nowhere" isn\'t a place we could recognize.' });
    const livorno = rowOf('Pisa', 'Livorno');
    fireEvent.change(livorno.querySelector('input'), { target: { value: 'Nowhere' } });
    fireEvent.click(within(livorno).getByText('Save correction'));
    await waitFor(() => expect(screen.getByText('"Nowhere" isn\'t a place we could recognize.')).toBeInTheDocument());
    expect(metricsText()).toBe('0 of 2 validated');
  });
});
