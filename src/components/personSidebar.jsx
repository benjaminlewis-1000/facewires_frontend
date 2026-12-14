import React from 'react';
import { useContextMenu, Menu, Item } from 'react-contexify';
import 'react-contexify/ReactContexify.css';
// import Person from './person'

const SIDEBAR_PERSON_MENU_ID = 'menu-person-sidebar';

// Applies the "Confirm from" media filter (imageScreen.jsx) to a
// video/image-split count pair, falling back to the unfiltered base count
// when a split field is missing (shouldn't happen post-2026-09-18, but
// cheap insurance) or the filter is 'all'/unset. Shared by passesFilter
// (deciding who shows in the sidebar at all) and the row renderers
// (deciding what number to display), so both always agree.
function filteredCount(base, video, image, mediaFilter){
  if (!mediaFilter || mediaFilter === 'all') return base
  return mediaFilter === 'video' ? (video ?? base) : (image ?? base)
}

// Functional wrapper to leverage react-contexify's hook cleanly inside
// the class component below (same pattern as lazyImg.jsx). Shares one
// Menu across every sidebar entry - which person the "Rename" item acts
// on is passed through as show()'s props and read back in the Item's
// onClick, rather than mounting a Menu per row.
function SidebarPersonContextWrapper({ id, name, children }) {
  const { show } = useContextMenu({ id: SIDEBAR_PERSON_MENU_ID });

  function handleContextMenu(event) {
    show({ event, props: { id, name } });
  }

  return (
    <span onContextMenu={handleContextMenu} style={{ display: 'contents' }}>
      {children}
    </span>
  );
}

// update parent from child:
// https://www.codeproject.com/Tips/1215984/Update-State-of-a-Component-from-Another-in-React
class PersonSidebar extends React.Component {

  constructor(props) {
    super(props);
    // console.log(props)
    var default_url = this.props.people.find(element =>element.person_name === "_NO_FACE_ASSIGNED_" || element.person_name === 'Unassigned');
    // this.props.setSource(default_url.url)
    this.state = {
      personSelected: -100,
      // Stable id of the selected person, tracked alongside the
      // display-position `personSelected` index - see componentDidUpdate,
      // which needs id (not position) to reliably tell whether the
      // selection survived a `people` array change, since removing
      // someone from the list (e.g. a merge) shifts everyone after them
      // to a different index.
      personSelectedId: default_url.id,
    }

    this.props.setSource('person', default_url.url, default_url.id, -100)
  }

  handleClick(index, url, id) {
    // console.log(index, url)
    this.props.setSource('person', url, id, index)
    this.setState({ personSelected: index, personSelectedId: id })
  }

  // Subordinate ".ignore" row ("Flagged for review") - same underlying
  // person/id/index as .ignore's own row (it's a filtered view of
  // .ignore's faces, not a different person), so local selection
  // tracking stays in sync the same way a normal click would. Actually
  // switching into that filtered view is handled by the parent
  // (onSelectReviewFlagged), since it needs to flip a flag ImageScreen's
  // fetch reads - see picasaScreen.jsx.
  handleReviewFlaggedClick(index, id) {
    this.props.onSelectReviewFlagged && this.props.onSelectReviewFlagged()
    this.setState({ personSelected: index, personSelectedId: id })
  }

  // Same idea, for the "Flagged & unverified" subordinate row - see
  // makeReviewFlaggedUnverifiedRow below.
  handleReviewFlaggedUnverifiedClick(index, id) {
    this.props.onSelectReviewFlaggedUnverified && this.props.onSelectReviewFlaggedUnverified()
    this.setState({ personSelected: index, personSelectedId: id })
  }

  // .ignore's "Flagged, lost proposal" subordinate row (2026-11-10) - see
  // makeReviewFlaggedNoProposalRow below.
  handleReviewFlaggedNoProposalClick(index, id) {
    this.props.onSelectReviewFlaggedNoProposal && this.props.onSelectReviewFlaggedNoProposal()
    this.setState({ personSelected: index, personSelectedId: id })
  }

