// Rotation Review grid behaviour (AUDIT.md L9, E7):
// - L9: when the cursor has run out, the grid is empty and the server still
//   counts flagged images, it fetches again from the top instead of showing
//   "Loading more..." forever; with nothing left it says so.
// - E7: hovering a tile doesn't re-render anything, and a change to one tile
//   redraws that tile alone.
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, act, waitFor, screen, fireEvent } from '@testing-library/react';
import RotationReviewTool, { RotationReviewTile } from './rotationReviewTool';
import { mockApi } from '../test/mockApi';

const LIST = /\/rotation_review\/\?/;
const BULK = /\/rotation_review\/bulk_action\/$/;

const row = (id, proposed = 90) => ({
  id, filename: `/photos/${id}.jpg`, proposed_rotation_degrees: proposed, face_count: 1,
  preview_url: `https://api/keyed_image/rotation_preview/?id=${id}&access_key=k`, sort_key: `k${id}:${id}`,
});
const ROWS = [row(1), row(2, -90), row(3, 180)];

const listReply = (rows, count = rows.length, nextAfter = null) => [200, { count, results: rows, next_after: nextAfter }];
const commitReply = (dismissed) => [200, { confirmed: 0, dismissed, rejected: [], undo_token: 't' }];
const listUrls = (api) => api.history.get.filter(r => LIST.test(r.url)).map(r => r.url);
const tileIds = () => Array.from(document.querySelectorAll('.rotationReviewTile img')).map(img =>
  Number(new URL(img.getAttribute('src')).searchParams.get('id')));
const tileFor = (id) => document.querySelector(`.rotationReviewTile img[src*="id=${id}&"]`).closest('.rotationReviewTile');
const chipFor = (id) => tileFor(id).querySelector('.rotationReviewChip').textContent;

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function renderTool() {
  const ref = React.createRef();
  render(<RotationReviewTool ref={ref} onRecordUndo={vi.fn()} />);
  await waitFor(() => expect(ref.current.state.loading).toBe(false));
  return () => ref.current;
}

