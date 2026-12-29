import React from 'react';
import { createPortal } from 'react-dom';
import { sendFacesToPerson, createPersonFromFace } from './faceActions';
import { negateDeltas } from './countDeltas';

// Plain case-insensitive substring match. This used to build
// `new RegExp(filterValue, 'gi')` straight from the typed text, so typing
// "(", "[", "*", "+", "?" or a backslash threw a SyntaxError during render and
// blanked the whole app (AUDIT.md H4).
export function nameMatches(name, query){
  return name.toLowerCase().includes(query.toLowerCase())
}

// The search list's rows, in display and arrow-key order: every person whose
// name matches, then - if what's typed isn't blank and isn't already exactly
// someone's name - an explicit "Create new person" row (AUDIT.md M7).
export function searchRows(peopleOptions, filterValue){
  const rows = peopleOptions.filter(p => nameMatches(p.text, filterValue))
  const typed = filterValue.trim()
  if (typed && !peopleOptions.some(p => p.text.toLowerCase() === typed.toLowerCase())){
    rows.push({ create: true, text: typed, key: '__create__' })
  }
  return rows
}

// PureComponent so a re-render of the parent LazyImage (e.g. from the
// gallery-wide re-renders trackWindowScroll forces on scroll) doesn't
// force this - a real search input + dropdown, mounted on every tile on
// the Ignore/Unassigned tabs - to redo work when none of its own props
// actually changed. Only pays off because lazyImg.jsx now passes stable
// function references in (see its constructor) rather than fresh
// closures every render.
class MutableSelect extends React.PureComponent{
  constructor(props){
    super(props);

    this.state = {
      // Normally starts false: on the Unassigned/Ignore tabs, every
      // visible tile mounts a MutableSelect as its *default* state (see
      // lazyImg.jsx), so this placeholder-input gate defers mounting the
      // real search Dropdown (heavier - full option list) until the user
      // actually clicks in, rather than paying that cost for every tile
      // up front. startExpanded skips the gate: set by lazyImg.jsx only
      // when this instance was mounted on demand via an explicit "send
      // to other person" trigger (right-click menu or the R hotkey) -
      // there's exactly one such instance at a time, so there's no bulk
      // mount cost to defer, and the user has already signaled intent to
      // type immediately.
      loaded: !!props.startExpanded,
      visible: true,
      filterValue: '',
      listOrder: 0,
      // Whether the dropdown opens above the input instead of below -
      // see updateMenuPosition, called whenever the dropdown opens.
      openUpward: false,
      // Viewport-relative coordinates the portaled menu positions itself
      // at (position:fixed) - see updateMenuPosition/render. null until
      // the first time the menu opens.
      menuRect: null,
    }

    this.focusRef = React.createRef();
    // Positioning root for the dropdown menu (position:relative,
    // .person_select in image_tile.css) - measured in updateMenuPosition
    // to decide whether there's room to open downward, and to compute
    // where the portaled menu (see render) should sit on screen.
    this.wrapperRef = React.createRef();

    this.makeSearchListNew=this.makeSearchListNew.bind(this)
    this.onChange=this.onChange.bind(this)
    this.keyPress=this.keyPress.bind(this)
    this.assignPerson=this.assignPerson.bind(this)
    this.keyDown=this.keyDown.bind(this)
    this.focusInput=this.focusInput.bind(this)
    this.updateMenuPosition=this.updateMenuPosition.bind(this)

  }

