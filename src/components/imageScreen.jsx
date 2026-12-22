import '../css/imageScreen.css';
import '../css/imageModal.css';
import axiosInstance from './axios_setup';
// import ImageObj from './imageObj';
import React from 'react';
import store from 'store';
import { LazyLoadImage } from 'react-lazy-load-image-component';
// import { LazyLoadImage, trackWindowScroll } from 'react-lazy-load-image-component';
import Gallery from './gallery'
import ErrorBoundary from './errorBoundary'
import { withRetry } from './apiRetry';
import { useContextMenu, Menu, Item } from 'react-contexify';
import 'react-contexify/ReactContexify.css';

const PERSON_NAME_MENU_ID = 'menu-person-name';

// birth_date is a plain "YYYY-MM-DD" (no time component) - parsing it
// with `new Date(iso)` treats it as UTC midnight, which can roll back a
// day once formatted in a negative-UTC-offset timezone. Pulling the
// parts out directly and handing them to a local Date (not UTC) avoids
// that entirely.
function formatBirthDate(isoDate) {
  if (!isoDate) return null
  const [y, m, d] = isoDate.split('-').map(Number)
  const date = new Date(y, m - 1, d)
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
}

// Stable reference for the "Show ignore review" toggle's off state
// (below) - gallery.jsx's componentDidUpdate rebuilds itemsRef whenever
// the ignore_review_ids prop's reference changes, so a fresh `[]`
// literal on every render would trigger that rebuild on every single
// unrelated re-render while the toggle is off, not just when it's
// actually flipped.
const EMPTY_IGNORE_REVIEW_IDS = [];

// Functional wrapper to leverage react-contexify's hook cleanly inside
// the class component below (same pattern as lazyImg.jsx).
function PersonNameContextWrapper({ children }) {
  const { show } = useContextMenu({ id: PERSON_NAME_MENU_ID });

  function handleContextMenu(event) {
    show({ event });
  }

  return (
    <span onContextMenu={handleContextMenu}>
      {children}
    </span>
  );
}

class ImageScreen extends React.Component{

  constructor(props){
    super(props);
    this.state = {
      loading_definite: true,
      loading_poss: true,
      loading: true,
      active: false,
      imagery_ids: [],
      possible_ids: [],
      access_key: store.get('access_key'),
      // Bumped whenever a face is set as a person's highlight image, so
      // the highlight <img> URL below changes and forces a real refetch
      // instead of silently reusing the browser's cached response for
      // the (otherwise identical) person id URL.
      highlightVersion: 0,
      // Folders tab only - the backend already returns imagery_ids
      // newest-first (paginate_obj_ids' directory field, order_by
      // -dateTaken), so "newest first" needs no work here and "oldest
      // first" is just that same array reversed client-side (see
      // buildScreen below) - no new API/fixture needed.
      folderSortNewestFirst: true,
      // People tab's "possible match" queue (face_poss) - which candidate
      // shows first, ranked by the classifier's own confidence
      // (weight_1). false (default) matches the backend's original
      // behavior: highest-confidence match first. Unlike Folders' own
      // sort toggle, this can't just reverse an already-loaded array
      // client-side - face_poss is paginated (FACE_PAGE_SIZE-sized
      // pages, streamed in - see _fetchPaginatedIds) precisely because a
      // queue like .ignore's can be huge, so only a subset may be loaded
      // at any moment. Toggling re-fetches from page 1 with the new
      // order instead (see toggleSortOrder/_startPossibleIdsFetch).
      possSortAscending: false,
      // Backs the per-person "ignore review" gallery group (2026-11-16) -
      // flagged .ignore faces whose classifier-ranked next-best guess
      // (poss_ident2) is this person, reviewed in their own gallery
      // instead of .ignore's anonymous queue. Fetched the same way as
      // possible_ids (face_poss), just a different field/endpoint - see
      // _startIgnoreReviewIdsFetch.
      ignore_review_ids: [],
      loading_ignore_review: true,
      // "Show ignore review" toggle lives in PicasaScreen now
      // (this.props.showIgnoreReview/onToggleShowIgnoreReview) - lifted
      // up there so PersonSidebar (ImageScreen's sibling, not its
      // parent/child) can also read it, to hide the ignore-review count
      // from the sidebar's row labels and its zero-hide filter when the
      // toggle is off. It also needs to actually survive a tab switch,
      // which keeping it local to ImageScreen never did - a different
      // conditional JSX branch in PicasaScreen.render() per tab means
      // ImageScreen unmounts/remounts on tab change, same as any other
      // tab-local state here.
      // Verify screen only - {faceId: groupId} for faces the nightly
      // face_manager.cluster_unverified_faces job grouped as visually
      // similar (PersonParamView's face_declared response, only
      // populated when only_unverified=true - see componentDidUpdate).
      // A face with no entry here is a singleton, reviewed individually
      // regardless of groupByCluster below.
      clusterGroups: {},
      // "Group by cluster" checkbox - only meaningful (and only shown)
      // alongside only_unverified; see Gallery for what this actually
      // changes about the grid.
      groupByCluster: false,
      // Face ids sourced from a video frame (PersonParamView's
      // video_face_ids, same sidecar-list pattern as cluster_groups) -
      // populated from both the face_declared and face_poss fetches
      // below (unlike cluster_groups, which is only ever returned
      // alongside face_declared+only_unverified), so this is merged
      // rather than overwritten by whichever fetch resolves second.
      // Gallery uses this to decide whether a modal image needs the
      // fast-then-accurate two-stage load.
      videoFaceIds: [],
      // {tab, api_id} the ids above were fetched for - see startFetches.
      dataFor: null,
    }

    // Bumped every time componentDidUpdate kicks off a new pair of
    // fetches. Each fetch's .then()/.catch() captures the value at
    // issue time and checks it against this on resolve - if they
    // don't match, a newer fetch has already superseded this one, so
    // the (now-stale) response is dropped instead of clobbering state
    // that a later, faster-resolving request already set correctly.
    this._fetchGeneration = 0
    // Separate counter, scoped only to the face_poss pagination chain -
    // toggleSortOrder needs to abandon/restart just that chain without
    // also invalidating the still-relevant face_declared ("definite")
    // chain that _fetchGeneration guards (see _startPossibleIdsFetch).
    this._possFetchGeneration = 0
    // Same idea, for the ignore-review fetch (_startIgnoreReviewIdsFetch) -
    // its own counter so a media-filter change can restart just this
    // chain in step with face_poss's, without touching face_declared's.
    this._ignoreReviewFetchGeneration = 0

    this.toggle_unlikely = this.toggle_unlikely.bind(this)
    this.handleCheckbox = this.handleCheckbox.bind(this)
    this.bumpHighlightVersion = this.bumpHighlightVersion.bind(this)
    this.openRename = this.openRename.bind(this)
    this.openBirthDate = this.openBirthDate.bind(this)
    this.setFolderSort = this.setFolderSort.bind(this)
    this.setSortOrder = this.setSortOrder.bind(this)
    this.setMediaFilter = this.setMediaFilter.bind(this)
    this.toggleGroupByCluster = this.toggleGroupByCluster.bind(this)
    this.mergeVideoFaceIds = this.mergeVideoFaceIds.bind(this)

    // this.ref = React.createRef();
  }

