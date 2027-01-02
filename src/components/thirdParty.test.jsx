// Third-party content (AUDIT.md S4, S7):
// - S4: the stylesheet loaded from a CDN is pinned to an exact version with
//   an integrity hash, so the CDN can't serve a different file.
// - S7: the Google Photos picker opens in a tab with no handle back to this
//   one (noopener).
import React from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, act, waitFor } from '@testing-library/react';
import PicasaScreen from './picasaScreen';
import { mockApi } from '../test/mockApi';

afterEach(() => { vi.restoreAllMocks(); });

describe('index.html (S4)', () => {
  const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const external = [
    ...Array.from(doc.querySelectorAll('link[rel="stylesheet"]')).map(el => [el, el.getAttribute('href')]),
    ...Array.from(doc.querySelectorAll('script[src]')).map(el => [el, el.getAttribute('src')]),
  ].filter(([, url]) => /^(https?:)?\/\//.test(url));

  it('loads the semantic-ui stylesheet from the CDN', () => {
    expect(external.map(([, url]) => url)).toContain('https://cdn.jsdelivr.net/npm/semantic-ui@2.5.0/dist/semantic.min.css');
  });

  it('pins every outside file to an exact version, with an integrity hash', () => {
    expect(external.length).toBeGreaterThan(0);
    external.forEach(([el, url]) => {
      expect(url).toMatch(/@\d+\.\d+\.\d+\//);
      expect(el.getAttribute('integrity')).toMatch(/^sha(256|384|512)-[A-Za-z0-9+/]+=*$/);
      expect(el.getAttribute('crossorigin')).toBe('anonymous');
    });
  });
});

const PEOPLE = [
  { id: 1, person_name: '_NO_FACE_ASSIGNED_', num_faces: 5 },
  { id: 2, person_name: '.ignore', num_faces: 5 },
].map(p => ({ ...p, url: `u/${p.id}`, num_possibilities: 0, num_unverified_faces: 0 }));

describe('the Google Photos picker (S7)', () => {
  it('opens with noopener', async () => {
    const api = mockApi();
    api.onGet(/\/parameters\/$/).reply(200, { random_access_key: 'k' });
    api.onGet(/\/person_list\//).reply(200, { results: PEOPLE, next: null, count: PEOPLE.length });
    api.onGet(/\/paginate_obj_ids\//).reply(200, { id_list: [], has_more: false, video_face_ids: [], cluster_groups: {} });
    api.onPost(/\/google_photos\/watch\/7\/session\/init\/$/).reply(200, { session_id: 's1', picker_uri: 'https://photos.google.com/picker/s1' });
    // The poll fails, so the sync stops there instead of polling on.
    api.onGet(/\/google_photos\/watch\/7\/session\/s1\/poll\/$/).reply(400, { error: 'stop' });
    api.onGet().reply(200, { results: [], next: null, count: 0 });
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const ref = React.createRef();
    render(<PicasaScreen ref={ref} onLogout={() => {}} />);
    await waitFor(() => expect(ref.current.state.counts_fetched).toBe(true));

    await act(async () => { await ref.current.startPhotoSync(7); });

    expect(open).toHaveBeenCalledTimes(1);
    const [url, target, features] = open.mock.calls[0];
    expect(url).toBe('https://photos.google.com/picker/s1');
    expect(target).toBe('_blank');
    expect(features.split(',').map(f => f.trim())).toContain('noopener');
    await waitFor(() => expect(ref.current.state.photoSyncSessions[7].status).toBe('failed'));
  });
});
