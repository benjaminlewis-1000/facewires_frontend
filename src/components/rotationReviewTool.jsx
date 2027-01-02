import React from 'react';
import Modal from 'react-modal';
import store from 'store';
import axiosInstance from './axios_setup';
import { withRetry } from './apiRetry';
import { reviewRotations } from './faceActions';
import RowActionButton from './rowActionButton';
import '../css/rotationReview.css';
import '../css/imageModal.css';

// Backend: api/rotation_review/ (django_picasa) - images a landmark-geometry
// audit flagged as possibly rotated. GET lists the FLAGGED backlog, in a
// per-session-stable shuffled order (see this.shuffleSeed below) rather than
// id order - still a finite queue a reviewer works through to completion,
// not an infinite feed, just not presented in id order. Each row's preview_url is a
// complete, ready-to-use <img src> (its own access_key baked in, never
// browser-cached - rendered live every request since the backend audit can
// re-score a still-pending image) showing the real corrected result, not an
// approximation.
//
// UI mirrors gallery.jsx's unlabeled-faces "Confirm row" pattern rather than
// a per-card submit: a tile can have its direction adjusted or be marked
// "not rotated" - both purely local, no network call - and the pinned
// per-row button commits everything from the top of the current list
// through that row in one PATCH, same "this row and everything above it"
// semantics as Confirm row/Verify row there. A commit goes on the app's
// Undo/Redo history (2026-12-31): undo puts its tiles back at the top of the
// grid, as they were staged, and the server moves the faces of a photo whose
// correction it takes back (see rotationUndoRecord below and
// picasaScreen.jsx's stepRotationHistory).
//
// Default presumption: ORIGINAL orientation is correct, not the backend's
// proposed correction - reversed 2026-11-09 per the user's own call, after
// the landmark-geometry signal's real false-positive rate (see
// django_picasa's rotation_geometry.py UPRIGHT_TOLERANCE_* comments - 91.4%
// of single-face flags were ordinary head tilts, not real rotations) made
// "default to the proposed fix" the wrong prior. Every tile now starts
// showing (and, on Confirm row, would commit) the image's true original
// orientation; the reviewer only has to act - cycling the rotate arrows -
// on the minority that a human eye can tell are genuinely rotated.
// Floor on page size - also what the very first fetch uses, since
// columnCount isn't known yet at that point (the grid, and therefore its
// real measured width, doesn't exist until after that first fetch
// resolves - see maybeObserveGrid's own comment).
const PAGE_SIZE = 25
const DEFAULT_COLUMN_COUNT = 4
// How many full rows worth of tiles to keep buffered - pageSize() below
// scales the actual fetch size to this many rows at the current
// columnCount, so a wide screen with more columns per row doesn't end up
// fetching the same flat 25-item page every time (just 2-3 rows' worth at
// a high column count) and re-hitting the backend far more often than a
// narrow screen would.
const ROWS_TO_BUFFER = 6

// proposed_rotation_degrees is a raw measured angle, not yet snapped - this
// mirrors the snap-to-nearest-90 the backend itself applies when it renders
// preview_url, so the default direction we preselect actually matches what
// the reviewer is looking at.
export function snapToDirection(degrees) {
  const normalized = ((degrees % 360) + 360) % 360
  const candidates = [{ angle: 90, direction: 'cw' }, { angle: 180, direction: '180' }, { angle: 270, direction: 'ccw' }]
  let best = candidates[0]
  let bestDiff = Infinity
  candidates.forEach(c => {
    const diff = Math.min(Math.abs(normalized - c.angle), 360 - Math.abs(normalized - c.angle))
    if (diff < bestDiff) { bestDiff = diff; best = c }
  })
  return best.direction
}

// The backend's "cw"/"ccw" labels are a human-reviewer convention, not a
// literal CSS rotation direction - confirmed directly against PIL's actual
// transpose semantics (common/open_img_oriented.py's _pil_transpose_op):
// confirming "cw" applies PIL ROTATE_90 (90 deg counter-clockwise in PIL's
// own mathematical convention, i.e. visually a -90deg CSS rotation), and
// confirming "ccw" applies ROTATE_270 (270 CCW, visually +90deg CSS). Easy
// to get backwards since the label and the math sign actually run opposite
// - verified by rendering both server-side to confirm which is which
// before writing this, after a real-world case (image #170, a
// landmark_single_face false positive) exposed the swap: the double-click
// "see original orientation" preview was coming out 180deg off because
// this function previously had cw/ccw's CSS-equivalent values swapped with
// each other, and defaultAngle/currentDirection below compose directly
// off this.
export function directionToAngle(direction) {
  return direction === 'cw' ? -90 : direction === 'ccw' ? 90 : direction === 'none' ? 0 : 180
}

// The CSS adjustment needed on top of the server-rendered preview (which
// already shows snapToDirection(proposed_rotation_degrees)) to CANCEL that
// rotation back out to the image's true original orientation.
// -defaultAngle(row) is what a tile's visualDeg starts at on every fetch
// (see fetchInitial/fetchMore) - the "presume original is correct" default.
export function defaultAngle(row) {
  return directionToAngle(snapToDirection(row.proposed_rotation_degrees))
}