  // Fetches on first appearance too, not only when the selection changes
  // (AUDIT.md M1). Leaving for the Tools tab unmounts this component, and
  // coming back used to remount it with the same, already-selected person -
  // componentDidUpdate saw no change, nothing was fetched, and the gallery
  // stayed blank until another person was clicked.
  componentDidMount(){
    this.startFetches()
  }

  componentDidUpdate(prevProps, prevState, snapshot){

    // groupByCluster only makes sense alongside only_unverified - reset
    // it the moment that toggle turns off, so it can't survive into an
    // unrelated view and silently affect Gallery there.
    if (!this.props.only_unverified && this.state.groupByCluster){
      this.setState({groupByCluster: false})
    }

    if (this.props.api_id !== prevProps.api_id ||
        // People <-> Folders reuses this same instance; an id can be a
        // valid person id and a valid folder id at once, so a tab change
        // alone must refetch too.
        this.props.tab !== prevProps.tab ||
        this.props.unlabeled !== prevProps.unlabeled ||
        this.props.only_unverified !== prevProps.only_unverified ||
        this.props.refreshVersion !== prevProps.refreshVersion ||
        this.props.reviewFlaggedOnly !== prevProps.reviewFlaggedOnly ||
        this.props.reviewFlaggedUnverifiedOnly !== prevProps.reviewFlaggedUnverifiedOnly ||
        this.props.reviewFlaggedNoProposalOnly !== prevProps.reviewFlaggedNoProposalOnly){
      this.startFetches()
    }

  }

  // One of the three per-selection fetches (definite/face_declared, possible/
  // face_poss, ignore review) has its first page in, or failed. Marks it done
  // and clears the overall `loading` gate only once all three are - in a
  // single functional update (AUDIT.md M8). This used to set its own flag and
  // then read the other two off this.state; when two replies landed before
  // React applied the first one's update, each saw the other as still
  // loading, nobody cleared `loading`, and the gallery stayed blank.
  markFetchDone(flag){
    this.setState(prevState => {
      const next = { ...prevState, [flag]: false }
      return {
        [flag]: false,
        loading: next.loading_definite || next.loading_poss || next.loading_ignore_review,
      }
    })
  }

