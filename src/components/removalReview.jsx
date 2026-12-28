import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { confirmRemoval, fetchRemovalReport, fetchRemovalStatus } from './removalActions';
import '../css/removalReview.css';

// "Review deletion" dialog for a held-deletion alert in the bell
// (applicationErrorBell.jsx; AUDIT.md F1, 2026-12-28). When many photos or
// videos vanish from disk at once, the backend keeps their rows (and faces)
// until someone confirms. This shows what would go - counts, whose tagged
// faces, which subfolders (pick one to delete only that), example paths -
// and confirms it.
//
// Only database rows and the app's own thumbnails go; the library is
// mounted read-only on the server. It can't be undone, so:
// - an ordinary deletion needs "delete" typed;
// - a whole root (the root missing or empty, or more than half of it - which
//   usually means a disk that didn't mount) needs the root's path and the
//   number of files typed, and only unlocks 24 hours after the scan flagged
//   it. The server checks all of this too (report.confirm says what it wants).
// - The server refuses if the files changed since the report shown, and
//   sends the new one.
// The deletion runs in the background on the server; this polls its
// progress and calls onDone() when one started here finishes.

export const REMOVAL_POLL_MS = 2000;
const ACTIVE_STATES = ['queued', 'waiting', 'running'];

const fmt = n => Number(n || 0).toLocaleString('en-US');
const counted = (n, one, many) => `${fmt(n)} ${n === 1 ? one : (many || `${one}s`)}`;

// "Delete 815 photos, 2 videos and their 2,107 faces" / "Delete 3 photos".
export function deleteButtonLabel(report) {
  const parts = [];
  if (report.photos) parts.push(counted(report.photos, 'photo'));
  if (report.videos) parts.push(counted(report.videos, 'video'));
  if (report.faces) return `Delete ${parts.join(', ')} and their ${counted(report.faces, 'face')}`;
  return `Delete ${parts.join(' and ')}`;
}

const cleanPath = s => s.trim().replace(/\/+$/, '');
export const matchesRoot = (typed, root) => cleanPath(typed) !== '' && cleanPath(typed) === cleanPath(root);
export const matchesCount = (typed, count) => typed.replace(/[,\s]/g, '') === String(count);

function serverMessage(error, fallback) {
  const data = error && error.response && error.response.data;
  if (data && typeof data.error === 'string') return data.error;
  if (error && !error.response) return "Couldn't reach the server.";
  return fallback;
}

function formatWhen(iso) {
  try {
    return new Date(iso).toLocaleString();
  } catch (e) {
    return iso;
  }
}

function basename(path) {
  const parts = path.split('/').filter(Boolean);
  return parts.length ? parts[parts.length - 1] : '/';
}

export function jobText(job) {
  const deleted = (job.deleted_photos || 0) + (job.deleted_videos || 0);
  switch (job.state) {
    case 'queued':
      return 'Queued: waiting for the background worker to start it.';
    case 'waiting':
      return 'Waiting for a photo or video scan to finish. It will start by itself; you can close this.';
    case 'running':
      return `Deleting: ${fmt(deleted + (job.kept || 0))} of ${fmt(job.photos + job.videos)} done. `
        + 'You can close this; it carries on.';
    case 'done': {
      let text = `Done: deleted ${counted(job.deleted_photos, 'photo')} and ${counted(job.deleted_videos, 'video')}.`;
      if (job.kept) text += ` Kept ${fmt(job.kept)} whose file came back.`;
      if (job.alert_dismissed) text += ' The alert is cleared.';
      return text;
    }
    default:  // changed, failed
      return job.message || 'The deletion stopped.';
  }
}