// Inverse of directionToAngle - snaps a raw (possibly-huge, possibly-
// negative - see visualDeg below) absolute angle back to whichever of the
// 4 selectable directions it's closest to, mod 360.
export function angleToDirection(angle) {
  const normalized = ((angle % 360) + 360) % 360
  const directions = ['cw', '180', 'ccw', 'none']
  let best = null
  let bestDiff = Infinity
  directions.forEach(d => {
    const a = ((directionToAngle(d) % 360) + 360) % 360
    const diff = Math.min(Math.abs(normalized - a), 360 - Math.abs(normalized - a))
    if (diff < bestDiff) { bestDiff = diff; best = d }
  })
  return best
}

// A tile's currently-selected direction, derived from its visualDeg rather
// than stored separately - one source of truth instead of two fields that
// could drift out of sync with each other.
export function currentDirection(row, visualDeg) {
  return angleToDirection(defaultAngle(row) + visualDeg)
}

// Deliberately inverted from the backend's own "cw"/"ccw" contract words -
// see directionToAngle's comment above: confirming the backend's "cw"
// visually rotates the image counter-clockwise (and vice versa), which
// isn't a reasonable thing to show a human reviewer. This is the one
// place that distinction matters - the label text shown on screen - so
// it's inverted here only; the string actually sent to the backend
// (currentDirection's return value) is untouched.
export function directionLabel(direction) {
  return direction === 'cw' ? 'Counter-clockwise' : direction === 'ccw' ? 'Clockwise' : direction === 'none' ? 'Original orientation' : '180°'
}

// "Rotation review: 2 rotated, 21 not rotated" - the Undo button's hover text.
export function rotationCommitLabel(confirmed, dismissed) {
  const parts = []
  if (confirmed) parts.push(`${confirmed} rotated`)
  if (dismissed) parts.push(`${dismissed} not rotated`)
  return `Rotation review: ${parts.join(', ') || 'no change'}`
}

// The undo record for one commit (picasaScreen.jsx's pushUndoable). It keeps
// the committed rows and how each tile was staged, so an undo can put the
// tiles back exactly as they were when "Confirm row" was pressed.
export function rotationUndoRecord(rows, tileState, reply) {
  const staged = {}
  rows.forEach(row => { if (tileState[row.id]) staged[row.id] = tileState[row.id] })
  return {
    kind: 'rotation',
    label: rotationCommitLabel(reply.confirmed, reply.dismissed),
    faceIds: [],
    imageCount: rows.length,
    undoTokens: [reply.undo_token],
    context: { rows, tileState: staged },
    forwardDeltas: [],
  }
}

// One tile of the grid. A PureComponent, so a change to one tile (a turn, a
// dismiss, busy, a rejection) redraws that tile alone, not every tile
// loaded (AUDIT.md E7). Its props are the row, that row's own tileState
// entry and flags, and the tool's bound handlers, which never change; a
// setState elsewhere leaves all of them the same.
export class RotationReviewTile extends React.PureComponent {
  render() {
    const { row, tile: t, busy, rejectReason, onCycle, onToggleDismissed, onConfirm, onOpen, onHover, onUnhover } = this.props
    const direction = currentDirection(row, t.visualDeg)
    const adjustmentDeg = t.dismissed ? 0 : t.visualDeg
    // Highlight when a ROTATION is currently selected (deviating from the
    // default original-orientation presumption) - this is the minority
    // "needs action" case worth drawing the eye to now, unlike before this
    // reversal when 'none' was the deliberate, worth-calling-out choice.
    const isCorrectionSelected = !t.dismissed && direction !== 'none'

    return (
      <div
        className={'rotationReviewTile' + (t.dismissed ? ' rotationReviewTileDismissed' : '') + (busy ? ' rotationReviewTileBusy' : '') + (isCorrectionSelected ? ' rotationReviewTileFlagged' : '')}
        onMouseEnter={() => onHover(row.id)}
        onMouseLeave={() => onUnhover(row.id)}
      >
        <div
          className='rotationReviewPreviewWrap'
          onDoubleClick={() => onOpen(row.id)}
          title='Double-click to view larger'
        >
          <img
            className='rotationReviewPreviewImg'
            src={`${row.preview_url}&height=300`}
            alt={row.filename}
            style={adjustmentDeg ? { transform: `rotate(${adjustmentDeg}deg)` } : undefined}
          />
        </div>

        <div className='rotationReviewChipRow'>
          {/* handleCycleDirection's `forward` argument walks the order
              array (cw -> 180 -> ccw -> none), which is NOT the same as
              "visually clockwise" - confirmed against real images that
              forward=true is what actually looks counter-clockwise on
              screen, so the two buttons below intentionally pass the
              opposite of what their icon/label would suggest. */}
          <button
            className='rotationReviewRotateBtn'
            disabled={t.dismissed || busy}
            title='Rotate further counter-clockwise (Left/A while hovering this tile)'
            onClick={() => onCycle(row.id, true)}
          >&#8634;</button>
          <span className={'rotationReviewChip' + (isCorrectionSelected ? ' rotationReviewChipFlagged' : '')}>
            {t.dismissed ? 'Not rotated' : directionLabel(direction)}
          </span>
          <button
            className='rotationReviewRotateBtn'
            disabled={t.dismissed || busy}
            title='Rotate further clockwise (Right/D while hovering this tile)'
            onClick={() => onCycle(row.id, false)}
          >&#8635;</button>
        </div>

        <div className='rotationReviewTileFooter'>
          <span className='rotationReviewMeta' title={row.filename}>{row.face_count} face{row.face_count === 1 ? '' : 's'}</span>
          <div className='rotationReviewTileActions'>
            <button
              className='rotationReviewConfirmSingle'
              disabled={busy}
              title='Confirm just this image now'
              onClick={() => onConfirm(row)}
            >
              ✓
            </button>
            <button
              className='rotationReviewDismissToggle'
              disabled={busy}
              title={t.dismissed ? 'Undo - this is rotated after all' : "Not rotated - don't touch this image"}
              onClick={() => onToggleDismissed(row.id)}
            >
              {t.dismissed ? '↺' : '✕'}
            </button>
          </div>
        </div>

        {rejectReason && <div className='rotationReviewRowError'>Rejected: {rejectReason}</div>}
      </div>
    )
  }
}

