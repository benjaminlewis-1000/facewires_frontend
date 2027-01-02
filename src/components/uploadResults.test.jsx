// AUDIT.md L19: a finished upload whose reply has no file list used to throw
// in render (`job.results.files.map`) and blank the whole app.
import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import UploadTool from './uploadTool';

const job = (results) => ({ id: 1, filename: 'trip.zip', size: 2048, kind: 'single', status: 'completed', progress: 1, error: null, results });
const renderWith = (results) => render(
  <UploadTool uploads={[job(results)]} onStartUpload={() => {}} onRetryUpload={() => {}}
    onDismissUpload={() => {}} onDismissAllUploads={() => {}} />);

describe('a finished upload', () => {
  it.each([
    ['no files key', { status: 'ok' }],
    ['files not a list', { files: 'oops' }],
    ['no body at all', null],
    ['an empty string body', ''],
  ])('with %s says the reply had no details, instead of crashing', (_label, results) => {
    renderWith(results);
    expect(screen.getByText('trip.zip')).toBeInTheDocument();
    expect(screen.getByText(/didn't say what happened to each file/)).toBeInTheDocument();
    expect(screen.queryByText(/it'll appear in your library shortly/)).toBeNull();
    expect(screen.getByText('Dismiss')).toBeInTheDocument();
  });

  it('still lists each file when the reply has them', () => {
    renderWith({ files: [
      { filename: 'a.jpg', status: 'accepted' },
      { filename: 'b.jpg', status: 'skipped', reason: 'already in the library' },
      { filename: 'c.txt', status: 'rejected', reason: 'Unsupported file type.' },
    ] });
    expect(screen.getByText('✓ Uploaded')).toBeInTheDocument();
    expect(screen.getByText('Skipped — already in the library')).toBeInTheDocument();
    expect(screen.getByText('Rejected — Unsupported file type.')).toBeInTheDocument();
    expect(screen.getByText(/it'll appear in your library shortly/)).toBeInTheDocument();
    expect(screen.queryByText(/didn't say what happened/)).toBeNull();
  });

  it('copes with a broken entry in the list', () => {
    renderWith({ files: [null, { filename: 'a.jpg', status: 'accepted' }] });
    expect(screen.getByText('✓ Uploaded')).toBeInTheDocument();
    expect(screen.getByText('Rejected — unknown reason')).toBeInTheDocument();
  });

  it('an empty file list shows no "uploaded" note', () => {
    renderWith({ files: [] });
    expect(screen.queryByText(/it'll appear in your library shortly/)).toBeNull();
    expect(screen.queryByText(/didn't say what happened/)).toBeNull();
  });
});