describe('running out of images (L9)', () => {
  it('fetches from the top when the cursor ran out but the server counts images flagged since', async () => {
    const api = mockApi();
    // 3 flagged, but this pass's cursor only reaches 2 of them: the third
    // was flagged after the session started and sorts before the cursor.
    api.onGet(LIST).replyOnce(...listReply(ROWS.slice(0, 2), 3, null))
      .onGet(LIST).replyOnce(...listReply([row(7)], 1, null));
    api.onPatch(BULK).reply(...commitReply(2));
    const tool = await renderTool();

    await act(async () => { tool().handleRowAction(2); });
    await waitFor(() => expect(tileIds()).toEqual([7]));

    const urls = listUrls(api);
    expect(urls).toHaveLength(2);
    expect(urls[1]).not.toMatch(/after=/);
    expect(urls[1]).toMatch(new RegExp(`seed=${tool().shuffleSeed}`));
    expect(screen.queryByText(/Loading more/)).toBeNull();
  });

  it('says nothing is left, rather than "Loading more..." forever, when the fetch from the top finds nothing', async () => {
    const api = mockApi();
    // The server's count still says 1 afterwards (it can race a commit),
    // and there's still nothing to show: no spinner, and no second try.
    api.onGet(LIST).replyOnce(...listReply(ROWS.slice(0, 2), 3, null))
      .onGet(LIST).reply(...listReply([], 1, null));
    api.onPatch(BULK).reply(...commitReply(2));
    const tool = await renderTool();

    await act(async () => { tool().handleRowAction(2); });
    await waitFor(() => expect(screen.getByText('Nothing left to review.')).toBeInTheDocument());
    expect(screen.queryByText(/Loading more/)).toBeNull();
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(listUrls(api)).toHaveLength(2);
    expect(tool().state.count).toBe(1);
  });

  it('with the queue really empty, says nothing is left', async () => {
    const api = mockApi();
    api.onGet(LIST).replyOnce(...listReply(ROWS.slice(0, 2), 2, null));
    api.onPatch(BULK).reply(...commitReply(2));
    const tool = await renderTool();
    await act(async () => { tool().handleRowAction(2); });
    await waitFor(() => expect(screen.getByText('Nothing left to review.')).toBeInTheDocument());
    expect(listUrls(api)).toHaveLength(1);
  });

  it("doesn't fetch from the top while tiles are on screen (it would repeat them)", async () => {
    const api = mockApi();
    api.onGet(LIST).replyOnce(...listReply(ROWS, 5, null));
    const tool = await renderTool();
    await act(async () => { tool().fetchMore(); });
    fireEvent.scroll(document.querySelector('.rotationReviewGridWrapper'));
    expect(listUrls(api)).toHaveLength(1);
    expect(tileIds()).toEqual([1, 2, 3]);
  });

  it('still pages on with the cursor while it has more, and shows "Loading more..." for it', async () => {
    const api = mockApi();
    let land;
    api.onGet(LIST).replyOnce(...listReply(ROWS.slice(0, 1), 3, 'k1:1'))
      .onGet(LIST).replyOnce(() => new Promise(resolve => { land = () => resolve(listReply(ROWS.slice(1), 3, null)); }));
    api.onPatch(BULK).reply(...commitReply(1));
    const tool = await renderTool();
    await act(async () => { tool().handleRowAction(1); });
    await waitFor(() => expect(listUrls(api)).toHaveLength(2));
    expect(listUrls(api)[1]).toMatch(/after=k1%3A1/);
    expect(screen.getByText(/Loading more/)).toBeInTheDocument();
    await act(async () => { land(); });
    await waitFor(() => expect(tileIds()).toEqual([2, 3]));
  });

  it('a failed page shows its error, not "Nothing left"', async () => {
    const api = mockApi();
    // A 4xx, so axios-retry's backoff doesn't hold the test up.
    api.onGet(LIST).replyOnce(...listReply(ROWS.slice(0, 1), 3, 'k1:1')).onGet(LIST).reply(404, {});
    api.onPatch(BULK).reply(...commitReply(1));
    const tool = await renderTool();
    await act(async () => { tool().handleRowAction(1); });
    await waitFor(() => expect(screen.getByText("Couldn't load more - scroll to retry.")).toBeInTheDocument());
    expect(screen.queryByText('Nothing left to review.')).toBeNull();
  });
});

describe('the grid box is watched for its width even after it is replaced', () => {
  it('watches the new box when the emptied grid comes back after an undo', async () => {
    const observed = [];
    const unobserved = [];
    vi.stubGlobal('ResizeObserver', class {
      observe(el) { observed.push(el); }
      unobserve(el) { unobserved.push(el); }
      disconnect() {}
    });
    const api = mockApi();
    api.onGet(LIST).reply(...listReply(ROWS.slice(0, 1)));
    const tool = await renderTool();
    const first = document.querySelector('.rotationReviewGridWrapper');
    expect(observed).toEqual([first]);

    act(() => { tool().removeCommittedRows([1]); });     // count 0: the box goes
    expect(document.querySelector('.rotationReviewGridWrapper')).toBeNull();
    act(() => { tool().restoreCommittedRows([ROWS[0]], {}); });

    const second = document.querySelector('.rotationReviewGridWrapper');
    expect(second).not.toBe(first);
    expect(observed).toEqual([first, second]);
    expect(unobserved).toEqual([first]);
  });
});