class RotationReviewTool extends React.Component {
  constructor(props) {
    super(props)
    this.state = {
      rows: [],
      count: 0,
      // Cursor for the next page, echoed back verbatim as `after` - null
      // once the backend says there's nothing left (see fetchMore). Replaces
      // the old offset-based paging entirely: offset is no longer read by
      // the backend at all, and rows.length can't stand in for it either
      // (see fetchMore's own comment on why).
      nextAfter: null,
      loading: true,
      loadError: null,
      loadingMore: false,
      loadMoreError: null,
      // Per-id local state, independent of the committed backend data -
      // same "stage locally, commit separately" shape as gallery.jsx's
      // clusterSelected, extended to carry a value (direction) rather than
      // just inclusion/exclusion. Defaults to pending-confirm at the
      // snapped direction for every row fetched (see fetchInitial/fetchMore).
      tileState: {},
      rowRejectReason: {},
      columnCount: DEFAULT_COLUMN_COUNT,
      rowBusy: {},
      submitError: null,
      // Id of the tile whose large-preview modal is currently open, or
      // null - double-click opens it (see openRotationModal), replacing
      // the old "jump to the proposed correction" preview, which per the
      // user's own report (2026-12-14) wasn't getting used. While a
      // modal is open, handleKeyDown's rotate hotkeys act on THIS id
      // instead of hoveredTileId (the grid is covered by the overlay, so
      // hover doesn't apply) - both the modal's own image and the grid
      // tile behind it read rotation off the exact same tileState entry,
      // so a hotkey rotates both in lockstep with no separate sync logic
      // needed.
      modalOpenForId: null,
    }
    // The tile the mouse is currently over - lets Left/Right (or A/D)
    // rotate it without needing to land a click on the small arrow
    // buttons themselves (2026-11-20, per explicit user request: the
    // buttons are hard to hit precisely). Cleared on mouse-leave so a
    // keypress with the cursor over empty space between tiles is a
    // no-op rather than acting on whatever was last hovered. Kept off
    // state, since nothing draws from it (the orange outline is CSS
    // :hover): as state, every mouse move across the grid re-rendered
    // every tile (AUDIT.md E7).
    this.hoveredTileId = null
    this.gridWrapperRef = React.createRef()
    // One shuffle seed per mount, sent on every fetch (initial and more) so
    // the backend's per-id shuffle key stays fixed for the whole session -
    // see rotation_review_views.py's RotationReviewListView docstring for
    // why that's required for cursor-based paging to stay correct as rows
    // leave the FLAGGED queryset mid-session (this is the actual fix for
    // the duplicate-image bug - a stable seed plus the opaque `after`
    // cursor below, instead of a numeric offset that drifts whenever the
    // underlying shuffled order shifts between page fetches). A fresh seed
    // next time this tool mounts gives a newly-shuffled order, which is the
    // point.
    this.shuffleSeed = Math.random().toString(36).slice(2)
    this.fetchInitial = this.fetchInitial.bind(this)
    this.fetchMore = this.fetchMore.bind(this)
    this.handleToggleDismissed = this.handleToggleDismissed.bind(this)
    this.handleCycleDirection = this.handleCycleDirection.bind(this)
    this.openRotationModal = this.openRotationModal.bind(this)
    this.closeRotationModal = this.closeRotationModal.bind(this)
    this.handleRowAction = this.handleRowAction.bind(this)
    this.handleConfirmSingle = this.handleConfirmSingle.bind(this)
    this.handleResize = this.handleResize.bind(this)
    this.handleScroll = this.handleScroll.bind(this)
    this.handleKeyDown = this.handleKeyDown.bind(this)
    this.handleTileHover = this.handleTileHover.bind(this)
    this.handleTileUnhover = this.handleTileUnhover.bind(this)
  }