  // Starts the fetches for the current selection, abandoning any older
  // in-flight ones (see _fetchGeneration). A null api_id means nothing is
  // selected yet (e.g. the Folders tab before its sidebar picks the first
  // folder) - nothing to fetch, and the gallery stays empty until there is.
  startFetches(){
    // Which selection the ids in state belong to - render only shows the
    // gallery when this matches the current props (see buildScreen).
    const dataFor = { tab: this.props.tab, api_id: this.props.api_id }
    if (this.props.api_id === null || this.props.api_id === undefined){
      ++this._fetchGeneration
      this.setState({loading: true, dataFor, imagery_ids: [], possible_ids: [], ignore_review_ids: []})
      return
    }
    const generation = ++this._fetchGeneration
    const debugTag = `[ImageScreen ${this.props.api_id}]`
    this.setState({loading: true, dataFor})
    this.setState({loading_definite: true})
    this.setState({loading_poss: true})
    this.setState({loading_ignore_review: true})
    // Clear out the previous person's ids immediately, rather than
    // leaving them in state until the new fetches resolve - without
    // this, if the "possible" fetch below finishes before "definite"
    // does, loading flips to false and Gallery mounts using whichever
    // stale imagery_ids happens to still be sitting in state from
    // the last person, producing a gallery that mixes both people's
    // images.
    this.setState({imagery_ids: [], possible_ids: [], ignore_review_ids: [], clusterGroups: {}, videoFaceIds: []})

    if (this.props.tab === 'People'){
      var req_type = 'face_declared'
      // var api_id = this.props.api_id_person
      //face_declared', 'face_poss
    }else if (this.props.tab === 'Folders'){
      req_type = 'directory'
      // api_id = this.props.api_id_folder
    }else{
      console.log(debugTag, "Invalid state")
    }

    var imagery_url = ''
    // reviewFlaggedOnly faces are always still-undeclared (blank
    // declared_name) by definition, same as the unlabeled toggle -
    // skip the "definite"/face_declared fetch the same way, or it'd
    // pull in .ignore's already-declared faces too.
    if (! ((this.props.unlabeled || this.props.reviewFlaggedOnly) && this.props.tab === "People") || this.props.tab !== 'People' || this.props.api_id === this.props.unassigned_person_id) {
      imagery_url = store.get('api_url') + '/paginate_obj_ids/' + this.props.api_id + '/' + req_type
      this._fetchPaginatedIds(imagery_url, {
        only_unverified: this.props.only_unverified,
        // Verify screen's ".ignore" subordinate row ("Flagged &
        // unverified") - see picasaScreen.jsx's
        // reviewFlaggedUnverifiedOnly. Harmless to always include;
        // the backend only honors it for the .ignore person, and
        // only alongside only_unverified=true (PersonParamView's
        // face_declared/do_only_unverified branch).
        ...(this.props.reviewFlaggedUnverifiedOnly ? { flagged: true } : {}),
      }, () => this._fetchGeneration, generation, 1,
        (pageData, isFirstPage) => {
          this.setState(prevState => ({
            imagery_ids: isFirstPage ? pageData.id_list : [...prevState.imagery_ids, ...pageData.id_list],
            clusterGroups: isFirstPage
              ? (pageData.cluster_groups || {})
              : { ...prevState.clusterGroups, ...(pageData.cluster_groups || {}) },
          }))
          this.mergeVideoFaceIds(pageData.video_face_ids)
          if (isFirstPage) this.markFetchDone('loading_definite')
        },
        (e, isFirstPage) => {
          console.error(debugTag, `GET (definite) FAILED${isFirstPage ? ' - loading state will stay stuck without this' : ' (background page - already-shown results are unaffected)'}`, e)
          // A later background page failing just stops the stream
          // silently - whatever already loaded stays visible/usable,
          // no error state needed for a mid-stream trickle glitch.
          if (isFirstPage) this.markFetchDone('loading_definite')
        }
      )
    }else{
      this.setState({imagery_ids: []});
      this.markFetchDone('loading_definite')
    }

    // reviewFlaggedUnverifiedOnly only ever coexists with only_unverified
    // (see picasaScreen.jsx's setToggle) so !this.props.only_unverified
    // already covers it, but this view genuinely has no possible-match
    // concept either way.
    if (this.props.tab === 'People' && !this.props.only_unverified){
      this._startPossibleIdsFetch(true)
      this._startIgnoreReviewIdsFetch(true)
    }
    else{
      // No "possible"/"ignore review" concept outside the People tab
      // (e.g. Folders), and the "verify unverified faces" gallery
      // (only_unverified) deliberately excludes possible/unlabeled
      // matches too - it should show only the person's already-assigned
      // faces that still need verifying, not proposed matches tacked on
      // the end. Nothing async to wait on here either way.
      this.setState({possible_ids: [], ignore_review_ids: []})
      this.markFetchDone('loading_poss')
      this.markFetchDone('loading_ignore_review')
    }
  }

