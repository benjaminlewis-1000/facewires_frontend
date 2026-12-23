// AUDIT.md E1 - uploads: whole-file checksums are streamed (a big file is
// never read into memory at once), and every file's upload requests share
// one first-come, first-served budget instead of every dropped file starting
// at once with its own 4 parallel chunks.
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, act, waitFor } from '@testing-library/react';
import { createHash } from 'node:crypto';
import PicasaScreen from './picasaScreen';
import { sha256OfFile, sha256Hex } from './uploadActions';
import { createLimiter } from './concurrencyPool';
import { unsavedWorkReason } from './pageGuards';
import { mockApi } from '../test/mockApi';

const bytes = (n, seed = 7) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed) & 255);

describe('sha256OfFile', () => {
  const data = bytes(1000);
  const expected = createHash('sha256').update(data).digest('hex');

  it('streams a large file in pieces and gets the same digest', async () => {
    const progress = [];
    const digest = await sha256OfFile(new File([data], 'big.mp4'), f => progress.push(f),
      { streamAboveBytes: 100, pieceBytes: 64 });
    expect(digest).toBe(expected);
    expect(progress).toHaveLength(Math.ceil(1000 / 64));
    expect(progress.at(-1)).toBe(1);
    expect([...progress].sort((a, b) => a - b)).toEqual(progress);
  });

  it('reads a small file whole, with the same digest', async () => {
    const file = new File([data], 'small.jpg');
    expect(await sha256OfFile(file)).toBe(expected);
    expect(await sha256Hex(file)).toBe(expected);
  });
});

describe('createLimiter', () => {
  it('runs at most `limit` tasks at once, starting them in call order', async () => {
    const run = createLimiter(2);
    const started = [];
    let active = 0, maxActive = 0;
    const task = (name) => run(async () => {
      started.push(name);
      maxActive = Math.max(maxActive, ++active);
      await new Promise(resolve => setTimeout(resolve, 5));
      active--;
      return name;
    });
    const results = await Promise.all(['a', 'b', 'c', 'd', 'e'].map(task));
    expect(results).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(started).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(maxActive).toBe(2);
  });

  it('keeps going after a task fails', async () => {
    const run = createLimiter(1);
    await expect(run(() => { throw new Error('x'); })).rejects.toThrow('x');
    expect(await run(() => 'ok')).toBe('ok');
  });
});