  handleTileHover(id) {
    this.hoveredTileId = id
  }

  handleTileUnhover(id) {
    if (this.hoveredTileId === id) this.hoveredTileId = null
  }

  componentDidMount() {
    this.fetchInitial()
    this.resizeObserver = new ResizeObserver(this.handleResize)
    this.maybeObserveGrid()
    document.addEventListener('keydown', this.handleKeyDown)
  }

  componentDidUpdate() {
    this.maybeObserveGrid()
  }

  componentWillUnmount() {
    if (this.resizeObserver) this.resizeObserver.disconnect()
    document.removeEventListener('keydown', this.handleKeyDown)
  }

  // Left/A rotates the active tile the same way its own left arrow button
  // would (handleCycleDirection(id, true)); Right/D the same as its right
  // button (forward=false) - see handleCycleDirection's own comment for why
  // "forward" isn't simply "visually clockwise". Mirrors each button's own
  // disabled condition (dismissed or already mid-submit) rather than
  // introducing a second guard that could drift out of sync with it.
  //
  // "Active tile" is modalOpenForId while the large-preview modal is open
  // (the grid behind it is covered, so hover doesn't apply), falling back
  // to hoveredTileId otherwise - same hotkeys, same handleCycleDirection
  // call either way, so a rotation made via the modal and one made by
  // hovering a grid tile are indistinguishable to the rest of the
  // component. Escape closes the modal, same as every other modal in this
  // app.
  handleKeyDown(event) {
    if (event.key === 'Escape' && this.state.modalOpenForId != null) {
      event.preventDefault()
      this.closeRotationModal()
      return
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return
    const id = this.state.modalOpenForId != null ? this.state.modalOpenForId : this.hoveredTileId
    if (id == null) return
    const t = this.state.tileState[id]
    if (!t || t.dismissed || this.state.rowBusy[id]) return

    const key = event.key.toLowerCase()
    if (key === 'arrowleft' || key === 'a') {
      event.preventDefault()
      this.handleCycleDirection(id, true)
    } else if (key === 'arrowright' || key === 'd') {
      event.preventDefault()
      this.handleCycleDirection(id, false)
    }
  }

  // render() only puts the real grid wrapper <div> on the page once
  // `loading` first clears (before that it shows the "Loading flagged
  // images..." paragraph instead) - so gridWrapperRef.current is still
  // null at the componentDidMount above, and attaching the observer there
  // alone silently never attaches it at all. Re-checked on every update
  // (cheap - a ref check and a boolean) until it succeeds once; that one
  // observe() call is enough from then on, since ResizeObserver keeps
  // watching the same element across re-renders as long as it isn't
  // unmounted. This is the actual fix for columnCount being stuck at
  // DEFAULT_COLUMN_COUNT regardless of real screen width (2026-11-18).
  //
  // The wrapper is a new element if it ever unmounts and comes back (the
  // queue emptied and an undo brought tiles back, or Retry after a failed
  // load), so this watches whichever element is there now, and lets go of
  // the old one.
  maybeObserveGrid() {
    const grid = this.gridWrapperRef.current
    if (!grid || grid === this._observedGrid) return
    if (this._observedGrid) this.resizeObserver.unobserve(this._observedGrid)
    this._observedGrid = grid
    this.readSizeVars()
    this.resizeObserver.observe(grid)
  }

  // Scales the fetch/buffer size to the CURRENT columnCount - see
  // ROWS_TO_BUFFER's own comment. Floored at PAGE_SIZE rather than, say,
  // columnCount*ROWS_TO_BUFFER alone, since columnCount is still the
  // DEFAULT_COLUMN_COUNT guess the very first time this is called (before
  // the grid has ever been measured - see maybeObserveGrid).
  pageSize() {
    return Math.max(PAGE_SIZE, this.state.columnCount * ROWS_TO_BUFFER)
  }

  // Single source of truth for tile sizing lives in rotationReview.css,
  // read live rather than duplicated as JS literals - same discipline
  // gallery.jsx's readSizeVars uses for --tile-size/--row-button-width.
  readSizeVars() {
    if (!this.gridWrapperRef.current) return
    const styles = getComputedStyle(this.gridWrapperRef.current)
    this.tileWidth = parseInt(styles.getPropertyValue('--rotation-review-tile-width'), 10) || 220
    this.rowButtonWidth = parseInt(styles.getPropertyValue('--rotation-review-row-button-width'), 10) || 32
  }

  handleResize(entries) {
    if (!this.tileWidth) this.readSizeVars()
    const width = entries[0].contentRect.width
    // A width of 0 is never a real "fit 1 column" signal - it only ever
    // means the observed element is momentarily unmeasured (e.g. the
    // observer briefly watching a detached node right as the grid wrapper
    // remounts - see maybeObserveGrid's own comment). Ignoring it instead
    // of computing columns=1 from it is what keeps a real resize later
    // from being needed to recover.
    if (width <= 0) return
    const columns = Math.max(1, Math.floor((width - this.rowButtonWidth) / this.tileWidth))
    if (columns === this.state.columnCount) return
    this.setState({ columnCount: columns }, () => {
      // The very first measurement (mount, or rotating/resizing a wide
      // monitor) can reveal a much bigger pageSize() than the batch
      // already loaded (fetchInitial had to guess DEFAULT_COLUMN_COUNT
      // before any real width was known) - top up immediately rather than
      // leaving the reviewer with only 1-2 rows until they confirm enough
      // to trigger fetchMore some other way.
      if (this.shouldTopUp()) this.fetchMore()
    })
  }

  // Whether fewer than a page of tiles is loaded and there may be more to
  // fetch: the cursor has more, or it has run out but the grid is empty and
  // the server still counts flagged images (see fetchMore's "from the top").
  shouldTopUp() {
    const { loadingMore, rows, nextAfter, count } = this.state
    if (loadingMore || rows.length >= this.pageSize()) return false
    return nextAfter != null || (rows.length === 0 && count > 0)
  }

  fetchInitial() {
    this.setState({ loading: true, loadError: null })
    withRetry(() => axiosInstance.get(store.get('api_url') + `/rotation_review/?limit=${this.pageSize()}&seed=${this.shuffleSeed}`))
      .then(response => {
        const tileState = {}
        response.data.results.forEach(row => {
          tileState[row.id] = { dismissed: false, visualDeg: -defaultAngle(row) }
        })
        this.setState({
          rows: response.data.results,
          count: response.data.count,
          nextAfter: response.data.next_after,
          loading: false,
          tileState,
          rowRejectReason: {},
          submitError: null,
        })
      })
      .catch(error => {
        console.error('Error fetching rotation review list', error)
        this.setState({ loading: false, loadError: 'Could not load the rotation review list.' })
      })
  }

  // Infinite-scroll continuation, same streamed-page-appending shape as
  // ImageScreen's large face galleries. Pages via the opaque `next_after`
  // cursor the backend handed back with the previous page, not an offset -
  // offset is no longer read by the backend at all, and it was never safe
  // to reconstruct from rows.length anyway: rows only shrinks via a
  // successful confirm/dismiss, so a numeric offset computed from it would
  // skip or repeat images the moment the backend's own shuffled order (tied
  // to shuffleSeed) shifted between page fetches as new images got flagged
  // in the background - that mismatch was the actual cause of the reported
  // duplicate-image bug. Nothing here recomputes or guesses the cursor;
  // it's just echoed back verbatim.
  //
  // From the top (no cursor) once the cursor has run out, the grid is
  // empty and the server still counts flagged images (AUDIT.md L9): the
  // audit keeps flagging, and an image flagged mid-session can sort before
  // the cursor, where this pass never reaches it. With nothing on screen,
  // everything still flagged is new to this session. It used to show
  // "Loading more..." forever instead. Only ever when the grid is empty,
  // so it can't repeat tiles still on screen, and it doesn't loop: the
  // reply's count is the server's own, and nothing refetches on a reply.
  fetchMore() {
    if (this.state.loadingMore) return
    const after = this.state.nextAfter
    if (after == null && !(this.state.rows.length === 0 && this.state.count > 0)) return
    this.setState({ loadingMore: true, loadMoreError: null })
    const cursor = after == null ? '' : `&after=${encodeURIComponent(after)}`
    axiosInstance.get(store.get('api_url') + `/rotation_review/?limit=${this.pageSize()}&seed=${this.shuffleSeed}${cursor}`)
      .then(response => {
        this.setState(prevState => {
          // A row an undo already put back (restoreCommittedRows) can come
          // round again in a later page - keep the one on screen, and how
          // it's staged.
          const present = new Set(prevState.rows.map(row => row.id))
          const fresh = response.data.results.filter(row => !present.has(row.id))
          const tileState = { ...prevState.tileState }
          fresh.forEach(row => {
            tileState[row.id] = { dismissed: false, visualDeg: -defaultAngle(row) }
          })
          return {
            rows: [...prevState.rows, ...fresh],
            count: response.data.count,
            nextAfter: response.data.next_after,
            tileState,
            loadingMore: false,
          }
        })
      })
      .catch(error => {
        console.error('Error fetching more rotation review rows', error)
        this.setState({ loadingMore: false, loadMoreError: "Couldn't load more - scroll to retry." })
      })
  }

  // Undo of a commit (picasaScreen.jsx's stepRotationHistory): its tiles
  // come back at the top of the grid, where a "Confirm row" took them from,
  // staged as they were. rows: the ones the server put back.
  restoreCommittedRows(rows, tileState) {
    this.setState(prevState => {
      const present = new Set(prevState.rows.map(row => row.id))
      const back = rows.filter(row => !present.has(row.id))
      if (back.length === 0) return null
      const nextTileState = { ...prevState.tileState }
      const rowBusy = { ...prevState.rowBusy }
      const rowRejectReason = { ...prevState.rowRejectReason }
      back.forEach(row => {
        nextTileState[row.id] = tileState[row.id] || { dismissed: false, visualDeg: -defaultAngle(row) }
        delete rowBusy[row.id]
        delete rowRejectReason[row.id]
      })
      return {
        rows: [...back, ...prevState.rows],
        count: prevState.count + back.length,
        tileState: nextTileState,
        rowBusy,
        rowRejectReason,
      }
    })
    if (this.gridWrapperRef.current) this.gridWrapperRef.current.scrollTop = 0
  }

  // Redo of a commit: its tiles leave the grid again.
  removeCommittedRows(ids) {
    const gone = new Set(ids)
    this.setState(prevState => {
      const removed = prevState.rows.filter(row => gone.has(row.id)).length
      if (removed === 0) return null
      return {
        rows: prevState.rows.filter(row => !gone.has(row.id)),
        count: Math.max(0, prevState.count - removed),
      }
    })
  }

  handleScroll(event) {
    const el = event.target
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 400) this.fetchMore()
  }