  // Fetches face_poss from page 1, ordered by the classifier's weight_1
  // confidence (ascending/descending per state.possSortAscending - see
  // toggleSortOrder). Shared by componentDidUpdate's person/tab-switch
  // trigger (isInitialLoad=true, which also owns the loading_poss/loading
  // flip) and toggleSortOrder itself (isInitialLoad=false - the gallery's
  // already showing, so there's no overall loading gate to flip, just a
  // fresh possible_ids list to stream back in with the new order).
  //
  // Uses its own generation counter (_possFetchGeneration), separate from
  // the shared _fetchGeneration face_declared/directory use - toggling
  // sort order needs to abandon/restart only this chain, without also
  // invalidating the still-relevant, unrelated face_declared chain.
  // `mediaFilterOverride`, when passed, is used instead of
  // this.props.possMediaFilter - needed because setMediaFilter calls
  // this synchronously right after telling PicasaScreen (its parent) to
  // update that prop, and a parent's setState doesn't land in this.props
  // until the next render - reading this.props.possMediaFilter in that
  // same tick would still see the OLD value. Same class of bug as an
  // earlier session fix in picasaScreen.jsx's Google Photos poll -
  // passing the intended value explicitly sidesteps it entirely.
  _startPossibleIdsFetch(isInitialLoad, mediaFilterOverride){
    const possGeneration = ++this._possFetchGeneration
    const debugTag = `[ImageScreen ${this.props.api_id}]`
    const mediaFilter = mediaFilterOverride !== undefined ? mediaFilterOverride : this.props.possMediaFilter
    const imagery_url = store.get('api_url') + '/paginate_obj_ids/' + this.props.api_id + '/face_poss'
    this._fetchPaginatedIds(imagery_url, {
      ...(this.props.reviewFlaggedOnly ? { flagged: true } : {}),
      // .ignore's "Flagged, lost proposal" subordinate row (2026-11-10) -
      // see picasaScreen.jsx's reviewFlaggedNoProposalOnly. Needs `flagged`
      // too (the backend's `no_proposal` override only applies alongside
      // it - see PersonParamView's face_poss branch), harmless alongside
      // reviewFlaggedOnly's own `flagged: true` above since the two are
      // mutually exclusive in practice.
      ...(this.props.reviewFlaggedNoProposalOnly ? { flagged: true, no_proposal: true } : {}),
      order: this.state.possSortAscending ? 'asc' : 'desc',
      media: mediaFilter,
    }, () => this._possFetchGeneration, possGeneration, 1,
      (pageData, isFirstPage) => {
        this.setState(prevState => ({
          possible_ids: isFirstPage ? pageData.id_list : [...prevState.possible_ids, ...pageData.id_list],
        }))
        this.mergeVideoFaceIds(pageData.video_face_ids)
        if (isFirstPage && isInitialLoad) this.markFetchDone('loading_poss')
      },
      (e, isFirstPage) => {
        console.error(debugTag, `GET (possible) FAILED${isFirstPage ? ' - loading state will stay stuck without this' : ' (background page - already-shown results are unaffected)'}`, e)
        if (isFirstPage && isInitialLoad) this.markFetchDone('loading_poss')
      }
    )
  }

  // Mirrors _startPossibleIdsFetch above, for the per-person "ignore
  // review" gallery group (2026-11-16) - flagged .ignore faces whose
  // classifier-ranked next-best guess (poss_ident2) is this person (see
  // django_picasa's PersonParamView's face_ignore_review branch). Shares
  // the same "Confirm from" media filter as face_poss (per the user's own
  // call), restarted from page 1 the same way on a filter change - see
  // setMediaFilter. No sort-order toggle of its own; the backend always
  // ranks by weight_2 descending (strongest guess first).
  _startIgnoreReviewIdsFetch(isInitialLoad, mediaFilterOverride){
    const generation = ++this._ignoreReviewFetchGeneration
    const debugTag = `[ImageScreen ${this.props.api_id}]`
    const mediaFilter = mediaFilterOverride !== undefined ? mediaFilterOverride : this.props.possMediaFilter
    const imagery_url = store.get('api_url') + '/paginate_obj_ids/' + this.props.api_id + '/face_ignore_review'
    this._fetchPaginatedIds(imagery_url, {
      media: mediaFilter,
    }, () => this._ignoreReviewFetchGeneration, generation, 1,
      (pageData, isFirstPage) => {
        this.setState(prevState => ({
          ignore_review_ids: isFirstPage ? pageData.id_list : [...prevState.ignore_review_ids, ...pageData.id_list],
        }))
        this.mergeVideoFaceIds(pageData.video_face_ids)
        if (isFirstPage && isInitialLoad) this.markFetchDone('loading_ignore_review')
      },
      (e, isFirstPage) => {
        console.error(debugTag, `GET (ignore review) FAILED${isFirstPage ? ' - loading state will stay stuck without this' : ' (background page - already-shown results are unaffected)'}`, e)
        if (isFirstPage && isInitialLoad) this.markFetchDone('loading_ignore_review')
      }
    )
  }

  // Sets which end of the confidence ranking shows first and restarts
  // the face_poss fetch from page 1 with the new order - can't just
  // reverse the already-loaded array client-side the way Folders' own
  // sort toggle does (setFolderSort), since face_poss is paginated and
  // only a subset may be loaded at any moment for a queue the size of
  // .ignore's. A no-op if the requested direction is already current -
  // the two-arrow control (render()) always has both arrows clickable,
  // so clicking the already-active one shouldn't refire a fetch.
  setSortOrder(ascending){
    if (ascending === this.state.possSortAscending) return
    this.setState({ possSortAscending: ascending, possible_ids: [] },
      () => this._startPossibleIdsFetch(false))
  }