describe('hover and per-tile redraws (E7)', () => {
  it("hovering a tile doesn't re-render the tool, and the rotate keys act on the hovered tile", async () => {
    const api = mockApi();
    api.onGet(LIST).reply(...listReply(ROWS));
    await renderTool();
    const renders = vi.spyOn(RotationReviewTool.prototype, 'render');
    const tileRenders = vi.spyOn(RotationReviewTile.prototype, 'render');

    fireEvent.mouseEnter(tileFor(2));
    fireEvent.mouseLeave(tileFor(2));
    fireEvent.mouseEnter(tileFor(1));
    expect(renders).not.toHaveBeenCalled();
    expect(tileRenders).not.toHaveBeenCalled();

    expect(chipFor(1)).toBe('Original orientation');
    fireEvent.keyDown(document, { key: 'a' });
    expect(chipFor(1)).toBe('Counter-clockwise');
    expect(chipFor(2)).toBe('Original orientation');

    fireEvent.mouseLeave(tileFor(1));
    fireEvent.keyDown(document, { key: 'a' });
    expect(chipFor(1)).toBe('Counter-clockwise');   // nothing hovered: no-op
  });

  it('leaving a tile other than the hovered one keeps the hovered one', async () => {
    const api = mockApi();
    api.onGet(LIST).reply(...listReply(ROWS));
    await renderTool();
    fireEvent.mouseEnter(tileFor(3));
    fireEvent.mouseLeave(tileFor(2));
    fireEvent.keyDown(document, { key: 'd' });
    expect(chipFor(3)).not.toBe('Original orientation');
  });

  it('turning one tile redraws that tile only', async () => {
    const api = mockApi();
    api.onGet(LIST).reply(...listReply(ROWS));
    const tool = await renderTool();
    const tileRenders = vi.spyOn(RotationReviewTile.prototype, 'render');
    act(() => { tool().handleCycleDirection(2, true); });
    expect(tileRenders).toHaveBeenCalledTimes(1);
    expect(tileRenders.mock.contexts[0].props.row.id).toBe(2);

    tileRenders.mockClear();
    act(() => { tool().handleToggleDismissed(3); });
    expect(tileRenders.mock.contexts.map(c => c.props.row.id)).toEqual([3]);
    expect(chipFor(3)).toBe('Not rotated');
  });

  it('committing one tile redraws that tile (busy), not the others', async () => {
    const api = mockApi();
    let land;
    api.onGet(LIST).reply(...listReply(ROWS));
    api.onPatch(BULK).reply(() => new Promise(resolve => { land = () => resolve(commitReply(1)); }));
    const tool = await renderTool();
    const tileRenders = vi.spyOn(RotationReviewTile.prototype, 'render');
    act(() => { tool().handleConfirmSingle(ROWS[1]); });
    await waitFor(() => expect(api.history.patch).toHaveLength(1));
    expect(tileRenders.mock.contexts.map(c => c.props.row.id)).toEqual([2]);
    expect(tileFor(2).className).toMatch(/rotationReviewTileBusy/);
    await act(async () => { land(); });
    await waitFor(() => expect(tileIds()).toEqual([1, 3]));
  });

  it('a tile still shows its staging, flags and rejection', async () => {
    const api = mockApi();
    api.onGet(LIST).reply(...listReply(ROWS));
    api.onPatch(BULK).reply(200, { confirmed: 0, dismissed: 0, rejected: [{ id: 1, reason: 'already corrected' }], undo_token: null });
    const tool = await renderTool();
    act(() => { tool().handleCycleDirection(1, false); });
    expect(chipFor(1)).toBe('Clockwise');
    expect(tileFor(1).className).toMatch(/rotationReviewTileFlagged/);
    expect(tileFor(1).querySelector('img').style.transform).toBe('rotate(180deg)');
    await act(async () => { tool().handleConfirmSingle(ROWS[0]); });
    await waitFor(() => expect(tileFor(1).textContent).toMatch(/Rejected: already corrected/));
    expect(tileFor(1).className).not.toMatch(/rotationReviewTileBusy/);
  });

  it('the tile buttons still reach the tool', async () => {
    const api = mockApi();
    api.onGet(LIST).reply(...listReply(ROWS));
    api.onPatch(BULK).reply(...commitReply(1));
    const tool = await renderTool();
    const buttons = tileFor(1).querySelectorAll('.rotationReviewRotateBtn');
    fireEvent.click(buttons[0]);
    expect(chipFor(1)).toBe('Counter-clockwise');
    fireEvent.click(buttons[1]);
    expect(chipFor(1)).toBe('Original orientation');
    fireEvent.click(tileFor(2).querySelector('.rotationReviewDismissToggle'));
    expect(chipFor(2)).toBe('Not rotated');
    fireEvent.doubleClick(tileFor(3).querySelector('.rotationReviewPreviewWrap'));
    expect(tool().state.modalOpenForId).toBe(3);
    act(() => { tool().closeRotationModal(); });
    fireEvent.click(tileFor(3).querySelector('.rotationReviewConfirmSingle'));
    await waitFor(() => expect(tileIds()).toEqual([1, 2]));
  });
});