  handleToggleDismissed(id) {
    this.setState(prevState => ({
      tileState: {
        ...prevState.tileState,
        [id]: { ...prevState.tileState[id], dismissed: !prevState.tileState[id].dismissed },
      },
    }))
  }

  // Steps cw -> 180 -> ccw -> none (original orientation) -> cw, or the
  // reverse - purely local, no backend round-trip. "none" is a 4th,
  // explicitly selectable orientation per the user's own request, distinct
  // from the X/dismiss toggle even though confirming at "none" ends up
  // functionally equivalent (see handleRowAction, which routes it into
  // dismiss_ids since the backend has no "none" direction value).
  //
  // Implemented as a plain +-90 nudge to visualDeg (the tile's single
  // source of truth for both its CSS preview rotation AND its derived
  // direction - see currentDirection), not as a lookup into the 4-entry
  // order array. A lookup-based version used to jump the CSS transform
  // from e.g. -180deg straight to +90deg (a raw 270deg difference) once
  // every 4th click, because 'cw'/'180'/'ccw'/'none' aren't evenly spaced
  // by directionToAngle's own values in traversal order - the fix is to
  // never represent the same rotation two different ways; every click
  // just adds the same 90deg, however far visualDeg has already wandered
  // from 0, so the step is always exactly 90deg and the sequence
  // naturally wraps around through all 4 directions.
  handleCycleDirection(id, forward) {
    this.setState(prevState => {
      const current = prevState.tileState[id]
      const delta = forward ? -90 : 90
      return {
        tileState: { ...prevState.tileState, [id]: { ...current, visualDeg: current.visualDeg + delta } },
      }
    })
  }