  // Same filtering logic used by render(), but returned as data so
  // componentDidUpdate can check whether the current selection survived
  // a toggle change without having to duplicate the filter conditions.
  // applyFilter=false returns every entry in display order (Unassigned
  // pinned first, then the rest), regardless of the unlabeled/unverified
  // toggles - used by componentDidUpdate to walk "who comes next" even
  // for entries the current filter is hiding.
  getFilteredEntries(applyFilter = true) {
    const people = this.props.people
    const only_unlabeled = this.props.unlabeled
    const only_unverified = this.props.only_unverified

    const myData = [].concat(people)
    myData.sort()
    const found_idx = myData.findIndex(element => element.person_name === "_NO_FACE_ASSIGNED_" || element.person_name === 'Unassigned')

    const passesFilter = (value) => {
      if (!applyFilter) return true
      // Unassigned's "unverified" count is really num_blanks (every
      // still-undeclared face, not per-face validation progress - see
      // PersonListView's BLANK_FACE_NAME special case) - it was never a
      // meaningful "verify" target. Hidden entirely here in favor of the
      // total-unverified-count label render() shows in its place - see
      // totalUnverified().
      if (only_unverified && (value.person_name === "_NO_FACE_ASSIGNED_" || value.person_name === 'Unassigned')) return false
      if (only_unlabeled){
        // Filter-aware version of the old flat "num_possibilities === 0"
        // check - per the user's own request (2026-09-22), a person with
        // candidates overall but none matching the active "Confirm from"
        // filter should hide too, not show a "(0)" row. .ignore gets the
        // same carve-out as the num_unverified_faces check below: its main
        // count can hit 0 under the filter while "Flagged for review"
        // still has something to show, and that row lives under this same
        // .ignore entry (see render()'s flatMap) - hiding .ignore here
        // would take the subordinate row down with it.
        const mainCount = filteredCount(value.num_possibilities, value.num_possibilities_video, value.num_possibilities_image, this.props.possMediaFilter)
        const flaggedCount = filteredCount(value.num_review_flagged, value.num_review_flagged_video, value.num_review_flagged_image, this.props.possMediaFilter)
        // Same carve-out reasoning as the .ignore/flaggedCount one above,
        // extended to its "Flagged, lost proposal" audit row (2026-11-10) -
        // it lives under this same .ignore entry (see render()'s flatMap),
        // so hiding .ignore here would take the subordinate row down with
        // it even though that row has something real to show. (Unassigned's
        // own equivalent row was removed 2026-11-12 - its population is
        // just part of the main count now, so no carve-out is needed there
        // any more.)
        const hasNoProposalRow = value.person_name === '.ignore' && (value.num_review_flagged_no_proposal || 0) > 0
        // "Ignore review" guesses (2026-11-16) - a person with no normal
        // proposed candidates should still show up if a flagged .ignore
        // face's next-best guess (poss_ident2) points at them. Applies to
        // every person, unlike the .ignore-only carve-outs above. Forced
        // to 0 while the "Show ignore review" toggle (picasaScreen.jsx)
        // is off, per the user's explicit request - a person kept visible
        // only by a count that's currently hidden from view everywhere
        // else in the sidebar/gallery would be a confusing "(0)" row with
        // no visible reason to be there.
        const ignoreReviewCount = this.props.showIgnoreReview
          ? filteredCount(value.num_ignore_review || 0, value.num_ignore_review_video, value.num_ignore_review_image, this.props.possMediaFilter)
          : 0
        if (mainCount === 0 && ignoreReviewCount === 0 &&
            !(value.person_name === '.ignore' && flaggedCount > 0) && !hasNoProposalRow) return false
      }
      // .ignore's own num_unverified_faces already excludes flagged faces
      // (backend partition - see PersonListView) - without this carve-out,
      // .ignore would vanish from the sidebar entirely (subordinate row
      // included) the moment every one of its unverified faces happened
      // to be a flagged one, even though there's still something to
      // review via "Flagged & unverified". Same reasoning as the
      // mobile_review_hidden real-person regression fixed for the
      // face_poss partition (see IgnoreReviewFlaggedPartitionTests'
      // test_real_person_still_shows_a_mobile_review_hidden_candidate).
      if (only_unverified && value.num_unverified_faces === 0 &&
          !(value.person_name === '.ignore' && (value.num_review_flagged_unverified || 0) > 0)) return false
      return true
    }

    const entries = []
    if (found_idx !== -1 && passesFilter(myData[found_idx])){
      entries.push({ index: -100, value: myData[found_idx] })
    }
    for (const [index, value] of myData.entries()) {
      if (index === found_idx) continue
      if (!passesFilter(value)) continue
      entries.push({ index, value })
    }
    return entries
  }

