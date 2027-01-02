import React from 'react';
import './misc.css';
import '../css/menubar.css'
import '../css/sidebar.css'
import '../css/image_tile.css'
import '../css/login.css'
import '../css/imageModal.css'
import store from 'store';
import { Helmet } from 'react-helmet';

import MenuExampleTabular from './tabular_menu'
import { mapWithConcurrency, createLimiter } from './concurrencyPool';
import FolderSidebar from './folderSidebar'
import PersonSidebar from './personSidebar'
import ImageScreen from './imageScreen'
import ToolsScreen from './toolsScreen'
import ErrorBoundary from './errorBoundary'
import { installWindowDropGuard, installBeforeUnloadGuard, unsavedWorkReason } from './pageGuards'
import { startVisibleRefresh } from './backgroundRefresh'
import axiosInstance from './axios_setup'
import { isAuthFailure, takeLastBounceDiagnostic } from './authRedirect';
import { withRetry } from './apiRetry';
import {
  restoreFaceState, faceRequestsInFlight, whenFaceRequestsSettle, mergePeople, undoMergePeople, fetchMergePreview,
  restoreRotations,
} from './faceActions';
import { DELTA_FIELDS, negateDeltas } from './countDeltas';
import {
  sha256Hex, sha256OfFile, isVideoFile, isActiveUpload, hasAcceptedExtension, uploadSingleShot,
  initChunkedUpload, uploadChunk, getChunkedStatus, completeChunkedUpload,
} from './uploadActions';
import {
  listWatchedAlbums, createWatchedAlbum, deleteWatchedAlbum,
  initPickerSession, pollPickerSession, completeSession,
} from './googlePhotosActions';
import NoticeStack, { addActionError } from './noticeStack';
import CircleLoader from "react-spinners/CircleLoader";

// Diagnostic for the three initial-load fetches' catch blocks
// (2026-10-02) - the user reported "Couldn't reach the server" flashing
// briefly on a fresh login, then the app loading on its own moments
// later with no action on their part. isAuthFailure(error) being false
// here (confirmed by inspection: a clean 401/403 is already suppressed
// before reaching this log) means the real failure has no readable HTTP
// response at all - this pulls out exactly the fields that distinguish
// *why*: error.code tells us if axios itself gave up (e.g. a timeout is
// 'ECONNABORTED'), while a bare "Network Error" message with no code and
// no response is the signature of a browser-level block (CORS preflight
// rejection, or Cloudflare/edge failing before the request ever reaches
// Django - neither of which would ever show up in Django's own logs, no
// matter how far back checked). Once this fires again, whatever's logged
// here is the next real lead.
// console.warn, not console.log: prod builds strip console.log (vite.config.js).
function logInitialFetchFailure(label, error){
  console.warn(
    `[initial-load] ${label} failed - code=${error?.code ?? 'none'} ` +
    `message=${error?.message ?? 'none'} hasResponse=${!!error?.response} ` +
    `status=${error?.response?.status ?? 'n/a'}`,
    error,
  )
}

// Cap how many pagination requests are in flight at once. 5 is a
// reasonable default — enough to get the concurrency win, low enough
// to not hammer the backend even if the dataset grows a lot.
const PAGINATION_CONCURRENCY = 5;

// Upload queue (AUDIT.md E1). Every dropped file used to start at once -
// its whole-file checksum plus 4 parallel chunk uploads each - so ten videos
// meant ten files being read into memory together and 40 requests in
// flight, sharing the uplink, and the backend's 32 request threads (gunicorn
// 4 workers x 8 threads) with everything else the app does. Now:
//  - checksums run one file at a time, in the order files were added;
//  - every upload request (a chunk, or a whole small file) draws from one
//    first-come, first-served budget of UPLOAD_MAX_IN_FLIGHT. A file queues
//    all its chunks at once, so the oldest file's chunks go first and the
//    next file starts filling slots as the last ones are sent - files finish
//    in order instead of all crawling along together, with no idle gap;
//  - the next file's checksum runs while the current one uploads.
// Chunks of one file can still go in parallel - the backend allows it (each
// index writes its own file, no cross-chunk locking).
const UPLOAD_MAX_IN_FLIGHT = 6;

// Upload progress events fire many times a second per file, and each one
// re-renders the app from the top - at most this often per job (E2).
const UPLOAD_PROGRESS_MIN_INTERVAL_MS = 250;

// Per-chunk retry budget on any failure (matches the upload spec's own
// reference implementation) - deliberately not this app's withRetry
// helper, which skips 4xx: a chunk checksum mismatch here is worth
// retrying (could be genuine transit corruption, not a deterministic
// client bug), same as any other transient failure.
const UPLOAD_CHUNK_MAX_ATTEMPTS = 5;

// How many undo/redo entries to keep. Each holds its faces' ids and the
// server's undo bundle (compressed, roughly 50-100 bytes a face), so even
// 20 large actions stay a few MB at most.
const MAX_UNDO_HISTORY = 20;

// After an undo/redo that left some faces alone, the sidebar counts are
// re-read from the server - after this long, since the server caches the
// people list for 25s (django_picasa_dev PersonListView
// PERSON_LIST_CACHE_TTL_SECONDS) and an immediate re-read could get the
// counts from before the undo.
export const UNDO_RECOUNT_DELAY_MS = 30000;

// Undoing/redoing an action that touches more than this many faces asks
// for confirmation first - a misclick both doing and then undoing
// something this size is exactly the case worth a pause for, since every
// reversal here is a real write against the live backend.
const BULK_CONFIRM_THRESHOLD = 10;

// How often startPhotoSync polls the backend (which itself proxies
// Google's sessions.get) while waiting for the user to finish picking
// items in the Google Photos tab it opened - see that method below.
const PHOTO_SYNC_POLL_INTERVAL_MS = 3000;

// Re-exported for existing importers; the implementation lives in
// countDeltas.js so mutableSelect.jsx can use it too.
export { negateDeltas }

// Sidebar order: case-insensitive by name.
export function compareNames(a, b){
  const nameA = a.person_name.toUpperCase()
  const nameB = b.person_name.toUpperCase()
  return nameA > nameB ? 1 : nameA < nameB ? -1 : 0
}

// Applies a rename and keeps the list in sidebar order (AUDIT.md L12 - the
// sidebar never re-sorted on its own; its `myData.sort()` had no comparator,
// so on plain objects it did nothing). Exported for tests.
export function renamePerson(people, id, newName){
  return people
    .map(person => person.id === id ? { ...person, person_name: newName } : person)
    .sort(compareNames)
}

// The slice of PicasaScreen state that makes up "what's selected" on the
// People or Folders tab.
const SELECTION_KEYS = ['api_id', 'api_source', 'selectedIndex',
  'reviewFlaggedOnly', 'reviewFlaggedUnverifiedOnly', 'reviewFlaggedNoProposalOnly']

function selectionOf(state){
  return Object.fromEntries(SELECTION_KEYS.map(k => [k, state[k]]))
}

// State update for switching tabs (AUDIT.md M1). People and Folders share
// api_id, and the Tools tab unmounts both, so each tab's selection is
// snapshotted on the way out and restored on the way back in. A first visit
// to Folders starts with api_id null; FolderSidebar then picks the first
// folder. Exported for tests.
export function tabSwitchState(prevState, tab){
  if (tab === prevState.tab) return null
  const next = { tab }
  if (prevState.tab === 'People') next.peopleSelection = selectionOf(prevState)
  if (prevState.tab === 'Folders') next.folderSelection = selectionOf(prevState)
  if (tab === 'People' && prevState.peopleSelection){
    Object.assign(next, prevState.peopleSelection)
  } else if (tab === 'Folders'){
    Object.assign(next, prevState.folderSelection ||
      { api_id: null, api_source: undefined, selectedIndex: undefined, ...subviewFlags(null) })
  }
  return next
}

// Which of .ignore's subordinate sidebar views is active - 'flagged',
// 'flaggedUnverified', 'flaggedNoProposal', or null for none. Returns all
// three flags so they can never get out of step (AUDIT.md M2). Exported for
// tests.
export function subviewFlags(which){
  return {
    reviewFlaggedOnly: which === 'flagged',
    reviewFlaggedUnverifiedOnly: which === 'flaggedUnverified',
    reviewFlaggedNoProposalOnly: which === 'flaggedNoProposal',
  }
}

// Owns the text input's own keystroke-by-keystroke state locally.
// PicasaScreen sits above the (large, ~700+ entry) sidebar list, so if
// the input's value lived in PicasaScreen's state instead, every
// keystroke would re-render that whole sidebar along with it - kept
// this isolated so typing only re-renders this small subtree.
class RenameModal extends React.Component {
  constructor(props){
    super(props);
    this.state = { value: props.initialValue };
    this.handleChange = this.handleChange.bind(this);
    this.handleKeyDown = this.handleKeyDown.bind(this);
    this.handleConfirm = this.handleConfirm.bind(this);
  }

  handleChange(e){
    this.setState({ value: e.target.value });
  }

  handleConfirm(){
    // Enter goes through here too, and the Confirm button being disabled
    // doesn't stop it (AUDIT.md L14).
    if (this.props.submitting) return;
    this.props.onSubmit(this.state.value);
  }

  handleKeyDown(e){
    if (e.key === 'Enter') this.handleConfirm();
    if (e.key === 'Escape') this.props.onCancel();
  }

  render(){
    return (
      <div className='Overlay RenameOverlay' onClick={this.props.onCancel}>
        <div className='renameModal' onClick={(e) => e.stopPropagation()}>
          <h3>Rename person</h3>
          <input
            type="text"
            autoFocus
            value={this.state.value}
            onChange={this.handleChange}
            onKeyDown={this.handleKeyDown}
          />
          {this.props.error && (
            <div className='renameModalError'>{this.props.error}</div>
          )}
          <div className='renameModalActions'>
            <button className='renameCancelBtn' onClick={this.props.onCancel}>
              Cancel
            </button>
            <button
              className='renameConfirmBtn'
              disabled={this.props.submitting}
              onClick={this.handleConfirm}
            >
              Confirm
            </button>
          </div>
        </div>
      </div>
    );
  }
}

// Same "own its keystroke state locally" reasoning as RenameModal above.
// A plain HTML date input (native picker, no new dependency) - value is
// always "" or "YYYY-MM-DD", which is exactly what Person.birth_date's
// set_birth_date endpoint expects, so no parsing/formatting needed on
// submit. "Clear" is a first-class action (birth_date is optional/
// opt-in - see api/views.py's docstring), not just "submit empty".
class BirthDateModal extends React.Component {
  constructor(props){
    super(props);
    this.state = { value: props.initialValue || '' };
    this.handleChange = this.handleChange.bind(this);
    this.handleKeyDown = this.handleKeyDown.bind(this);
    this.handleConfirm = this.handleConfirm.bind(this);
    this.handleClear = this.handleClear.bind(this);
  }

  handleChange(e){
    this.setState({ value: e.target.value });
  }

  handleConfirm(){
    // See RenameModal's: Enter ignores the disabled button (AUDIT.md L14).
    if (this.props.submitting || !this.state.value) return;
    this.props.onSubmit(this.state.value);
  }

  handleClear(){
    if (this.props.submitting) return;
    this.props.onSubmit(null);
  }

  handleKeyDown(e){
    if (e.key === 'Enter') this.handleConfirm();
    if (e.key === 'Escape') this.props.onCancel();
  }

  render(){
    return (
      <div className='Overlay RenameOverlay' onClick={this.props.onCancel}>
        <div className='renameModal' onClick={(e) => e.stopPropagation()}>
          <h3>Birthday for {this.props.personName}</h3>
          <input
            type="date"
            autoFocus
            value={this.state.value}
            onChange={this.handleChange}
            onKeyDown={this.handleKeyDown}
          />
          {this.props.error && (
            <div className='renameModalError'>{this.props.error}</div>
          )}
          <div className='renameModalActions'>
            <button className='renameCancelBtn' onClick={this.props.onCancel}>
              Cancel
            </button>
            {this.props.initialValue && (
              <button
                className='renameCancelBtn'
                disabled={this.props.submitting}
                onClick={this.handleClear}
              >
                Clear
              </button>
            )}
            <button
              className='renameConfirmBtn'
              disabled={this.props.submitting || !this.state.value}
              onClick={this.handleConfirm}
            >
              Confirm
            </button>
          </div>
        </div>
      </div>
    );
  }
}