  // Restricts the confirm-review queue (face_poss) to image-sourced
  // faces, video-sourced faces, or 'all' - same restart-from-page-1
  // reasoning as setSortOrder above. possMediaFilter itself is owned by
  // PicasaScreen now, not local state (see its own state comment) - the
  // sidebar's per-person count override needs to read it too, and
  // PersonSidebar is this component's sibling, not its parent/child.
  setMediaFilter(mediaFilter){
    if (mediaFilter === this.props.possMediaFilter) return
    this.props.onSetMediaFilter(mediaFilter)
    this.setState({ possible_ids: [] },
      () => this._startPossibleIdsFetch(false, mediaFilter))
    this.setState({ ignore_review_ids: [] },
      () => this._startIgnoreReviewIdsFetch(false, mediaFilter))
  }

  // Walks a paginate_obj_ids endpoint (django_picasa's PersonParamView)
  // page by page, following `has_more` until exhausted - see CLAUDE.md
  // for why: that endpoint used to always return an entire queue's worth
  // of ids in one response (all ~100k of .ignore's, for example), which
  // took several seconds to query/serialize/download/iterate before a
  // single tile could show. `onPage(pageData, isFirstPage)` fires once
  // per page as it resolves - callers flip their own loading flag off
  // after just the FIRST page rather than waiting for the whole set, so
  // Gallery mounts immediately and the rest streams in behind it as a
  // sequence of background requests (not concurrent - simpler, and there's
  // no need to race background pages against each other, since the actual
  // goal here is fast first paint, not fast total completion).
  //
  // `generation`/`getCurrentGeneration` are checked before acting on
  // EVERY page, not just the first - a generation counter (either
  // this._fetchGeneration, for face_declared/directory, or
  // this._possFetchGeneration, for face_poss - see
  // _startPossibleIdsFetch) already exists to abandon a stale in-flight
  // fetch on a person/tab switch or a sort-order toggle; without
  // checking it again on each background page here too, a switch/toggle
  // mid-load could keep appending stale pages onto the wrong list.
  // Parameterized by a getter (rather than hardcoding
  // this._fetchGeneration) specifically so face_poss can be governed by
  // its own independent counter - toggling sort order needs to restart
  // just that chain without also invalidating the still-relevant
  // face_declared chain.
  _fetchPaginatedIds(url, params, getCurrentGeneration, generation, page, onPage, onError){
    axiosInstance.get(url, { params: { ...params, page } })
      .then((response) => {
        if (generation !== getCurrentGeneration()) return
        onPage(response.data, page === 1)
        if (response.data.has_more){
          this._fetchPaginatedIds(url, params, getCurrentGeneration, generation, page + 1, onPage, onError)
        }
      })
      .catch((e) => {
        if (generation !== getCurrentGeneration()) return
        onError(e, page === 1)
      })
  }

  // face_declared and face_poss can each carry their own video_face_ids
  // (a video-sourced face can be a possible match just as easily as a
  // declared one), and the two fetches race - union onto whatever's
  // already there instead of overwriting, so whichever resolves second
  // doesn't erase ids the first one already found.
  mergeVideoFaceIds(ids){
    if (!ids || ids.length === 0) return
    this.setState(prevState => ({
      videoFaceIds: [...new Set([...prevState.videoFaceIds, ...ids])]
    }))
  }

  errorCallback(msg){
    console.log(msg)
  }
  loadCallback(msg){
    console.log("Loaded: ", msg)
  }

  createImage(index, resource_id){
      var url = store.get('api_url') + '/keyed_image/face_array/?access_key=' 
        + this.state.access_key + '&id=' + resource_id

      var img = 
        <LazyLoadImage 
          // className={this.state.active ? 'img_thumb_active': 'img_thumb'} 
          className='img_thumb' 
          src={url} 
          key={index}
          effect='blur'
          // retry={{ count: 10, delay: 2 }}
          // onError = { () => {this.errorCallback(url) } }
          // onLoad= { () => {this.loadCallback(url) } }
          // noLazyLoad={false}
          // onClick = {this.clickHandler}
          // onclick = {() console.log("Click!") }
        />
        // <Img
        //   src={url}
        //   key={index}
        // />
      return img
    }


  createUrl( resource_id){
    var url = store.get('api_url') + '/keyed_image/face_array/?access_key=' 
        + this.state.access_key + '&id=' + resource_id
    return url
  }

  // Resolves the currently-selected person by stable id rather than by
  // array position. selectedIndex is only a valid position in `people`
  // at the moment it's set - operations that remove someone from the
  // list entirely (e.g. merging a person away, or a refetch that drops
  // an emptied-out person) shift everyone after them back by one, which
  // would silently point index-based lookups at the wrong person. Only
  // meaningful on the People tab - Folders selectedIndex indexes into
  // the folder list, not `people`.
  getSelectedPerson(){
    if (this.props.tab !== 'People') return null
    if (this.props.api_id === this.props.unassigned_person_id) return null
    return this.props.people.find(p => p.id === this.props.api_id) || null
  }

  // Mirrors getSelectedPerson above, for the Folders tab - api_id holds
  // the selected Directory's id there instead of a Person's.
  getSelectedFolder(){
    if (this.props.tab !== 'Folders') return null
    return (this.props.folders || []).find(f => f.id === this.props.api_id) || null
  }