  // The menu actually becomes visible either when `visible` flips true
  // (reopening after a blur) or when `loaded` flips true while `visible`
  // is already true (the very first open - `visible` defaults to true in
  // the constructor, so the first click just reveals it via `loaded`
  // rather than toggling `visible` itself). Catching both here, rather
  // than only calling updateMenuPosition from the input's onClick below,
  // is what makes the very first open of a given tile's dropdown flip
  // upward correctly instead of only correcting itself on a second open.
  //
  // Also adds/removes a window scroll listener while open: the menu is
  // portaled to document.body and positioned with position:fixed off
  // wrapperRef's on-screen coordinates (see render/updateMenuPosition) -
  // since it's no longer a normal descendant of the tile, it needs to be
  // told explicitly to re-measure as the page scrolls, rather than just
  // moving along with its old DOM position the way an absolutely
  // positioned in-tree element would have.
  // startExpanded mounts already "open" (loaded && visible both true from
  // the constructor - see there) - componentDidUpdate's wasOpen/isOpen
  // transition check below never sees that transition (there's no
  // prevState on an initial mount), so the portaled menu's position would
  // otherwise never get computed and it'd sit permanently display:none
  // (see menuStyle, render). Mirrors what componentDidUpdate does for the
  // normal click-to-open transition. The explicit focus() call is
  // belt-and-suspenders alongside the input's own `autoFocus` attribute
  // (render, below) - autoFocus is applied by React when the DOM node is
  // created, which is reliable on a real initial mount like this one, but
  // doesn't depend on that DOM-insertion timing being honored by every
  // browser/portal combination.
  componentDidMount(){
    if (this.props.startExpanded){
      this.updateMenuPosition()
      window.addEventListener('scroll', this.updateMenuPosition, true)
      window.addEventListener('resize', this.updateMenuPosition)
      if (this.focusRef.current) this.focusRef.current.focus()
    }
  }

  componentDidUpdate(prevProps, prevState){
    const wasOpen = prevState.visible && prevState.loaded
    const isOpen = this.state.visible && this.state.loaded
    if (isOpen && !wasOpen){
      this.updateMenuPosition()
      window.addEventListener('scroll', this.updateMenuPosition, true)
      window.addEventListener('resize', this.updateMenuPosition)
    } else if (!isOpen && wasOpen){
      window.removeEventListener('scroll', this.updateMenuPosition, true)
      window.removeEventListener('resize', this.updateMenuPosition)
    }
  }

  componentWillUnmount(){
    window.removeEventListener('scroll', this.updateMenuPosition, true)
    window.removeEventListener('resize', this.updateMenuPosition)
  }

  focusInput(){
    this.focusRef.current.focus()
  }