  // Double-click opens the large-preview modal, per the user's own request
  // (2026-12-14) to replace the old "jump to the proposed correction"
  // behavior - this just shows the SAME image, at the SAME rotation
  // already staged for this tile (whatever the reviewer last set it to,
  // defaulting to the original-orientation presumption same as the grid),
  // just bigger. No state change of its own - the rotation itself is still
  // only ever changed by handleCycleDirection, which handleKeyDown already
  // routes to this id while the modal is open.
  openRotationModal(id) {
    this.setState({ modalOpenForId: id })
  }

  closeRotationModal() {
    this.setState({ modalOpenForId: null })
  }

  computeGridRows() {
    const columns = Math.max(1, this.state.columnCount)
    const rows = []
    for (let i = 0; i < this.state.rows.length; i += columns) {
      rows.push(this.state.rows.slice(i, i + columns))
    }
    return rows
  }

  // Shared by handleRowAction (a whole swept row, "this row and everything
  // above it") and handleConfirmSingle (just one tile) - same PATCH shape,
  // same optimistic-removal/rejection handling either way, just a
  // different set of rows going in.
  submitRows(rowsToSubmit, { scrollTopOnSuccess } = {}) {
    const { tileState } = this.state
    const confirm = []
    const dismiss_ids = []
    rowsToSubmit.forEach(row => {
      const t = tileState[row.id]
      const direction = currentDirection(row, t.visualDeg)
      // "none" (original orientation) has no backend direction value -
      // confirming it is functionally the same as dismissing, so it's
      // routed the same way.
      if (t.dismissed || direction === 'none') dismiss_ids.push(row.id)
      else confirm.push({ id: row.id, direction })
    })
    if (confirm.length === 0 && dismiss_ids.length === 0) return

    const submittedIds = new Set(rowsToSubmit.map(r => r.id))
    this.setState(prevState => {
      const rowBusy = { ...prevState.rowBusy }
      submittedIds.forEach(id => { rowBusy[id] = true })
      return { rowBusy, submitError: null }
    })

    reviewRotations(confirm, dismiss_ids)
      .then(reply => {
        const { confirmed, dismissed, rejected } = reply
        const rejectedIds = new Set((rejected || []).map(r => r.id))
        if (reply.undo_token && this.props.onRecordUndo) {
          const committed = rowsToSubmit.filter(row => !rejectedIds.has(row.id))
          this.props.onRecordUndo(rotationUndoRecord(committed, tileState, reply))
        }
        const rowRejectReason = { ...this.state.rowRejectReason }
        ;(rejected || []).forEach(r => { rowRejectReason[r.id] = r.reason })

        this.setState(prevState => {
          const rowBusy = { ...prevState.rowBusy }
          submittedIds.forEach(id => { if (!rejectedIds.has(id)) delete rowBusy[id]; else rowBusy[id] = false })
          return {
            // Resolved (non-rejected) tiles drop out of the grid instantly -
            // no refetch, no re-render of their preview image needed.
            rows: prevState.rows.filter(row => !submittedIds.has(row.id) || rejectedIds.has(row.id)),
            count: Math.max(0, prevState.count - (confirmed + dismissed)),
            rowBusy,
            rowRejectReason,
          }
        }, () => {
          // Resolving rows (confirm/dismiss) shrinks `rows` without ever
          // touching scroll position - previously only handleScroll's
          // near-bottom check topped the list back up, so dismissing/
          // confirming repeatedly without scrolling (e.g. clicking Confirm
          // row over and over on a short list) could drain `rows` to zero
          // while `count` (the real backend backlog) was still nonzero.
          // Top back up to a full page here too, same fetchMore call
          // handleScroll already uses - so there's always something loaded
          // to review as long as the queue itself isn't actually empty.
          if (this.shouldTopUp()) this.fetchMore()
        })

        if (scrollTopOnSuccess && this.gridWrapperRef.current) this.gridWrapperRef.current.scrollTop = 0
      })
      .catch(error => {
        console.error('Error submitting rotation review action', error)
        this.setState(prevState => {
          const rowBusy = { ...prevState.rowBusy }
          submittedIds.forEach(id => { rowBusy[id] = false })
          return { rowBusy, submitError: "Couldn't submit - try again." }
        })
      })
  }