  toggle_unlikely(){
    const person = this.getSelectedPerson()
    if (!person) return
    var id_num = person.id
    var toggle_url = store.get('api_url') + '/people/' + id_num + '/toggle_further_unlikely/'
    var old_unlikely = person.further_images_unlikely

    person.further_images_unlikely = !old_unlikely
    this.setState(prevState => ({ active: !prevState.active }))

    withRetry(() => axiosInstance.put(toggle_url))
      .then(response => {})
      .catch(error => {
        console.log("Error in toggle unlikely", error)
        this.props.onApiError && this.props.onApiError("Couldn't toggle 'further images unlikely' — please try again.")
      })
  }

  handleCheckbox(e) {
    this.setState(prevState => ({ active: !prevState.active }));
  }

  bumpHighlightVersion() {
    this.setState(prevState => ({ highlightVersion: prevState.highlightVersion + 1 }))
  }

  openRename() {
    const person = this.getSelectedPerson()
    if (!person) return
    this.props.onRenamePerson && this.props.onRenamePerson(person.id, person.person_name)
  }

  openBirthDate() {
    const person = this.getSelectedPerson()
    if (!person) return
    this.props.onSetBirthDate && this.props.onSetBirthDate(person.id, person.person_name, person.birth_date)
  }

  setFolderSort(newestFirst) {
    this.setState({ folderSortNewestFirst: newestFirst })
  }

  toggleGroupByCluster() {
    this.setState(prevState => ({ groupByCluster: !prevState.groupByCluster }))
  }

