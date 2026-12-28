// AUDIT.md F1 (2026-12-28): confirming a held deletion from the bell's
// "Review deletion" dialog (removalReview.jsx, applicationErrorBell.jsx).
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import ApplicationErrorBell from './applicationErrorBell';
import RemovalReview, { deleteButtonLabel, matchesRoot, matchesCount } from './removalReview';
import PicasaScreen, { UNDO_RECOUNT_DELAY_MS } from './picasaScreen';
import { mockApi } from '../test/mockApi';

const ROOT = '/lewis_parents';
const ALERT = {
  id: 5,
  source: 'filepopulator.removal_guard.mass_missing',
  message: "815 of the 152682 photos tracked under '/lewis_parents' went missing at once",
  created_at: '2026-12-24T13:24:14Z',
  held_root: ROOT,
};
const OTHER_ALERT = { id: 6, source: 'face_manager.something', message: 'Something else', created_at: '2026-12-24T13:00:00Z', held_root: null };

const REPORT_URL = /\/application_errors\/5\/removal_report\/$/;
const CONFIRM_URL = /\/application_errors\/5\/confirm_removal\/$/;
const STATUS_URL = /\/application_errors\/5\/removal_status\/$/;

function report(overrides = {}) {
  return {
    root: ROOT, folder: ROOT, parent: null, alert_id: 5,
    photos: 815, videos: 2, faces: 2107, tagged_faces: 312,
    people: [{ name: 'Alice', faces: 200 }, { name: 'Bob', faces: 112 }], more_people: 0,
    subfolders: [
      { path: `${ROOT}/Trip A`, name: 'Trip A', files: 800 },
      { path: `${ROOT}/Trip B`, name: 'Trip B', files: 15 },
    ],
    more_subfolders: 0,
    files_directly_in_folder: 2,
    samples: [`${ROOT}/Trip A/1.jpg`, `${ROOT}/Trip A/2.jpg`],
    unreadable: 0,
    fingerprint: 'fp-root',
    whole_root: null,
    confirm: { kind: 'simple' },
    job: null,
    ...overrides,
  };
}

function job(state, extra = {}) {
  return {
    id: 'j1', state, folder: ROOT, photos: 815, videos: 2, deleted_photos: 0, deleted_videos: 0, kept: 0,
    alert_dismissed: false, requested_by: 'ben', message: '', updated_at: '2026-12-28T10:00:00Z', ...extra,
  };
}

const WHOLE_ROOT = {
  whole_root: "'/lewis_parents' is empty",
  photos: 163298, videos: 0, faces: 400000,
};

function openDialog() {
  const onClose = vi.fn();
  const onDone = vi.fn();
  render(<RemovalReview alert={ALERT} onClose={onClose} onDone={onDone} pollMs={5} />);
  return { onClose, onDone };
}

const deleteButton = () => screen.getByRole('button', { name: /^Delete / });

// Lets the dialog's effects and any follow-up requests run before checking
// that something did NOT happen (or happened only once).
const settle = () => new Promise(resolve => setTimeout(resolve, 50));

afterEach(() => {
  vi.useRealTimers();
});

describe('wording', () => {
  it('names exactly what the button deletes', () => {
    expect(deleteButtonLabel({ photos: 815, videos: 2, faces: 2107 })).toBe('Delete 815 photos, 2 videos and their 2,107 faces');
    expect(deleteButtonLabel({ photos: 1, videos: 0, faces: 1 })).toBe('Delete 1 photo and their 1 face');
    expect(deleteButtonLabel({ photos: 0, videos: 2, faces: 0 })).toBe('Delete 2 videos');
  });

  it('accepts the root and count typed loosely, but not something else', () => {
    expect(matchesRoot(' /lewis_parents/ ', ROOT)).toBe(true);
    expect(matchesRoot('/lewis', ROOT)).toBe(false);
    expect(matchesRoot('', '')).toBe(false);
    expect(matchesCount('163,298', 163298)).toBe(true);
    expect(matchesCount('163298 ', 163298)).toBe(true);
    expect(matchesCount('163297', 163298)).toBe(false);
    expect(matchesCount('delete', 163298)).toBe(false);
  });
});