describe('the upload queue', () => {
  const CHUNK = 10;

  // Mounts the real PicasaScreen (the queue lives there) with the startup
  // fetches answered, and a chunked-upload backend whose chunk PUTs can be
  // held open to watch what's in flight.
  function setup({ holdChunks = false } = {}) {
    const api = mockApi();
    api.onGet(/\/parameters\/$/).reply(200, { random_access_key: 'k' });
    api.onGet().reply(200, { results: [], next: null, count: 0 });
    // The upload id is the filename, so requests are easy to attribute.
    api.onPost(/\/upload\/chunked\/init\/$/).reply(config => {
      const { filename, total_size } = JSON.parse(config.data);
      return [201, { upload_id: filename, chunk_size: CHUNK, total_chunks: Math.ceil(total_size / CHUNK) }];
    });
    api.onPost(/\/upload\/chunked\/[^/]+\/complete\/$/).reply(200, { status: 'accepted', files: [{ filename: 'x', status: 'accepted' }] });

    const chunks = { started: [], active: 0, maxActive: 0, held: [] };
    api.onPut(/\/upload\/chunked\/[^/]+\/chunk\/\d+\/$/).reply(config => {
      const [, id, index] = config.url.match(/chunked\/([^/]+)\/chunk\/(\d+)\//);
      chunks.started.push(`${id}#${index}`);
      chunks.maxActive = Math.max(chunks.maxActive, ++chunks.active);
      return new Promise(resolve => {
        const finish = () => { chunks.active--; resolve([200, {}]); };
        if (holdChunks) chunks.held.push(finish);
        else setTimeout(finish, 5);
      });
    });

    const ref = React.createRef();
    render(<PicasaScreen ref={ref} onLogout={() => {}} />);
    const app = () => ref.current;
    const job = (name) => app().state.uploads.find(j => j.filename === name);
    const add = (...names) => act(() => { for (const name of names) app().startUpload(new File([bytes(100)], name)); });
    return { api, app, job, add, chunks };
  }

  // Keeps letting held chunk requests finish until done() - more arrive as
  // slots free up.
  const releaseUntil = (chunks, done) => waitFor(() => {
    chunks.held.splice(0).forEach(finish => finish());
    expect(done()).toBe(true);
  }, { timeout: 3000 });

  it('sends files one after another from one shared budget of 6 requests', async () => {
    const { add, job, chunks } = setup({ holdChunks: true });
    await add('a.mp4', 'b.mp4', 'c.mp4');

    // Hold every request open, and look at each wave of 6 that the queue
    // lets out before releasing it. (Within a wave, the order requests reach
    // the server varies - each chunk's own checksum is async.)
    const waves = [];
    const expected = [6, 6, 6, 6, 6];
    for (const size of expected) {
      await waitFor(() => expect(chunks.held.length).toBe(size));
      waves.push(chunks.started.splice(0).sort());
      await act(async () => { chunks.held.splice(0).forEach(finish => finish()); });
    }
    await waitFor(() => expect(['a.mp4', 'b.mp4', 'c.mp4'].map(n => job(n).status)).toEqual(['completed', 'completed', 'completed']));

    // Before the queue: all 3 files at once, 4 chunks each - 12 in flight,
    // interleaved. Now never more than 6, oldest file first, and the next
    // file fills slots as soon as the previous one's last chunks are out.
    const range = (name, from, to) => Array.from({ length: to - from + 1 }, (_, i) => `${name}#${from + i}`);
    expect(chunks.maxActive).toBe(6);
    expect(waves).toEqual([
      range('a.mp4', 0, 5),
      [...range('a.mp4', 6, 9), ...range('b.mp4', 0, 1)].sort(),
      range('b.mp4', 2, 7).sort(),
      [...range('b.mp4', 8, 9), ...range('c.mp4', 0, 3)].sort(),
      range('c.mp4', 4, 9).sort(),
    ]);
  });

  it('shows a file as queued while it waits, and counts it as unfinished work', async () => {
    const { add, job, app, chunks } = setup({ holdChunks: true });
    await add('a.mp4', 'b.mp4');

    await waitFor(() => expect(job('b.mp4')).toMatchObject({ status: 'queued', uploadId: 'b.mp4' }));
    expect(job('a.mp4').status).toBe('uploading');
    expect(unsavedWorkReason(app().state)).toBe('2 uploads are still running');

    await releaseUntil(chunks, () => job('b.mp4').status === 'completed');
  });

  it('lets a queued file be removed before it starts', async () => {
    const { add, job, app, chunks } = setup({ holdChunks: true });
    await add('a.mp4', 'b.mp4');
    await waitFor(() => expect(job('b.mp4')).toMatchObject({ status: 'queued', uploadId: 'b.mp4' }));

    act(() => { app().removeQueuedUpload(job('b.mp4').id); });
    await releaseUntil(chunks, () => job('a.mp4').status === 'completed');
    expect(job('b.mp4')).toBeUndefined();
    expect(chunks.started.filter(s => s.startsWith('b.mp4'))).toEqual([]);
  });

  it('throttles progress updates to a few a second', () => {
    const { app } = setup();
    const update = vi.spyOn(app(), 'updateUploadJob');
    for (let i = 1; i < 20; i++) app().reportUploadProgress('job', i / 20);
    expect(update).toHaveBeenCalledTimes(1);
    app().reportUploadProgress('job', 1);   // finishing always goes through
    expect(update).toHaveBeenCalledTimes(2);
  });
});