const plural = (n, word) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`

// The merge dialog's "what moves" line, from GET /people/<id>/merge_preview/
// (null while it's loading, 'error' if it failed). Exported for tests.
export function mergeSummary(preview, sourceName){
  if (preview === null) return 'Counting faces…'
  if (preview === 'error') return `Couldn't count ${sourceName}'s faces, but the merge moves all of them.`
  const { faces, verified, suggestions } = preview
  if (faces === 0 && suggestions === 0) return `${sourceName} has no faces or suggestions, so merging just removes them.`
  const parts = []
  if (faces > 0) parts.push(`${plural(faces, 'face')} (${verified.toLocaleString('en-US')} verified)`)
  if (suggestions > 0) parts.push(plural(suggestions, 'suggestion'))
  return `This moves ${parts.join(' and ')}.`
}

// The undo record for a merge (POST /people/<id>/merge/'s reply). A merge
// moves every face of a person, so it holds counts rather than face ids, and
// the source person's sidebar row, to put back on undo. Exported for tests.
export function mergeUndoRecord(reply, sourcePerson){
  return {
    kind: 'merge',
    label: `Merged ${reply.source.person_name} into ${reply.target.person_name}`,
    faceIds: [],
    faceCount: reply.faces + reply.suggestions,
    undoTokens: [reply.undo_token],
    context: {
      sourceId: reply.source.id, targetId: reply.target.id,
      targetName: reply.target.person_name, sourcePerson,
      moved: { faces: reply.faces, verified: reply.verified, suggestions: reply.suggestions },
    },
    forwardDeltas: [],
  }
}

// Pick who to merge into, then confirm (AUDIT.md H3/M9, plan step 4). The
// merge is one request: every face moves, verified faces stay verified, the
// source's suggestions become the target's (still unconfirmed), and the
// target keeps its own details. Reuses the .item/.item:hover styling from
// image_tile.css that mutableSelect.jsx's person search uses.
//
// While it's open, a window capture-phase listener keeps key presses from
// reaching the document - the gallery's hotkeys and Ctrl+Z listen there, and
// the confirm step has no text box to absorb them. Escape closes it.
// Typing in the search box still works: that's the input event, not keydown.
export class MergeModal extends React.Component {
  constructor(props){
    super(props);
    this.state = { filterValue: '', target: null };
    this.handleChange = this.handleChange.bind(this);
    this.handleWindowKeyDown = this.handleWindowKeyDown.bind(this);
  }

  componentDidMount(){
    window.addEventListener('keydown', this.handleWindowKeyDown, true);
  }

  componentWillUnmount(){
    window.removeEventListener('keydown', this.handleWindowKeyDown, true);
  }

  handleWindowKeyDown(e){
    e.stopPropagation();
    if (e.key === 'Escape') this.props.onCancel();
  }

  handleChange(e){
    this.setState({ filterValue: e.target.value });
  }

  renderPicker(){
    // Escape regex special characters so a stray "(" etc. in the search
    // box can't throw a SyntaxError out of `new RegExp`.
    const escaped = this.state.filterValue.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(escaped, 'i');
    const options = this.props.people
      .filter(p => p.id !== this.props.sourceId && p.id !== this.props.unassignedId && p.id !== this.props.ignorePersonId)
      .filter(p => re.test(p.person_name));
    return (
      <>
        <h3>Merge "{this.props.sourceName}" into...</h3>
        <input
          type="text"
          autoFocus
          placeholder="Search people..."
          value={this.state.filterValue}
          onChange={this.handleChange}
        />
        <div className='mergeModalList'>
          {options.map(p => (
            <div key={p.id} className='item' onClick={() => this.setState({ target: p })}>
              {p.person_name}
            </div>
          ))}
        </div>
      </>
    );
  }

  renderConfirm(){
    const { target } = this.state;
    const { sourceName, submitting } = this.props;
    return (
      <>
        <h3>Merge "{sourceName}" into "{target.person_name}"?</h3>
        <p className='mergeModalSummary'>{mergeSummary(this.props.preview, sourceName)}</p>
        <p className='mergeModalNote'>
          Verified faces stay verified, and suggestions stay suggestions. {target.person_name} keeps
          their own birthday, gender and photo; {sourceName}'s are dropped. You can undo this (Ctrl+Z)
          for a day.
        </p>
        {submitting && <div className='mergeModalProgress'>Merging…</div>}
      </>
    );
  }

  render(){
    const { target } = this.state;
    const { submitting } = this.props;
    return (
      <div className='Overlay RenameOverlay' onClick={this.props.onCancel}>
        <div className='renameModal' role='dialog' aria-label='Merge people' onClick={(e) => e.stopPropagation()}>
          {target ? this.renderConfirm() : this.renderPicker()}
          {this.props.error && (
            <div className='renameModalError'>{this.props.error}</div>
          )}
          <div className='renameModalActions'>
            {target && (
              <button className='renameCancelBtn' disabled={submitting} onClick={() => this.setState({ target: null })}>
                Back
              </button>
            )}
            <button className='renameCancelBtn' disabled={submitting} onClick={this.props.onCancel}>
              Cancel
            </button>
            {target && (
              <button className='renameConfirmBtn' autoFocus disabled={submitting}
                onClick={() => this.props.onSubmit(target.id)}>
                Merge
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }
}

class PicasaScreen extends React.Component{
  
  constructor(props) {
    super(props);

    this.state = {
      people : [], 
      folders: [],
      // people_url: store.get('api_url') + '/people/?fields=person_name,url,num_faces,id,num_possibilities&limit=1000',
      people_url: store.get('api_url') + '/person_list/',
      dir_url: store.get('api_url') + '/folder_list/',
      param_url: store.get('api_url') + '/parameters/',
      loading: true,
      // Set (to a short user-facing message) if the initial params/people/
      // folder fetches fail outright, or if the people list comes back
      // empty - both used to leave `loading` stuck true forever (an
      // unhandled rejection, or a hang inside fetchAPIURL) instead of
      // surfacing anything. See render() below.
      loadError: '',
      names_fetched: false,
      dirs_fetched: false,
      params_fetched: false,
      // Separate from names_fetched - true once the FULL counts fetch
      // (fetchPeopleList, not fetchPeopleNamesOnly's fast pass) has
      // completed at least once. Every count field other than num_faces
      // (num_possibilities/num_unverified_faces/num_ignore_review/etc) is
      // a zeroed placeholder, not a real 0, until this flips - personSidebar.jsx
      // uses it to style those placeholders differently and to warn when
      // a filtered (unlabeled/unverified) view might be hiding people
      // whose real counts just haven't arrived yet. Per the user's own
      // request (2026-12-14) after noticing the unlabeled-faces view can
      // show an empty list during that window.
      counts_fetched: false,
      tab: 'People',
      unlabeled_toggle: false,
      only_unverified_toggle: false,
      api_id: 0,
      selectedIndex: -100,
      // True only while the sidebar's ".ignore" subordinate row
      // ("Flagged for review") is the active selection - api_id/
      // api_source still point at .ignore itself (this isn't a real
      // Person), this just tells ImageScreen's face_poss fetch to add
      // the extra mobile_review_hidden filter. Reset to false by
      // setApiUrl any time a normal sidebar row is clicked.
      reviewFlaggedOnly: false,
      // ".ignore" subordinate row on the verify screen ("Flagged &
      // unverified") - faces already declared to .ignore, not yet
      // verified, that were ALSO flagged at some point (mobile_review_hidden
      // survives confirm, see CLAUDE.md). Only meaningful alongside
      // only_unverified_toggle (see setToggle's reset below) - tells
      // ImageScreen's face_declared fetch to add the flagged filter.
      // Mutually exclusive with reviewFlaggedOnly (that one's the
      // unlabeled-toggle equivalent, for still-proposed candidates) - see
      // selectReviewFlagged/selectReviewFlaggedUnverified and setApiUrl
      // below.
      reviewFlaggedUnverifiedOnly: false,
      // .ignore's "Flagged, lost proposal" subordinate row (2026-11-10) -
      // same shape as reviewFlaggedOnly, but for faces that lost their
      // .ignore proposal entirely (poss_ident1 IS NULL) rather than ones
      // still proposed. Gated by only_unlabeled the same way
      // reviewFlaggedOnly is, since it's the same face_poss-based view.
      reviewFlaggedNoProposalOnly: false,

      showRenameModal: false,
      renamePersonId: null,
      renameInitialValue: '',
      renameError: '',
      renameSubmitting: false,

      showBirthDateModal: false,
      birthDatePersonId: null,
      birthDatePersonName: '',
      birthDateInitialValue: '',
      birthDateError: '',
      birthDateSubmitting: false,

      showMergeModal: false,
      mergeSourceId: null,
      mergeSourceName: '',
      mergeError: '',
      mergeSubmitting: false,
      // What the merge would move (fetchMergePreview): null while loading,
      // 'error' if that failed.
      mergePreview: null,

      // Undo/redo history for face actions (every bulk action and
      // send-to-other-person) - see CLAUDE.md and pushUndoable/
      // stepUndoHistory below. Deliberately plain in-memory state, not
      // persisted to the `store` localStorage helper this app uses
      // elsewhere: the user only needs fairly immediate undo, and the
      // server refuses bundles more than a day old anyway.
      undoStack: [],
      undoPointer: -1,
      undoBusy: false,
      undoError: '',
      // Shown when an undo/redo left some faces alone because they'd
      // changed since.
      undoNotice: '',
      // Bumped on every undo/redo so ImageScreen re-fetches the
      // currently-displayed gallery, in case it was affected - see
      // imageScreen.jsx's componentDidUpdate.
      refreshVersion: 0,

      // People tab's "Only Unlabeled Faces" confirm queue - restricts it
      // to image-sourced faces, video-sourced faces, or 'all' (default).
      // Lifted up here (rather than kept local to ImageScreen, like the
      // confidence sort toggle) specifically so PersonSidebar can also
      // read it - every row's displayed count needs to reflect the
      // active filter (PersonListView's num_possibilities_video/
      // num_possibilities_image, kept live via gallery.jsx's
      // buildCountDeltas the same way num_possibilities itself already
      // is), and PersonSidebar is ImageScreen's sibling, not its parent/
      // child, so this has to live one level up to be shared between
      // them. Reset to 'all' on every person/folder switch (setApiUrl)
      // for consistency with the sort toggle, even though - unlike that
      // one - carrying this particular filter over to a new person isn't
      // actually misleading (every row already shows its own correct
      // split regardless of who's selected).
      possMediaFilter: 'all',

      // "Show ignore review" toggle (2026-11-16) - whether the per-person
      // "ignore review" gallery group (flagged .ignore faces' next-best
      // guesses) is shown. Lifted up here, same reasoning as
      // possMediaFilter just above: PersonSidebar needs to read it too
      // (to hide the "| N" ignore-review count from a row's label, and to
      // stop a zero-proposed person from being kept visible purely by an
      // ignore-review count, when the toggle is off), and it previously
      // lived only in ImageScreen's own state, which doesn't actually
      // survive a tab switch (a different conditional JSX branch in
      // render() below, so React unmounts/remounts ImageScreen rather
      // than reusing the instance) despite a comment there claiming
      // otherwise - a real session-level preference belongs up here,
      // not in a component that comes and goes. Not reset anywhere, same
      // as possMediaFilter being left alone across person switches.
      // Defaults off per the user's own request (2026-11-17) - these
      // guesses are useful to dig into but shouldn't be in front of
      // every reviewer by default.
      showIgnoreReview: false,

      // In-flight/completed upload jobs (Tools tab's "Upload Photos" -
      // see uploadActions.js for the underlying API calls). Lives here
      // rather than in the Upload tool's own component state so an
      // upload survives switching to a different tab (Tools unmounts on
      // tab switch, PicasaScreen doesn't) - same reasoning as the undo/
      // redo stack above. Each entry: {id, file, filename, size,
      // kind: 'single'|'chunked', status: 'queued'|'hashing'|'uploading'|
      // 'completed'|'failed', progress (0-1), error, results (server's
      // files[] array), uploadId, chunkSize, totalChunks, receivedChunks
      // (a Set)}. `file` (the real File object) only lives for this
      // session/tab - it can't survive an actual page reload, see
      // _runChunkedUpload's pending-uploads lookup for what does.
      uploads: [],

      // Tools tab's "Google Photos" screen - list of watched albums
      // (fetched lazily, see fetchPhotoWatches) and any sync currently in
      // progress. Lives here, not in GooglePhotosTool's own state, for the
      // same tab-survival reason uploads does above: starting a sync opens
      // Google's own picker UI in a new tab, and polling for the user to
      // finish there needs to keep running even if this tab gets switched
      // away from Tools in the meantime.
      photoWatches: [],
      photoWatchesFetched: false,
      // Keyed by watched-album id. Each entry: {sessionId, status:
      // 'picking'|'polling'|'completing'|'failed', error, result:
      // {new_count, already_had_count}}. Absent from this map entirely
      // means "not currently syncing" - the normal/idle state for a watch
      // entry, checked as `!!this.state.photoSyncSessions[id]` rather than
      // a boolean flag on the album itself, since a sync session belongs
      // to a single attempt, not the album's persistent record.
      photoSyncSessions: {},
      // Set from a ?google_photos_connected=1/?google_photos_error=...
      // query param on mount - see componentDidMount. {type: 'success'|
      // 'error', message} or null.
      googlePhotosBanner: null,
      // Set from authRedirect.js's takeLastBounceDiagnostic() on mount - see
      // componentDidMount. Surfaces what actually triggered the PREVIOUS
      // login redirect (which reason, which cookies were readable at the
      // time) without needing devtools open to have caught it live - the
      // redirect itself navigates away too fast for a console.log alone to
      // be useful. {reason, detail, readableCookieNames, path, timestamp} or
      // null.
      authBounceBanner: null,

      // Tools tab's "Server Stats" screen - fetched eagerly here (see
      // componentDidMount) rather than lazily when ServerStatsTool itself
      // mounts, per the user's own request: the numbers should already be
      // warm by the time anyone actually clicks into that tab, not fetched
      // fresh on arrival. Kept current via its own background interval
      // (startVisibleRefresh in componentDidMount), same as the people list.
      serverStats: null,
      serverStatsLoading: true,
      serverStatsError: null,

      // Backend's application-error log (common.models.ApplicationError,
      // added 2026-10-21) - curated, noteworthy problems a human should
      // see, not full server logging. Lifted up here rather than living in
      // whatever bell-icon component renders it, same reasoning as
      // uploads/serverStats above: this needs to show a badge in the
      // always-visible menu bar regardless of which tab is active, and
      // should already be warm (not fetched fresh) by the time anyone
      // opens the dropdown. Undismissed only (the default query) - a full
      // history view isn't needed here, this is a "is there anything new"
      // indicator, not an audit log.
      applicationErrors: [],

      // Failed face actions reported by Gallery/MutableSelect/ImageScreen
      // (their onApiError), shown in the shared notice stack - held here so
      // a failure is still shown after the Gallery that reported it
      // unmounts on a person switch. [{id, content, count}], see
      // noticeStack.jsx's addActionError.
      actionErrors: [],
    };
          
    // console.log(this.state.param_url)
    axiosInstance.get(this.state.param_url)    
    .then( (response) => {
      // var info = response.data
      var access_key = response.data.random_access_key;

      store.set('access_key', access_key);

      // `loading` (the app-wide blocking spinner) now only ever waits on
      // THIS fetch - people/folders used to all have to finish together
      // before anything rendered, even though the active tab only ever
      // needs one of them. Each tab now gates on its own fetched flag
      // instead (see renderSidebar()) - the People tab doesn't wait on
      // folders finishing, the Folders tab doesn't wait on people, and
      // neither waits on the other once params (access_key, needed for
      // every image URL) is in. Per the user's own request (2026-12-14)
      // to progressively show what's ready instead of blocking on
      // everything at once.
      this.setState({ params_fetched: true, loading: false })
    })
    .catch((error) => {
      logInitialFetchFailure('parameters', error)
      if (isAuthFailure(error)) {
        // axios_setup.jsx's interceptor already called bounceToLogin() for
        // this exact error before it ever reached this catch block - the
        // redirect is already in flight. Showing our own "couldn't reach
        // the server" error here would just flash a misleading message for
        // a beat before that navigation completes, so leave the spinner
        // running instead. (Older versions of this comment assumed only
        // MainApp's one-time mount check would catch this - that stopped
        // being reliably true once auth failures could happen later in the
        // session's life; see CLAUDE.md's "background-tab bug" writeup.)
        return
      }
      this.setState({loading: false, loadError: "Couldn't reach the server. Please check your connection and try again."})
    })

    this.updatePersonList = this.updatePersonList.bind(this)
    this.updatePersonCounts = this.updatePersonCounts.bind(this)
    this.updatePersonName = this.updatePersonName.bind(this)
    this.setPersonFurtherUnlikely = this.setPersonFurtherUnlikely.bind(this)
    this.fetchPeopleList = this.fetchPeopleList.bind(this)
    this.retryInitialLoad = this.retryInitialLoad.bind(this)
    this.openRenameModal = this.openRenameModal.bind(this)
    this.closeRenameModal = this.closeRenameModal.bind(this)
    this.submitRename = this.submitRename.bind(this)

    this.openBirthDateModal = this.openBirthDateModal.bind(this)
    this.closeBirthDateModal = this.closeBirthDateModal.bind(this)
    this.submitBirthDate = this.submitBirthDate.bind(this)

    this.openMergeModal = this.openMergeModal.bind(this)
    this.closeMergeModal = this.closeMergeModal.bind(this)
    this.submitMerge = this.submitMerge.bind(this)
    // People the server hid this session - merged away (applyMergeLocally),
    // or created by an action that was then undone (hideUndonePeople).
    // mergePeoplePage keeps them out of the list.
    this._hiddenPersonIds = new Set()

    this.pushUndoable = this.pushUndoable.bind(this)
    this.performUndo = this.performUndo.bind(this)
    this.performRedo = this.performRedo.bind(this)
    this._handleUndoRedoKeyDown = this._handleUndoRedoKeyDown.bind(this)

    // Forwarded down through ImageScreen onto whichever Gallery is
    // currently mounted (imageScreen.jsx's buildScreen) - null whenever
    // no Gallery is mounted (e.g. mid-refetch, or a different tab/toggle
    // entirely). Lets performUndo/performRedo patch an already-visible
    // grid's hidden set directly (tryGalleryVisibilityPatch below)
    // instead of unconditionally forcing a full refetch+remount via
    // bumpRefreshVersion - the common case (undoing an action just taken
    // on the gallery you're still looking at) needs no server round trip
    // at all, since the affected faces are already loaded, just filtered
    // out of view the same way runBulkOperation/setHidden already do for
    // a live (non-undo) action.
    this.galleryRef = React.createRef()
    // The Rotation Review tool, while it's open (Tools tab): an undo or redo
    // of one of its commits puts the tiles back or takes them out there.
    this.rotationReviewRef = React.createRef()

    this.setPossMediaFilter = this.setPossMediaFilter.bind(this)
    this.toggleShowIgnoreReview = this.toggleShowIgnoreReview.bind(this)

    this.startUpload = this.startUpload.bind(this)
    this.retryUpload = this.retryUpload.bind(this)
    this.dismissUpload = this.dismissUpload.bind(this)
    this.dismissAllUploads = this.dismissAllUploads.bind(this)
    this.removeQueuedUpload = this.removeQueuedUpload.bind(this)
    // See UPLOAD_MAX_IN_FLIGHT.
    this._hashLane = createLimiter(1)
    this._uploadLane = createLimiter(UPLOAD_MAX_IN_FLIGHT)
    this._cancelledUploads = new Set()
    this._uploadProgressAt = {}

    this.fetchPhotoWatches = this.fetchPhotoWatches.bind(this)
    this.addWatchedAlbum = this.addWatchedAlbum.bind(this)
    this.removeWatchedAlbum = this.removeWatchedAlbum.bind(this)
    this.startPhotoSync = this.startPhotoSync.bind(this)
    this.dismissPhotoSync = this.dismissPhotoSync.bind(this)

    this.fetchServerStats = this.fetchServerStats.bind(this)

    this.fetchApplicationErrors = this.fetchApplicationErrors.bind(this)
    this.dismissApplicationError = this.dismissApplicationError.bind(this)
    this.handleRemovalDone = this.handleRemovalDone.bind(this)

    this.reportActionError = this.reportActionError.bind(this)

  }

  // How often to reconcile locally-bookkept people counts against the
  // backend's actual numbers (e.g. faces sent back to Unassigned get
  // reassigned by someone else in the background over time).
  static PEOPLE_REFRESH_INTERVAL_MS = 10 * 60 * 1000;

  // If the VERY FIRST fetchPeopleList() (the full-counts pass right after
  // fetchPeopleNamesOnly) fails, retry on this short backoff instead of
  // leaving the sidebar's "still loading" notice/placeholders up for the
  // full 10-minute PEOPLE_REFRESH_INTERVAL_MS above - that's the only
  // thing that otherwise would have retried it. Only applies before
  // counts_fetched ever goes true once; a later reconciliation failure
  // (counts already on screen) still just waits for the next periodic
  // tick, same as before.
  static PEOPLE_LIST_INITIAL_RETRY_DELAYS_MS = [5000, 15000, 30000];

  // How often to refetch the Tools tab's Server Stats numbers in the
  // background, same cadence as the people-list reconciliation above.
  static SERVER_STATS_REFRESH_INTERVAL_MS = 10 * 60 * 1000;

  // How often to re-poll the application-error log for new entries.
  // Shorter than the other two intervals above - this is meant to
  // surface something noteworthy soon after it happens, not just
  // reconcile slowly-drifting counts.
  static APPLICATION_ERRORS_REFRESH_INTERVAL_MS = 2 * 60 * 1000;

  // How long to wait after mount before firing the initial serverStats/
  // applicationErrors fetches - see componentDidMount for why these are
  // deferred instead of fired alongside the critical initial fetches.
  static DEFERRED_FETCH_DELAY_MS = 3 * 1000;

  // Threshold below which a file goes through the single-shot upload
  // endpoint instead of chunked - conservatively under the documented
  // 25MB default chunk_size (which the backend can change; this only
  // decides which endpoint to call up front, not the actual chunk math,
  // which always comes from the live /init/ response - see
  // _runChunkedUpload). Any video always goes chunked regardless of
  // size, per the upload spec's own recommendation - those are the files
  // most likely to be large and/or on a slow connection.
  static UPLOAD_CHUNK_THRESHOLD_BYTES = 20 * 1024 * 1024;

  // localStorage key (via the `store` package already used elsewhere in
  // this app) for chunked uploads that haven't completed yet - lets
  // startUpload recognize "you already started this" if the same file
  // (by name+size+checksum) is picked again after a reload, and resume
  // from the backend's own received_chunks instead of restarting from
  // scratch. Single-shot uploads have no partial-progress concept, so
  // they aren't tracked here - if interrupted, they simply restart.
  static PENDING_UPLOADS_KEY = 'pending_chunked_uploads';


  compareNames(a, b) {
    return compareNames(a, b)
  }

  componentDidMount(){
    // Google Photos "Connect" flow (see CLAUDE.md) leaves the SPA entirely
    // for a real browser redirect chain out to Google and back - the
    // backend's OAuth callback lands back here as a full page load with
    // ?google_photos_connected=1 or ?google_photos_error=... on / (same
    // idea as the app's existing Authelia SSO redirect). Read it
    // once here rather than in GooglePhotosTool itself, since the user
    // may well land back on a different tab than Tools - this banner
    // needs to be visible regardless of which tab is active. Cleaned up
    // via replaceState so a later re-render/remount doesn't re-show it.
    const params = new URLSearchParams(window.location.search)
    const connected = params.get('google_photos_connected')
    const error = params.get('google_photos_error')
    if (connected || error) {
      this.setState({
        googlePhotosBanner: connected
          ? { type: 'success', message: 'Google Photos connected.' }
          : { type: 'error', message: `Couldn't connect Google Photos: ${error}` },
      })
      window.history.replaceState(null, '', window.location.pathname)
    }

    const bounceDiagnostic = takeLastBounceDiagnostic()
    if (bounceDiagnostic) {
      this.setState({ authBounceBanner: bounceDiagnostic })
      // Auto-dismiss rather than waiting on a manual close - this is just a
      // "here's what happened" notice, not something that needs to be acted
      // on, so it shouldn't linger. onDismiss's own manual close (below)
      // still works if they want it gone sooner.
      this.authBounceBannerTimeout = setTimeout(() => {
        this.setState({ authBounceBanner: null })
      }, 2000)
    }

    function compareDirectories(a, b) {
      // Use toUpperCase() to ignore character casing
      const timeA = a.first_datesec;
      const timeB = b.first_datesec;
      const yearA = a.year;
      const yearB = b.year;

      let comparison = 0;
      if (yearA > yearB) {
        comparison = 1;
      } else if (yearA < yearB) {
        comparison = -1;
      } else if (yearA === yearB){
        if (timeA > timeB) {
          comparison = 1;
        } else if (timeA < timeB) {
          comparison = -1;
        } 
      }
      // Reverse order - multiply by -1
      return comparison * -1;
    }

    // Fast pass first (renders the list + picks up sentinel ids), then
    // the full counts fetch fills in num_possibilities/etc on top of it
    // once ready - see fetchPeopleNamesOnly/fetchPeopleList's own
    // comments. Sequenced via .then() rather than fired in parallel so
    // the full-counts request doesn't land before state.people even
    // exists yet.
    this.fetchPeopleNamesOnly().then(() => this.fetchPeopleList())
    this.compile_api_list(this.state.dir_url, 'folder_aray').then(
      (resp) =>{
        resp.sort(compareDirectories)
        // console.log("Folder length", resp.length)
        for (var i = resp.length - 1; i >= 0; i--){
          if (resp[i].num_images === 0){
            resp.splice(i, 1)
          }
        }
        // console.log("Folder length after: ", resp.length)
        // No longer touches the app-wide `loading` flag - see the
        // params-fetch handler above. The Folders tab gates on
        // dirs_fetched directly (renderSidebar()), independent of
        // whether people has finished.
        this.setState({ folders: resp, dirs_fetched: true })

      }
    ).catch((error) => {
      logInitialFetchFailure('folders', error)
      // See the params-fetch catch above for why an auth failure
      // specifically is left alone rather than shown as a server error.
      if (isAuthFailure(error)) return
      this.setState({loading: false, loadError: "Couldn't reach the server. Please check your connection and try again."})
    })

    // Repeats pause while the browser tab is hidden and catch up when it's
    // shown again (backgroundRefresh.js, AUDIT.md E3).
    this._stopPeopleRefresh = startVisibleRefresh(
      () => this.fetchPeopleList(),
      PicasaScreen.PEOPLE_REFRESH_INTERVAL_MS
    )

    // Fetched here (not lazily from ServerStatsTool's own mount, unlike
    // photoWatches above) so the numbers are already warm by the time
    // anyone actually opens the Server Stats tool, per the user's own
    // request - this is a reporting-only, no-side-effects fetch, so
    // there's no harm starting it unconditionally on every page load.
    // The initial fetch itself is deliberately deferred a couple seconds
    // (DEFERRED_FETCH_DELAY_MS below) rather than fired here alongside
    // fetchPeopleList/the folder fetch above - neither this nor the
    // application-error poll just below is on the critical path to a
    // usable page, and firing all four requests in the same tick made
    // them compete with the actually-critical ones for bandwidth and
    // backend worker time during the busiest moment of page load (user
    // report, 2026-10-21). The periodic background refresh intervals
    // themselves are harmless to schedule immediately - only the
    // immediate isInitial fetch needed moving.
    this.deferredFetchesTimeout = setTimeout(() => {
      this.fetchServerStats(true)
      this.fetchApplicationErrors()
    }, PicasaScreen.DEFERRED_FETCH_DELAY_MS)

    this._stopServerStatsRefresh = startVisibleRefresh(
      () => this.fetchServerStats(false),
      PicasaScreen.SERVER_STATS_REFRESH_INTERVAL_MS
    )

    this._stopApplicationErrorsRefresh = startVisibleRefresh(
      this.fetchApplicationErrors,
      PicasaScreen.APPLICATION_ERRORS_REFRESH_INTERVAL_MS
    )

    document.addEventListener("keydown", this._handleUndoRedoKeyDown)

    // Don't let a stray file drop or an accidental reload/close silently
    // throw away uploads, a merge, or an undo in progress (AUDIT.md Q9/Q10).
    this._uninstallDropGuard = installWindowDropGuard()
    this._uninstallBeforeUnloadGuard = installBeforeUnloadGuard(() => unsavedWorkReason(this.state))
  }

  componentWillUnmount(){
    this._stopPeopleRefresh && this._stopPeopleRefresh()
    this._stopServerStatsRefresh && this._stopServerStatsRefresh()
    this._stopApplicationErrorsRefresh && this._stopApplicationErrorsRefresh()
    clearTimeout(this.authBounceBannerTimeout)
    clearTimeout(this.deferredFetchesTimeout)
    clearTimeout(this._peopleListInitialRetryTimer)
    clearTimeout(this._undoRecountTimer)
    clearTimeout(this._removalRecountTimer)
    document.removeEventListener("keydown", this._handleUndoRedoKeyDown)
    this._uninstallDropGuard && this._uninstallDropGuard()
    this._uninstallBeforeUnloadGuard && this._uninstallBeforeUnloadGuard()
  }

  // Silent background poll, same shape as fetchServerStats's background-
  // refresh path - a failure here just leaves the last-known list on
  // screen (logged to console), not worth a user-visible error banner for
  // what's itself just an error-notification feature.
  fetchApplicationErrors(){
    return axiosInstance.get(store.get('api_url') + '/application_errors/')
      .then(response => {
        // Fixed 2026-10-30: this was read as response.data.results (a
        // plain DRF ViewSet inheriting the project's default pagination)
        // when this endpoint was first built - the backend contract now
        // confirms it's actually a bare list, not {count, next, ...,
        // results}. Kept the results-fallback here defensively rather
        // than assuming the contract is exactly right forever.
        const data = response.data
        this.setState({ applicationErrors: Array.isArray(data) ? data : (data.results || []) })
      })
      .catch(error => {
        console.error('Error fetching application errors', error)
      })
  }

  // Optimistic - removes it from the badge/list immediately rather than
  // waiting on the response, then re-fetches on failure to recover the
  // true state (same reasoning as the camera-GPS-backfill toggle's own
  // revert-on-error, just via a full refetch instead of restoring the one
  // row, since this list is small and fetched often anyway).
  // clearHeartbeat (2026-10-30): when true, also tells the backend to mark
  // the row's related_heartbeat_task_name as no longer stuck - only
  // meaningful (and only ever passed as true) for rows that actually have
  // a related_heartbeat_task_name; the backend silently ignores it
  // otherwise, so no client-side guard is needed here.
  dismissApplicationError(id, clearHeartbeat){
    const previous = this.state.applicationErrors
    this.setState({ applicationErrors: previous.filter(e => e.id !== id) })
    const body = clearHeartbeat ? { clear_heartbeat: true } : undefined
    axiosInstance.post(store.get('api_url') + `/application_errors/${id}/dismiss/`, body)
      .catch(error => {
        console.error('Error dismissing application error', error)
        this.fetchApplicationErrors()
      })
  }

  // A deletion confirmed from the bell's "Review deletion" dialog finished
  // (removalReview.jsx, AUDIT.md F1): its alert is probably cleared, and
  // people may have lost faces. The server caches the people list for 25s,
  // so the recount waits UNDO_RECOUNT_DELAY_MS, as after a partial undo.
  handleRemovalDone(){
    this.fetchApplicationErrors()
    clearTimeout(this._removalRecountTimer)
    this._removalRecountTimer = setTimeout(() => this.fetchPeopleList(), UNDO_RECOUNT_DELAY_MS)
  }

  reportActionError(message){
    this.setState(prevState => ({ actionErrors: addActionError(prevState.actionErrors, message) }))
  }

  dismissActionError(id){
    this.setState(prevState => ({ actionErrors: prevState.actionErrors.filter(notice => notice.id !== id) }))
  }

  // Everything the notice stack shows, oldest kind first.
  buildNotices(){
    const notices = []
    const { googlePhotosBanner, authBounceBanner, undoError, undoNotice } = this.state
    if (googlePhotosBanner){
      notices.push({
        key: 'google-photos', tone: googlePhotosBanner.type === 'success' ? 'success' : 'error',
        content: googlePhotosBanner.message, onDismiss: () => this.setState({ googlePhotosBanner: null }),
      })
    }
    if (authBounceBanner){
      notices.push({
        key: 'auth-bounce', tone: 'warning', header: 'You were logged out just before this',
        content: `Reason: ${authBounceBanner.reason}` +
          (authBounceBanner.detail ? ` (${authBounceBanner.detail})` : '') +
          ` | Readable cookies at the time: ${authBounceBanner.readableCookieNames.join(', ') || 'none'}` +
          ` | ${authBounceBanner.timestamp}`,
        onDismiss: () => this.setState({ authBounceBanner: null }),
      })
    }
    if (undoError){
      notices.push({ key: 'undo', tone: 'error', header: 'Undo/redo failed', content: undoError, onDismiss: () => this.setState({ undoError: '' }) })
    }
    if (undoNotice){
      notices.push({ key: 'undo-partial', tone: 'warning', header: 'Some faces were left as they are', content: undoNotice, onDismiss: () => this.setState({ undoNotice: '' }) })
    }
    for (const notice of this.state.actionErrors){
      notices.push({
        key: notice.id, tone: 'error', header: 'Action failed', content: notice.content, count: notice.count,
        onDismiss: () => this.dismissActionError(notice.id),
      })
    }
    return notices
  }

  // Lifted out of ServerStatsTool itself (same reasoning as uploads/
  // photoWatches above - this keeps running across tab switches, and
  // being fetched from here means it starts warm on page load instead of
  // only once someone opens the Tools tab) - isInitial controls whether a
  // failure sets serverStatsError (first load only; a background refresh
  // failing just leaves the last-known numbers on screen, same "a
  // background reconciliation failure shouldn't blank out what's already
  // on screen" reasoning as fetchPeopleList's own error handling).
  fetchServerStats(isInitial){
    this.setState(isInitial ? { serverStatsLoading: true, serverStatsError: null } : {})
    return withRetry(() => axiosInstance.get(store.get('api_url') + '/server_stats/'))
      .then(response => {
        this.setState({ serverStats: response.data, serverStatsLoading: false, serverStatsError: null })
      })
      .catch(error => {
        console.error('Error fetching server stats', error)
        if (isInitial){
          this.setState({ serverStatsLoading: false, serverStatsError: 'Could not load server stats.' })
        }
      })
  }

  // Ctrl+Z / Ctrl+Y (or Ctrl+Shift+Z) for undo/redo, mirroring gallery.jsx's
  // existing Delete/Shift+R shortcut pattern. Skipped entirely while a text
  // input/textarea has focus (rename modal, merge search box, mutableSelect's
  // person search) so this can't fight with typing or the browser's own
  // undo in those fields.
  _handleUndoRedoKeyDown(event){
    const tag = event.target && event.target.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA') return
    if (!(event.ctrlKey || event.metaKey)) return

    if (event.key === 'z' || event.key === 'Z'){
      event.preventDefault()
      if (event.shiftKey){
        this.performRedo()
      }else{
        this.performUndo()
      }
    }else if (event.key === 'y' || event.key === 'Y'){
      event.preventDefault()
      this.performRedo()
    }
  }

  // Zero-value defaults for every count field the FULL person_list
  // response carries that the fast ?names_only=true one (below) doesn't -
  // PersonSidebar reads all of these directly (value.num_possibilities
  // etc.) with no undefined-guarding of its own, so the fast pass's
  // people objects need them explicitly zeroed, not just absent.
  // "0 pending" reads the same as "nothing known yet" and self-corrects
  // within a second or two once fetchPeopleList's full response lands.
  static ZERO_COUNT_FIELDS = {
    num_possibilities: 0, num_possibilities_video: 0, num_possibilities_image: 0,
    num_unverified_faces: 0,
    num_ignore_review: 0, num_ignore_review_video: 0, num_ignore_review_image: 0,
    num_review_flagged: 0, num_review_flagged_video: 0, num_review_flagged_image: 0,
    num_review_flagged_unverified: 0, num_review_flagged_no_proposal: 0,
  };

  // The sidebar's fast first pass (2026-12-14, per the user's own request
  // to "segment people out so the list populates quickly, then we get
  // counts as they are available") - ?names_only=true skips the backend's
  // per-person live-count fan-out entirely (api/views.py), so this
  // resolves in a fraction of the time fetchPeopleList below does. Does
  // all the one-time initial setup (names_fetched/loading flags, locating
  // the Unassigned/.ignore sentinel ids, picking the initial selection) -
  // fetchPeopleList itself no longer does any of that (see its own
  // comment), it's purely a "fill the real counts in" pass now.
  fetchPeopleNamesOnly(){
    const namesOnlyUrl = new URL(this.state.people_url)
    namesOnlyUrl.searchParams.set('names_only', 'true')
    return this.compile_api_list(namesOnlyUrl.toString(), 'name_array').then(
      (resp) => {
        resp.sort(this.compareNames)
        resp = resp.filter(element => element.num_faces > 0 || element.person_name === "_NO_FACE_ASSIGNED_" || element.person_name === ".ignore")
        resp = resp.map(element => ({ ...PicasaScreen.ZERO_COUNT_FIELDS, ...element }))

        var unassigned_person_id = resp.find(element =>element.person_name === "_NO_FACE_ASSIGNED_" || element.person_name === 'Unassigned');
        var ignore_person_id = resp.find(element =>element.person_name === ".ignore" );

        // An empty (or malformed - missing the special Unassigned/.ignore
        // records) people list used to crash here (resp[0]/.id on
        // undefined) with no .catch anywhere in the chain, which left
        // `loading` stuck true forever instead of showing anything.
        if (resp.length === 0 || !unassigned_person_id || !ignore_person_id){
          console.log("People list came back empty or missing special records", resp)
          this.setState({loading: false, loadError: "Couldn't load your people list from the server. Please try again."})
          return
        }

        // No longer touches the app-wide `loading` flag - see the
        // params-fetch handler above. The People tab gates on
        // names_fetched directly (renderSidebar()), independent of
        // whether folders has finished.
        //
        // Also picks the initial selection (Unassigned) here, rather than
        // PersonSidebar's constructor calling setSource mid-render like it
        // used to (AUDIT.md M1) - but only if nothing's been selected yet.
        // If the user already left for another tab, it becomes the
        // remembered People selection instead of clobbering that tab's.
        const unassignedSelection = {
          api_id: unassigned_person_id.id,
          api_source: unassigned_person_id.url,
          selectedIndex: -100,
          ...subviewFlags(null),
        }
        this.setState(prevState => {
          const next = {
            people: resp,
            names_fetched: true,
            unassigned_id: unassigned_person_id.id,
            ignore_person_id: ignore_person_id.id,
          }
          if (prevState.tab === 'People'){
            if (!prevState.api_id) Object.assign(next, unassignedSelection)
          } else if (!prevState.peopleSelection){
            next.peopleSelection = unassignedSelection
          }
          return next
        })
      }
    ).catch((error) => {
      logInitialFetchFailure('people list (names only)', error)
      if (!isAuthFailure(error)){
        this.setState({loading: false, loadError: "Couldn't reach the server. Please check your connection and try again."})
      }
    })
  }

  // Merges one page's worth of rows into state.people by id, leaving
  // array order/identity alone otherwise. Used by fetchPeopleList below
  // so each page's real counts render as soon as that page lands,
  // instead of waiting for every page to finish.
  mergePeoplePage(rows){
    // A page fetched before a merge (or an undo that hid someone) still
    // lists that person.
    rows = rows.filter(r => !this._hiddenPersonIds.has(r.id))
    if (rows.length === 0) return
    this.setState(prevState => {
      const byId = new Map(rows.map(r => [r.id, r]))
      let changed = false
      const merged = prevState.people.map(p => {
        if (byId.has(p.id)){
          changed = true
          return { ...p, ...byId.get(p.id) }
        }
        return p
      })
      // Safety net for a row this page returned that isn't already in
      // state.people - shouldn't normally happen (fetchPeopleNamesOnly's
      // fast pass already seeded every id first), but cheap insurance
      // against a race with someone else creating a person mid-session.
      const existingIds = new Set(prevState.people.map(p => p.id))
      const newOnes = rows.filter(r => !existingIds.has(r.id))
      let people = merged
      if (newOnes.length > 0){
        people = merged.concat(newOnes)
        people.sort(this.compareNames)
        changed = true
      }
      return changed ? { people } : null
    })
  }

  // Fills in the real counts (num_possibilities/num_unverified_faces/etc)
  // on top of whatever fetchPeopleNamesOnly already rendered - called once
  // right after that fast pass (see componentDidMount) and again every
  // PEOPLE_REFRESH_INTERVAL_MS afterward to reconcile.
  //
  // Paginated and merged page-by-page (2026-12-14, per the user's own
  // request to see counts incrementally rather than all at once) instead
  // of compile_api_list's "collect every page, then one setState" shape -
  // each page's rows are merged into state.people as soon as that page's
  // request resolves, so people with something to review show up
  // progressively as pages land rather than the whole sidebar jumping
  // from empty to full at the very end. The backend (PersonListView)
  // sorts Unassigned/.ignore - the two biggest galleries - into the LAST
  // page(s), so no special-casing is needed here to get "big galleries
  // last" - plain page-arrival order already does it.
  fetchPeopleList(){
    return this._fetchPeopleListPaginated().then(() => {
      this.setState({ counts_fetched: true })
      this._peopleListInitialRetryAttempt = 0
    }).catch((error) => {
      logInitialFetchFailure('people list', error)
      // isAuthFailure errors are left alone (axios_setup.jsx's interceptor
      // already redirects) - everything else here is a background
      // reconciliation failure, not worth surfacing as a blocking error
      // screen since the names-only pass already has something on screen.
      if (isAuthFailure(error)) return

      // Counts have never loaded even once yet - don't leave the sidebar's
      // loading notice/placeholders up until the next 10-minute periodic
      // tick (see PEOPLE_LIST_INITIAL_RETRY_DELAYS_MS above). Once counts
      // have loaded at least once, a later failure is a normal background
      // reconciliation miss and is left to the periodic interval as before.
      if (this.state.counts_fetched) return

      const attempt = this._peopleListInitialRetryAttempt || 0
      const delays = PicasaScreen.PEOPLE_LIST_INITIAL_RETRY_DELAYS_MS
      if (attempt >= delays.length) return

      this._peopleListInitialRetryAttempt = attempt + 1
      this._peopleListInitialRetryTimer = setTimeout(() => {
        this.fetchPeopleList()
      }, delays[attempt])
    })
  }

  // Same pagination shape as compile_api_list (fetch page 1, then the
  // rest via mapWithConcurrency), but merges each page's filtered rows
  // into state.people immediately instead of accumulating them into one
  // array to return/setState at the end.
  _fetchPeopleListPaginated = async () => {
    const base_url = this.state.people_url
    const filterRow = (row) => row.num_faces > 0 || row.person_name === "_NO_FACE_ASSIGNED_" || row.person_name === ".ignore"

    const firstPageResp = await this.fetchAPIURL(base_url)
    const firstPageData = firstPageResp.data
    this.mergePeoplePage(firstPageData.results.filter(filterRow))

    const pageSize = firstPageData.results.length
    if (!firstPageData.next || pageSize === 0) return

    const totalPages = Math.ceil(firstPageData.count / pageSize)
    const remainingUrls = []
    for (let page = 1; page < totalPages; page++){
      const url = new URL(base_url)
      url.searchParams.set('limit', pageSize)
      url.searchParams.set('offset', page * pageSize)
      remainingUrls.push(url.toString())
    }

    await mapWithConcurrency(remainingUrls, PAGINATION_CONCURRENCY, async (url) => {
      const resp = await this.fetchAPIURL(url)
      this.mergePeoplePage(resp.data.results.filter(filterRow))
    })
  }

  // The failed fetches happened during construction/mount, so the
  // simplest reliable way to retry is a full reload rather than trying
  // to re-run each of the three initial fetch chains in place.
  retryInitialLoad(){
    window.location.reload()
  }