describe('the bell', () => {
  it('offers Review deletion only on held-deletion alerts, and the × still just hides', async () => {
    const api = mockApi();
    api.onGet(REPORT_URL).reply(200, report());
    const onDismiss = vi.fn();
    render(<ApplicationErrorBell errors={[ALERT, OTHER_ALERT]} onDismiss={onDismiss} onRemovalDone={() => {}} />);
    fireEvent.click(screen.getByTitle('2 unread notification(s)'));

    expect(screen.getAllByText('Review deletion…')).toHaveLength(1);
    fireEvent.click(screen.getAllByTitle('Dismiss')[0]);
    expect(onDismiss).toHaveBeenCalledWith(5, false);
    expect(api.history.post).toHaveLength(0);

    fireEvent.click(screen.getByText('Review deletion…'));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.queryByText('Something else')).not.toBeInTheDocument();  // dropdown closed
    expect(await screen.findByText('Alice: 200')).toBeInTheDocument();
  });
});

describe('the Review deletion dialog', () => {
  it('shows what would go, and says the files on disk are not touched', async () => {
    const api = mockApi();
    api.onGet(REPORT_URL).reply(200, report());
    openDialog();

    expect(await screen.findByText('Alice: 200')).toBeInTheDocument();
    expect(screen.getByText("Your files on disk aren't", { exact: false })).toBeInTheDocument();
    expect(screen.getByText('Bob: 112')).toBeInTheDocument();
    expect(screen.getByText('815').parentElement).toHaveTextContent('815 photos');
    expect(screen.getByText('312').parentElement).toHaveTextContent('312 tagged to a person');
    expect(screen.getByRole('button', { name: 'Trip A' })).toBeInTheDocument();
    expect(screen.getByText('2 files directly in this folder')).toBeInTheDocument();
    expect(screen.getByText(`${ROOT}/Trip A/1.jpg`)).toBeInTheDocument();
    expect(deleteButton()).toHaveTextContent('Delete 815 photos, 2 videos and their 2,107 faces');
    expect(api.history.get[0].params).toEqual({});
  });

  it('narrows to a subfolder and back up', async () => {
    const api = mockApi();
    api.onGet(REPORT_URL).reply(config => {
      if (config.params.folder === `${ROOT}/Trip A`) {
        return [200, report({ folder: `${ROOT}/Trip A`, parent: ROOT, photos: 800, videos: 0, subfolders: [],
          files_directly_in_folder: 800, fingerprint: 'fp-a' })];
      }
      return [200, report()];
    });
    openDialog();

    fireEvent.click(await screen.findByRole('button', { name: 'Trip A' }));
    expect(await screen.findByText('Up to lewis_parents')).toBeInTheDocument();
    expect(api.history.get[1].params).toEqual({ folder: `${ROOT}/Trip A` });
    expect(deleteButton()).toHaveTextContent('Delete 800 photos');

    fireEvent.click(screen.getByText('Up to lewis_parents'));
    expect(await screen.findByRole('button', { name: 'Trip A' })).toBeInTheDocument();
    expect(api.history.get[2].params).toEqual({ folder: ROOT });
  });

  it('confirming a subfolder deletes only that folder, with its own fingerprint', async () => {
    const api = mockApi();
    api.onGet(REPORT_URL).reply(config => {
      if (config.params.folder === `${ROOT}/Trip A`) {
        return [200, report({ folder: `${ROOT}/Trip A`, parent: ROOT, photos: 800, videos: 0, subfolders: [],
          files_directly_in_folder: 800, fingerprint: 'fp-a' })];
      }
      return [200, report()];
    });
    api.onPost(CONFIRM_URL).reply(202, { job: job('queued', { folder: `${ROOT}/Trip A` }) });
    api.onGet(STATUS_URL).reply(200, { job: job('queued', { folder: `${ROOT}/Trip A` }), alert_dismissed: false });
    openDialog();

    fireEvent.click(await screen.findByRole('button', { name: 'Trip A' }));
    await screen.findByText('Up to lewis_parents');
    fireEvent.change(screen.getByLabelText('Type delete to confirm'), { target: { value: 'delete' } });
    fireEvent.click(deleteButton());

    await waitFor(() => expect(api.history.post).toHaveLength(1));
    expect(JSON.parse(api.history.post[0].data)).toEqual({ folder: `${ROOT}/Trip A`, fingerprint: 'fp-a' });
  });

  it('needs "delete" typed, then starts the deletion and follows it to the end', async () => {
    const api = mockApi();
    api.onGet(REPORT_URL).replyOnce(200, report());
    api.onPost(CONFIRM_URL).reply(202, { job: job('queued') });
    api.onGet(STATUS_URL).replyOnce(200, { job: job('running', { deleted_photos: 400 }), alert_dismissed: false });
    api.onGet(STATUS_URL).replyOnce(200, {
      job: job('done', { deleted_photos: 815, deleted_videos: 2, alert_dismissed: true }), alert_dismissed: true,
    });
    api.onGet(REPORT_URL).replyOnce(200, report({
      photos: 0, videos: 0, faces: 0, tagged_faces: 0, people: [], subfolders: [], files_directly_in_folder: 0,
      samples: [], confirm: { kind: 'none', reason: "No photo or video under this folder is missing, so there's nothing to delete." },
      job: job('done', { deleted_photos: 815, deleted_videos: 2, alert_dismissed: true }),
    }));
    const { onDone } = openDialog();

    await screen.findByText('Alice: 200');
    const box = screen.getByLabelText('Type delete to confirm');
    expect(deleteButton()).toBeDisabled();
    fireEvent.change(box, { target: { value: 'delet' } });
    expect(deleteButton()).toBeDisabled();
    fireEvent.change(box, { target: { value: ' Delete ' } });
    expect(deleteButton()).toBeEnabled();
    fireEvent.click(deleteButton());

    await waitFor(() => expect(api.history.post).toHaveLength(1));
    expect(JSON.parse(api.history.post[0].data)).toEqual({ folder: ROOT, fingerprint: 'fp-root' });
    expect(await screen.findByText('Done: deleted 815 photos and 2 videos. The alert is cleared.')).toBeInTheDocument();
    expect(await screen.findByText("No photo or video under this folder is missing, so there's nothing to delete.")).toBeInTheDocument();
    await settle();
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: /^Delete / })).not.toBeInTheDocument();
  });

  it('shows the new report when the files changed since the one confirmed', async () => {
    const api = mockApi();
    api.onGet(REPORT_URL).reply(200, report());
    api.onPost(CONFIRM_URL).reply(409, {
      error: "The files changed since that report, so nothing was deleted. Here's the new one.",
      report: report({ photos: 816, fingerprint: 'fp-2' }),
    });
    openDialog();

    await screen.findByText('Alice: 200');
    fireEvent.change(screen.getByLabelText('Type delete to confirm'), { target: { value: 'delete' } });
    fireEvent.click(deleteButton());

    expect(await screen.findByText("The files changed since that report, so nothing was deleted. Here's the new one.")).toBeInTheDocument();
    expect(screen.getByText('816')).toBeInTheDocument();
    expect(screen.getByLabelText('Type delete to confirm')).toHaveValue('');
    expect(deleteButton()).toBeDisabled();
  });

  it("shows the server's reason when it refuses", async () => {
    const api = mockApi();
    api.onGet(REPORT_URL).reply(200, report());
    api.onPost(CONFIRM_URL).reply(400, { error: 'Only an admin can review or confirm deletions.' });
    openDialog();

    await screen.findByText('Alice: 200');
    fireEvent.change(screen.getByLabelText('Type delete to confirm'), { target: { value: 'delete' } });
    fireEvent.click(deleteButton());
    expect(await screen.findByText('Only an admin can review or confirm deletions.')).toBeInTheDocument();
    expect(api.history.get.filter(c => STATUS_URL.test(c.url))).toHaveLength(0);
  });

  it('after a lost reply, checks whether the deletion started', async () => {
    const api = mockApi();
    api.onGet(REPORT_URL).reply(200, report());
    api.onPost(CONFIRM_URL).networkError();
    api.onGet(STATUS_URL).replyOnce(200, { job: job('running', { deleted_photos: 10 }), alert_dismissed: false });
    api.onGet(STATUS_URL).reply(200, { job: job('running', { deleted_photos: 20 }), alert_dismissed: false });
    openDialog();

    await screen.findByText('Alice: 200');
    fireEvent.change(screen.getByLabelText('Type delete to confirm'), { target: { value: 'delete' } });
    fireEvent.click(deleteButton());
    expect(await screen.findByText(/^Deleting: /)).toBeInTheDocument();
    expect(screen.getByText("Couldn't reach the server.")).toBeInTheDocument();
    expect(screen.queryByLabelText('Type delete to confirm')).not.toBeInTheDocument();
  });

  it('a whole root waits out the day after it was flagged', async () => {
    const api = mockApi();
    api.onGet(REPORT_URL).reply(200, report({
      ...WHOLE_ROOT,
      confirm: { kind: 'whole_root', root: ROOT, count: 163298, locked: true, unlock_at: '2026-12-29T10:00:00Z',
        reason: 'A deletion this big can only be confirmed 24 hours after the scan first flagged it.' },
    }));
    openDialog();

    expect(await screen.findByRole('alert')).toHaveTextContent("This would delete a whole library root ('/lewis_parents' is empty)");
    expect(screen.getByText('A deletion this big can only be confirmed 24 hours after the scan first flagged it.')).toBeInTheDocument();
    expect(screen.getByText(/You can confirm it from/)).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Delete / })).not.toBeInTheDocument();
  });

  it("a whole root needs its path and the number of files typed, not just 'delete'", async () => {
    const api = mockApi();
    api.onGet(REPORT_URL).reply(200, report({
      ...WHOLE_ROOT,
      confirm: { kind: 'whole_root', root: ROOT, count: 163298, locked: false, unlock_at: '2026-12-25T10:00:00Z', reason: null },
    }));
    api.onPost(CONFIRM_URL).reply(202, { job: job('queued') });
    api.onGet(STATUS_URL).reply(200, { job: job('waiting'), alert_dismissed: false });
    openDialog();

    const rootBox = await screen.findByLabelText("Type the root's path");
    const countBox = screen.getByLabelText('Type the number of files');
    expect(screen.queryByLabelText('Type delete to confirm')).not.toBeInTheDocument();
    fireEvent.change(rootBox, { target: { value: 'delete' } });
    fireEvent.change(countBox, { target: { value: '163,298' } });
    expect(deleteButton()).toBeDisabled();
    fireEvent.change(rootBox, { target: { value: ROOT } });
    fireEvent.change(countBox, { target: { value: '163,297' } });
    expect(deleteButton()).toBeDisabled();
    fireEvent.change(countBox, { target: { value: '163,298' } });
    expect(deleteButton()).toBeEnabled();
    fireEvent.click(deleteButton());

    await waitFor(() => expect(api.history.post).toHaveLength(1));
    expect(JSON.parse(api.history.post[0].data)).toEqual({
      folder: ROOT, fingerprint: 'fp-root', confirm_root: ROOT, confirm_count: '163,298',
    });
    expect(await screen.findByText(/Waiting for a photo or video scan to finish/)).toBeInTheDocument();
  });

  it('says why when there is nothing it can delete', async () => {
    const api = mockApi();
    api.onGet(REPORT_URL).reply(200, report({
      unreadable: 3,
      confirm: { kind: 'none', reason: "3 file(s) under this folder couldn't be checked (a permission or I/O error)." },
    }));
    openDialog();

    expect(await screen.findByText(/couldn't be checked/)).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Delete / })).not.toBeInTheDocument();
  });

  it('picks up a deletion already under way when opened', async () => {
    const api = mockApi();
    api.onGet(REPORT_URL).replyOnce(200, report({ job: job('running', { deleted_photos: 100 }) }));
    api.onGet(STATUS_URL).reply(200, { job: job('done', { deleted_photos: 815, deleted_videos: 2 }), alert_dismissed: false });
    api.onGet(REPORT_URL).replyOnce(200, report({ job: job('done', { deleted_photos: 815, deleted_videos: 2 }) }));
    const { onDone } = openDialog();

    expect(await screen.findByText(/^Deleting: 100 of 817 done/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Type delete to confirm')).not.toBeInTheDocument();
    expect(await screen.findByText(/^Done: deleted 815 photos/)).toBeInTheDocument();
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    await settle();
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('does not call onDone for a deletion that had already finished before it opened', async () => {
    const api = mockApi();
    api.onGet(REPORT_URL).replyOnce(200, report({ job: job('done', { deleted_photos: 815 }) }));
    api.onGet(REPORT_URL).reply(404, { error: 'asked for the report again' });
    const { onDone } = openDialog();
    expect(await screen.findByText(/^Done: deleted 815 photos/)).toBeInTheDocument();
    await settle();
    expect(onDone).not.toHaveBeenCalled();
    expect(api.history.get).toHaveLength(1);
  });

  it("keeps key presses away from the gallery's hotkeys, and Escape closes it", async () => {
    const api = mockApi();
    api.onGet(REPORT_URL).reply(200, report());
    const onDocumentKey = vi.fn();
    document.addEventListener('keydown', onDocumentKey);
    try {
      const { onClose } = openDialog();
      await screen.findByText('Alice: 200');
      fireEvent.keyDown(screen.getByRole('button', { name: 'Trip A' }), { key: 'Delete' });
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'c' });
      fireEvent.keyDown(document.body, { key: 'Delete' });  // focus fell out of the dialog
      expect(onDocumentKey).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(onDocumentKey).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('keydown', onDocumentKey);
    }
  });

  it('lets keys through again once it is closed', async () => {
    const api = mockApi();
    api.onGet(REPORT_URL).reply(200, report());
    const onDocumentKey = vi.fn();
    document.addEventListener('keydown', onDocumentKey);
    try {
      const { unmount } = render(<RemovalReview alert={ALERT} onClose={() => {}} onDone={() => {}} />);
      await screen.findByText('Alice: 200');
      unmount();
      fireEvent.keyDown(document.body, { key: 'Delete' });
      expect(onDocumentKey).toHaveBeenCalledTimes(1);
    } finally {
      document.removeEventListener('keydown', onDocumentKey);
    }
  });

  it('can retry a report that failed to load', async () => {
    const api = mockApi();
    api.onGet(REPORT_URL).replyOnce(404, { error: "That isn't an open alert about held deletions." });
    api.onGet(REPORT_URL).reply(200, report());
    openDialog();

    expect(await screen.findByText("That isn't an open alert about held deletions.", { exact: false })).toBeInTheDocument();
    fireEvent.click(screen.getByText('Try again'));
    expect(await screen.findByText('Alice: 200')).toBeInTheDocument();
  });
});

describe('PicasaScreen after a confirmed deletion', () => {
  it('re-reads the alerts at once and the people counts after the server cache expires', () => {
    vi.useFakeTimers();
    const app = { fetchApplicationErrors: vi.fn(), fetchPeopleList: vi.fn() };
    PicasaScreen.prototype.handleRemovalDone.call(app);
    expect(app.fetchApplicationErrors).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(UNDO_RECOUNT_DELAY_MS - 1);
    expect(app.fetchPeopleList).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(app.fetchPeopleList).toHaveBeenCalledTimes(1);
  });

  it('is wired from the menu bar bell', async () => {
    const PEOPLE = [
      { id: 1, person_name: '_NO_FACE_ASSIGNED_', url: 'u/1', num_faces: 9, num_possibilities: 4, num_unverified_faces: 9 },
      { id: 2, person_name: '.ignore', url: 'u/2', num_faces: 5, num_possibilities: 0, num_unverified_faces: 0 },
    ];
    const api = mockApi();
    api.onGet(/\/parameters\/$/).reply(200, { random_access_key: 'k' });
    api.onGet(/\/person_list\//).reply(200, { results: PEOPLE, next: null, count: PEOPLE.length });
    api.onGet(/\/application_errors\/$/).reply(200, [ALERT]);
    api.onGet(REPORT_URL).replyOnce(200, report({ job: job('running') }));
    api.onGet(REPORT_URL).replyOnce(200, report({ job: job('done') }));
    api.onGet(REPORT_URL).reply(404, { error: 'asked for the report more than twice' });
    api.onGet(STATUS_URL).reply(200, { job: job('done', { deleted_photos: 815 }), alert_dismissed: true });
    api.onGet(/\/paginate_obj_ids\//).reply(200, { id_list: [], has_more: false, video_face_ids: [], cluster_groups: {} });
    api.onGet().reply(200, { results: [], next: null, count: 0 });
    const delay = PicasaScreen.DEFERRED_FETCH_DELAY_MS;
    PicasaScreen.DEFERRED_FETCH_DELAY_MS = 0;  // the alerts are fetched a few seconds after load
    try {
      render(<PicasaScreen onLogout={() => {}} />);
      fireEvent.click(await screen.findByTitle('1 unread notification(s)'));
    } finally {
      PicasaScreen.DEFERRED_FETCH_DELAY_MS = delay;
    }
    const alertFetches = () => api.history.get.filter(c => /\/application_errors\/$/.test(c.url)).length;
    const before = alertFetches();
    fireEvent.click(screen.getByText('Review deletion…'));
    expect(await screen.findByText(/^Done: deleted 815 photos/, {}, { timeout: 5000 })).toBeInTheDocument();
    await waitFor(() => expect(alertFetches()).toBe(before + 1));
  });
});