  // Mirrors gallery.jsx's handleRowAction exactly: acts on everything from
  // the top of the (currently visible) list through the clicked row's last
  // tile, inclusive - not just that row's own tiles.
  handleRowAction(rowEndId) {
    const { rows } = this.state
    const uptoIndex = rows.findIndex(r => r.id === rowEndId)
    if (uptoIndex === -1) return
    this.submitRows(rows.slice(0, uptoIndex + 1), { scrollTopOnSuccess: true })
  }

  // Per-tile fast path, alongside the X reject/dismiss toggle - commits
  // just this one image's currently-staged direction (or dismissal) right
  // now, without waiting on "Confirm row" to sweep everything above it
  // too. Doesn't scroll the grid back to top (unlike a row action) - a
  // single tile dropping out of what's likely the middle of the grid
  // shouldn't yank the reviewer back to the beginning of their scroll.
  handleConfirmSingle(row) {
    this.submitRows([row])
  }

  renderGridRow(gridRow, rowIndex) {
    const columnCount = Math.max(1, this.state.columnCount)
    const lastInRow = gridRow[gridRow.length - 1]
    // 1fr, not the fixed --rotation-review-tile-width - tiles stretch to
    // fill the row's actual available width instead of leaving dead space
    // before the pinned row button when the container is wider than
    // columnCount * tileWidth. columnCount itself is still chosen (in
    // handleResize) so each column gets at least tileWidth of room.
    const gridTemplateColumns = `repeat(${columnCount}, 1fr) var(--rotation-review-row-button-width)`
    const anyBusyInRow = gridRow.some(row => this.state.rowBusy[row.id])

    return (
      <div className='rotationReviewGridRow' style={{ gridTemplateColumns }} key={rowIndex}>
        {gridRow.map(row => (
          <RotationReviewTile
            key={row.id}
            row={row}
            tile={this.state.tileState[row.id]}
            busy={!!this.state.rowBusy[row.id]}
            rejectReason={this.state.rowRejectReason[row.id]}
            onCycle={this.handleCycleDirection}
            onToggleDismissed={this.handleToggleDismissed}
            onConfirm={this.handleConfirmSingle}
            onOpen={this.openRotationModal}
            onHover={this.handleTileHover}
            onUnhover={this.handleTileUnhover}
          />
        ))}
        <RowActionButton
          className='rowConfirmButton rotationReviewRowButton'
          style={{ gridColumn: columnCount + 1 }}
          disabled={anyBusyInRow}
          onClick={() => this.handleRowAction(lastInRow.id)}
        >
          Confirm row
        </RowActionButton>
      </div>
    )
  }