////////////////////////////////////////
///  Get all the names or folders, with a linked list.
////////////////////////////////////////
  compile_api_list = async (base_url, state_field) => {
    try {
      const firstPageResp = await this.fetchAPIURL(base_url);
      const firstPageData = firstPageResp.data;
      let data_array = [...firstPageData.results];

      const pageSize = firstPageData.results.length;
      if (!firstPageData.next || pageSize === 0) {
        return data_array;
      }

      const totalPages = Math.ceil(firstPageData.count / pageSize);
      const remainingUrls = [];
      for (let page = 1; page < totalPages; page++) {
        const url = new URL(base_url);
        url.searchParams.set('limit', pageSize);
        url.searchParams.set('offset', page * pageSize);
        remainingUrls.push(url.toString());
      }

      const remainingResponses = await mapWithConcurrency(
        remainingUrls,
        PAGINATION_CONCURRENCY,
        url => this.fetchAPIURL(url)
      );

      for (const resp of remainingResponses) {
        data_array = data_array.concat(resp.data.results);
      }

      return data_array;
    } catch (e) {
      console.log('error', e);
      // Rethrow rather than returning [] - a silent [] here would let
      // fetchPeopleList/the folder fetch below treat a real backend
      // failure as "zero results", which used to crash on resp[0].id
      // (people) or just render an empty gallery with no explanation
      // (folders). Let callers decide how to surface the failure.
      throw e;
    }
  };


  fetchAPIURL = async (url, sort_function) => {
    try {
      const response = await axiosInstance.get(url);
      return { data: response.data };
    } catch (err) {
      console.log(url, err);
      // Previously this swallowed the error and just logged it, leaving
      // the caller's promise pending forever (e.g. backend down/CORS
      // failure) - compile_api_list's own try/catch below only works if
      // this actually rejects.
      throw err;
    }
  }