  buildScreen() {
    // The header (highlight image + name + "further images unlikely"
    // checkbox) only depends on the selected person, not on whether the
    // gallery is mid-refetch - keep it rendered across toggle-triggered
    // reloads instead of blanking it out while state.loading is true.
    const selectedPerson = this.getSelectedPerson()
    const selectedFolder = this.getSelectedFolder()
    if ( selectedFolder ){
      // Folders don't have a highlight image concept (that's person-only) -
      // fall back to the same "no photo" placeholder Unassigned already
      // uses, rather than adding a second one.
      var selectedName = `${selectedFolder.top_level_name} (${selectedFolder.year})`
      var further_unlikely = false
      var highlight_img = <img src='https://peoplefacts.com/wp-content/uploads/2014/06/mystery-person.png' alt="highlight" className='highlight_img' />
    }else if ( !selectedPerson ){
      selectedName = 'Unassigned'
      further_unlikely = false
      highlight_img = <img src='https://peoplefacts.com/wp-content/uploads/2014/06/mystery-person.png' alt="highlight" className='highlight_img' />
    }else{
      further_unlikely = selectedPerson.further_images_unlikely
      this.state.active = further_unlikely
      selectedName = selectedPerson.person_name
      var id_num = selectedPerson.id
      var id_url = store.get('api_url') + '/keyed_image/face_highlight/?access_key='
        + this.state.access_key + '&id=' + id_num + '&v=' + this.state.highlightVersion
      highlight_img = <img src={id_url} className="highlight_img" alt="highlight" crossOrigin='use-credentials' />
    }

    // Backend already returns imagery_ids newest-first for the Folders
    // tab (paginate_obj_ids' directory field) - "oldest first" is just
    // that same array reversed here, not a second fetch. Slicing first
    // so this is always a fresh array reference: Gallery's
    // componentDidUpdate rebuilds itemsRef on `img_ids` reference
    // inequality (see gallery.jsx), and re-deriving this on every render
    // keeps that check meaningful instead of it silently no-op'ing on a
    // stale reversed array from a prior render.
    const folderImgIds = (this.props.tab === 'Folders' && !this.state.folderSortNewestFirst)
      ? [...this.state.imagery_ids].reverse()
      : this.state.imagery_ids

    // Only while the loaded ids belong to the current tab + selection. A
    // People <-> Folders switch re-renders this component with the new
    // props once BEFORE componentDidUpdate starts the refetch - without this
    // check, that render handed the old tab's ids to Gallery under the new
    // tab, briefly requesting ~100 wrong images.
    const dataFor = this.state.dataFor
    const dataIsCurrent = !!dataFor && dataFor.tab === this.props.tab && dataFor.api_id === this.props.api_id
    var body = null
    if (!this.state.loading && dataIsCurrent){
      // Last-resort boundary for a crash in Gallery's own render (its grid
      // and modal have their own, inner boundaries that keep its state).
      // Keyed on the selection so picking a different person also resets it.
      body = <ErrorBoundary label='The gallery' key={`${this.props.tab}-${this.props.api_id}`}>
             <Gallery
                    ref={this.props.galleryRef}
                    tab={this.props.tab}
                    poss_ids = {this.state.possible_ids}
                    ignore_review_ids={this.props.showIgnoreReview ? this.state.ignore_review_ids : EMPTY_IGNORE_REVIEW_IDS}
                    img_ids={folderImgIds}
                    people={this.props.people}
                    unassigned_person_id={this.props.unassigned_person_id}
                    ignore_person_id={this.props.ignore_person_id}
                    current_person_id={this.props.api_id}
                    ready = {this.state.loading}
                    updatePersonList={this.props.updatePersonList}
                    updatePersonCounts={this.props.updatePersonCounts}
                    unlabeled={this.props.unlabeled}
                    only_unverified={this.props.only_unverified}
                    reviewFlaggedOnly={this.props.reviewFlaggedOnly}
                    reviewFlaggedUnverifiedOnly={this.props.reviewFlaggedUnverifiedOnly}
                    reviewFlaggedNoProposalOnly={this.props.reviewFlaggedNoProposalOnly}
                    groupByCluster={this.props.only_unverified && this.state.groupByCluster}
                    clusterGroups={this.state.clusterGroups}
                    videoFaceIds={this.state.videoFaceIds}
                    onHighlightUpdated={this.bumpHighlightVersion}
                    onRecordUndo={this.props.onRecordUndo}
                  />
             </ErrorBoundary>
    }

    return(
      <div>
        <div className='screenHeader'>
          {highlight_img}
          <PersonNameContextWrapper>
            <span className='header_person_name'>{selectedName}</span>
            {selectedPerson && selectedPerson.birth_date && (
              <span className='header_person_birthday'>🎂 {formatBirthDate(selectedPerson.birth_date)}</span>
            )}
          </PersonNameContextWrapper>
          {this.props.tab === 'People' && (this.props.unlabeled || this.props.only_unverified || this.props.api_id === this.props.ignore_person_id) && (
            // Reminder for gallery.jsx's C/X/R/Q hotkeys (act on whatever's
            // currently selected, no modal needed) - same look as the
            // full-size modal's own hotkey hint (imageModal.css), centered
            // in this header instead of pinned to the bottom of an image.
            // R (send to other person) and X (unassign) apply on both the
            // unlabeled and verify ("Only Unverified Faces") screens - C
            // (confirm) and Q (send to ignore) only make sense for a still-
            // proposed candidate, so stay unlabeled-only; V (verify) is the
            // mirror image, only_unverified-only. A (verify a whole cluster,
            // gallery.jsx) only shows alongside "Group by cluster" too - own
            // local state.groupByCluster, not a prop, since only ImageScreen
            // itself owns that checkbox. The Delete hint only
            // applies while viewing the .ignore person itself (gallery.jsx's
            // Delete-key handler checks current_person_id ===
            // ignore_person_id) - it's the one hotkey here not gated on
            // either toggle, so it can show alone (viewing .ignore normally)
            // or alongside the rest (viewing .ignore's own unlabeled tab).
            <div className='headerHotkeyHint'>
              {this.props.unlabeled && <span><kbd>C</kbd> Confirm</span>}
              {(this.props.unlabeled || this.props.only_unverified) && <span><kbd>X</kbd> Unassign</span>}
              {(this.props.unlabeled || this.props.only_unverified) && <span><kbd>R</kbd> Other person</span>}
              {this.props.unlabeled && <span><kbd>Q</kbd> Ignore</span>}
              {this.props.only_unverified && <span><kbd>V</kbd> Verify</span>}
              {this.props.only_unverified && this.state.groupByCluster && <span><kbd>A</kbd> Verify cluster</span>}
              {this.props.api_id === this.props.ignore_person_id && <span><kbd>Delete</kbd> Hard ignore</span>}
            </div>
          )}
          {selectedFolder ? (
            // Single button, alternating direction each click - matches
            // the backend's default order_by('-dateTaken') when newest
            // ("newest first"), just that same id list reversed
            // client-side when not (see buildScreen). Sits in the same
            // slot as the People-tab controls below (the sort toggle /
            // "Further Images Unlikely" checkbox) - only one of the three
            // is ever relevant for a given tab/toggle combination, so
            // they share one spot rather than stacking up floated
            // elements in an already-crowded header.
            <button
              className='folderSortToggle'
              onClick={() => this.setFolderSort(!this.state.folderSortNewestFirst)}
            >
              <span className='sortArrowGlyph'>{this.state.folderSortNewestFirst ? '↓' : '↑'}</span>
              {this.state.folderSortNewestFirst ? 'Newest first' : 'Oldest first'}
            </button>
          ) : this.props.tab === 'People' && this.props.unlabeled ? (
            // Sets which end of the classifier's weight_1 confidence
            // ranking shows first for this person's possible-match queue
            // (face_poss) - only where that ranking is actually being
            // reviewed (the "Only Unlabeled Faces" toggle), per the
            // user's own call (2026-09-16) - a normal person's default
            // gallery also fetches face_poss, but isn't the review flow
            // this ordering matters for. Takes over this slot from
            // "Further Images Unlikely" below (already known-dead UI on
            // this tab per CLAUDE.md) rather than adding a fourth floated
            // element to an already-crowded header.
            //
            // Single button whose icon flips between a "sort descending"
            // and "sort ascending" glyph (three bars + an arrow, the
            // standard sort-direction convention) rather than two
            // separate always-visible arrows - per the user's own
            // follow-up (2026-09-17).
            <button
              className='possSortToggleIcon'
              onClick={() => this.setSortOrder(!this.state.possSortAscending)}
              title={this.state.possSortAscending ? 'Lowest confidence first (click for highest first)' : 'Highest confidence first (click for lowest first)'}
            >
              {this.state.possSortAscending ? (
                // Ascending: bars grow top-to-bottom, arrow points up.
                <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
                  <line x1="3" y1="6" x2="8" y2="6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                  <line x1="3" y1="11" x2="12" y2="11" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                  <line x1="3" y1="16" x2="16" y2="16" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                  <line x1="20" y1="19" x2="20" y2="5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                  <polyline points="16,9 20,5 24,9" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              ) : (
                // Descending (default): bars shrink top-to-bottom, arrow points down.
                <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
                  <line x1="3" y1="6" x2="16" y2="6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                  <line x1="3" y1="11" x2="12" y2="11" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                  <line x1="3" y1="16" x2="8" y2="16" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                  <line x1="20" y1="5" x2="20" y2="19" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                  <polyline points="16,15 20,19 24,15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              )}
            </button>
          ) : (
            <span className='no_classify_checkbox'>
                &emsp;&emsp;&emsp;
                <input type="checkbox"
                    checked={this.state.active}
                    onClick={this.toggle_unlikely}
                    onChange={this.handleCheckbox}>
                </input>
                &nbsp;
                Further Images Unlikely
            </span>
          )}
          {this.props.tab === 'People' && this.props.only_unverified && (
            // Groups this person's unverified faces by
            // Face.verification_cluster_group (see gallery.jsx) instead
            // of showing them individually - a nightly job pre-clusters
            // visually similar faces so a whole batch can be reviewed at
            // once. Only meaningful/shown on the verify screen.
            <label className='groupByClusterToggle'>
              <input type="checkbox"
                  checked={this.state.groupByCluster}
                  onChange={this.toggleGroupByCluster}>
              </input>
              &nbsp;
              Group by cluster
            </label>
          )}
          {this.props.tab === 'People' && !this.props.only_unverified && this.state.ignore_review_ids.length > 0 && (
            // Lets the user hide the "ignore review" section (flagged
            // .ignore faces whose next-best guess is this person -
            // gallery.jsx's divider) without losing the underlying fetch -
            // see buildScreen's ignore_review_ids prop pass below. Only
            // shown when there's actually something to toggle, same
            // declutter reasoning as this file's other conditional rows.
            <label className='groupByClusterToggle'>
              <input type="checkbox"
                  checked={this.props.showIgnoreReview}
                  onChange={this.props.onToggleShowIgnoreReview}>
              </input>
              &nbsp;
              Show ignore review ({this.state.ignore_review_ids.length})
            </label>
          )}

        </div>

        {this.props.tab === 'People' && this.props.unlabeled && (
          // Restricts the confirm-review queue (face_poss) to image-
          // sourced faces, video-sourced faces, or both - own dedicated
          // row rather than squeezing a third control into .screenHeader
          // (already tight with the hotkey hints + sort icon), per the
          // user's own call (2026-09-18). Only shown alongside the sort
          // icon above, in the same "Only Unlabeled Faces" review view.
          <div className='possMediaFilterBar'>
            <span className='possMediaFilterLabel'>Confirm from:</span>
            {[
              { value: 'all', label: 'Both' },
              { value: 'image', label: 'Images only' },
              { value: 'video', label: 'Video only' },
            ].map(option => (
              <button
                key={option.value}
                className={'possMediaFilterOption' + (this.props.possMediaFilter === option.value ? ' possMediaFilterOptionActive' : '')}
                onClick={() => this.setMediaFilter(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
        )}

        <Menu id={PERSON_NAME_MENU_ID}>
          <Item onClick={this.openRename}>
            Rename person
          </Item>
          <Item onClick={this.openBirthDate}>
            {selectedPerson && selectedPerson.birth_date ? 'Edit birthday' : 'Set birthday'}
          </Item>
        </Menu>

        {body}
      </div>
    );
  }
  // handleChange(event) {
  //   this.setState({
  //     media: event.target.value
  //   });
  // }
  
  // componentDidMount() {
  //   console.log("mount")
  //   window.scrollTo(0, 0)
  // }
  // componentDidUpdate(prevProps, prevState, snapshot) {
  //   window.scrollTo(0, 0) // Scrolls the whole window...
  //   // From https://stackoverflow.com/questions/45719909/scroll-to-bottom-of-an-overflowing-div-in-react
  //   const objDiv = document.getElementById('imageFieldScreen');
  //   objDiv.scrollTop = 0;
    
  //   if (prevState.urls !== this.props.urls){
  //     this.setState({
  //       urls: this.props.urls
  //     })
  //   }
  // }
  
  // componentDidUpdate() {
  //       // I was not using an li but may work to keep your div scrolled to the bottom as li's are getting pushed to the div
  //       const objDiv = document.getElementById('imageField');
  //       objDiv.scrollTop = objDiv.scrollHeight;
  //     }
  
  render(){
    return(
      this.buildScreen()
    ); 
  }
}

export default ImageScreen