  // Decides whether the dropdown should open upward instead of downward,
  // based on actual room left in the viewport, and records the trigger
  // input's current on-screen position for the portaled menu (see
  // render) to place itself against - called whenever the dropdown opens
  // and, while it's open, on every scroll/resize (see componentDidUpdate)
  // so a portaled menu doesn't visually detach from its trigger input as
  // the page moves under it. Uses the CSS max-height (.personSelectMenu,
  // image_tile.css) as a stand-in for the menu's real height rather than
  // measuring the menu itself, since it may not have any options
  // rendered yet at the moment it opens.
  updateMenuPosition(){
    if (!this.wrapperRef.current) return
    const MENU_MAX_HEIGHT = 250
    const rect = this.wrapperRef.current.getBoundingClientRect()
    const spaceBelow = window.innerHeight - rect.bottom
    const spaceAbove = rect.top
    const openUpward = spaceBelow < MENU_MAX_HEIGHT && spaceAbove > spaceBelow
    this.setState({
      openUpward,
      menuRect: { left: rect.left, width: rect.width, top: rect.bottom, bottom: window.innerHeight - rect.top },
    })
  }

// Splits a set of face ids into {video, image} counts, same approach as
// gallery.jsx's buildCountDeltas' own splitVideoImage - this.props.
// videoFaceIdSet is the same Set Gallery already maintains
// (this._videoFaceIdSet), threaded down through lazyImg.jsx/the modal's
// own MutableSelect rather than rebuilt here from scratch.
splitVideoImage(ids){
  const videoFaceIdSet = this.props.videoFaceIdSet
  let video = 0
  if (videoFaceIdSet){
    for (const id of ids) if (videoFaceIdSet.has(id)) video++
  }
  return { video, image: ids.length - video }
}

// Which person/count the selected faces are coming FROM, for local
// bookkeeping. ignore_tab and the Unassigned tab both take priority over
// the item's own defined/proposed type since they represent a distinct tab
// context; otherwise the face is being reassigned away from the person
// whose gallery it's currently shown in.
sourceCountDelta(ids){
  const n = ids.length
  const { video, image } = this.splitVideoImage(ids)
  if (this.props.ignore_tab){
    // Same defined/proposed split as gallery.jsx's buildCountDeltas -
    // ignore_tab mixes 'defined' (declared to .ignore, counted in
    // num_faces) and 'proposed' (still-candidate, counted in
    // num_possibilities) tiles, so a single unconditional num_faces
    // delta here was wrong for a 'proposed' source (nothing had ever
    // incremented num_faces for it). Only surfaced now because
    // reviewFlaggedOnly's tiles are always 'proposed', which made the
    // bug visible while wiring up its own count below.
    const delta = { id: this.props.ignore_person_id }
    if (this.props.type === 'proposed'){
      delta.num_possibilities = -n
      delta.num_possibilities_video = -video
      delta.num_possibilities_image = -image
    }else{
      delta.num_faces = -n
    }
    // reviewFlaggedOnly's tiles (".ignore"'s "Flagged for review" row)
    // are always 'proposed' by construction - reassigning one away from
    // .ignore here removes it from that pool too, same as every other
    // action already handled in gallery.jsx's buildCountDeltas.
    if (this.props.reviewFlaggedOnly){
      delta.num_review_flagged = -n
      delta.num_review_flagged_video = -video
      delta.num_review_flagged_image = -image
    }
    // Mirror image, for the "Flagged & unverified" audit row
    // (reviewFlaggedUnverifiedOnly) - its tiles are always 'defined' by
    // construction, so this always lands in the `else` branch above
    // (num_faces), same as the reviewFlaggedOnly/num_possibilities case.
    if (this.props.reviewFlaggedUnverifiedOnly) delta.num_review_flagged_unverified = -n
    // Mirror image, for ".ignore"'s "Flagged, lost proposal" audit row
    // (reviewFlaggedNoProposalOnly, 2026-11-12) - its tiles are always
    // 'proposed'-typed by construction, so this always lands in the
    // num_possibilities branch above, same as reviewFlaggedOnly's own
    // row. "Send to other person" is the main way this population
    // actually gets resolved, so without this the sidebar number only
    // updated on the next people-list poll (reported by the user).
    if (this.props.reviewFlaggedNoProposalOnly) delta.num_review_flagged_no_proposal = -n
    return delta
  }
  if (this.props.current_person_id === this.props.unassigned_person_id){
    return { id: this.props.unassigned_person_id, num_possibilities: -n, num_possibilities_video: -video, num_possibilities_image: -image }
  }
  // "Ignore review" tiles (2026-11-16) - these were never counted in
  // current_person_id's num_possibilities (that's num_ignore_review
  // instead - see gallery.jsx's buildCountDeltas for the full reasoning,
  // which applies identically here). See extraSourceDeltas below for the
  // matching .ignore-side "Flagged for review" decrement, returned
  // separately since this function can only carry one person's delta.
  if (this.props.type === 'ignore_review'){
    return { id: this.props.current_person_id, num_ignore_review: -n, num_ignore_review_video: -video, num_ignore_review_image: -image }
  }
  if (this.props.type === 'proposed'){
    return { id: this.props.current_person_id, num_possibilities: -n, num_possibilities_video: -video, num_possibilities_image: -image }
  }
  const delta = { id: this.props.current_person_id, num_faces: -n }
  // Same reasoning as gallery.jsx's close_assigned fix: the verify
  // gallery (only_unverified) only ever shows currently-unverified
  // 'defined' faces, so sending one to another person here is
  // guaranteed to remove an unverified face - decrement that sidebar
  // count too. Can't do this unconditionally, since the same "send to
  // other person" action from a normal person gallery could be moving
  // an already-verified face.
  if (this.props.only_unverified) delta.num_unverified_faces = -n
  return delta
}

// Extra deltas sourceCountDelta above can't carry (it only ever returns
// one person's delta, and this needs a second, unrelated person's). An
// "ignore review" tile (2026-11-16) is, by construction, the exact same
// underlying flagged-.ignore-candidate row as .ignore's own "Flagged for
// review" queue - just surfaced via a different poss_identN slot -
// reassigning it away via "send to other person" resolves it out of
// .ignore's flagged pool too, same reasoning as gallery.jsx's
// buildCountDeltas' confirm_proposed handling for the same tile type.
// Always [] for every other tile type/tab.
extraSourceDeltas(ids){
  if (this.props.type !== 'ignore_review') return []
  const n = ids.length
  const { video, image } = this.splitVideoImage(ids)
  return [{ id: this.props.ignore_person_id, num_review_flagged: -n, num_review_flagged_video: -video, num_review_flagged_image: -image }]
}

// The faces leave the grid (get_unique_list hides them) and the sidebar
// counts move as soon as a person is picked; the request follows. If it
// fails, both are put back and the error is shown (AUDIT.md M6 - failures
// used to go only to the console, so tiles and counts claimed success).
// Undo is recorded once the server has accepted the move, so a failed send
// never leaves an undo entry behind. Undo puts every face back exactly as
// it was - suggestions, verification and all - from any tab (AUDIT.md H1,
// 2026-12-26; it used to just send the faces back to the person they came
// from, which only round-tripped from the Unassigned tab).
assignPerson(inputName, api_key, personExists){
  const faceIds = this.props.get_unique_list(this.props.face_id)
  const n = faceIds.length
  // Where these faces are coming FROM - the source-side count delta, and
  // the gallery undo shows them in again.
  const priorPersonId = this.sourceCountDelta(faceIds).id
  const sourceDeltas = (ids) => [this.sourceCountDelta(ids), ...this.extraSourceDeltas(ids)]
  const targetDelta = (personId, ids) => ({ id: personId, num_faces: ids.length, num_unverified_faces: ids.length })
  const facesText = (count) => count === 1 ? 'the face' : `${count} faces`

  // tokens: the undo_token of each request that moved these faces, in order.
  const recordUndo = (targetPersonId, ids, forwardDeltas, tokens) => {
    const undoTokens = tokens.filter(Boolean)
    if (!this.props.onRecordUndo || undoTokens.length === 0) return
    this.props.onRecordUndo({
      kind: 'assign_to_person',
      label: `Sent ${ids.length} face${ids.length === 1 ? '' : 's'} to ${inputName}`,
      faceIds: ids,
      undoTokens,
      context: { priorPersonId, targetPersonId },
      forwardDeltas,
    })
  }
  const putBack = (ids, appliedDeltas, message) => {
    if (appliedDeltas.length && this.props.updatePersonCounts) this.props.updatePersonCounts(negateDeltas(appliedDeltas))
    this.props.onRestoreFaces && this.props.onRestoreFaces(ids)
    this.props.onApiError && this.props.onApiError(message)
  }

  this.setState({visible: false})

  if (personExists){
    const forwardDeltas = [...sourceDeltas(faceIds), targetDelta(api_key, faceIds)]
    this.props.updatePersonCounts && this.props.updatePersonCounts(forwardDeltas)
    sendFacesToPerson(faceIds, api_key)
      .then(reply => recordUndo(api_key, faceIds, forwardDeltas, [reply && reply.undo_token]))
      .catch(error => {
        console.warn('Send to other person failed:', error?.message || error)
        // The server's reason when it gave one (e.g. that person has since
        // been merged into someone else, in another tab).
        const reason = error?.response?.data?.error
        const back = `${n === 1 ? "It's" : "They're"} back in the grid`
        putBack(faceIds, forwardDeltas, reason
          ? `Couldn't send ${facesText(n)} to "${inputName}": ${reason} ${back}.`
          : `Couldn't send ${facesText(n)} to "${inputName}". ${back} - please try again.`)
      })
  }else{
    // face_to_new_person creates the person from face_id and assigns that
    // one face; the rest of the selection follows in one bulk request.
    const rest = faceIds.filter(faceId => faceId !== this.props.face_id)
    createPersonFromFace(this.props.face_id, inputName)
      .then(response => {
        if (!response.data.success) throw new Error('face_to_new_person did not report success')
        const newId = response.data.new_id
        // updatePersonList sets the new person's counts outright, so only
        // the source side needs a delta. The target delta in forwardDeltas
        // exists so undo/redo has something symmetric to negate/reapply.
        this.props.updatePersonList(inputName, newId, n)
        this.props.updatePersonCounts && this.props.updatePersonCounts(sourceDeltas(faceIds))
        const forwardDeltas = [...sourceDeltas(faceIds), targetDelta(newId, faceIds)]
        // Undo moves the faces back, and the server hides the now-empty new
        // person and deletes them a day later (picasaScreen.jsx's
        // hideUndonePeople); redo brings them back.
        const firstToken = response.data.undo_token
        if (rest.length === 0) return recordUndo(newId, faceIds, forwardDeltas, [firstToken])
        return sendFacesToPerson(rest, newId)
          .then(reply => recordUndo(newId, faceIds, forwardDeltas, [firstToken, reply && reply.undo_token]))
          .catch(error => {
            console.warn('Send to new person failed:', error?.message || error)
            putBack(rest, [...sourceDeltas(rest), targetDelta(newId, rest)],
              `Created "${inputName}" with one face, but couldn't move the other ${rest.length === 1 ? 'one' : rest.length}. ${rest.length === 1 ? "It's" : "They're"} back in the grid - please try again.`)
            // The one face that did move can still be undone.
            const first = [this.props.face_id]
            recordUndo(newId, first, [...sourceDeltas(first), targetDelta(newId, first)], [firstToken])
          })
      })
      .catch(error => {
        console.warn('Create new person failed:', error?.message || error)
        // The server explains a refused name (blank, too long, or already
        // taken - e.g. by a person hidden from the list).
        const reason = error?.response?.status === 400 && error.response.data?.error
        const back = `${n === 1 ? 'The face is' : 'The faces are'} back in the grid`
        putBack(faceIds, [], reason
          ? `Couldn't create new person "${inputName}": ${reason} ${back}.`
          : `Couldn't create new person "${inputName}". ${back} - please try again.`)
      })
  }
  this.props.setInvisible()
}

onChange(event){
  // Every keystroke changes which rows exist, so the highlight goes back to
  // the top one - a stale index could otherwise point past the end of the
  // shrunken list (AUDIT.md M7).
  this.setState({filterValue: event.target.value, listOrder: 0})
}

// Enter acts on exactly the highlighted row - a person, or the explicit
// "Create" row - never on the raw typed text by itself (AUDIT.md M7:
// with a stale highlight, Enter used to create a new person named after
// whatever partial text was in the box).
keyPress(event){
  if (event.key !== 'Enter') return
  const rows = searchRows(this.props.peopleOptions, this.state.filterValue)
  const row = rows[Math.min(this.state.listOrder, rows.length - 1)]
  if (!row) return
  this.chooseRow(row)
}

chooseRow(row){
  this.setState({visible: false})
  if (row.create){
    this.assignPerson(row.text, -1, false)
  }else{
    this.assignPerson(row.text, row.api_key, true)
  }
}

keyDown(event){

  if (event.key === "Escape"){
    // Stop this from bubbling further - when this box is mounted inside
    // the full-size image modal (R hotkey there - see gallery.jsx),
    // react-modal's own content <div> has its own onKeyDown that also
    // reacts to Escape (ModalPortal.js) and closes the *whole* modal.
    // Without this, Escape here both cancelled edit mode (below) AND
    // closed the modal a beat later via that ancestor handler - per the
    // user, Escape here should only back out of "send to other person"
    // and leave the larger image open.
    event.stopPropagation()
    event.target.blur()
    this.setState({visible: false})
    // Backs the tile all the way out of "send to other person" mode
    // (LazyImage.cancelOtherAssignment reverts state.type to its
    // original prop value) rather than just closing the option list -
    // in contexts where this select is always shown regardless of type
    // (the ignore tab), there's no mode to back out of, so this is a
    // harmless no-op there and closing the list is all Escape does.
    this.props.onCancel && this.props.onCancel()
    return
  }

  const rows = searchRows(this.props.peopleOptions, this.state.filterValue)

  if (event.key === "ArrowDown"){
    this.setState({listOrder: Math.min(rows.length - 1, this.state.listOrder + 1)});
  }
  if (event.key === "ArrowUp"){
    this.setState({listOrder: Math.max(0, this.state.listOrder - 1)} ) ;
  }
}


blur(){
  setTimeout(() => {  
    this.setState({visible: false});
  }, 200);
}

makeSearchListNew(){

  const rows = searchRows(this.props.peopleOptions, this.state.filterValue)
  const optionList = rows.map((row, index) => {
    const className = (index === this.state.listOrder ? 'selected item' : 'item') + (row.create ? ' createItem' : '')
    return (
      <div className={className} key={row.key} role='option' onClick={() => this.chooseRow(row)}>
        {row.create ? <span>Create new person "<strong>{row.text}</strong>"</span> : <span>{row.text}</span>}
      </div>
    )
  })

  // Portaled straight onto document.body rather than nested in the tile
  // (its old spot, inside .person_select) - a bumped z-index alone
  // didn't fix tiles in lower rows visually ducking under a sibling
  // tile's own trigger box, which means some ancestor along the way was
  // trapping it inside its own stacking context (position:absolute +
  // z-index only wins against *siblings sharing that same context* - it
  // can't escape one). Portaling out to the body sidesteps needing to
  // find/fix that ancestor: this is now a direct child of <body>, in the
  // same top-level stacking context as everything else, positioned with
  // real viewport coordinates (position:fixed off wrapperRef's
  // getBoundingClientRect() - see updateMenuPosition) instead of
  // relying on being laid out relative to its old DOM parent.
  const menuStyle = this.state.menuRect ? {
    position: 'fixed',
    left: this.state.menuRect.left,
    width: this.state.menuRect.width,
    ...(this.state.openUpward
      ? { bottom: this.state.menuRect.bottom }
      : { top: this.state.menuRect.top }),
  } : { display: 'none' }

  return(

    <div className="ui active visible search selection dropdown person_select" ref={this.wrapperRef}>
      <input
        className='search'
        type='text'
        defaultValue=''
        autoFocus
        ref={this.focusRef}
        onClick={() => {
          this.setState({visible: true})
          this.updateMenuPosition()
        }}
        onBlur={() => {this.blur()}}
        onKeyDown={(e)=>{this.keyDown(e)} }
        onChange={(e)=>{this.onChange(e)}}
        onKeyPress={(e) => this.keyPress(e)}
      />

      {createPortal(
        <div
          className={`personSelectMenu ${this.state.visible ? 'visible' : ''}`}
          style={menuStyle}
          role="listbox"
        >
          {optionList}
        </div>,
        document.body
      )}
    </div>
  )


}


  makeChange(){
    if (this.state.loaded){
      return(
        this.makeSearchListNew()
      )
    }else{

      return (

          <form>
          <input type='text' className='ui active visible search selection dropdown person_select' onClick={()=>this.setState({loaded: true}) }/>
          </form>
      )
    }
  }


  render(){
    return(
      <span className='person_select'>
      {this.makeChange()}
      </span>
    )
  }

}

export default MutableSelect