  componentDidUpdate(prevProps) {
    if (this.props.unlabeled === prevProps.unlabeled &&
        this.props.only_unverified === prevProps.only_unverified &&
        this.props.people === prevProps.people &&
        this.props.possMediaFilter === prevProps.possMediaFilter){
      return
    }

    // Identity check by id (not array position) - a person's index shifts
    // whenever someone earlier in the list is removed entirely (e.g. a
    // merge), which would otherwise make this spuriously match a
    // different person who happens to now sit at the old index. -100
    // (Unassigned) is a fixed sentinel rather than a real position, so
    // it's still safe to compare directly.
    const isSelected = (e) => this.state.personSelected === -100 ? e.index === -100 : e.value.id === this.state.personSelectedId
    const entries = this.getFilteredEntries()
    const stillPresent = entries.some(isSelected)
    if (stillPresent) return

    // The current selection was filtered out (typically: it was the last
    // person left under the current toggle, and finishing their last face
    // just dropped them out of the list). Rather than defaulting back to
    // the top of the sidebar, walk forward from where the selection was in
    // the full (unfiltered) display order and land on the next person who
    // still passes the current filter - wrapping around to the top only if
    // nothing further down qualifies.
    if (entries.length > 0){
      const displayOrder = this.getFilteredEntries(false)
      const prevPos = displayOrder.findIndex(isSelected)
      const stillVisible = new Set(entries.map(e => e.index === -100 ? -100 : e.value.id))

      let next = null
      if (prevPos !== -1){
        for (let step = 1; step <= displayOrder.length; step++){
          const candidate = displayOrder[(prevPos + step) % displayOrder.length]
          const candidateKey = candidate.index === -100 ? -100 : candidate.value.id
          if (stillVisible.has(candidateKey)){
            next = candidate
            break
          }
        }
      }
      // Previously-selected person no longer appears anywhere (e.g. was
      // removed rather than just filtered) - fall back to the first
      // visible entry, same as before this change.
      if (!next) next = entries[0]

      this.props.setSource('person', next.value.url, next.value.id, next.index)
      this.setState({ personSelected: next.index, personSelectedId: next.value.id })
    }
  }