  // Large-preview modal opened by double-clicking a tile (openRotationModal).
  // Shows the exact same image/rotation as the tile behind it, just bigger -
  // reads straight off the same tileState entry the grid tile itself uses,
  // so handleKeyDown's rotate hotkeys (routed here while a modal is open -
  // see its own comment) visibly rotate both at once with no separate sync
  // step. Rotate buttons here call the exact same handleCycleDirection the
  // grid tile's own buttons do, for mouse users who'd rather not reach for
  // the keyboard.
  renderRotationModal() {
    const id = this.state.modalOpenForId
    if (id == null) return null
    const row = this.state.rows.find(r => r.id === id)
    const t = this.state.tileState[id]
    if (!row || !t) return null

    const direction = currentDirection(row, t.visualDeg)
    const adjustmentDeg = t.dismissed ? 0 : t.visualDeg
    const busy = !!this.state.rowBusy[id]

    return (
      <Modal
        isOpen={true}
        onRequestClose={this.closeRotationModal}
        contentLabel="Rotation preview"
        className="Modal"
        overlayClassName="Overlay"
        shouldCloseOnOverlayClick={true}
      >
        <img
          src={`${row.preview_url}&height=1400`}
          alt={row.filename}
          className='modalImage'
          style={adjustmentDeg ? { transform: `rotate(${adjustmentDeg}deg)` } : undefined}
        />
        <div className='rotationReviewChipRow rotationReviewModalChipRow'>
          <button
            className='rotationReviewRotateBtn'
            disabled={t.dismissed || busy}
            title='Rotate further counter-clockwise (Left/A)'
            onClick={() => this.handleCycleDirection(id, true)}
          >&#8634;</button>
          <span className={'rotationReviewChip' + (!t.dismissed && direction !== 'none' ? ' rotationReviewChipFlagged' : '')}>
            {t.dismissed ? 'Not rotated' : directionLabel(direction)}
          </span>
          <button
            className='rotationReviewRotateBtn'
            disabled={t.dismissed || busy}
            title='Rotate further clockwise (Right/D)'
            onClick={() => this.handleCycleDirection(id, false)}
          >&#8635;</button>
        </div>
        <div className='modalHotkeyHint'>
          <span><kbd>&#8592;</kbd>/<kbd>A</kbd> rotate CCW</span>
          <span><kbd>&#8594;</kbd>/<kbd>D</kbd> rotate CW</span>
          <span><kbd>Esc</kbd> close</span>
        </div>
      </Modal>
    )
  }

  render() {
    if (this.state.loading) return <p>Loading flagged images&hellip;</p>
    if (this.state.loadError) {
      return (
        <div>
          <p className='rotationReviewRowError'>{this.state.loadError}</p>
          <button onClick={this.fetchInitial}>Retry</button>
        </div>
      )
    }

    const { count, rows } = this.state
    const gridRows = this.computeGridRows()

    return (
      <div className='rotationReviewTool'>
        <p className='rotationReviewNote'>
          Images a backend audit flagged as possibly rotated, defaulted to their
          <strong> original orientation</strong> - this signal has a lot of false positives,
          so "Confirm row" with no changes confirms "not rotated" for everything above it.
          Only touch the arrows (which cycle through all four orientations, highlighted
          when a rotation is selected) for the ones that actually look wrong to the eye,
          then hit "Confirm row" to commit that row and everything above it, same as
          confirming a row of unlabeled faces. Double-click a preview to view it larger -
          Left/Right (or A/D) rotate further there too, same as hovering a tile.
          Undo (or Ctrl+Z) takes a commit back.
        </p>

        <div className='rotationReviewHeadline'>
          <span>{count === 0 ? 'No flagged images' : `${rows.length} loaded of ${count}`}</span>
        </div>

        {this.state.submitError && <p className='rotationReviewRowError'>{this.state.submitError}</p>}

        {count === 0 ? (
          <p>Nothing left to review.</p>
        ) : (
          // Kept mounted continuously whenever count > 0, even while
          // rows.length is briefly 0 (the auto-top-up fetch from
          // submitRows/handleResize is in flight) - this is the SAME DOM
          // node the ResizeObserver is watching (see maybeObserveGrid),
          // and unmounting/remounting it on every 0-rows dip used to leave
          // the observer stuck watching a detached node that eventually
          // reports a false width of 0, collapsing columnCount to 1
          // forever (2026-11-18). Showing "Loading more..." INSIDE the
          // still-mounted wrapper instead of swapping the wrapper itself
          // out keeps the one real observed element stable for the life
          // of the whole review session.
          // With no tiles, "Loading more..." only while a fetch is on its way
          // or the cursor still has more (a top-up is about to start);
          // otherwise the list has run out (AUDIT.md L9).
          <div className='rotationReviewGridWrapper' ref={this.gridWrapperRef} onScroll={this.handleScroll}>
            {rows.length > 0
              ? gridRows.map((gridRow, i) => this.renderGridRow(gridRow, i))
              : (this.state.loadingMore || this.state.nextAfter != null)
                ? <p className='rotationReviewLoadingMore'>Loading more&hellip;</p>
                : !this.state.loadMoreError && <p>Nothing left to review.</p>}
            {this.state.loadingMore && rows.length > 0 && <p className='rotationReviewLoadingMore'>Loading more&hellip;</p>}
            {this.state.loadMoreError && <p className='rotationReviewRowError'>{this.state.loadMoreError}</p>}
          </div>
        )}

        {this.renderRotationModal()}
      </div>
    )
  }
}

export default RotationReviewTool