////////////////////////////////////////
///  END of name fetching
////////////////////////////////////////


////////////////////////////////////////
///  START of callbacks
////////////////////////////////////////


  // Each tab remembers its own selection (AUDIT.md M1): leaving People for
  // Tools or Folders and coming back lands on the same person (and .ignore
  // sub-view), and Folders on the same folder - see tabSwitchState.
  tabSelectCallback = (childData) => {
    this.setState(prevState => tabSwitchState(prevState, childData))
  }
  
  setApiUrl = (childType, childUrl, childId, index) => {
    if (childType === 'folder'){
      this.setState({api_source: childUrl})
      this.setState({api_id: childId})
      this.setState({selectedIndex: index})
      this.setState(subviewFlags(null))
    }else if (childType === 'person'){
      this.setState({api_source: childUrl})
      this.setState({api_id: childId})
      this.setState({selectedIndex: index})
      // A normal sidebar click always means "leave the .ignore
      // subordinate filtered view" - selectReviewFlagged/
      // selectReviewFlaggedUnverified/selectReviewFlaggedNoProposal below
      // are the only paths that turn any of these back on.
      this.setState(subviewFlags(null))
      // possMediaFilter deliberately NOT reset here - it's now a
      // cross-person setting (every row in the sidebar reflects it, not
      // just whoever's selected), so switching to review a different
      // person's videos while "Video only" is active should keep
      // showing just their videos, not silently fall back to "Both".
    }
    // console.log(this.state.image_api_id)
  }

  // The three ".ignore" subordinate rows ("Flagged for review", "Flagged &
  // unverified", "Flagged, lost proposal") are filtered views of .ignore's
  // own faces, not separate people: each selects .ignore itself and turns on
  // exactly one sub-view flag, which ImageScreen's fetches read. See
  // personSidebar.jsx's makeReviewFlagged*Row handlers.
  //
  // Always sets all three flags at once via subviewFlags (AUDIT.md M2) -
  // these used to be three hand-written setStates, and two of them forgot to
  // clear reviewFlaggedNoProposalOnly, so clicking "Flagged for review" while
  // on "Flagged, lost proposal" left both on: both rows highlighted, the
  // gallery still showing the lost-proposal list, and every action
  // double-decrementing the sidebar counts.
  selectIgnoreSubview = (which) => {
    const ignoreId = this.state.ignore_person_id
    const index = this.state.people.findIndex(p => p.id === ignoreId)
    if (index === -1) return
    this.setState({
      api_source: this.state.people[index].url,
      api_id: ignoreId,
      selectedIndex: index,
      ...subviewFlags(which),
    })
  }

  selectReviewFlagged = () => this.selectIgnoreSubview('flagged')
  selectReviewFlaggedUnverified = () => this.selectIgnoreSubview('flaggedUnverified')
  selectReviewFlaggedNoProposal = () => this.selectIgnoreSubview('flaggedNoProposal')

  setToggle = (childField) => {
    // 'unlabeled_toggle' and 'only_unverified_toggle' are mutually exclusive -
    // turning one on flips the other off. Both can be off at once.
    const exclusiveToggles = ['unlabeled_toggle', 'only_unverified_toggle']
    if (exclusiveToggles.includes(childField)){
      this.setState(prevState => {
        const turningOn = !prevState[childField]
        const next = { [childField]: turningOn }
        if (turningOn){
          for (const other of exclusiveToggles){
            if (other !== childField) next[other] = false
          }
        }
        // The ".ignore" subordinate rows only show alongside their own
        // toggle - "Flagged for review" under unlabeled (see
        // personSidebar.jsx), "Flagged & unverified" under only_unverified.
        // If that toggle is ending up off after this change - whether
        // because it was the one directly clicked, or because the OTHER
        // toggle was just turned on and knocked it off via the
        // exclusiveToggles loop above - leaving the review-flagged flag
        // set would strand the gallery in a filtered state with no
        // visible row/way back to it.
        const unlabeledWillBeOn = childField === 'unlabeled_toggle' ? turningOn : next.unlabeled_toggle ?? prevState.unlabeled_toggle
        const onlyUnverifiedWillBeOn = childField === 'only_unverified_toggle' ? turningOn : next.only_unverified_toggle ?? prevState.only_unverified_toggle
        if (!unlabeledWillBeOn && prevState.reviewFlaggedOnly){
          next.reviewFlaggedOnly = false
        }
        if (!onlyUnverifiedWillBeOn && prevState.reviewFlaggedUnverifiedOnly){
          next.reviewFlaggedUnverifiedOnly = false
        }
        // "Flagged, lost proposal" is the same face_poss-based shape as
        // "Flagged for review" - same unlabeled-only gating, same reset.
        if (!unlabeledWillBeOn && prevState.reviewFlaggedNoProposalOnly){
          next.reviewFlaggedNoProposalOnly = false
        }
        return next
      })
    }
  }