  makePerson(value, index, selected, unverified, unlabeled) {
    var className = selected ? 'click-state' : 'base-state'; // this.state.id === this.props.personSelected ? 'click-state' : 'base-state';
    // console.log(this.state.id, this.props.personSelected)

    var namePart = value.person_name
    var countText = ""
    // Every count field this branch shows other than num_faces
    // (num_possibilities/num_unverified_faces/num_ignore_review) is a
    // zeroed placeholder, not a real 0, until picasaScreen.jsx's full
    // counts fetch completes - see its own countsLoaded prop comment.
    // The plain num_faces branch (the trailing `else` below) is NEVER a
    // placeholder - fetchPeopleNamesOnly's fast pass already provides the
    // real value for that one.
    var countIsPlaceholder = !this.props.countsLoaded && (unlabeled || value.person_name === "Unassigned" || unverified)
    // Always make the Unassigned person show the num_possibilities.
    // The other switches change values according to the toggles
    // at the top of the screen -- "only unlabeled faces" and
    // "only unverified faces" respectively
    if (unlabeled || value.person_name === "Unassigned"){
      // While "Only Unlabeled Faces" is on and imageScreen.jsx's
      // "Confirm from" filter is set to something other than "Both" -
      // show every row's real image/video split (PersonListView's
      // num_possibilities_video/num_possibilities_image, kept live
      // across every confirm/reject/flag action by gallery.jsx's
      // buildCountDeltas the same way num_possibilities itself already
      // is) instead of the unfiltered total. Applies to every person
      // row, not just the one currently selected/being reviewed - the
      // filter reflects "how many of each person's candidates are
      // photos vs video," which is meaningful to see across the whole
      // list even before you've clicked into any one of them.
      const showMediaSplit = unlabeled && this.props.possMediaFilter && this.props.possMediaFilter !== 'all'
      let possibilityCount = value.num_possibilities
      // Forced to 0 while "Show ignore review" is off (see passesFilter's
      // own matching check above) - keeps the row's label plain instead
      // of showing a "| N" count for a group that's currently hidden.
      let ignoreReviewCount = this.props.showIgnoreReview ? (value.num_ignore_review || 0) : 0
      if (showMediaSplit){
        possibilityCount = this.props.possMediaFilter === 'video'
          ? (value.num_possibilities_video ?? value.num_possibilities)
          : (value.num_possibilities_image ?? value.num_possibilities)
        if (this.props.showIgnoreReview){
          ignoreReviewCount = this.props.possMediaFilter === 'video'
            ? (value.num_ignore_review_video ?? ignoreReviewCount)
            : (value.num_ignore_review_image ?? ignoreReviewCount)
        }
      }
      // "Ignore review" guesses (2026-11-16): a flagged .ignore face whose
      // classifier-ranked next-best guess is this person, surfaced directly
      // in their own gallery rather than .ignore's anonymous queue - see
      // gallery.jsx's divider between the two groups. Only shown as a split
      // when there's actually something to split, so most rows keep the
      // plain single-number look they've always had.
      countText = ignoreReviewCount > 0
        ? `${possibilityCount} | ${ignoreReviewCount}`
        : `${possibilityCount}`
    }else if (unverified){
      countText = `${value.num_unverified_faces}`
    }else{
      countText = `${value.num_faces}`
    }
    return(
      <SidebarPersonContextWrapper key={index} id={value.id} name={value.person_name}>
        <button
          className={className}
          onClick = {() =>  this.handleClick(index, value.url, value.id)  }
          onDrop = {() => {console.log("Dropped on me!")}}
        >
          {namePart}   <span className={countIsPlaceholder ? 'sidebarCountPlaceholder' : ''}>({countText})</span>
        </button>
      </SidebarPersonContextWrapper>
    );
  }
  // Subordinate row directly under ".ignore" - a filtered view of
  // .ignore's own possible-match faces (Face.mobile_review_hidden=True,
  // set by the mobile app's ignore-review flow when a candidate was
  // looked at but not confirmed as .ignore outright - "might actually be
  // someone"). Not a real Person, so it piggybacks on .ignore's own
  // id/index rather than getting its own sidebar entry in `people`.
  makeReviewFlaggedRow(ignoreValue, ignoreIndex) {
    const selected = this.props.reviewFlaggedOnly
    // Same media-filter split the main rows already apply (2026-09-22,
    // per the user's own request) - this row is its own separate
    // candidate pool from .ignore's main count, so it needs the same
    // treatment applied separately rather than inheriting .ignore's own
    // displayed number.
    const count = filteredCount(
      ignoreValue.num_review_flagged || 0,
      ignoreValue.num_review_flagged_video,
      ignoreValue.num_review_flagged_image,
      this.props.possMediaFilter
    )
    var className = (selected ? 'click-state' : 'base-state') + ' sidebarSubordinate'
    return (
      <button
        key={`${ignoreIndex}-flagged`}
        className={className}
        onClick={() => this.handleReviewFlaggedClick(ignoreIndex, ignoreValue.id)}
      >
        {`↳ Flagged for review   (${count})`}
      </button>
    )
  }
  // Verify screen's ".ignore" subordinate row - a filtered view of
  // .ignore's already-declared (declared_name, not poss_ident1), still-
  // unverified faces that were ALSO flagged at some point via the mobile
  // app's ignore-review flow. mobile_review_hidden is never cleared on
  // confirm (see CLAUDE.md), so a candidate flagged via makeReviewFlaggedRow
  // above and later manually confirmed as .ignore still carries it here -
  // this is the audit trail for "flagged, then confirmed as .ignore
  // anyway, but not yet verified." Complementary partition of the main
  // verify screen's own .ignore query (PersonParamView's face_declared/
  // do_only_unverified branch), same shape as makeReviewFlaggedRow's own
  // poss_ident1 partition just above.
  makeReviewFlaggedUnverifiedRow(ignoreValue, ignoreIndex) {
    const selected = this.props.reviewFlaggedUnverifiedOnly
    const count = ignoreValue.num_review_flagged_unverified || 0
    var className = (selected ? 'click-state' : 'base-state') + ' sidebarSubordinate'
    return (
      <button
        key={`${ignoreIndex}-flagged-unverified`}
        className={className}
        onClick={() => this.handleReviewFlaggedUnverifiedClick(ignoreIndex, ignoreValue.id)}
      >
        {`↳ Flagged & unverified   (${count})`}
      </button>
    )
  }
  // .ignore's "Flagged, lost proposal" subordinate row (2026-11-10): faces
  // that WERE flagged for review (mobile_review_hidden=True) but currently
  // have no poss_ident1 at all - as opposed to having been legitimately
  // reassigned to a real person, which is correct behavior and isn't
  // surfaced here (see api/views.py's `no_proposal` param). Same
  // only_unlabeled gating as makeReviewFlaggedRow, since it's the same
  // underlying poss_ident1-based view, just the complementary population.
  makeReviewFlaggedNoProposalRow(ignoreValue, ignoreIndex) {
    const selected = this.props.reviewFlaggedNoProposalOnly
    const count = ignoreValue.num_review_flagged_no_proposal || 0
    var className = (selected ? 'click-state' : 'base-state') + ' sidebarSubordinate'
    return (
      <button
        key={`${ignoreIndex}-flagged-no-proposal`}
        className={className}
        onClick={() => this.handleReviewFlaggedNoProposalClick(ignoreIndex, ignoreValue.id)}
      >
        {`↳ Flagged, lost proposal   (${count})`}
      </button>
    )
  }
  // Total unverified-faces count across every real person, for the
  // "Only Unverified Faces" screen's non-clickable header label (replaces
  // the Unassigned row there - see getFilteredEntries' passesFilter).
  // Excludes Unassigned itself, whose num_unverified_faces is really
  // num_blanks (every still-undeclared face) rather than actual
  // verification progress - including it would inflate this "how much
  // is left to verify" number with faces that were never part of the
  // verify workflow to begin with.
  totalUnverified() {
    return (this.props.people || [])
      .filter(p => p.person_name !== "_NO_FACE_ASSIGNED_" && p.person_name !== 'Unassigned')
      .reduce((sum, p) => sum + (p.num_unverified_faces || 0), 0)
  }
  //

