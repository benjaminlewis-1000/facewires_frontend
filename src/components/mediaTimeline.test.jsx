// Media Timeline (AUDIT.md L6): a late reply could replace a newer chart, and
// labels followed the granularity buttons rather than the chart on screen
// (week labels on month buckets read "NaN/NaN"). "Last N" fetched on every
// keystroke.
import React from 'react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import MediaTimelineTool from './mediaTimelineTool';
import { mockApi } from '../test/mockApi';

const PEOPLE = /\/media_timeline\/people\/$/;
const SETTINGS = /\/frontend_settings\/media_timeline_selection\/$/;
const COUNTS = /\/media_timeline\/counts\//;

const MONTHS = { buckets: ['2026-11', '2026-12'], series: [{ person_id: 1, person_name: 'Alice', counts: [3, 4] }] };
const WEEKS = { buckets: ['2026-12-21', '2026-12-28'], series: [{ person_id: 1, person_name: 'Alice', counts: [1, 2] }] };

afterEach(() => { vi.restoreAllMocks(); });

// Counts replies are held until the test lets each one land, in any order.
function setup() {
  const api = mockApi();
  api.onGet(PEOPLE).reply(200, [{ id: 1, person_name: 'Alice', earliest_valid_date_utc: 1 }]);
  api.onGet(SETTINGS).reply(200, { value: { person_ids: [1], granularity: 'month', nPeriods: 12 } });
  api.onPut(SETTINGS).reply(200, {});
  const pending = [];
  api.onGet(COUNTS).reply(config => new Promise(resolve => { pending.push({ url: config.url, resolve }); }));
  render(<MediaTimelineTool />);
  const land = async (index, body) => { await act(async () => { pending[index].resolve([200, body]); }); };
  return { api, pending, land };
}
const labels = () => Array.from(document.querySelectorAll('.mtXAxisLabel')).map(el => el.textContent);
const countUrls = (api) => api.history.get.filter(r => COUNTS.test(r.url)).map(r => r.url);

describe('the chart', () => {
  it('a slow earlier reply does not replace a newer chart', async () => {
    const { pending, land } = setup();
    await waitFor(() => expect(pending).toHaveLength(1));          // month
    fireEvent.click(screen.getByText('Week'));
    await waitFor(() => expect(pending).toHaveLength(2));          // week
    expect(pending[1].url).toMatch(/granularity=week/);

    await land(1, WEEKS);
    expect(labels()).toEqual(['12/21', '12/28']);
    await land(0, MONTHS);                                          // the month reply, late
    expect(labels()).toEqual(['12/21', '12/28']);
    expect(document.body.textContent).not.toMatch(/NaN/);
  });

  it('labels follow the chart on screen, not the button just clicked', async () => {
    const { pending, land } = setup();
    await waitFor(() => expect(pending).toHaveLength(1));
    await land(0, MONTHS);
    expect(labels()).toEqual(["Nov '26", "Dec '26"]);

    fireEvent.click(screen.getByText('Week'));                      // week reply not back yet
    await waitFor(() => expect(pending).toHaveLength(2));
    expect(labels()).toEqual(["Nov '26", "Dec '26"]);
    expect(document.body.textContent).not.toMatch(/NaN/);
    await land(1, WEEKS);
    expect(labels()).toEqual(['12/21', '12/28']);
  });

  it('a late error from an earlier request is ignored too', async () => {
    const api = mockApi();
    api.onGet(PEOPLE).reply(200, [{ id: 1, person_name: 'Alice', earliest_valid_date_utc: 1 }]);
    api.onGet(SETTINGS).reply(200, { value: { person_ids: [1], granularity: 'month', nPeriods: 12 } });
    api.onPut(SETTINGS).reply(200, {});
    let failFirst;
    api.onGet(COUNTS).replyOnce(() => new Promise(resolve => { failFirst = () => resolve([400, {}]); }))
      .onGet(COUNTS).reply(200, WEEKS);
    render(<MediaTimelineTool />);
    await waitFor(() => expect(failFirst).toBeDefined());
    fireEvent.click(screen.getByText('Week'));
    await waitFor(() => expect(labels()).toEqual(['12/21', '12/28']));
    await act(async () => { failFirst(); });
    expect(screen.queryByText(/Could not load counts/)).toBeNull();
    expect(labels()).toEqual(['12/21', '12/28']);
  });

  it('removing the last person drops a reply still on its way', async () => {
    const { pending, land } = setup();
    await waitFor(() => expect(pending).toHaveLength(1));
    fireEvent.click(screen.getByLabelText('Remove Alice'));
    await land(0, MONTHS);
    expect(labels()).toEqual([]);
    expect(screen.getByText('Select at least one person to see their timeline.')).toBeInTheDocument();

    // Adding someone again shows "Loading", not the dropped reply's chart.
    fireEvent.change(document.querySelector('.mtPickerInput'), { target: { value: 'Ali' } });
    fireEvent.mouseDown(document.querySelector('.mtPickerOption'));
    await waitFor(() => expect(pending).toHaveLength(2));
    expect(labels()).toEqual([]);
    expect(screen.getByText('Loading from backend...')).toBeInTheDocument();
    await land(1, { ...MONTHS, buckets: ['2026-10', '2026-11'] });
    expect(labels()).toEqual(["Oct '26", "Nov '26"]);
  });
});

describe('"Last N"', () => {
  const input = () => document.querySelector('.mtPeriodsInput');

  it('fetches once typing stops, not on every keystroke', async () => {
    const { api, pending, land } = setup();
    await waitFor(() => expect(pending).toHaveLength(1));
    await land(0, MONTHS);
    fireEvent.change(input(), { target: { value: '2' } });
    fireEvent.change(input(), { target: { value: '24' } });
    expect(countUrls(api)).toHaveLength(1);
    await waitFor(() => expect(countUrls(api)).toHaveLength(2), { timeout: 2000 });
    expect(countUrls(api)[1]).toMatch(/n_periods=24/);
    await new Promise(resolve => setTimeout(resolve, 500));
    expect(countUrls(api)).toHaveLength(2);
  });

  it('can be cleared while typing; leaving it blank puts the current value back without a fetch', async () => {
    const { api, pending, land } = setup();
    await waitFor(() => expect(pending).toHaveLength(1));
    await land(0, MONTHS);
    fireEvent.change(input(), { target: { value: '' } });
    expect(input().value).toBe('');
    fireEvent.blur(input());
    expect(input().value).toBe('12');
    await new Promise(resolve => setTimeout(resolve, 500));
    expect(countUrls(api)).toHaveLength(1);
  });

  it('caps a typed value at the most the server allows', async () => {
    const { api, pending, land } = setup();
    await waitFor(() => expect(pending).toHaveLength(1));
    await land(0, MONTHS);
    fireEvent.change(input(), { target: { value: '9999' } });
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(input().value).toBe('520');
    await waitFor(() => expect(countUrls(api)).toHaveLength(2));
    expect(countUrls(api)[1]).toMatch(/n_periods=520/);
  });

  it('Enter applies at once', async () => {
    const { api, pending, land } = setup();
    await waitFor(() => expect(pending).toHaveLength(1));
    await land(0, MONTHS);
    fireEvent.change(input(), { target: { value: '6' } });
    fireEvent.keyDown(input(), { key: 'Enter' });
    await waitFor(() => expect(countUrls(api)).toHaveLength(2));
    expect(countUrls(api)[1]).toMatch(/n_periods=6/);
    expect(screen.getByText(/over the last 6 months/)).toBeInTheDocument();
  });
});