export default function RemovalReview({ alert, onClose, onDone, pollMs = REMOVAL_POLL_MS }) {
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [typed, setTyped] = useState('');
  const [typedRoot, setTypedRoot] = useState('');
  const [typedCount, setTypedCount] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState(null);
  const [job, setJob] = useState(null);
  const mounted = useRef(true);
  const loadSeq = useRef(0);
  const previousJobState = useRef(null);
  const dialogRef = useRef(null);

  const clearTyping = () => {
    setTyped('');
    setTypedRoot('');
    setTypedCount('');
  };

  const showReport = data => {
    setReport(data);
    setJob(data.job || null);
    clearTyping();
  };

  // folder: undefined for the alert's root. Only the newest load counts.
  const load = useCallback(folder => {
    const seq = ++loadSeq.current;
    setLoading(true);
    setLoadError(null);
    return fetchRemovalReport(alert.id, folder).then(data => {
      if (!mounted.current || seq !== loadSeq.current) return;
      showReport(data);
      setLoading(false);
    }, error => {
      if (!mounted.current || seq !== loadSeq.current) return;
      setLoadError(serverMessage(error, "Couldn't load the report."));
      setLoading(false);
    });
  }, [alert.id]);

  useEffect(() => {
    mounted.current = true;
    load(undefined);
    return () => { mounted.current = false; };
  }, [load]);

  // While this is open, no key press reaches the rest of the app: the
  // gallery's hotkeys listen on the document, and a Delete or C must not act
  // on faces behind the dialog. Caught at the window in the capture phase, so
  // it holds even when focus has fallen to the page (the confirm box goes
  // away once a deletion starts). Typing still works - only propagation is
  // stopped. Escape closes it. Set up once (the ref keeps onClose current),
  // so a parent re-render can't move focus out of a box being typed in.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const onKeyDown = event => {
      event.stopPropagation();
      if (event.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('keydown', onKeyDown, true);
    if (dialogRef.current) dialogRef.current.focus();
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);

  const jobActive = !!job && ACTIVE_STATES.includes(job.state);

  // Poll while the server's deletion is under way. A failed poll retries.
  useEffect(() => {
    if (!jobActive) return undefined;
    let cancelled = false;
    const timer = setTimeout(() => {
      fetchRemovalStatus(alert.id).then(data => {
        if (cancelled) return;
        if (data.job) {
          setJob(data.job);
        } else {
          setJob(null);
          setNotice({ tone: 'warning', text: 'Lost track of the deletion. Here is the report as it stands now.' });
          load(job.folder);
        }
      }, () => {
        if (!cancelled) setJob(current => ({ ...current }));
      });
    }, pollMs);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [job, jobActive, alert.id, pollMs, load]);

  // A deletion that was under way here has finished: show what's left, and
  // tell the app (once) so it re-reads the alerts and the people's counts.
  useEffect(() => {
    const state = job && job.state;
    const was = previousJobState.current;
    previousJobState.current = state;
    if (!ACTIVE_STATES.includes(was) || ACTIVE_STATES.includes(state) || !state) return;
    if (state === 'done' && onDone) onDone();
    load(job.folder);
  }, [job]); // eslint-disable-line react-hooks/exhaustive-deps

  const rule = report && report.confirm;
  const canSubmit = !!rule && !submitting && !loading && !jobActive && (
    (rule.kind === 'simple' && typed.trim().toLowerCase() === 'delete')
    || (rule.kind === 'whole_root' && !rule.locked
        && matchesRoot(typedRoot, rule.root) && matchesCount(typedCount, rule.count))
  );

  const submit = () => {
    if (!canSubmit) return;
    const body = { folder: report.folder, fingerprint: report.fingerprint };
    if (rule.kind === 'whole_root') {
      body.confirm_root = typedRoot.trim();
      body.confirm_count = typedCount.trim();
    }
    setSubmitting(true);
    setNotice(null);
    confirmRemoval(alert.id, body).then(data => {
      if (!mounted.current) return;
      setSubmitting(false);
      setJob(data.job);
      // The confirm box (and the focused button) goes away now.
      if (dialogRef.current) dialogRef.current.focus();
    }, error => {
      if (!mounted.current) return;
      setSubmitting(false);
      const response = error && error.response;
      if (response && response.status === 409 && response.data && response.data.report) {
        showReport(response.data.report);
        setNotice({ tone: 'warning', text: response.data.error });
        return;
      }
      setNotice({ tone: 'error', text: serverMessage(error, "The deletion couldn't be started.") });
      // Already under way, or the reply was lost: show the job if there is one.
      if (!response || response.status === 409) {
        fetchRemovalStatus(alert.id).then(data => {
          if (mounted.current && data.job) setJob(data.job);
        }, () => {});
      }
    });
  };

  const renderConfirm = () => {
    if (!rule || jobActive) return null;
    if (rule.kind === 'none') {
      return <p className='removalReviewCannot'>{rule.reason}</p>;
    }
    const button = (
      <button className='removalReviewDelete' disabled={!canSubmit} onClick={submit}>
        {submitting ? 'Starting…' : deleteButtonLabel(report)}
      </button>
    );
    if (rule.kind === 'simple') {
      return (
        <div className='removalReviewConfirm'>
          <label>
            <span>Type <b>delete</b> to confirm</span>
            <input value={typed} onChange={e => setTyped(e.target.value)} autoComplete='off'
                   spellCheck={false} aria-label='Type delete to confirm' />
          </label>
          {button}
        </div>
      );
    }
    if (rule.locked) {
      return (
        <div className='removalReviewConfirm locked'>
          <p>{rule.reason}</p>
          {rule.unlock_at && <p>You can confirm it from <b>{formatWhen(rule.unlock_at)}</b>.</p>}
        </div>
      );
    }
    return (
      <div className='removalReviewConfirm'>
        <label>
          <span>Type the root's path, <code>{rule.root}</code></span>
          <input value={typedRoot} onChange={e => setTypedRoot(e.target.value)} autoComplete='off'
                 spellCheck={false} aria-label="Type the root's path" />
        </label>
        <label>
          <span>Type the number of files, <b>{fmt(rule.count)}</b></span>
          <input value={typedCount} onChange={e => setTypedCount(e.target.value)} autoComplete='off'
                 inputMode='numeric' aria-label='Type the number of files' />
        </label>
        {button}
      </div>
    );
  };

  // The lists default to empty, so a reply missing one shows less rather
  // than taking the bell down with it.
  const people = (report && report.people) || [];
  const subfolders = (report && report.subfolders) || [];
  const samples = (report && report.samples) || [];

  const renderReport = () => (
    <>
      {report.whole_root && (
        <div className='removalReviewWholeRoot' role='alert'>
          <strong>This would delete a whole library root</strong> ({report.whole_root}). That usually
          means a disk or share didn't mount. Check that it's mounted and the files really are gone:
          if they come back, nothing needs deleting.
        </div>
      )}

      <div className='removalReviewFolder'>
        <span>Folder</span> <code>{report.folder}</code>
        {report.parent && (
          <button className='removalReviewLink' disabled={loading} onClick={() => load(report.parent)}>
            Up to {basename(report.parent)}
          </button>
        )}
        {report.folder !== report.root && report.parent !== report.root && (
          <button className='removalReviewLink' disabled={loading} onClick={() => load(report.root)}>
            Whole root
          </button>
        )}
        {loading && <span className='removalReviewChecking'>Checking…</span>}
      </div>

      <div className='removalReviewCounts'>
        <div><b>{fmt(report.photos)}</b> photos</div>
        <div><b>{fmt(report.videos)}</b> videos</div>
        <div><b>{fmt(report.faces)}</b> faces</div>
        <div><b>{fmt(report.tagged_faces)}</b> tagged to a person</div>
      </div>

      {people.length > 0 && (
        <div className='removalReviewSection'>
          <h3>Tagged faces that would go</h3>
          <ul className='removalReviewPeople'>
            {people.map(p => <li key={p.name}>{p.name}: {fmt(p.faces)}</li>)}
            {report.more_people > 0 && <li>and {counted(report.more_people, 'more person', 'more people')}</li>}
          </ul>
        </div>
      )}

      {subfolders.length > 0 && (
        <div className='removalReviewSection'>
          <h3>Where they are</h3>
          <p className='removalReviewHint'>Pick a folder to delete only what's in it.</p>
          <ul className='removalReviewSubfolders'>
            {subfolders.map(s => (
              <li key={s.path}>
                <button className='removalReviewLink' disabled={loading} onClick={() => load(s.path)}>{s.name}</button>
                {' '}{counted(s.files, 'file')}
              </li>
            ))}
            {report.files_directly_in_folder > 0 && (
              <li>{counted(report.files_directly_in_folder, 'file')} directly in this folder</li>
            )}
            {report.more_subfolders > 0 && <li>and {counted(report.more_subfolders, 'more folder')}</li>}
          </ul>
        </div>
      )}

      {samples.length > 0 && (
        <details className='removalReviewSection'>
          <summary>Example paths</summary>
          <ul className='removalReviewSamples'>
            {samples.map(path => <li key={path}>{path}</li>)}
          </ul>
        </details>
      )}
    </>
  );

  return createPortal(
    <div className='removalReviewOverlay'
         onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className='removalReviewDialog' role='dialog' aria-modal='true'
           aria-labelledby='removalReviewTitle' tabIndex={-1} ref={dialogRef}>
        <div className='removalReviewHeader'>
          <h2 id='removalReviewTitle'>Review deletion</h2>
          <button className='removalReviewClose' onClick={onClose} title='Close' aria-label='Close'>&times;</button>
        </div>
        <p className='removalReviewLead'>
          These photos and videos are still in the app, but their files are gone from disk. Deleting
          removes them, their faces and the app's thumbnails of them. Your files on disk aren't
          touched. It can't be undone.
        </p>
        {loadError && (
          <div className='removalReviewNotice error'>
            {loadError}{' '}
            <button className='removalReviewLink' onClick={() => load(report ? report.folder : undefined)}>Try again</button>
          </div>
        )}
        {!report && loading && <p className='removalReviewChecking'>Checking the files…</p>}
        {report && renderReport()}
        {notice && <div className={`removalReviewNotice ${notice.tone}`}>{notice.text}</div>}
        {job && <div className={`removalReviewJob ${job.state}`} role='status'>{jobText(job)}</div>}
        {renderConfirm()}
      </div>
    </div>,
    document.body,
  );
}