////////////////////////////////////////
///  END of callbacks
////////////////////////////////////////

  updatePersonList(person_name, api_key, count){
    count = count || 1
    console.log("Updating person list in PicasaScreen", person_name, api_key, this.state.people)
    var new_object = {'id': api_key,
                      'num_faces' : count,
                      'num_possibilities': 0,
                      'num_unverified_faces': count,
                      'person_name': person_name,
                      'url': store.get('api_url') + '/people/' + api_key + '/'}

    var person_list = this.state.people.concat(new_object)
    person_list.sort(this.compareNames)
    this.setState({people: person_list})

    console.log(new_object)
  }

  // Apply local count deltas to state.people so the sidebar reflects
  // face operations immediately, without waiting on a refetch. deltas is
  // an array of {id, num_faces?, num_possibilities?, num_unverified_faces?,
  // num_review_flagged?} where each present field is a signed delta to
  // add (not an absolute value).
  // Reconciled against the backend periodically by fetchPeopleList.
  updatePersonCounts(deltas){
    if (!deltas || deltas.length === 0) return
    this.setState(prevState => {
      const people = prevState.people.map(person => {
        const delta = deltas.find(d => d.id === person.id)
        if (!delta) return person

        const updated = { ...person }
        for (const field of DELTA_FIELDS){
          if (delta[field]){
            updated[field] = Math.max(0, (updated[field] || 0) + delta[field])
          }
        }
        return updated
      })
      return { people }
    })
  }

  // Applies a rename locally so the header and sidebar update
  // immediately, without waiting on a refetch. The sidebar re-sorts by
  // name on every render, so this also fixes list ordering.
  updatePersonName(id, newName){
    this.setState(prevState => ({
      people: renamePerson(prevState.people, id, newName)
    }))
  }

  updatePersonBirthDate(id, birthDate){
    this.setState(prevState => ({
      people: prevState.people.map(person =>
        person.id === id ? { ...person, birth_date: birthDate } : person
      )
    }))
  }

  // The header's "Further Images Unlikely" checkbox (imageScreen.jsx). Sends
  // the value wanted, not "flip it", so a retry after a lost reply can't
  // flip it back (AUDIT.md M11/L4). Shown at once; put back if the request
  // fails. Always resolves.
  setPersonFurtherUnlikely(id, value){
    const show = v => this.setState(prevState => ({
      people: prevState.people.map(person =>
        person.id === id ? { ...person, further_images_unlikely: v } : person
      )
    }))
    show(value)
    const url = store.get('api_url') + '/people/' + id + '/toggle_further_unlikely/'
    return withRetry(() => axiosInstance.put(url, { value }))
      .then(() => {})
      .catch(error => {
        show(!value)
        const reason = error.response && error.response.data && error.response.data.error
        this.reportActionError(`Couldn't change "Further Images Unlikely"${reason ? `: ${reason}` : ' - please try again.'}`)
      })
  }

  // Shared rename trigger for both the sidebar list buttons
  // (personSidebar.jsx) and the selected person's name in the header
  // (imageScreen.jsx) - lives here since both are siblings under this
  // component and need to open the same modal.
  openRenameModal(id, currentName){
    this.setState({
      showRenameModal: true,
      renamePersonId: id,
      renameInitialValue: currentName,
      renameError: '',
      renameSubmitting: false,
    })
  }

  closeRenameModal(){
    this.setState({ showRenameModal: false, renameError: '', renameSubmitting: false })
  }

  // Same shared-trigger reasoning as openRenameModal above.
  openBirthDateModal(id, currentName, currentBirthDate){
    this.setState({
      showBirthDateModal: true,
      birthDatePersonId: id,
      birthDatePersonName: currentName,
      birthDateInitialValue: currentBirthDate || '',
      birthDateError: '',
      birthDateSubmitting: false,
    })
  }

  closeBirthDateModal(){
    this.setState({ showBirthDateModal: false, birthDateError: '', birthDateSubmitting: false })
  }

  submitRename(rawValue){
    if (this.state.renameSubmitting) return
    const newName = rawValue.trim()
    if (!newName){
      this.setState({ renameError: 'Name cannot be empty.' })
      return
    }

    const id_num = this.state.renamePersonId
    const rename_url = store.get('api_url') + '/people/' + id_num + '/rename/'

    this.setState({ renameSubmitting: true, renameError: '' })

    withRetry(() => axiosInstance.put(rename_url, { person_name: newName }))
      .then(response => {
        this.updatePersonName(id_num, newName)
        this.setState({ showRenameModal: false, renameSubmitting: false })
      })
      .catch(error => {
        const backendError = error.response && error.response.data && error.response.data.error
        this.setState({
          renameSubmitting: false,
          renameError: backendError || "Couldn't rename — please try again.",
        })
      })
  }

  // rawValue is either "YYYY-MM-DD" (BirthDateModal's date input) or
  // null (its Clear button) - both are exactly what set_birth_date
  // expects as the request body, no parsing needed here.
  submitBirthDate(rawValue){
    if (this.state.birthDateSubmitting) return
    const id_num = this.state.birthDatePersonId
    const url = store.get('api_url') + '/people/' + id_num + '/set_birth_date/'

    this.setState({ birthDateSubmitting: true, birthDateError: '' })

    withRetry(() => axiosInstance.put(url, { birth_date: rawValue }))
      .then(response => {
        this.updatePersonBirthDate(id_num, response.data.birth_date)
        this.setState({ showBirthDateModal: false, birthDateSubmitting: false })
      })
      .catch(error => {
        const backendError = error.response && error.response.data && error.response.data.error
        this.setState({
          birthDateSubmitting: false,
          birthDateError: backendError || "Couldn't save birthday — please try again.",
        })
      })
  }

  // Shared merge trigger, same reasoning as openRenameModal above.
  // Refuses to open on the two special people (Unassigned/.ignore) -
  // "merge all their faces into someone else" doesn't make sense for
  // either of those buckets (the server refuses them too). Fetches what the
  // merge would move, for the confirm step.
  openMergeModal(id, currentName){
    if (id === this.state.unassigned_id || id === this.state.ignore_person_id) return
    this.setState({
      showMergeModal: true,
      mergeSourceId: id,
      mergeSourceName: currentName,
      mergeError: '',
      mergeSubmitting: false,
      mergePreview: null,
    })
    fetchMergePreview(id)
      .then(preview => { if (this.state.mergeSourceId === id) this.setState({ mergePreview: preview }) })
      .catch(error => {
        console.warn('Merge preview failed', error?.message || error)
        if (this.state.mergeSourceId === id) this.setState({ mergePreview: 'error' })
      })
  }

  closeMergeModal(){
    // Not while the merge is on its way - closing would hide whether it
    // went through.
    if (this.state.mergeSubmitting) return
    this.setState({ showMergeModal: false, mergeError: '' })
  }

  // One request (AUDIT.md H3/M9, plan step 4, 2026-12-28). It used to be one
  // assign_face_to_person PATCH per face, for the first 2,000 faces only,
  // un-verifying each one and leaving the source's suggestions and the empty
  // source person behind. The server does the whole merge in one
  // transaction, so a refusal or a server error means nothing changed.
  submitMerge(targetId){
    const sourceId = this.state.mergeSourceId
    if (targetId === sourceId || this.state.mergeSubmitting) return
    const sourcePerson = this.state.people.find(p => p.id === sourceId)

    this.setState({ mergeSubmitting: true, mergeError: '' })
    return mergePeople(sourceId, targetId)
      .then(reply => {
        const record = mergeUndoRecord(reply, sourcePerson)
        this.setState({ showMergeModal: false, mergeSubmitting: false })
        this.applyMergeLocally(record, false)
        this.pushUndoable(record)
      })
      .catch(error => {
        console.warn('Merge failed', error?.message || error)
        const reason = error?.response?.data?.error
        this.setState({
          mergeSubmitting: false,
          mergeError: reason || (error?.response
            ? "Couldn't merge - nothing was changed. Please try again."
            : "Couldn't reach the server, so the merge may or may not have gone through. Reload the page to check before trying again."),
        })
      })
  }

  // Shows a merge (or its undo, reverse=true) in the sidebar straight away:
  // the source row goes (or comes back), and the target's face counts move
  // by what the server says moved. Then the real counts are re-read - the
  // server drops its cached people list on a merge, so straight away. A
  // people-list page already on its way from before the merge mustn't put
  // the source back, hence _hiddenPersonIds (see mergePeoplePage).
  applyMergeLocally(record, reverse){
    const { sourceId, targetId, sourcePerson, moved } = record.context
    const sign = reverse ? -1 : 1
    if (reverse) this._hiddenPersonIds.delete(sourceId)
    else this._hiddenPersonIds.add(sourceId)
    this.setState(prevState => {
      let people = prevState.people.map(p => p.id !== targetId ? p : {
        ...p,
        num_faces: Math.max(0, (p.num_faces || 0) + sign * moved.faces),
        num_unverified_faces: Math.max(0, (p.num_unverified_faces || 0) + sign * (moved.faces - moved.verified)),
      })
      if (!reverse){
        people = people.filter(p => p.id !== sourceId)
      }else if (sourcePerson && !people.some(p => p.id === sourceId)){
        people = people.concat([sourcePerson]).sort(compareNames)
      }
      const update = { people }
      // Looking at the merged-away person: show who they were merged into.
      if (!reverse && prevState.api_id === sourceId){
        const target = people.find(p => p.id === targetId)
        if (target) Object.assign(update, { api_source: target.url, api_id: targetId, ...subviewFlags(null) })
      }
      return update
    })
    if (this.state.api_id === targetId || (reverse && this.state.api_id === sourceId)) this.bumpRefreshVersion()
    this.fetchPeopleList()
  }

  // Undo/redo of a merge (stepUndoHistory hands these over). Undo sends the
  // merge's bundle to /people/undo_merge/: the source comes back, and each
  // face goes back unless it's changed since. Redo is a fresh merge, which
  // also moves anything tagged to the source after the undo; its reply
  // replaces the record (new bundle, new counts).
  stepMergeHistory(record, index, reverse){
    const verb = reverse ? 'undo' : 'redo'
    this.setState({ undoBusy: true, undoError: '', undoNotice: '' })
    const call = reverse
      ? undoMergePeople(record.undoTokens[0])
      : mergePeople(record.context.sourceId, record.context.targetId)
    return call
      .then(reply => {
        const updated = reverse ? record : { ...mergeUndoRecord(reply, record.context.sourcePerson), id: record.id }
        this._historyVersion = (this._historyVersion || 0) + 1
        this.setState(prevState => {
          const undoStack = prevState.undoStack.slice()
          if (undoStack[index] && undoStack[index].id === record.id) undoStack[index] = updated
          return { undoStack, undoPointer: reverse ? index - 1 : index, undoBusy: false }
        })
        this.applyMergeLocally(updated, reverse)
        const skipped = (reverse && reply && reply.skipped) || []
        if (skipped.length){
          const total = skipped.length + (reply.applied || 0)
          this.setState({
            undoNotice: `${skipped.length} of ${plural(total, 'face')} had changed since "${record.label}", so ` +
              `${skipped.length === 1 ? 'it was' : 'they were'} left with ${record.context.targetName}.`,
          })
        }
      })
      .catch(error => {
        console.log(`Error ${verb === 'undo' ? 'undoing' : 'redoing'} merge`, record, error)
        const reason = error?.response?.data?.error
        this.setState({
          undoBusy: false,
          undoError: reason
            ? `Couldn't ${verb} "${record.label}": ${reason}`
            : `Couldn't ${verb} "${record.label}" - nothing was changed. Please try again.`,
        })
      })
  }

  // Undo/redo of a Rotation Review commit (stepUndoHistory hands these
  // over): the record's token goes to /rotation_review/restore/, which puts
  // each image back as the commit found it (undo) or left it (redo), unless
  // it's been changed since. If the tool is open, the tiles come back at the
  // top of its grid as they were staged (undo) or leave it again (redo); if
  // not, it fetches them when it next opens. The faces of a photo whose
  // correction this takes back are moved by the server in the background.
  stepRotationHistory(record, reverse){
    const verb = reverse ? 'undo' : 'redo'
    this.setState({ undoBusy: true, undoError: '', undoNotice: '' })
    return restoreRotations(record.undoTokens[0], verb)
      .then(reply => {
        const applied = new Set((reply && reply.applied) || [])
        const skipped = (reply && reply.skipped) || []
        this._historyVersion = (this._historyVersion || 0) + 1
        this.setState(prevState => {
          const at = prevState.undoStack.findIndex(r => r.id === record.id)
          if (at === -1) return { undoBusy: false }
          return { undoPointer: reverse ? at - 1 : at, undoBusy: false }
        })
        const tool = this.rotationReviewRef.current
        if (tool){
          if (reverse) tool.restoreCommittedRows(record.context.rows.filter(row => applied.has(row.id)), record.context.tileState)
          else tool.removeCommittedRows([...applied])
        }
        if (skipped.length){
          const n = record.imageCount
          this.setState({
            undoNotice: applied.size === 0
              ? `Nothing to ${verb}: ${n === 1 ? 'the image has' : `all ${n} images have`} changed since "${record.label}".`
              : `${skipped.length} of ${plural(n, 'image')} had changed since "${record.label}", so ${skipped.length === 1 ? 'it was' : 'they were'} left as ${skipped.length === 1 ? 'it is' : 'they are'}.`,
          })
        }
      })
      .catch(error => {
        console.log(`Error ${reverse ? 'undoing' : 'redoing'} rotation review`, record, error)
        const reason = error?.response?.data?.error
        this.setState({
          undoBusy: false,
          undoError: reason
            ? `Couldn't ${verb} "${record.label}": ${reason}`
            : `Couldn't ${verb} "${record.label}" - nothing was changed. Please try again.`,
        })
      })
  }

  // Records one undoable action. Called from gallery.jsx's runBulkOperation
  // (every bulk action) and mutableSelect.jsx's assignPerson
  // (send-to-other-person), each of which already builds a single
  // faceIds array covering its whole selection/row before calling this -
  // so one user action (even a 47-face "confirm row" click) is always
  // exactly one history entry, never one per face. A record is
  // {kind, label, faceIds, undoTokens, context, forwardDeltas}.
  pushUndoable(record){
    this._historyVersion = (this._historyVersion || 0) + 1
    this.setState(prevState => {
      const truncated = prevState.undoStack.slice(0, prevState.undoPointer + 1)
      let undoStack = truncated.concat([{ ...record, id: `${Date.now()}-${Math.random()}` }])
      if (undoStack.length > MAX_UNDO_HISTORY){
        undoStack = undoStack.slice(undoStack.length - MAX_UNDO_HISTORY)
      }
      return { undoStack, undoPointer: undoStack.length - 1 }
    })
  }

  bumpRefreshVersion(){
    this.setState(prevState => ({ refreshVersion: prevState.refreshVersion + 1 }))
  }

  // Called by ImageScreen when the user clicks a different "Confirm
  // from" option.
  setPossMediaFilter(mediaFilter){
    this.setState({ possMediaFilter: mediaFilter })
  }

  // Called by ImageScreen's "Show ignore review" checkbox.
  toggleShowIgnoreReview(){
    this.setState(prevState => ({ showIgnoreReview: !prevState.showIgnoreReview }))
  }

  // Fires the undo (reverse) or redo call for one action record: its undo
  // bundles go back to /faces/restore/, which puts each face back exactly
  // as it was before (or after) the action - only if nothing about it has
  // changed since (AUDIT.md H1, 2026-12-26). It used to fire some other
  // action as the "reverse" (send to ignore was undone with a hard ignore,
  // confirm with "remove from person"), which damaged the faces.
  runUndoRedoCall(record, reverse){
    if (!record.undoTokens || record.undoTokens.length === 0){
      return Promise.reject(new Error(`Undo record has no undo bundle: ${record.label}`))
    }
    return restoreFaceState(record.undoTokens, reverse ? 'undo' : 'redo')
  }

  // Attempts the fast, no-refetch path for reflecting an undo/redo in the
  // currently-mounted Gallery. Returns true if it succeeded (caller
  // should skip bumpRefreshVersion entirely) - false means either no
  // Gallery is mounted, it's showing a different person/folder than this
  // record's context, or (rarer) the affected faces simply aren't loaded
  // there, all of which mean there's nothing to patch and the existing
  // full-refresh fallback is the only correct option.
  //
  // The gallery to patch is always whichever person's gallery the action
  // was ORIGINALLY fired from - context.currentPersonId for bulk actions
  // (recorded directly, gallery.jsx's runBulkOperation), or
  // context.priorPersonId for assign_to_person (mutableSelect.jsx's
  // sourceCountDelta always resolves to current_person_id too, just under
  // a different field name - see CLAUDE.md). Every one of these kinds
  // already hides the affected faces from that exact gallery immediately
  // via setHidden when the action first fires (for live, non-undo use) -
  // so reversing that is just as simple as un-hiding them again, and
  // redoing is re-hiding, PROVIDED you're still looking at that same
  // gallery and it hasn't unmounted/refetched since. faceIds: the faces
  // the undo/redo actually moved.
  tryGalleryVisibilityPatch(record, faceIds, hide){
    const galleryPersonId = record.kind === 'assign_to_person'
      ? record.context.priorPersonId
      : record.context.currentPersonId
    const gallery = this.galleryRef.current
    if (!gallery || gallery.props.current_person_id !== galleryPersonId) return false
    return gallery.applyUndoRedoPatch(faceIds, hide)
  }

  // Undoing a send to a new person leaves that person with no faces, and the
  // server hides them (reply.hidden_people) and deletes them a day later -
  // so their name is free again. They leave the list here too: left in, the
  // person search would offer the hidden person for that name instead of
  // "Create new person", and the server would refuse the send. Their row is
  // kept on the record for a redo, which the server only allows while the
  // name is still free.
  hideUndonePeople(record, hiddenIds){
    if (hiddenIds.length === 0) return
    const hidden = new Set(hiddenIds)
    hiddenIds.forEach(id => this._hiddenPersonIds.add(id))
    this.setState(prevState => {
      const rows = prevState.people.filter(p => hidden.has(p.id))
      const undoStack = prevState.undoStack.map(r => r.id === record.id ? { ...r, hiddenPeople: rows } : r)
      return { people: prevState.people.filter(p => !hidden.has(p.id)), undoStack }
    })
  }

  // A redo brought the person back on the server (it refuses otherwise):
  // their row comes back, with the faces the redo gave them.
  unhideRedonePeople(record){
    const rows = record.hiddenPeople || []
    if (rows.length === 0) return
    const ids = new Set(rows.map(p => p.id))
    rows.forEach(p => this._hiddenPersonIds.delete(p.id))
    this.setState(prevState => {
      const missing = rows.filter(p => !prevState.people.some(q => q.id === p.id))
      return missing.length ? { people: prevState.people.concat(missing).sort(compareNames) } : null
    })
    // The counts moved before the reply, while the row was still out.
    this.updatePersonCounts(record.forwardDeltas.filter(d => ids.has(d.id)))
  }

  performUndo(){
    return this.stepUndoHistory(true)
  }

  performRedo(){
    return this.stepUndoHistory(false)
  }

  // Undo (reverse=true) the entry at the pointer, or redo the one after it.
  // Counts move straight away and are put back if the request fails - the
  // server does a whole undo in one transaction, so a failure means nothing
  // changed. Faces the server left alone because they'd changed since
  // (reply.skipped) don't reappear/disappear; the user is told, and since
  // the count changes assumed every face moved, the counts are re-read
  // from the server.
  stepUndoHistory(reverse){
    if (this.state.undoBusy || faceRequestsInFlight() > 0){
      // Pressed while a face action (or another undo) is still on its way -
      // typically Ctrl+Z right after a mistaken keypress, before the
      // server's reply has put that action on the stack. Wait for it, then
      // step the history as it is then, so the press undoes the action it
      // was meant for. If nothing was recorded meanwhile (the action failed
      // or changed nothing), the press is dropped rather than undoing the
      // action before it. One waiting press at a time.
      if (this._deferredUndoStep) return this._deferredUndoStep
      const version = this._historyVersion
      this._deferredUndoStep = whenFaceRequestsSettle()
        .then(() => new Promise(resolve => this.setState({}, resolve)))
        .then(() => {
          this._deferredUndoStep = null
          if (this._historyVersion !== version) return this.stepUndoHistory(reverse)
        })
      return this._deferredUndoStep
    }
    const { undoStack, undoPointer } = this.state
    const index = reverse ? undoPointer : undoPointer + 1
    if (index < 0 || index >= undoStack.length) return
    const record = undoStack[index]
    const verb = reverse ? 'undo' : 'redo'

    // A merge's record holds a count, not face ids; a rotation review
    // commit's holds images.
    const isRotation = record.kind === 'rotation'
    const affected = isRotation ? record.imageCount : (record.faceCount ?? record.faceIds.length)
    if (affected > BULK_CONFIRM_THRESHOLD){
      const ok = window.confirm(`${reverse ? 'Undo' : 'Redo'} "${record.label}"? This affects ${plural(affected, isRotation ? 'image' : 'face')}.`)
      if (!ok) return
    }
    if (record.kind === 'merge') return this.stepMergeHistory(record, index, reverse)
    if (isRotation) return this.stepRotationHistory(record, reverse)

    const deltas = reverse ? negateDeltas(record.forwardDeltas) : record.forwardDeltas
    this.setState({ undoBusy: true, undoError: '', undoNotice: '' })
    this.updatePersonCounts(deltas)

    return this.runUndoRedoCall(record, reverse)
      .then(reply => {
        const skipped = new Set(((reply && reply.skipped) || []).map(s => s.id))
        const moved = record.faceIds.filter(id => !skipped.has(id))
        this._historyVersion = (this._historyVersion || 0) + 1
        // From where the record is now, not the pointer as it was when the
        // request went out (AUDIT.md L2). Nothing can be recorded while an
        // undo is on its way today - every recorded action shares the face
        // request queue, so it's sent, answered and recorded after this -
        // but this doesn't depend on that.
        this.setState(prevState => {
          const at = prevState.undoStack.findIndex(r => r.id === record.id)
          if (at === -1) return { undoBusy: false }
          return { undoPointer: reverse ? at - 1 : at, undoBusy: false }
        })
        if (reverse) this.hideUndonePeople(record, (reply && reply.hidden_people) || [])
        else this.unhideRedonePeople(record)
        if (skipped.size){
          const m = record.faceIds.length
          this.setState({
            undoNotice: moved.length === 0
              ? `Nothing to ${verb}: ${m === 1 ? 'the face has' : `all ${m} faces have`} changed since "${record.label}".`
              : `${skipped.size} of ${m} faces had changed since "${record.label}", so ${skipped.size === 1 ? 'it was' : 'they were'} left as ${skipped.size === 1 ? 'it is' : 'they are'}.`,
          })
          clearTimeout(this._undoRecountTimer)
          this._undoRecountTimer = setTimeout(() => this.fetchPeopleList(), UNDO_RECOUNT_DELAY_MS)
        }
        if (moved.length && !this.tryGalleryVisibilityPatch(record, moved, !reverse)) this.bumpRefreshVersion()
      })
      .catch(error => {
        console.log(`Error ${verb === 'undo' ? 'undoing' : 'redoing'} action`, record, error)
        this.updatePersonCounts(negateDeltas(deltas))
        // The server explains a refused undo (too old, not valid).
        const reason = error?.response?.data?.error
        this.setState({
          undoBusy: false,
          undoError: reason
            ? `Couldn't ${verb} "${record.label}": ${reason}`
            : `Couldn't ${verb} "${record.label}" - nothing was changed. Please try again.`,
        })
      })
  }

  ////////////////////////////////////////
  ///  Tools tab - "Upload Photos"
  ////////////////////////////////////////

  _pendingUploadSignature(filename, size, checksum){
    return `${filename}::${size}::${checksum}`
  }

  _loadPendingUploads(){
    return store.get(PicasaScreen.PENDING_UPLOADS_KEY) || {}
  }

  _savePendingUpload(signature, record){
    const all = this._loadPendingUploads()
    all[signature] = record
    store.set(PicasaScreen.PENDING_UPLOADS_KEY, all)
  }

  _removePendingUpload(signature){
    const all = this._loadPendingUploads()
    delete all[signature]
    store.set(PicasaScreen.PENDING_UPLOADS_KEY, all)
  }

  updateUploadJob(id, patch){
    this.setState(prevState => ({
      uploads: prevState.uploads.map(job => job.id === id ? { ...job, ...patch } : job)
    }))
  }

  // Adds one file to the upload queue (see UPLOAD_MAX_IN_FLIGHT) - called
  // once per file dropped/selected, so a multi-file drop gets one
  // independent job/progress entry per file.
  async startUpload(file){
    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`
    const kind = (isVideoFile(file.name) || file.size > PicasaScreen.UPLOAD_CHUNK_THRESHOLD_BYTES) ? 'chunked' : 'single'
    const job = {
      id, file, filename: file.name, size: file.size, kind,
      status: 'queued', progress: 0, error: null, results: null,
      uploadId: null, chunkSize: null, totalChunks: null, receivedChunks: new Set(),
    }
    this.setState(prevState => ({ uploads: [...prevState.uploads, job] }))

    // The backend re-checks extension AND actual content regardless (a
    // renamed .txt won't pass there either) - this is purely a fast,
    // no-network rejection for the common case (an obviously-wrong file
    // type) so it doesn't cost a hash + upload round-trip first. Shaped
    // exactly like the server's own rejection response so the Upload
    // tool's results rendering doesn't need two different code paths.
    if (!hasAcceptedExtension(file.name)){
      this.updateUploadJob(id, {
        status: 'completed', progress: 1,
        results: { status: 'rejected', files: [{ filename: file.name, status: 'rejected', reason: 'Unsupported file type.' }] },
      })
      return
    }

    try {
      const checksum = await this._hashLane(() => {
        if (this._cancelledUploads.has(id)) return null
        this.updateUploadJob(id, { status: 'hashing', progress: 0 })
        return sha256OfFile(file, fraction => this.reportUploadProgress(id, fraction))
      })
      if (this._cancelledUploads.has(id)) return
      // Back to waiting, now for upload slots (see _markUploading).
      this.updateUploadJob(id, { status: 'queued', progress: 0 })
      if (kind === 'single'){
        await this._runSingleShotUpload(id, file, checksum)
      } else {
        await this._runChunkedUpload(id, file, checksum)
      }
    } catch (error) {
      console.error('Upload failed', file.name, error)
      // error.isChunkUploadFailure carries its own specific, already-
      // human-readable summary (which chunk, why) - _runChunkedUpload's
      // own construction of it, not a raw axios/server error, so it has
      // no `.response` to read a message off of the usual way.
      const message = error?.isChunkUploadFailure
        ? error.message
        : (error?.response?.data?.error || 'Upload failed - please try again.')
      this.updateUploadJob(id, { status: 'failed', error: message })
    }
  }

  // Throttled progress update - see UPLOAD_PROGRESS_MIN_INTERVAL_MS.
  // Reaching 100% always goes through.
  reportUploadProgress(id, fraction){
    const now = Date.now()
    if (fraction < 1 && now - (this._uploadProgressAt[id] || 0) < UPLOAD_PROGRESS_MIN_INTERVAL_MS) return
    this._uploadProgressAt[id] = now
    this.updateUploadJob(id, { progress: fraction })
  }

  // A job shows 'queued' until its first upload request actually starts.
  _markUploading(id){
    const job = this.state.uploads.find(j => j.id === id)
    if (job && job.status !== 'uploading') this.updateUploadJob(id, { status: 'uploading' })
  }

  async _runSingleShotUpload(id, file, checksum){
    const response = await this._uploadLane(() => {
      if (this._cancelledUploads.has(id)) return null
      this.updateUploadJob(id, { status: 'uploading', progress: 0 })
      return uploadSingleShot(file, checksum, (progressEvent) => {
        if (progressEvent.total) this.reportUploadProgress(id, progressEvent.loaded / progressEvent.total)
      })
    })
    if (this._cancelledUploads.has(id)) return
    this.updateUploadJob(id, { status: 'completed', progress: 1, results: response.data })
  }

  async _runChunkedUpload(id, file, checksum){
    const signature = this._pendingUploadSignature(file.name, file.size, checksum)
    const pending = this._loadPendingUploads()[signature]

    let uploadId, chunkSize, totalChunks, receivedChunks

    if (pending){
      // Confirm the session is still alive (48h lifetime, or it may have
      // already completed/failed some other way) rather than trusting a
      // possibly-stale localStorage record - a 404 here means expired or
      // unknown, so fall through to a fresh /init/ instead.
      try {
        const statusResp = await getChunkedStatus(pending.uploadId)
        if (statusResp.data.status === 'in_progress'){
          uploadId = pending.uploadId
          chunkSize = statusResp.data.chunk_size
          totalChunks = statusResp.data.total_chunks
          receivedChunks = new Set(statusResp.data.received_chunks)
        }
      } catch (e) {
        this._removePendingUpload(signature)
      }
    }

    if (!uploadId){
      const initResp = await initChunkedUpload(file.name, file.size, checksum)
      uploadId = initResp.data.upload_id
      chunkSize = initResp.data.chunk_size
      totalChunks = initResp.data.total_chunks
      receivedChunks = new Set()
      this._savePendingUpload(signature, { uploadId })
    }

    this.updateUploadJob(id, {
      uploadId, chunkSize, totalChunks,
      receivedChunks, progress: receivedChunks.size / totalChunks,
    })

    const missingIndices = []
    for (let i = 0; i < totalChunks; i++){
      if (!receivedChunks.has(i)) missingIndices.push(i)
    }

    // Every missing chunk joins the shared upload lane at once, in order
    // (see UPLOAD_MAX_IN_FLIGHT). Each one catches its OWN failure rather
    // than letting it reject the whole Promise.all - a chunk that's still
    // failing after every retry shouldn't orphan sibling chunks that are
    // mid-flight or still queued behind it; those still complete and are
    // durably received server-side, and a retry (see retryUpload) already
    // knows to skip whatever's in receivedChunks rather than re-sending it.
    const chunkFailures = []
    await Promise.all(missingIndices.map(index => this._uploadLane(async () => {
      if (this._cancelledUploads.has(id)) return
      this._markUploading(id)
      const blob = file.slice(index * chunkSize, (index + 1) * chunkSize)
      try {
        await this._uploadChunkWithRetry(uploadId, index, blob)
      } catch (error) {
        chunkFailures.push({ index, error })
        return
      }
      this.setState(prevState => ({
        uploads: prevState.uploads.map(job => {
          if (job.id !== id) return job
          const nextReceived = new Set(job.receivedChunks)
          nextReceived.add(index)
          return { ...job, receivedChunks: nextReceived, progress: nextReceived.size / job.totalChunks }
        })
      }))
    })))
    if (this._cancelledUploads.has(id)) return

    if (chunkFailures.length > 0){
      const { index, error } = chunkFailures[0]
      const isTimeout = error?.code === 'ECONNABORTED' || /timeout/i.test(error?.message || '')
      const detail = isTimeout
        ? 'the connection was too slow to finish it in time'
        : (error?.response?.data?.error || error?.message || 'unknown error')
      const summary = chunkFailures.length === 1
        ? `Chunk ${index} failed after ${UPLOAD_CHUNK_MAX_ATTEMPTS} attempts (${detail}).`
        : `${chunkFailures.length} chunks failed after ${UPLOAD_CHUNK_MAX_ATTEMPTS} attempts each (e.g. chunk ${index}: ${detail}).`
      const aggregateError = new Error(summary)
      aggregateError.isChunkUploadFailure = true
      throw aggregateError
    }

    const completeResp = await completeChunkedUpload(uploadId)
    this._removePendingUpload(signature)
    this.updateUploadJob(id, { status: 'completed', progress: 1, results: completeResp.data })
  }

  // Exponential backoff between attempts (1s, 2s, 4s, 8s) - retrying the
  // exact same request instantly is only useful for a true one-off
  // blip; a slow/degraded connection (the actual cause found in a real
  // 865MB upload failure, 2026-09-11 - see UPLOAD_REQUEST_TIMEOUT_MS's
  // own comment) needs real time to recover, or at least isn't made
  // worse by giving it some.
  async _uploadChunkWithRetry(uploadId, index, blob){
    const checksum = await sha256Hex(blob)
    let lastError
    for (let attempt = 1; attempt <= UPLOAD_CHUNK_MAX_ATTEMPTS; attempt++){
      try {
        return await uploadChunk(uploadId, index, blob, checksum)
      } catch (error) {
        lastError = error
        if (attempt < UPLOAD_CHUNK_MAX_ATTEMPTS){
          await new Promise(resolve => setTimeout(resolve, 1000 * Math.pow(2, attempt - 1)))
        }
      }
    }
    throw lastError
  }

  // Re-runs the whole pipeline for this job's file rather than trying to
  // resume a half-built in-memory state - for 'chunked', this naturally
  // picks back up from receivedChunks via the pending-uploads lookup
  // above (same file/size/checksum -> same signature), so it re-hashes
  // and re-checks /status/ rather than re-uploading what's already
  // there. The old (failed) job entry is dropped in favor of the new one
  // startUpload creates, so there's just one row per file, not a stale
  // failed one sitting alongside a fresh retry.
  retryUpload(id){
    const job = this.state.uploads.find(j => j.id === id)
    if (!job) return
    this.dismissUpload(id)
    this.startUpload(job.file)
  }

  dismissUpload(id){
    this.setState(prevState => ({ uploads: prevState.uploads.filter(job => job.id !== id) }))
  }

  // Takes a file that hasn't started uploading yet out of the queue. (Once
  // its first request is out there's no cancel - same as before the queue.)
  removeQueuedUpload(id){
    this._cancelledUploads.add(id)
    this.dismissUpload(id)
  }

  // Only clears finished jobs (completed/failed) - a still-active
  // (hashing/uploading) one keeps running regardless either way (this
  // just stops it from being displayed, not a cancel), but leaving it
  // visible is what a user would actually expect from "dismiss all"
  // ("clear out the finished stuff", not "clear out everything even
  // what's still going").
  dismissAllUploads(){
    this.setState(prevState => ({
      uploads: prevState.uploads.filter(job => job.status !== 'completed' && job.status !== 'failed')
    }))
  }

  // Called lazily (GooglePhotosTool's componentDidMount) rather than
  // alongside the params/people/folders fetches in the constructor -
  // photoWatchesFetched guards against re-fetching every time the tool
  // tab is reopened, since the list only actually changes via this
  // component's own add/remove/sync methods, all of which already keep
  // state.photoWatches in sync themselves.
  fetchPhotoWatches(){
    if (this.state.photoWatchesFetched) return
    listWatchedAlbums()
      .then(response => this.setState({ photoWatches: response.data, photoWatchesFetched: true }))
      .catch(error => console.warn('Failed to fetch watched Google Photos albums', error))
  }

  addWatchedAlbum(title){
    return createWatchedAlbum(title).then(response => {
      this.setState(prevState => ({ photoWatches: [...prevState.photoWatches, response.data] }))
    })
  }

  removeWatchedAlbum(albumId){
    return deleteWatchedAlbum(albumId).then(() => {
      this.setState(prevState => ({
        photoWatches: prevState.photoWatches.filter(a => a.id !== albumId),
        photoSyncSessions: Object.fromEntries(
          Object.entries(prevState.photoSyncSessions).filter(([id]) => Number(id) !== albumId)),
      }))
    })
  }

  // `callback` (setState's own third-argument style) matters here, not
  // just cosmetic: startPhotoSync calls this and then immediately calls
  // _pollPhotoSync, which reads the just-set sessionId back off
  // this.state to decide whether it's still the current poll chain
  // (isCurrent). setState is async - without waiting for it to actually
  // commit first, that read could see stale state and isCurrent() would
  // wrongly report false, silently killing the very first poll before it
  // ever fires.
  updatePhotoSyncSession(albumId, patch, callback){
    this.setState(prevState => ({
      photoSyncSessions: {
        ...prevState.photoSyncSessions,
        [albumId]: { ...prevState.photoSyncSessions[albumId], ...patch },
      },
    }), callback)
  }

  dismissPhotoSync(albumId){
    this.setState(prevState => {
      const next = { ...prevState.photoSyncSessions }
      delete next[albumId]
      return { photoSyncSessions: next }
    })
  }

  // Opens Google's own Picker UI in a new tab and polls our backend (which
  // proxies Google's sessions.get) until the user finishes selecting
  // items there. There's no way to shortcut this wait - see
  // googlePhotosActions.js/CLAUDE.md - Google's Picker API has no "notify
  // me when done" push, only polling, and no way to skip straight to
  // "what's new" without the user reselecting the album's contents.
  async startPhotoSync(albumId){
    this.updatePhotoSyncSession(albumId, { status: 'picking', sessionId: null, error: null, result: null })
    try {
      const initResp = await initPickerSession(albumId)
      const sessionId = initResp.data.session_id
      // noopener: the picker tab gets no handle back to this one (AUDIT.md
      // S7). Nothing here needs it - the sync polls our own backend.
      window.open(initResp.data.picker_uri, '_blank', 'noopener')
      this.updatePhotoSyncSession(albumId, { status: 'polling', sessionId },
        () => this._pollPhotoSync(albumId, sessionId))
    } catch (error) {
      this.updatePhotoSyncSession(albumId, {
        status: 'failed', error: error?.response?.data?.error || 'Could not start a Google Photos session.',
      })
    }
  }

  _pollPhotoSync(albumId, sessionId){
    // Guards against a stale timer still firing after the session moved
    // on for some other reason (the album was removed, or the user
    // clicked "Sync now" again and started a second session) - a session
    // id mismatch here means this exact poll chain is no longer current,
    // so it just stops rather than acting on it.
    const isCurrent = () => this.state.photoSyncSessions[albumId]?.sessionId === sessionId
    if (!isCurrent()) return

    pollPickerSession(albumId, sessionId)
      .then(response => {
        if (!isCurrent()) return
        if (response.data.media_items_set){
          this._finishPhotoSync(albumId, sessionId)
        } else {
          setTimeout(() => this._pollPhotoSync(albumId, sessionId), PHOTO_SYNC_POLL_INTERVAL_MS)
        }
      })
      .catch(error => {
        if (!isCurrent()) return
        this.updatePhotoSyncSession(albumId, {
          status: 'failed', error: error?.response?.data?.error || 'Lost contact with Google Photos.',
        })
      })
  }

  _finishPhotoSync(albumId, sessionId){
    this.updatePhotoSyncSession(albumId, { status: 'completing' })
    completeSession(albumId, sessionId)
      .then(response => {
        this.updatePhotoSyncSession(albumId, { status: 'completed', result: response.data })
        // Refetch rather than patch in place - last_synced_at/item_count
        // are computed server-side (photos_watch_views.py's
        // _serialize_album), simplest single source of truth after a
        // sync actually changes them.
        this.setState({ photoWatchesFetched: false }, this.fetchPhotoWatches)
      })
      .catch(error => {
        this.updatePhotoSyncSession(albumId, {
          status: 'failed', error: error?.response?.data?.error || 'Could not finish syncing this album.',
        })
      })
  }

  renderSidebar() {

    if ( this.state.tab === "Tools" ){
      return (
        <ToolsScreen
          uploads={this.state.uploads}
          onStartUpload={this.startUpload}
          onRetryUpload={this.retryUpload}
          onDismissUpload={this.dismissUpload}
          onDismissAllUploads={this.dismissAllUploads}
          onRemoveQueuedUpload={this.removeQueuedUpload}
          photoWatches={this.state.photoWatches}
          photoSyncSessions={this.state.photoSyncSessions}
          onFetchPhotoWatches={this.fetchPhotoWatches}
          onAddWatchedAlbum={this.addWatchedAlbum}
          onRemoveWatchedAlbum={this.removeWatchedAlbum}
          onStartPhotoSync={this.startPhotoSync}
          onDismissPhotoSync={this.dismissPhotoSync}
          serverStats={this.state.serverStats}
          serverStatsLoading={this.state.serverStatsLoading}
          serverStatsError={this.state.serverStatsError}
          onRetryServerStats={() => this.fetchServerStats(true)}
          onRefreshServerStats={() => this.fetchServerStats(false)}
          rotationReviewRef={this.rotationReviewRef}
          onRecordUndo={this.pushUndoable}
        />
      )
    }
      
    if ( this.state.tab === "People" ){
      // Gates on names_fetched alone now, not the old app-wide `loading`
      // flag that also waited on folders finishing - see componentDidMount's
      // people/folder fetch handlers. A slow/still-loading folder list no
      // longer blocks the People tab from showing as soon as its own data
      // is ready.
      if (!this.state.names_fetched) {
        return (
          <div className='tabLoadingPlaceholder'>
            <CircleLoader size={60} color={"#993333"} loading={true} />
            <p>Loading people...</p>
          </div>
        )
      }
      return (
      <div>
        <ErrorBoundary label='The people list' key='people-sidebar'>
          <PersonSidebar people={this.state.people} selectedId={this.state.api_id} setSource={this.setApiUrl} unlabeled={this.state.unlabeled_toggle} only_unverified={this.state.only_unverified_toggle} onRenamePerson={this.openRenameModal} onMergePerson={this.openMergeModal} reviewFlaggedOnly={this.state.reviewFlaggedOnly} onSelectReviewFlagged={this.selectReviewFlagged} reviewFlaggedUnverifiedOnly={this.state.reviewFlaggedUnverifiedOnly} onSelectReviewFlaggedUnverified={this.selectReviewFlaggedUnverified} possMediaFilter={this.state.possMediaFilter} reviewFlaggedNoProposalOnly={this.state.reviewFlaggedNoProposalOnly} onSelectReviewFlaggedNoProposal={this.selectReviewFlaggedNoProposal} showIgnoreReview={this.state.showIgnoreReview} countsLoaded={this.state.counts_fetched} />
        </ErrorBoundary>
        <ImageScreen
          tab={this.state.tab}
          api_source={this.state.api_source}
          api_id={this.state.api_id}
          people={this.state.people}
          unassigned_person_id={this.state.unassigned_id}
          ignore_person_id={this.state.ignore_person_id}
          updatePersonList={this.updatePersonList}
          updatePersonCounts={this.updatePersonCounts}
          onRenamePerson={this.openRenameModal}
          onSetBirthDate={this.openBirthDateModal}
          onSetFurtherUnlikely={this.setPersonFurtherUnlikely}
          onRecordUndo={this.pushUndoable}
          refreshVersion={this.state.refreshVersion}
          galleryRef={this.galleryRef}
          possMediaFilter={this.state.possMediaFilter}
          onSetMediaFilter={this.setPossMediaFilter}
          unlabeled={this.state.unlabeled_toggle}
          only_unverified={this.state.only_unverified_toggle}
          selectedIndex={this.state.selectedIndex}
          reviewFlaggedOnly={this.state.reviewFlaggedOnly}
          reviewFlaggedUnverifiedOnly={this.state.reviewFlaggedUnverifiedOnly}
          reviewFlaggedNoProposalOnly={this.state.reviewFlaggedNoProposalOnly}
          showIgnoreReview={this.state.showIgnoreReview}
          onToggleShowIgnoreReview={this.toggleShowIgnoreReview}
          onApiError={this.reportActionError}
        />
      </div>
      );
    }

    if ( this.state.tab === "Folders" ){
      // See the People tab's own names_fetched gate just above - same
      // reasoning, independent of whether people has finished.
      if (!this.state.dirs_fetched) {
        return (
          <div className='tabLoadingPlaceholder'>
            <CircleLoader size={60} color={"#993333"} loading={true} />
            <p>Loading folders...</p>
          </div>
        )
      }
      return (
      <div>
        <ErrorBoundary label='The folder list' key='folder-sidebar'>
          <FolderSidebar folders={this.state.folders} selectedId={this.state.api_id} setSource={this.setApiUrl} />
        </ErrorBoundary>
        <ImageScreen
          tab={this.state.tab}
          api_source={this.state.api_source}
          api_id={this.state.api_id}
          people={this.state.people}
          folders={this.state.folders}
          unlabeled={this.state.unlabeled_toggle}
          only_unverified={this.state.only_unverified_toggle}
          selectedIndex={this.state.selectedIndex}
        />
      </div>
      );
    }
      
    return <p>Unknown state</p>
    
  }

  render() {

    return(

      
      <div>

        <Helmet>
          <title>Face Classifier</title>
        </Helmet>

        

        <React.Fragment>
          { this.state.loadError ? (
            <div className='spinBackground'>
              <div className="loader" style={{textAlign: 'center', color: '#333', maxWidth: '400px'}}>
                <p style={{fontSize: '18px', fontWeight: 'bold'}}>Something went wrong</p>
                <p>{this.state.loadError}</p>
              </div>
              <button className='logoutButton' onClick={this.retryInitialLoad}>Retry</button>
              <button className='logoutButton' onClick={this.props.onLogout}>Logout</button>
            </div>
          ) : this.state.loading ? (
            <div className='spinBackground'>
              <div className="loader">
                <CircleLoader
                // css={override}
                size={250}
                color={"#993333"}
                loading={this.state.loading}
                />
              </div>
              <button className='logoutButton' onClick={this.props.onLogout}>Abort and Logout</button>
            </div>
            ) : (
            <div>
              <MenuExampleTabular
                tabSelectCallback = {this.tabSelectCallback}
                setToggle={this.setToggle}
                onLogout={this.props.onLogout}
                toggleState={{
                  unlabeled_toggle: this.state.unlabeled_toggle,
                  only_unverified_toggle: this.state.only_unverified_toggle,
                }}
                canUndo={this.state.undoPointer >= 0 && !this.state.undoBusy}
                canRedo={this.state.undoPointer < this.state.undoStack.length - 1 && !this.state.undoBusy}
                onUndo={this.performUndo}
                onRedo={this.performRedo}
                undoLabel={this.state.undoPointer >= 0 ? this.state.undoStack[this.state.undoPointer].label : ''}
                redoLabel={this.state.undoPointer < this.state.undoStack.length - 1 ? this.state.undoStack[this.state.undoPointer + 1].label : ''}
                uploadingCount={this.state.uploads.filter(isActiveUpload).length}
                applicationErrors={this.state.applicationErrors}
                onDismissApplicationError={this.dismissApplicationError}
                onRemovalDone={this.handleRemovalDone}
              />
              <div>
                {this.renderSidebar()}
              </div>

              <NoticeStack notices={this.buildNotices()} />

              {this.state.showRenameModal && (
                <RenameModal
                  initialValue={this.state.renameInitialValue}
                  error={this.state.renameError}
                  submitting={this.state.renameSubmitting}
                  onCancel={this.closeRenameModal}
                  onSubmit={this.submitRename}
                />
              )}

              {this.state.showBirthDateModal && (
                <BirthDateModal
                  personName={this.state.birthDatePersonName}
                  initialValue={this.state.birthDateInitialValue}
                  error={this.state.birthDateError}
                  submitting={this.state.birthDateSubmitting}
                  onCancel={this.closeBirthDateModal}
                  onSubmit={this.submitBirthDate}
                />
              )}

              {this.state.showMergeModal && (
                <MergeModal
                  people={this.state.people}
                  sourceId={this.state.mergeSourceId}
                  sourceName={this.state.mergeSourceName}
                  unassignedId={this.state.unassigned_id}
                  ignorePersonId={this.state.ignore_person_id}
                  error={this.state.mergeError}
                  submitting={this.state.mergeSubmitting}
                  preview={this.state.mergePreview}
                  onCancel={this.closeMergeModal}
                  onSubmit={this.submitMerge}
                />
              )}
            </div>
            )
          }
        </React.Fragment>

      </div>
    );
  }
}


export default PicasaScreen;
