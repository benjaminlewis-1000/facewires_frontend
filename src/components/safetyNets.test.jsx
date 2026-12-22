// AUDIT.md H4 (error boundaries), L15 (row buttons don't keep focus), M2
// (.ignore sub-view flags), Q9/Q10 (page guards).
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import ErrorBoundary from './errorBoundary';
import RowActionButton from './rowActionButton';
import { subviewFlags } from './picasaScreen';
import { installWindowDropGuard, installBeforeUnloadGuard, unsavedWorkReason } from './pageGuards';

describe('ErrorBoundary', () => {
  let shouldThrow = true;
  function Flaky() {
    if (shouldThrow) throw new Error('boom from a tile');
    return <p>panel content</p>;
  }

  it('shows a labelled fallback instead of unmounting the app, and reloads the panel', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    shouldThrow = true;
    render(
      <div>
        <p>sibling stays</p>
        <ErrorBoundary label='The gallery grid'><Flaky /></ErrorBoundary>
      </div>
    );

    expect(screen.getByRole('alert')).toHaveTextContent('The gallery grid hit an error.');
    expect(screen.getByText('boom from a tile')).toBeInTheDocument();
    expect(screen.getByText('sibling stays')).toBeInTheDocument();

    shouldThrow = false;
    fireEvent.click(screen.getByText('Reload this panel'));
    expect(screen.getByText('panel content')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('RowActionButton', () => {
  it('does not take focus on mouse down, but still clicks', () => {
    const onClick = vi.fn();
    render(<RowActionButton onClick={onClick}>Confirm row</RowActionButton>);
    const button = screen.getByText('Confirm row');

    const notPrevented = fireEvent.mouseDown(button);
    fireEvent.click(button);

    expect(notPrevented).toBe(false);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe('subviewFlags', () => {
  it('turns on exactly one .ignore sub-view, or none', () => {
    for (const which of ['flagged', 'flaggedUnverified', 'flaggedNoProposal']) {
      const flags = subviewFlags(which);
      expect(Object.values(flags).filter(Boolean)).toHaveLength(1);
    }
    expect(subviewFlags('flagged')).toEqual({
      reviewFlaggedOnly: true, reviewFlaggedUnverifiedOnly: false, reviewFlaggedNoProposalOnly: false,
    });
    expect(Object.values(subviewFlags(null)).some(Boolean)).toBe(false);
  });
});

describe('page guards', () => {
  let uninstall = null;
  afterEach(() => { if (uninstall) uninstall(); uninstall = null; });

  function dragEvent(type) {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: { dropEffect: 'copy' } });
    return event;
  }

  it('swallows a stray drag/drop so the browser doesn\'t open the file', () => {
    uninstall = installWindowDropGuard();
    const over = dragEvent('dragover');
    const drop = dragEvent('drop');
    document.body.dispatchEvent(over);
    document.body.dispatchEvent(drop);
    expect(over.defaultPrevented).toBe(true);
    expect(over.dataTransfer.dropEffect).toBe('none');
    expect(drop.defaultPrevented).toBe(true);
  });

  it('leaves a real dropzone\'s accepted drag alone', () => {
    uninstall = installWindowDropGuard();
    const zone = document.createElement('div');
    zone.addEventListener('dragover', e => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
    document.body.appendChild(zone);
    const over = dragEvent('dragover');
    zone.dispatchEvent(over);
    expect(over.dataTransfer.dropEffect).toBe('copy');
    zone.remove();
  });

  it('names what would be lost by leaving', () => {
    expect(unsavedWorkReason({ uploads: [{ status: 'completed' }], mergeSubmitting: false, undoBusy: false })).toBe(null);
    expect(unsavedWorkReason({ uploads: [{ status: 'uploading' }, { status: 'hashing' }] })).toBe('2 uploads are still running');
    expect(unsavedWorkReason({ uploads: [], mergeSubmitting: true })).toBe('a merge is still running');
    expect(unsavedWorkReason({ uploads: [], undoBusy: true })).toBe('an undo/redo is still running');
  });

  it('asks before unloading only while there is unsaved work', () => {
    let reason = null;
    const target = new EventTarget();
    uninstall = installBeforeUnloadGuard(() => reason, target);

    const idle = new Event('beforeunload', { cancelable: true });
    target.dispatchEvent(idle);
    expect(idle.defaultPrevented).toBe(false);

    reason = '1 upload is still running';
    const busy = new Event('beforeunload', { cancelable: true });
    target.dispatchEvent(busy);
    expect(busy.defaultPrevented).toBe(true);
  });
});
