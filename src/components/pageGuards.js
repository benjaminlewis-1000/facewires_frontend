import { isActiveUpload } from './uploadActions';

// Window-level guards that keep the SPA from being navigated away from while
// it's holding work only this tab knows about (in-flight uploads, a merge,
// an undo). Installed by PicasaScreen on mount; each returns its uninstaller.

// AUDIT.md Q9: dropping a file anywhere outside the Upload tool's dropzone
// used to make the browser open the file, navigating away from the app and
// silently killing in-flight uploads and the undo history. A real drop
// target (UploadTool) calls preventDefault itself, so anything still
// un-prevented by the time it bubbles up to the window is a stray drop: show
// the "not allowed" cursor and swallow it.
export function installWindowDropGuard(target = window) {
  const onDragOver = (event) => {
    if (event.defaultPrevented) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
  };
  const onDrop = (event) => {
    if (!event.defaultPrevented) event.preventDefault();
  };
  target.addEventListener('dragover', onDragOver);
  target.addEventListener('drop', onDrop);
  return () => {
    target.removeEventListener('dragover', onDragOver);
    target.removeEventListener('drop', onDrop);
  };
}

// AUDIT.md Q10: why leaving right now would lose something, or null if it
// wouldn't. Takes the relevant slice of PicasaScreen's state.
export function unsavedWorkReason({ uploads, mergeSubmitting, undoBusy }) {
  const active = (uploads || []).filter(isActiveUpload).length;
  if (active) return `${active} upload${active === 1 ? ' is' : 's are'} still running`;
  if (mergeSubmitting) return 'a merge is still running';
  if (undoBusy) return 'an undo/redo is still running';
  return null;
}

// Asks the browser to confirm before reload/close/navigate-away while
// getReason() returns something. Browsers show their own generic wording -
// the reason text is for tests and logging, not displayed.
export function installBeforeUnloadGuard(getReason, target = window) {
  const onBeforeUnload = (event) => {
    if (!getReason()) return;
    event.preventDefault();
    event.returnValue = ''; // Chrome only prompts when this is set.
  };
  target.addEventListener('beforeunload', onBeforeUnload);
  return () => target.removeEventListener('beforeunload', onBeforeUnload);
}