  render() {
    var only_unlabeled = this.props.unlabeled
    var only_unverified = this.props.only_unverified

    // Both filters hide anyone whose relevant count is 0 (getFilteredEntries'
    // passesFilter) - while counts_fetched is still false, EVERY count other
    // than num_faces is a zeroed placeholder (picasaScreen.jsx), so this
    // view can show an empty or badly-incomplete list for a few seconds
    // right after the fast names-only pass renders, before anyone's real
    // numbers have arrived. Per the user's own report (2026-12-14) after
    // seeing exactly this - an explicit notice beats a silently-empty list.
    const countsStillLoading = !this.props.countsLoaded && (only_unlabeled || only_unverified)

    const entries = this.getFilteredEntries()
    // flatMap rather than map - .ignore's row needs to expand into two
    // rows (itself plus the subordinate "Flagged for review" row right
    // under it) without disturbing every other entry's shape.
    const noSubviewActive = !this.props.reviewFlaggedOnly && !this.props.reviewFlaggedUnverifiedOnly &&
      !this.props.reviewFlaggedNoProposalOnly
    var items = entries.flatMap(({ index, value }) => {
      if (index === -100){
        const noOne = { ...value, person_name: 'Unassigned' }
        return [this.makePerson(noOne, -100, this.state.personSelected === -100 && noSubviewActive, only_unverified, only_unlabeled)]
      }
      const rows = [this.makePerson(value, index, this.state.personSelected === index && noSubviewActive, only_unverified, only_unlabeled)]
      // "Flagged for review" only makes sense in unlabeled mode - its
      // faces are always still-undeclared (see picasaScreen.jsx's
      // reviewFlaggedOnly reset when unlabeled is turned off). "Flagged &
      // unverified" is the verify screen's own equivalent instead - same
      // underlying mobile_review_hidden flag, but against already-declared,
      // unverified faces, so it lives under only_unverified instead.
      if (value.person_name === '.ignore' && only_unlabeled){
        // Same declutter reasoning as passesFilter's own zero-hide check
        // above (2026-09-22) - don't show the row at all once nothing
        // matches the active "Confirm from" filter.
        const flaggedCount = filteredCount(
          value.num_review_flagged || 0, value.num_review_flagged_video, value.num_review_flagged_image, this.props.possMediaFilter
        )
        if (flaggedCount > 0){
          rows.push(this.makeReviewFlaggedRow(value, index))
        }
        if ((value.num_review_flagged_no_proposal || 0) > 0){
          rows.push(this.makeReviewFlaggedNoProposalRow(value, index))
        }
      }
      if (value.person_name === '.ignore' && only_unverified){
        rows.push(this.makeReviewFlaggedUnverifiedRow(value, index))
      }
      return rows
    })

    return(
      <div>
        <div
          className="sidebarList"
          id="peopleSidebar"
          // onChange = {
          //   (e) => this.props.setState(this.state.person)
          // }
         >
          {countsStillLoading && (
            <div className="sidebarCountsLoadingNotice">
              Still loading counts - this list may be incomplete for a moment.
            </div>
          )}
          {only_unverified && (
            // Non-clickable - stands in for the Unassigned row this
            // screen hides (see getFilteredEntries), since Unassigned's
            // own count isn't real verification progress.
            <div className="sidebarTotalUnverified">
              {this.totalUnverified()} unverified face{this.totalUnverified() === 1 ? '' : 's'} total
            </div>
          )}
          {items}
        </div>

        <Menu id={SIDEBAR_PERSON_MENU_ID}>
          <Item onClick={({ props }) => this.props.onRenamePerson && this.props.onRenamePerson(props.id, props.name)}>
            Rename person
          </Item>
          <Item onClick={({ props }) => this.props.onMergePerson && this.props.onMergePerson(props.id, props.name)}>
            Merge into...
          </Item>
        </Menu>
      </div>
    );
  }
}


export default PersonSidebar;
