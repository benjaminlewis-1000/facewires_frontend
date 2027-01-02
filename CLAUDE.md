# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

FaceWires — a React frontend for a Picasa-style face-tagging/review tool. Users browse photo folders or
detected "people," and assign/confirm/reject face detections against people via a Django REST backend
(`picasa.exploretheworld.tech/api`). SSO/auth is handled by an external Authelia instance, not by this app.

## Workflow preferences

**Remote Control sessions:** when the user is driving this session via Remote Control (not typing
directly at this terminal), propose code changes and get explicit approval before making them —
don't edit/write files autonomously. This applies to any code change, not just git commits.

## Commands

```bash
npm start      # Vite dev server on port 3000 (also used inside Docker via docker-compose)
npm run build  # Vite production build
npm run serve  # Preview the production build
npm test       # Vitest, single run (jsdom + React Testing Library)
npm run test:watch
```

**Tests (added 2026-12-20):** Vitest, configured in `vite.config.js`'s `test` block. Tests live next to their source as `src/**/*.test.{js,jsx}`; shared setup is in `src/test/setup.js`. API calls are faked with `src/test/mockApi.js` (axios-mock-adapter on the shared `axiosInstance`), so no test hits the real backend. Run them inside the dev container, since the host `node_modules` is root-owned and stale: `docker exec picasa_frontend_dev sh -c 'cd /app && npm test'`. **`Dockerfile.prod` runs `npm test` before `npm run build`, so a failing test blocks a prod deploy.** Every bug fix should come with a regression test. No lint script is configured; don't invent commands that aren't in `package.json`.

Open audit findings are tracked in `AUDIT.md` (local-only, git-excluded via `.git/info/exclude`; never commit it).

The repo also ships a legacy `webpack.config.js` / babel setup. It is not wired into any npm script and is
not part of the current build; Vite (`vite.config.js`) is the real build tool. Treat webpack config as
vestigial unless told otherwise.

Dev runs in Docker via `docker-compose.yml` (`picasa_frontend_dev` service, host port 8092 → container
3000), bind-mounting the repo into `/app` with polling-based file watching (`CHOKIDAR_USEPOLLING`, and
`vite.config.js`'s `watch.usePolling`) — needed because the mount is a network path.

## Architecture

**Auth flow (SSO via Authelia, not a local login form):**
`App.jsx` defines routes: `/` → `MainApp` (the old `/faces` slug was dropped in b345136; `/login`
redirects to `/`), everything else redirects to Authelia SSO login (`AUTHELIA_LOGIN_URL` from
`src/config.js`), which bounces back to `/` on success. `MainApp`
(`src/components/mainApp.jsx`) calls `isLoggedIn()` (`src/components/isLoggedIn.jsx`) on mount, which pings
`/parameters/` and checks whether the response is JSON (logged in) vs HTML (redirected to a login page —
logged out). There is no username/password form in this app; `login.jsx` and `customContext.jsx` were
removed. Session state relies on cookies (`withCredentials`, `xsrfCookieName: 'csrftoken'`) set by the
Django backend/Authelia, not on tokens the frontend manages itself.

**Config duplication:** `src/config.js` and `src/components/config.js` are duplicate files (same exports:
`isDev`, `FRONTEND_URL`, `API_URL`, `AUTHELIA_LOGIN_URL`, `AUTHELIA_LOGOUT_URL`). Update both together when
changing URLs/environment logic, or consolidate them if doing a larger refactor.

**Data flow / state management:** No Redux/Context — state lives in class-component `state`, plus the
`store` package (localStorage-backed key/value) used as a poor-man's global for things like `api_url` and
`access_key`, read via `store.get(...)` throughout components rather than passed down as props everywhere.

**Component tree:**
`MainApp` → `PicasaScreen` (`picasaScreen.jsx`, the real root component) → tab switch between:
- **People tab:** `PersonSidebar` (list of tagged people) + `ImageScreen` → `Gallery` (grid of face crops)
- **Folders tab:** `FolderSidebar` (photo folders/albums by year) + `ImageScreen` → `Gallery`
- **Tools tab:** `ToolsScreen` (`toolsScreen.jsx`, added 2026-08-27) lists the real tools (`REAL_TOOLS`)
  above a divider (`.geocodeSidebarDivider`, `sidebar.css`). Below it, under a "Not built yet" label, are
  three tool ideas (`PLANNED_TOOLS`: Duplicate Finder, Batch Rename, Export Report), grayed out and not
  clickable, with what each would do as hover text (2026-12-23, per the user: keep them as visible ideas;
  they used to open mock screens with fake controls). The last tool opened is remembered across reloads
  (`store` key `tools_last_tool`, `rememberedToolId`), except Google Photos, which starts locked on every
  load. Reuses the existing `.sidebarList`/`.base-state`/`.click-state`/`.screenHeader`/`.imageScreen` classes.
  - **Fix Geocoding** (`geocodeReviewTool.jsx`, `css/geocodeReview.css`) reviews/corrects
    `find_nearest_metro()`'s offline "largest place within the nearest radius band" guess
    (`django_picasa`'s `filepopulator/geocode.py`) against each photo's precise reverse-geocoded locality
    — that heuristic sometimes disagrees with what a person would intuitively pick (e.g. a Pisa coordinate
    resolving to Livorno instead of Florence). `GeocodeCache` is keyed per-coordinate (~11m rounding), not
    per place, so the backend (`api/geocode_views.py`) builds the review table by grouping on `(locality,
    country, nearest_metro_name)` — deliberately not on metro name alone, since the same metro name can be
    the *correct* pick for a totally different, unrelated locality elsewhere. `GET /api/geocode_review/`
    returns those groups (validated-last) plus `{total, validated}` metrics; `PATCH
    /api/geocode_review/action/` either validates a group's current pick as-is or corrects it to a
    different place — resolved first against the offline `major_places.csv` gazetteer, falling back to a
    live Nominatim forward-geocode (`resolve_named_place()`) for anything not in that curated list (a
    smaller hometown, a national park, a landmark) — applied to every `GeocodeCache` row in the group, with
    `nearest_metro_distance_km` recomputed per-row via haversine. Two new `GeocodeCache` fields,
    `metro_validated`/`metro_override`, record this without changing `nearest_metro_name`/
    `nearest_metro_distance_km`'s shape — a corrected value is indistinguishable from an algorithm-produced
    one unless something explicitly checks `metro_override`. `GET /api/geocode_review/search_places/` backs
    the frontend's type-ahead over the same gazetteer. Both `run_geocoding_backfill()` (only ever processes
    previously-uncached coordinates) and this feature were written/deployed together — a manual correction
    here is permanent, not at risk of being silently overwritten by the next scheduled backfill run.
    "X of Y validated" is counted from the rows on screen, the way the server counts it, so it moves with
    each action; and a correction that gives a row the same (locality, country, metro) as another row merges
    the two, as the server now groups them (`applyGroupChange`; 2027-01-02, AUDIT.md L8/L17).

`PicasaScreen` fetches the full people list (`/person_list/`) and folder list (`/folder_list/`) on mount,
paginating through DRF-style `{results, next, count}` responses via `compile_api_list` +
`mapWithConcurrency` (`concurrencyPool.jsx`) to fetch remaining pages in parallel (capped at
`PAGINATION_CONCURRENCY = 5`) rather than serially following `next`.

`Gallery` (`gallery.jsx`) is the core interaction surface: a virtualized (`react-window`) grid of `LazyImage` tiles
(`lazyImg.jsx`), single/shift/ctrl-click multi-select, double-click to open a full-size modal, and bulk
face operations (`close_unassigned`, `close_ignored`, `close_assigned`, `confirm_proposed`, `verify_face`,
`flag_for_review` — added 2026-09-16, see below) sent via `PATCH /faces/bulk_operation/`.
**Since 2026-12-25 the server does the work before it replies** (django_picasa_dev
`api/bulk_faces.py`; it used to queue it and reply at once) and the reply is the outcome:
`{applied: [{id, before, after}], skipped: [{id, reason}], undo_token}` (`undo_token`: see
"Undo/redo" below). `faceActions.js`'s
`bulkFaceOperation` sends bulk requests one at a time in the order made (so an action and
its undo, or C then R, reach the server in order), with a 60s timeout, axios-retry off and a
`request_id` reused across `withRetry`'s tries (a retry after a lost reply gets the original
reply back). `gallery.jsx`'s `runBulkOperation`: tiles hide and counts move immediately; on
failure both are put back and a notice says so; faces the server skipped (changed since the
gallery loaded them) stay hidden but their count changes are taken back, with a notice.
Undo is recorded only after the server replies. Keyboard
shortcuts: `Delete` closes ignored faces (when on the `.ignore`/unassigned person tab), `Shift+R` closes
assigned faces.

**Correction to the 2026-08-26 virtualization note below**: "there was never real backend pagination to
preserve" stopped being true on 2026-09-15 — `ImageScreen` now streams `face_declared`/`face_poss` in
pages again (see the "Stream large face galleries" entry near the bottom of "Currently in progress/open"),
specifically to fix slow first-paint on huge queues like `.ignore`'s ~100k faces. `gallery.jsx` itself
still needed zero changes for this — react-window and `buildItems()`'s reference-based rebuild already
handled a growing `itemsRef` correctly.

**Special people:** two person records have magic names and are treated specially throughout
(`picasaScreen.jsx`, `personSidebar.jsx`, `gallery.jsx`): `_NO_FACE_ASSIGNED_`/`Unassigned` (faces not yet
attributed to anyone) and `.ignore` (faces marked to be excluded). Their ids are looked up by name at
startup and threaded through as `unassigned_person_id` / `ignore_person_id` props.

**API layer:** `axios_setup.jsx` creates a shared axios instance (`baseURL` from `store.get('api_url')`,
`withCredentials`, CSRF header wiring, `axios-retry` with 3 retries) used everywhere as `axiosInstance`.
`apiRetry.jsx` (`withRetry`) is a separate, app-level retry wrapper used around mutating calls (e.g. the
bulk face operation in `gallery.jsx`) — it retries only on network errors or 5xx, not on 4xx, with
increasing backoff (bulk face calls turn axios-retry off per request, so `withRetry` is the
only layer there - see the bulk_operation note below). Don't conflate the two: `axios-retry` covers transient transport retries at the HTTP
client level, `withRetry` covers "surface an error to the user after a few tries" at the call-site level.

**Routing:** `react-router-dom` v5 (`Switch`/`Route`/`Redirect`), not v6 — don't introduce v6 APIs
(`Routes`, `element` prop, etc.).

**Undo/redo (real undo since 2026-12-26, AUDIT.md H1):** `picasaScreen.jsx` owns a plain
in-memory undo/redo stack (`state.undoStack`/`undoPointer`, capped at 20 entries, never
persisted to `store`/localStorage - the user only needs fairly immediate undo, and the server
refuses bundles more than a day old anyway). **Every** face action is recorded, one entry per
user action (never one per face): all six bulk actions (`gallery.jsx`'s `runBulkOperation`) and
"send to other person", including to a newly created person (`mutableSelect.jsx`'s
`assignPerson`), via an `onRecordUndo` prop threaded the same route as
`updatePersonCounts`/`onApiError`. A record is `{kind, label, faceIds, undoTokens, context,
forwardDeltas}`; it's only recorded once the server has replied, and only if the reply carries
an `undo_token` (none means no face changed).
- **How it works:** `bulk_operation` and `face_to_new_person` return `undo_token`, a
  server-signed bundle of each changed face's full review state before the action and the
  columns it changed (django_picasa_dev `api/bulk_faces.py`). Undo/redo send the record's tokens
  to `PATCH /faces/restore/` (`faceActions.js`'s `restoreFaceState`, `direction: 'undo'|'redo'`),
  which puts each face back exactly as it was - **only if its whole review state is still what
  the action left** (undo) or found (redo). Anything changed since, in any review column (the
  phone app verified it, the classifier re-suggested it, it was deleted, or the person to
  restore was deleted), is left alone and comes back under `skipped`. The old undo fired some
  other action as the "reverse" (send to ignore was undone with a hard ignore, confirm with
  "remove from person") and damaged faces - proven by django_picasa_dev's
  `api/tests/test_undo_reversals.py`, which now passes.
- `stepUndoHistory` (behind `performUndo`/`performRedo`): counts move straight away and are put
  back if the request fails (the server does a whole undo in one transaction, so a failure means
  nothing changed; a refusal - too old, not valid - shows the server's reason). Skipped faces
  don't reappear/disappear, a warning notice says how many, and the sidebar counts are re-read
  from the server after `UNDO_RECOUNT_DELAY_MS` (30s - the server caches the people list for 25s).
- **Ctrl+Z pressed while a face action is still on its way** (before its reply has put it on
  the stack - the common "undo that mistaken keypress" case) waits for it
  (`faceActions.js`'s `faceRequestsInFlight`/`whenFaceRequestsSettle`) and then undoes *that*
  action, not the one before it; if nothing got recorded meanwhile (it failed or changed
  nothing) the press is dropped. Two quick presses undo two steps, in order.
- Undo/redo requests share `faceActions.js`'s one-at-a-time queue with every face action
  (`createPersonFromFace` too), so an undo always reaches the server after what it undoes.
- Undoing a send to a **new** person moves the faces back, and the server hides the now-empty
  person (`Person.remove_after`) and deletes them a day later, so the name is free again. Its
  restore reply lists them in `hidden_people`; `picasaScreen.jsx`'s `hideUndonePeople` drops
  them from `state.people` (left in, the person search would offer the hidden person for that
  name instead of "Create new person", and the server refuses a send to a hidden person) and
  keeps their row on the record; a redo (`unhideRedonePeople`) puts it back. The server refuses
  that redo if someone else has taken the name meanwhile.
- **Merges are on the same stack** (since 2026-12-29): a record of `kind: 'merge'` holds counts
  (`faceCount`), not face ids, and goes through `stepMergeHistory` - see "Merge into…" below.
- **So are Rotation Review commits** (since 2026-12-31): `kind: 'rotation'`, holding
  `imageCount` and the committed rows plus how each tile was staged; goes through
  `stepRotationHistory` - see "Rotation Review" below.
- Toolbar buttons + Ctrl+Z/Ctrl+Y live in `tabular_menu.jsx`/`picasaScreen.jsx`; undoing/redoing
  more than `BULK_CONFIRM_THRESHOLD` (10) faces (or images) asks for confirmation first.

**Known stale/inconsistent spots** (don't "fix" silently without confirming — some may be work in
progress): `README.md` is unmodified Create React App boilerplate and doesn't reflect the Vite/Docker
setup actually used. (This note used to also flag `src/index.jsx` for `ReactDOM.render`/hardcoded
`api_url` — both already fixed as of 2026-08-27; `index.jsx` uses `createRoot` and `API_URL` from
`config.js`.)

## Project context (carried over from a chat session)

FaceWires — React 18 / Vite SPA frontend for a Django REST Framework +
PostgreSQL backend ("picasa"), running in Docker. Migrated from Create
React App to Vite, and from JWT auth to Authelia OIDC + Django
session-cookie auth.

- Dev frontend: https://facewire_dev.exploretheworld.tech (container
  picasa_frontend_dev, port 8092)
- Prod frontend: https://facewire.exploretheworld.tech (container
  picasa_frontend, port 8081)
- Backend API: https://picasa.exploretheworld.tech/api

**Two separate host checkouts of this same repo, same as the backend's
`django_picasa`/`django_picasa_dev` split** — dev at
`/home/benjamin/git_repos/dev_facewire` (branch `vite_upgrade` during
active development), prod at `/home/benjamin/git_repos/facewires_frontend`
(tracks `master`). `docker-compose.yml` defines both services
(`picasa_frontend_dev` / `picasa_frontend`) in one file that's checked
into git and thus identical in both checkouts — `build: context: .`
resolves relative to wherever the file actually lives, so which service
you run from which directory is what determines dev vs prod, not the
file contents. Dev bind-mounts source into a live `vite` dev server
(`Dockerfile`, `npm start`); prod has no bind mount at all and instead
builds a static bundle baked into the image (`Dockerfile.prod`: multi-stage
`vite build` → serve `dist/` with the `serve` npm package on port 3000/8081).
**A prod deploy is: merge to `master` and push, `git pull` inside the
`facewires_frontend` checkout, then `docker-compose up -d --build
picasa_frontend` from there** — there is no automatic deploy-on-push.

As of 2026-08-27: the backend (`django_picasa`, `master`, container
`picasa_api`) had already been fully migrated to Authelia/session-cookie
auth and CORS for a while — but the frontend prod checkout was still
running the *original* pre-migration Create React App app (Node 13, PM2,
the old JWT login form) until this date, since `vite_upgrade` had never
been merged to `master` before. A prior note here claiming "both
migrations are complete... on prod" was wrong for the frontend half of
that sentence — worth remembering next time prod and dev seem to disagree
about something: check which commit prod is actually on before assuming
its behavior, don't assume this file's history describes what's live.

### Bugs fixed this migration (for context, not to redo)
- mainApp.jsx was missing a config.js import, causing SSO checks to
  hang silently — fixed.
- Django's CORS regex didn't allow underscores in subdomains
  (facewire_dev), causing an infinite Authelia redirect loop — fixed.
- axios wasn't sending the X-CSRFToken header on cross-subdomain
  PATCH/POST requests (axios's cross-origin XSRF default) — fixed by
  adding `withXSRFToken: true` to the axios instance.
- Removed dead JWT-era code (axios-auth-refresh, token polling) now
  that auth is cookie/session based via Authelia.
- Added a withRetry helper (src/components/apiRetry.js) with an
  error banner for API write calls that can transiently fail.
- Fixed direct-state-mutation bugs, memoized gallery image rendering
  (React.memo/PureComponent + stabilized onClick + shared
  get_unique_list callback instead of passing the full imgsSelected
  array to every thumbnail).
- Deleted dead files: pcScreenTest.jsx, login.jsx, customContext.jsx.

### Currently in progress / open
- Added (2026-08-27): prev/next paging through the full-size modal on the
  Folders tab (`gallery.jsx`). `state.modalItemIndex` tracks the open
  image's position in `this.itemsRef` (set from `itemsRef.findIndex(...)`
  when the modal opens via double-click); `showAdjacentModalImage(delta)`
  walks it by ±1 and rebuilds the modal URL via a new `buildModalUrl(id)`
  helper (factored out of the same face_source-vs-full_big logic the
  double-click handler already had). Wired to on-screen prev/next buttons
  (`.modalNavButton`, `imageModal.css`) and the Left/Right arrow keys while
  the modal is open, both disabled/no-op at the folder's first/last image.
  Folders-tab only, gated on `this.props.tab === 'Folders'` - the People
  tab's modal is unaffected. While touching `_handleKeyDown` for the arrow
  keys, also closed a gap the earlier Folders-tab context-menu/row-button
  fix (below) had missed: the `Delete`/`Shift+R` keyboard shortcuts
  (`close_ignored`/`close_assigned`) were still live on the Folders tab
  too, same face-vs-ImageFile-id risk, now suppressed there the same way.
- Fixed (2026-08-27): the Folders tab showed random, unrelated people's
  face crops instead of photo thumbnails, and its header always read
  "Unassigned". Root cause: `paginate_obj_ids/{folder_id}/directory`
  (backend) returns **`ImageFile` ids**, not `Face` ids — but `Gallery`
  unconditionally built every tile's image URL as `/keyed_image/
  face_array/?id=<id>` (`Face.objects.get(id=id_key)`), so on the Folders
  tab an `ImageFile` id got fed straight into a `Face` lookup and returned
  whatever unrelated face happened to share that number. Fixed by making
  `Gallery` tab-aware (`Gallery` now takes a `tab` prop, threaded from
  `ImageScreen`): on the Folders tab it uses `full_small` instead (a
  pre-generated 100x100 thumbnail matching `.img_thumb`'s own 100px
  display width exactly, no live PIL resize needed), and the double-click
  full-size modal uses `full_big` instead of `face_source`.
  Header fix: `getSelectedFolder()` (mirrors `getSelectedPerson()`) looks
  up the selected folder from a newly-threaded `folders` prop
  (`PicasaScreen` → `ImageScreen`, wasn't passed before at all) and shows
  `"{top_level_name} ({year})"`.
  **Also disabled, not just cosmetic**: the right-click context menu
  (Remove from person, Send to ignore, Verify face, etc.) and the
  Confirm/Verify row-action button were *also* unconditionally active on
  folder tiles before this fix, and every one of those calls a
  face-specific bulk operation with what's actually an `ImageFile` id -
  a real (if rare) risk of silently misapplying an action to an unrelated
  `Face` row. Both are now suppressed via `isFolderTile`/`getRowButtonMode`
  checking `props.tab === 'Folders'` (confirmed via headless test: no
  `.contexify` element appears on right-click, no `.rowConfirmButton`
  renders). The "Further Images Unlikely" checkbox and "Rename person"
  context menu in `ImageScreen`'s header are still shown on the Folders
  tab too (pre-existing, not part of what was reported) - both already
  no-op safely (`toggle_unlikely`/`openRename` guard on `getSelectedPerson()`
  being null) but are dead/confusing UI there; worth the same treatment
  later if it comes up.
- Fixed (2026-08-27): a brand-new person created via one tile's "send to
  other person" search (`MutableSelect.assignPerson`'s no-existing-match
  path, `face_to_new_person`) didn't show up as an option in any *other*
  tile's search until a full page refresh. Cause: `Gallery`'s
  `peopleOptions` (what `MutableSelect` actually searches/filters) was
  built once in the constructor from `this.props.people` and never
  rebuilt - `PicasaScreen.updatePersonList` correctly appended the new
  person to `state.people` (confirmed already correct - the sidebar count
  updated fine), but that updated prop never made it into Gallery's own
  `state.peopleOptions`. Fixed by pulling the build logic into
  `buildPeopleOptions(people)` and calling it again from
  `componentDidUpdate` - but only when `people.length` actually changes,
  not on every prop update: `PicasaScreen.updatePersonCounts` creates a
  new `state.people` array (via `.map()`) on *every* bulk face action
  (confirm/ignore/verify/etc.) to update in-place count fields, without
  changing how many people there are, and rebuilding+re-sorting the full
  option list (O(people count log people count)) on every one of those -
  the single hottest action in the app - for a library with hundreds or
  thousands of people would be real, unnecessary overhead. Keying on
  length instead means the rebuild only fires on an actual add (or a
  merge removing someone), which are already rare, deliberate,
  network-round-trip-bound actions - the extra local rebuild cost is
  invisible next to that. A person being *renamed* has the same staleness
  (other tiles' dropdowns won't show the new name until remount either),
  left unfixed since it wasn't reported - would need the same treatment,
  keyed on something cheaper to detect than a full deep-compare (e.g. a
  version counter bumped by `updatePersonName`) if wanted later.
- Fixed (2026-08-27): `buildCountDeltas`'s `close_assigned` case
  (`gallery.jsx`) always credited Unassigned's sidebar count with every
  rejected face, including ones rejected as a candidate for `.ignore`
  specifically. `reject_association()` (the backend method behind the
  `proposed`/possible-match sub-case) never touches `declared_name` — a
  face with `.ignore` as a possible match already has `declared_name ===
  Unassigned`, so it was already sitting in Unassigned's count before the
  action, not newly added by it. Only the `defined` sub-case (a face
  actually declared to `.ignore`, moved to Unassigned via
  `associate_person(blank_person.id)`) is a real transition into
  Unassigned's queue. Fixed by only counting `definedCount` toward
  Unassigned when `current_person_id === ignore_person_id`, vs. the full
  `n` (both defined + proposed) for every other person, where rejecting a
  possible-match candidate is still the case this delta was originally
  written for.
- Changed (2026-08-27): the red X on the `.ignore` screen (`lazyImg.jsx`'s
  ignore-tab delete button) now fires `close_assigned` instead of
  `close_ignored`, per explicit user request. Previously it called
  `close_ignored`, which the backend (`api/views.py`'s `bulk_thread`)
  treats as promoting the face to a second, separate "hard ignore" person
  (`.realignore`) — a one-way move with no UI anywhere to review or undo
  it (`.realignore` isn't one of the special-cased sidebar names, and
  isn't in the undo/redo stack). The user wants the same behavior as the
  "no" (x) button everywhere else instead: `close_assigned` either rejects
  `.ignore` as a possible-match candidate (if the face was only a
  `proposed` suggestion) or reassigns it to Unassigned (if it was already
  declared to `.ignore`) — see `buildCountDeltas`'s `close_assigned` case
  (`gallery.jsx`), unchanged, already handles both cases correctly
  regardless of which tab triggered it. `close_ignored`/`.realignore`
  remain wired up server-side and in `buildCountDeltas` (deliberately left
  as-is, per the user - "not useful right now" but harmless) - just no
  longer reachable from this specific button. The right-click "Remove
  from person" menu item already called `close_assigned` for every tab
  including `.ignore`, so this makes the dedicated X button consistent
  with it instead of the two disagreeing.
- Fixed (2026-08-26): `PicasaScreen`'s initial load (params/people/folders fetch, all
  three fire from the constructor/`componentDidMount`) used to hang on the loading spinner
  forever instead of failing visibly, in two cases: (1) backend unreachable — `fetchAPIURL`
  used to swallow axios errors with a `console.log` and never resolve/reject the promise it
  returned, so the `await` in `compile_api_list` just hung; (2) the people list coming back
  empty (or missing the special `_NO_FACE_ASSIGNED_`/`.ignore` records) — `fetchPeopleList`
  did `resp[0].id` unconditionally, which threw inside a `.then` with no `.catch` anywhere
  in the chain, becoming a silent unhandled rejection. Fixed by having `fetchAPIURL`/
  `compile_api_list` actually reject on failure, guarding the empty/malformed-people-list
  case explicitly, and adding a `loadError` state string that all three initial fetch chains
  set on failure; `render()` shows a "Something went wrong" screen with Retry/Logout buttons
  instead of the spinner when it's set, instead of spinning indefinitely.
- Undo/redo was rebuilt 2026-12-26 (see "Undo/redo" under Architecture above). Covered by
  `src/components/undo.test.jsx` and the backend's `api/tests/test_face_undo.py`/
  `test_undo_reversals.py`, and every action's undo/redo was round-tripped against real
  production faces in rolled-back transactions before deploying - but not yet clicked through
  by hand in the browser.
- Fixed (2026-08-25): `Gallery.fetchMoreData` (gallery.jsx) used to rebuild
  `state.items` via `.concat()` on every infinite-scroll page load
  (copying the whole accumulated list each time), and `computeVisibleRows`
  used to re-filter/re-chunk that entire list on every call too — cost of
  both grew with total images loaded, so scrolling deep into a large
  gallery (or the first load of a large `.ignore` bucket) got progressively
  slower. Fixed by switching to an append-only pattern: `this.itemsRef`
  is a plain mutable array `fetchMoreData` pushes new pages onto directly
  (`state.itemsVersion`, a plain counter, is bumped alongside it purely to
  trigger a re-render — itemsRef's own identity never changes so React
  needs something else to notice). `computeVisibleRows` now only
  processes the newly-appended tail on the common path (item count grew,
  `hidden`/`columnCount` didn't) instead of recomputing from scratch;
  a real change to `hidden` (any bulk face action) or `columnCount`
  (resize) still triggers a full rebuild, since those can affect items
  already baked into the cache too. `buildCountDeltas`'s old `typeById`
  scan (built fresh from `state.items` on every bulk action) similarly
  became `this._typeById`, maintained incrementally in `fetchMoreData`
  instead. Doesn't affect correctness — same behavior as before, just not
  re-derived from scratch every time.
- Fixed (2026-08-26): the gallery grid is now virtualized (`react-window`'s
  `List`, one row of tiles per list row — `gallery.jsx`). Previously every
  loaded face tile stayed mounted as a live DOM `<img>` forever (via
  LazyImage) even once scrolled far out of view, on a `float: left`-based
  grid where hiding even one face forced the browser to re-layout every
  floated sibling after it — headless-profiled (Puppeteer, mocked backend)
  against a synthetic 6,000-item `.ignore` gallery: ~2.0s of continuous
  main-thread work on a single "send to ignore" click, ~60% of it browser
  style/layout recalculation, before this fix; ~0.86s after, with the
  layout-specific cost (`Blink.Layout.UpdateTime`) down roughly 7x. DOM
  tile count now stays flat (~100-150, viewport-bound) regardless of scroll
  depth or total dataset size, instead of growing unboundedly.
  Implementation notes for future changes to `gallery.jsx`:
  - The old "infinite scroll" (`fetchMoreData`/`itemsRef` pagination,
    100-at-a-time) is gone entirely — `ImageScreen` already fetches the
    *complete* `img_ids`/`poss_ids` array before ever mounting a `Gallery`
    (see "Architecture" above), so there was never real backend pagination
    to preserve; `buildItems()` now builds the full item list once, up
    front, and `react-window` alone decides what actually renders.
  - `.imgDiv` tiles are no longer floated — each row is a CSS grid
    (`.galleryRow`, `display: grid`, `grid-template-columns` set inline
    per row from the live-measured column count) built explicitly from
    `computeVisibleRows()`'s row grouping, with the row-action button
    (Confirm row/Verify row) as a pinned last grid cell instead of
    absolutely-positioned math.
  - Tile size and row-button width are declared once as CSS custom
    properties (`--tile-size`, `--row-button-width` in `image_tile.css`)
    and read via `getComputedStyle` (see `readSizeVars` in `gallery.jsx`)
    rather than measured off a live-rendered DOM node — single source of
    truth, and avoids a chicken-and-egg "can't size the virtualized list
    until something's already rendered" problem. If either of those two
    CSS values ever changes, nothing needs updating in `gallery.jsx` — it
    reads them live — but if a *third* tile-affecting property is ever
    added there, it needs its own custom property too, the same way.
  - Column count is still measured live (matches the container's actual
    rendered width, same as before) — but now comes from `react-window`'s
    own `onResize` callback (`handleListResize`) instead of a
    hand-rolled `ResizeObserver` + `gridRef`.
  - `hidden` faces are now filtered out of the row list entirely (not
    just CSS `display:none`'d) — closing/ignoring a face now actually
    stops it from being a DOM node at all, rather than leaving it mounted
    forever with `.hidden_img`.
  - Dropped the `trackWindowScroll`/`scrollPosition` wiring
    (`react-lazy-load-image-component`) — it existed to gate lazy-loading
    against *window* scroll position, which no longer applies now that
    the gallery scrolls in its own internal box (see below) and
    `react-window` already only mounts tiles that are in view.
    `mutableSelect.jsx` had a standing comment about working around
    "gallery-wide re-renders trackWindowScroll forces on scroll" — that
    workaround is now moot, though harmless to leave in place.
  - **User-visible change**: the gallery grid now scrolls in its own
    internal box (height = viewport minus header/menu bar, same formula
    `.infinite-scroll-component`'s old `min-height` used) instead of the
    whole page scrolling together — a deliberate tradeoff (confirmed with
    the user) since `react-window` needs to own a fixed-height scroll
    container. The sidebar/header stay fixed; only the tile grid scrolls.
  - Fixed (2026-08-27): the per-tile right-click context menu
    (`react-contexify`'s `<Menu>`, `lazyImg.jsx`) showed up offset by
    several rows/columns from the tile it was opened on, and behind other
    tiles. Same root cause and same fix as the `MutableSelect` dropdown
    fix above, just a second, independent component hitting it:
    react-contexify positions its menu with `position: fixed` computed
    from the raw click coordinates, but a `position: fixed` element's
    containing block becomes its nearest ancestor with a CSS `transform`
    if one exists (per the CSS spec) — and every tile sits inside a
    react-window row `<div>` that has exactly that
    (`transform: translateY(...)`, for virtualized row positioning).
    Fixed by wrapping the `<Menu>` in `createPortal(..., document.body)`,
    same as `MutableSelect`'s. Worth remembering for *any* future
    `position: fixed` UI added inside a gallery tile — it needs a portal
    too, for the same reason.
  - `handleRowAction` (Confirm row/Verify row) now scrolls the list back
    to row 0 (`this.listRef.current.scrollToRow({index: 0, ...})`,
    `React.createRef()` passed to `<List listRef={...}>`) right after
    firing the bulk action. Confirming/verifying is "up to and including
    this row," which hides everything from the top of the gallery through
    the clicked row — the images that used to be *below* it become the
    new top of the list, but `scrollTop` doesn't move on its own, so
    without this the user keeps looking at whatever now happens to sit at
    that same pixel offset instead of picking up where they left off.
- Bug, root-caused and fixed, **now deployed to the live production API**
  (as of 2026-09-01 - was previously fixed only on the backend's dev branch,
  see prior revisions of this file for that interim state): "Remove from
  person" (close_assigned action, gallery.jsx/lazyImg.jsx - both the
  context-menu item and the "x" reject button call
  `api_action('close_assigned', face_id)`) never actually removed the face
  from the person, in both the verify tab and the main person gallery, and
  (once undo/redo shipped) undoing a "confirm" hit the identical symptom,
  since its only reverse was calling `close_assigned` too. Root cause,
  found 2026-08-24 in the backend repo (`django_picasa_dev`,
  `backend_upgrade` branch): `close_assigned` always called
  `Face.reject_association()`, which only knows how to decline a
  *proposed* candidate (asserts the person is in the face's `poss_identN`
  list) - it was never built to unassign an already-*declared* face, which
  is what "Remove from person"/undo-of-confirm actually need. The assert
  raised every time on a declared face, silently swallowed by the backend's
  own blanket exception handler, so the PATCH always reported success while
  doing nothing. Fixed in `api/views.py`'s `bulk_thread()` (branches on
  whether `current_person_id` is a possible-match candidate vs. the face's
  actual `declared_name`) with two new regression tests - see
  `django_picasa_dev/CLAUDE.md` for the full writeup. `confirm_proposed` is
  accordingly back in the undo/redo stack (see "Undo/redo" under
  Architecture above) as of 2026-09-01.
- Watch item, fixed but hard to confirm (2026-08-29): user reported the login/initial-load
  flow was flaky - sometimes fine, sometimes an "Abort and Logout" spinner that never
  resolves until manually clicked. Root-caused to a real race in `picasaScreen.jsx`: the
  three initial fetches (parameters, people list, folder list) each used to clear `loading`
  by reading `this.state.<sibling>Fetched` directly; if two resolved close enough together
  for React to batch their setState calls, a callback could read a stale `this.state` that
  hadn't yet picked up a sibling's flag, so `loading` never cleared. Fixed (commit
  `a2b6298`, `vite_upgrade`) by having each fetch set its own flag and check the other two
  atomically via a single functional `setState(prevState => ...)` instead. Timing-dependent
  and not reliably reproducible on demand, so the user is watching for recurrence rather
  than having confirmed it's gone - don't consider this fully closed until confirmed absent
  over real usage. Since promoted to prod along with everything else through 2026-09-01
  (see the consolidated entry below); no recurrence reported so far.
- Session of 2026-08-31/2026-09-01 - a long batch of face-review-modal work, roughly in the
  order it landed. Everything through "R/X/V verify-screen hotkeys" is promoted to prod
  (both frontend `master` and `picasa_api`); the Enter hotkey (mentioned in that same bullet)
  and `confirm_proposed` back in undo/redo (last bullet below) are dev-only (`vite_upgrade`)
  as of this note - not yet promoted.
  - `axios_setup.jsx`: axios-retry given a real `retryDelay` (exponential backoff via
    `axiosRetry.exponentialDelay`, factor 1000ms) - it previously retried 3 times with
    `noDelay` (its own default), so all 3 attempts fired within milliseconds of the original
    failure, giving a slow-to-recover backend no real chance to catch up.
  - `.ignore`'s sidebar gained a subordinate "↳ Flagged for review (N)" row (unlabeled mode
    only), a filtered view of `.ignore`'s possible-match faces where
    `Face.mobile_review_hidden=True` (set by the mobile app's ignore-review flow - "looked at,
    might actually be someone"). Backend: `PersonParamView`'s `face_poss` branch gained a
    `?flagged=true` param (`django_picasa`/`api/views.py`); `PersonListView` gained a
    `num_review_flagged` count. The *default* (non-flagged) query was later also changed to
    **exclude** flagged faces, so the main `.ignore` screen and the flagged-review row are a
    true complementary partition (covered by `IgnoreReviewFlaggedPartitionTests`/
    `IgnoreReviewFlaggedCountTests` in `django_picasa`'s `api/tests.py` - the latter needs
    `TransactionTestCase`, not the usual `ApiTestCase`/`TestCase`, since `PersonListView` farms
    work out to threads on separate DB connections that can't see a plain `TestCase`'s
    rolled-back transaction).
  - The full-size modal gained: a red highlight box around the specific face under review
    (`face_source`'s new `&highlight_box=true` param, drawn 12px outside the detected box so
    the line doesn't cover the face's own edges) and the photo's capture date, bottom-left,
    formatted "December 20, 2012" (`&date=true`, both new `KeyedImageView` params in
    `django_picasa`/`api/views.py`) - the date fetch is wrapped in `withRetry` and shows
    "Date unavailable" rather than nothing on a definitive failure. Both params work for
    `face_source` (People tab) and `slideshow` (Folders tab).
  - Modal hotkeys: unified I→Q for ignore; added R ("send to other person", opens
    `MutableSelect` directly in the modal) and, later, extended R/X to the verify
    (`only_unverified`) screen too, plus a new V ("verify", `verify_face`) hotkey there.
    Fixed a real bug where Escape in the R box's search input also closed the whole modal
    (it bubbled up into react-modal's own content-div Escape handler) - now
    `event.stopPropagation()`'d. Fixed Escape not closing the modal at all unless you'd
    already clicked inside it first (react-modal's Escape handler is a React `onKeyDown` on
    the content div, not a document listener, so it needs real DOM focus - added a
    document-level Escape check in `gallery.jsx` that doesn't have that requirement). Added
    Enter to open the modal for whatever tile is currently selected (reuses
    `doubleClickHandler`).
  - The unlabeled-faces modal (originally just `.ignore`'s flagged-review sub-view) now
    auto-advances to the next unresolved face on C/X/Q/R instead of closing, and supports
    Left/Right arrow-key browsing - both since extended to the verify screen too now that V
    gives it a real "resolve and move on" action. `closeOrAdvanceModal`/
    `pageModalSkippingHidden` in `gallery.jsx` are the shared mechanics; gated on
    `unlabeled || only_unverified`.
  - `confirm_proposed` is back in the undo/redo stack (see "Undo/redo" under Architecture) -
    the `close_assigned` backend bug that excluded it is confirmed fixed and live on prod.
- **Fixed (2026-09-22): background-tab bug** - after the tab sat in the
  background for a while (laptop asleep, tab backgrounded, etc.) and the
  user came back and clicked to a different person, no images rendered,
  with no error shown anywhere. Root-caused by reading the actual code
  paths rather than guessing: `/keyed_image/...`'s `access_key` check
  turned out to be a red herring - it's `settings.RANDOM_ACCESS_KEY`, a
  static server-wide value that never expires or rotates, not tied to the
  session at all. The real cause: `MainApp.isLoggedIn()` (`mainApp.jsx`)
  only ever ran once, at mount. Any auth failure discovered later in the
  session's life - the 10-minute people-list poll, a person-switch fetch
  in `imageScreen.jsx`, a bulk action - either silently `return`ed
  (`picasaScreen.jsx`'s three initial-fetch catch blocks, each trusting a
  comment that assumed "MainApp's check will call bounceToLogin()
  momentarily" - true only for the initial-mount race) or, in
  `imageScreen.jsx`, just logged to console and cleared `loading`,
  leaving an empty gallery with no recovery except a manual reload.
  Fixed with a new shared `src/components/authRedirect.js`
  (`isAuthFailure`/`bounceToLogin`, deduplicating what used to be
  separately, inconsistently defined in `mainApp.jsx` and
  `picasaScreen.jsx`): `axios_setup.jsx`'s response interceptor now calls
  `bounceToLogin()` itself on any confirmed 401/403 (both the
  exhausted-HTML-retry-synthesized case and a plain error response),
  wherever/whenever it's discovered, not just at mount; `MainApp` also
  gained a `document.visibilitychange` listener (with matching
  `componentWillUnmount` cleanup) that re-checks the session the instant
  the tab becomes visible again, so a dead session is caught the moment
  the user returns rather than on whatever they happen to click next.
  Verified headlessly: a session that dies while backgrounded now
  produces exactly one redirect to the real Authelia login URL within
  the expected ~7s (matching the existing HTML-retry backoff), instead
  of silently failing forever.
  - **Separate, still-open question surfaced while investigating this**:
    the user reported having to fully re-authenticate (real credentials,
    not just a silent SSO bounce) roughly once a day even with Authelia's
    "remember me" checked - investigated in depth (session mostly not
    reproduced from code alone, see below) but not yet resolved. Ruled
    out via direct inspection: `picasa_api` restarts (Django sessions are
    DB-backed, `db_picasa` hasn't restarted in weeks), `authelia-redis`
    losing data (no persistent volume, but hasn't itself restarted in 3+
    weeks; `maxmemory-policy: noeviction` with only ~2MB used rules out
    eviction), `DJANGO_SECRET_KEY`/the OIDC client secret rotating
    (stable env values). Confirmed working correctly: a real fresh
    logout+login while `remember_me` was checked produced a genuine
    ~30-day Redis TTL session (`authelia-session:*`, `docker exec
    authelia-redis redis-cli TTL <key>`) - so the checkbox itself isn't
    broken. Found but unexplained: several *other* live sessions sitting
    at Authelia's un-remembered `12 hour` tier at the same time - possibly
    the PhotoVerify mobile app's own OIDC handshake (bearer-token auth,
    `api/authentication.py`'s `AutheliaOIDCAuthentication`, which likely
    never presents/honors a remember-me checkbox), possibly stale
    pre-remember-me logins - not confirmed either way. Also worth knowing
    for next time this comes up: `django_picasa`'s
    `SESSION_EXPIRE_AT_BROWSER_CLOSE = True` makes Django's *own* session
    cookie a true browser-session cookie (no `Expires`/`Max-Age` at all)
    independent of Authelia's cookie entirely - closing/restarting the
    browser itself (not just the tab) drops it regardless of Django's
    30-minute sliding `SESSION_COOKIE_AGE` or anything Authelia's
    `remember_me` does, though this alone doesn't explain a same-browser-
    session logout. Status: monitoring whether the fresh 30-day session
    holds; if the user gets logged out again before it should have
    expired, check Redis immediately after (`TTL` on the live key) to see
    whether the session vanished outright (something purged it) or a
    fresh short-TTL one silently replaced it (something re-triggered a
    non-remembered login) - that distinction is the next real diagnostic
    step, not yet done.
- **"Merge into…" in one request (2026-12-29, AUDIT.md H3/M9, plan step 4).** The sidebar's
  right-click menu (`personSidebar.jsx`; not offered on Unassigned/`.ignore`) opens
  `picasaScreen.jsx`'s `MergeModal`: pick the target, then a confirm step that says what moves
  (`GET /people/<id>/merge_preview/` -> `mergeSummary`). Merge is one
  `POST /people/<source>/merge/ {target_id}` (`faceActions.js`'s `mergePeople`, in the
  one-at-a-time face queue, `MERGE_TIMEOUT_MS` 120s, `request_id` reused across retries). On the
  server (django_picasa_dev `api/person_merge.py`), in one transaction: every face declared to
  the source moves and **stays verified or not**; the source's suggestions become the target's,
  in the same slot, still suggestions; "not the source" becomes "not the target" (except on a
  face that's now the target's); the source is hidden (`Person.remove_after`) and deleted a day
  later; the target keeps their own name/birthday/gender/photo. It used to be one
  `assign_face_to_person` PATCH per face, for the first 2,000 only, un-verifying each one and
  leaving suggestions and the empty source behind.
  - Locally (`applyMergeLocally`): the source row goes, the target's counts move by the reply's
    counts, a gallery showing the source switches to the target, one showing the target reloads,
    and the people list is re-read at once (the server drops its cached list on a merge).
    `_hiddenPersonIds` keeps a people-list page fetched before the merge from bringing the
    source back.
  - The dialog swallows key presses (window capture-phase listener) so gallery hotkeys and
    Ctrl+Z can't fire behind it; Escape closes it; it can't be closed mid-merge. A refusal shows
    the server's reason; no reply at all says the merge may or may not have happened.
  - Undo/redo: see "Undo/redo" above. Undo is `POST /people/undo_merge/ {undo_token}` (the
    bundle is ~35 bytes per face changed: 1.7MB for the biggest person, so that endpoint has its
    own 64MB body cap instead of Django's 2.5MB); faces changed since stay with the target and a
    notice says how many. Redo is a fresh merge whose reply replaces the record.
  - Measured on prod in rolled-back transactions (2026-12-29): merging the biggest person
    (33,120 faces + 14,887 suggestions) took ~15-20s, its undo ~17s, every face back exactly.
  - Tests: `merge.test.jsx`; backend `api/tests/test_person_merge.py`.
- **Gallery fixes, 2026-12-29 (AUDIT.md E9, L20, L27, L2):**
  - **Streaming big queues (E9).** `gallery.jsx`'s `buildItems` used to rebuild every tile table
    for each streamed page (O(n^2) per load). A page that only adds to the end of a group now
    builds tiles for the new ids alone (`extendItems`); tiles after the group that grew are
    renumbered (a tile's index is its itemsRef position), moved ones as new arrays. Anything
    else (a person switch, a sort/filter restart, a shrink) still rebuilds (`rebuildItems`).
    Headless Chrome, a 100,000-suggestion `.ignore` in 50 pages: 37 stalls (median 69ms, worst
    124ms) and 3.2s of script went to 1 stall and 1.6s. Tests: `galleryStreaming.test.jsx`
    compares the streamed tables against a fresh build after every page.
  - **Right-click menu by tile (L20).** `lazyImg.jsx`'s `tileMenuItems(type, ignoreTab)`: Verify
    and "Set as highlight image" only on tiles assigned to this person (on a suggested tile the
    face is Unassigned's, so the highlight went to Unassigned); no "Remove from person" in
    Unassigned's gallery; no "Send to ignore" on faces already in `.ignore` (it re-assigned them,
    dropping "verified"). A menu action goes to the whole selection, so `Gallery.actionableFaces`
    leaves those faces out of it too.
  - **An action on an unselected tile (L27)** - ✓/✗ or a menu item while other tiles were
    selected - dropped the last selected face (`get_unique_list`'s `splice(-1, 1)`).
  - **L2** (undo pointer off by one if an action landed mid-undo) can't happen any more: recorded
    actions and undos share the face request queue. The pointer update is keyed on the record
    anyway.
- Done 2026-12-26: `verify_face` is undoable like every other action - undo
  restores the face's earlier `validated`/`verification_cluster_group` from the
  undo bundle, so no separate "un-verify" endpoint was needed (see "Undo/redo"
  above).
- Fixed (2026-10-21): the Tools tab's "Server Stats" page's `CollectionCard`
  (`serverStatsTool.jsx`) now shows per-collection video counts/progress too -
  closes the gap noted here as "blocked on backend" as of 2026-10-20. Backend
  now includes `num_videos`/`num_videos_processed`/`percent_video_processed`/
  `total_video_length`/`unprocessed_video_length`/`percent_video_length_processed`/
  `num_videos_failed` on each `by_collection` entry once video-to-collection
  attribution landed. Mirrors the global section's two video bars, but only
  rendered when `c.num_videos > 0` - unlike the always-shown global section
  (which only ever renders once), most collections are still photo-only, and
  a "0 / 0 (0.00%)" pair of bars on every one of those cards would just be
  noise across a 2-3-per-row grid.
- **Tools tab: "Upload Photos"** (built 2026-09-11, backend's `api/upload_views.py`
  deployed 2026-09-10) - drag-and-drop or a file-picker button, any number of files
  at once (including a `.zip` of files), each tracked as its own independent job.
  State (`state.uploads`, an array of job objects) lives in `picasaScreen.jsx`, not
  the Upload tool component itself, for the same reason the undo/redo stack does -
  the Tools screen unmounts on tab switch, `PicasaScreen` doesn't, so an upload
  keeps running in the background regardless of which tab is showing. A small
  always-visible "Uploading N…" indicator in the menu bar (`tabular_menu.jsx`'s
  `UploadRemnant`, next to Undo/Redo) surfaces that regardless of tab too.
  - Two upload paths per the backend spec: single-shot (`POST /api/upload/`) for
    small non-video files, chunked (`init`/`chunk`/`status`/`complete`, four
    endpoints) for anything larger or any video regardless of size
    (`UPLOAD_CHUNK_THRESHOLD_BYTES`, `isVideoFile` - see `uploadActions.js`/
    `picasaScreen.jsx`'s `startUpload`). Every chunk's checksum (and the whole
    file's, for both paths) is a client-computed SHA-256 the server verifies - a
    real integrity check, not just a formality. Chunks and files up to 256MB use
    `crypto.subtle` (hardware-accelerated, but whole-buffer only); bigger files
    are hashed in 8MB pieces with `hash-wasm` (`sha256OfFile`, 2026-12-23), since
    reading a multi-GB file whole failed outright above ~2GB.
  - **Upload queue (2026-12-23, AUDIT.md E1):** files checksum one at a time, in
    the order added, and every upload request (a chunk or a small file) draws
    from one first-come, first-served budget of 6 (`UPLOAD_MAX_IN_FLIGHT`,
    `createLimiter` in `concurrencyPool.jsx`), so files go up one after another
    (the next file's checksum runs while the current one uploads) and the
    backend's 32 request threads aren't swamped. Waiting files show "Queued" and
    can be removed until their first request starts.
  - Chunks of one file still upload in parallel (the
    backend explicitly allows this - no cross-chunk locking) and retry up to 5
    times each on any failure (checksum mismatch included - could be genuine
    transit corruption, not necessarily a deterministic client bug) - deliberately
    not this app's `withRetry` helper, which skips 4xx.
  - **Resume across an actual page reload** (not just a network blip mid-session):
    `{filename, size, checksum} -> {uploadId}` for in-progress chunked uploads is
    persisted to `store` (`PENDING_UPLOADS_KEY`). Re-picking a file matching a
    stored signature calls `/status/` and sends only the still-missing chunk
    indices instead of restarting - the actual point of chunking beyond "smaller
    requests," per the backend spec. This only works if you re-select the same
    file yourself; a File object can't survive a reload on its own, and a
    single-shot upload has no partial-progress concept to resume at all.
  - Client-side extension pre-check (`hasAcceptedExtension`) rejects an obviously-
    wrong file with zero network calls, shaped identically to a server-side
    rejection so the results UI (`uploadTool.jsx`) doesn't need two code paths -
    the backend re-checks actual content regardless (a renamed `.txt` won't pass
    there either).
  - Drag-and-drop is scoped to the Upload tool's own dropzone, not a page-wide
    listener - dropping a file anywhere else in the app isn't supported.
  - No destination-sub-directory field (an earlier version of this request
    wanted one) - confirmed with the user 2026-09-11 that the backend lands
    everything in one fixed staging directory, matching the delivered spec.
  - Still not automated end-to-end: accepted files are picked up by the existing
    scheduled ingestion scan (not instant, up to ~an hour), not verified by this
    feature itself beyond the server's `201`/`207` response.
  - Follow-up fixes (2026-09-11): a real 865MB upload was failing because every
    chunk PUT/single-shot POST inherited `axiosInstance`'s global 15s timeout —
    nowhere near enough to transfer a ~25MB chunk on a slow connection, and every
    retry reused the same undersized timeout so retrying never actually helped.
    Chunk/single-shot calls now get their own 5-minute timeout, `axios-retry` is
    disabled per-request on these calls (the app's own 5-attempt retry loop in
    `picasaScreen.jsx` is now the sole retry layer — it already covers what
    axios-retry would, plus a 4xx checksum mismatch that axios-retry never
    retries), backoff is now real exponential (1s/2s/4s/8s), and one failing
    chunk no longer aborts sibling chunks mid-flight (each `mapWithConcurrency`
    worker now catches its own rejection). A second, separate bug: a `.zip`
    upload could fully succeed server-side (real synchronous unzip/validate/move
    work in `/complete/`) but still show "failed" in the UI, because
    `completeChunkedUpload()` was the one upload call left on the 15s default —
    given its own 10-minute timeout instead, with retry still disabled (retrying
    a `/complete/` call that actually succeeded just hits the backend's 409
    "already completed").
- **Tools tab: "Google Photos"** (built 2026-09-11, backend's
  `api/photos_watch_views.py`/`api/google_photos_client.py`) - a Tools-tab screen for
  tracking a small set of user-named Google Photos albums and pulling in newly-picked
  items. Deliberately semi-automatic, not automatic - researched first and confirmed
  with the user: Google removed all background/library-wide photo access in March
  2025 (`sharedAlbums.list`, `albums.share/join/etc`, and the `photoslibrary*` scopes
  all 403 now). The replacement, the Picker API, has no "what's new?" call at all -
  every sync requires the user to reopen Google's own picker UI and manually reselect
  an album's current contents; there's no way to save/reuse a selection either
  (Google's own docs: "you cannot reuse the same session"). What *is* automated:
  dedup (`GooglePhotosSyncedItem.google_media_item_id`, keyed on Google's own
  documented-stable `PickedMediaItem.id`) and download/staging - only items not
  already synced for that album get downloaded, landing in
  `GOOGLE_PHOTOS_STAGING_DIR` (a subdirectory of the existing `UPLOAD_STAGING_DIR`,
  so the existing filepopulator ingestion scan picks them up for free, same as
  Upload Photos above).
  - Setup is entirely through the app's own GUI, not `.env`/server config - per the
    user's own request, replacing an earlier version of this feature that used a
    local bootstrap script and env vars (see git history if that's ever relevant
    again). The Tools tab's "Connect Google Photos" panel has two states: paste in
    a Client ID/Secret (saved to `api.models.GooglePhotosCredential`, a singleton DB
    row - `client_secret` is write-only over the API, never echoed back by `GET
    /api/google_photos/credentials/`), then click "Connect Google Photos", a plain
    `<a href>` (not an axios call) that navigates the whole browser to
    `GET /api/google_photos/oauth/start/`. That view redirects to Google's consent
    screen; Google redirects back to `GET /api/google_photos/oauth/callback/`, which
    exchanges the code for a refresh token, stores it on the same DB row, and
    redirects the browser to the frontend's `/faces?google_photos_connected=1` (or
    `?google_photos_error=...`) - `picasaScreen.jsx`'s `componentDidMount` reads that
    param once, shows a dismissible banner regardless of which tab is active (the
    user may not land back on Tools), and cleans the URL via `replaceState`. This
    whole round trip is a real full-page browser navigation away from and back to
    the SPA, the same pattern the app's existing Authelia SSO login already uses -
    not an XHR/popup flow.
  - **One-time step still required in Google Cloud Console** before any of the
    above works (not something the app can do for you - Google requires every OAuth
    client be registered in advance):
    1. Create or reuse a project at https://console.cloud.google.com/, then under
       "APIs & Services" > "Library", enable the **Google Photos Picker API**.
    2. Under "APIs & Services" > "Credentials", create an OAuth 2.0 Client ID of
       type **"Web application"** (not "Desktop app" - a fixed server-side redirect
       needs a real registered URI, unlike a local script). Add this project's own
       callback as an authorized redirect URI, exactly:
       `https://<API_DOMAIN>/api/google_photos/oauth/callback/` (the dev/prod
       `API_DOMAIN` values are the same ones already used elsewhere - `settings.
       GOOGLE_PHOTOS_OAUTH_REDIRECT_URI` computes this from `HOST_DOMAIN`, so check
       that setting if unsure of the exact value for a given environment).
    3. Under "APIs & Services" > "OAuth consent screen", move the app from
       "Testing" to "Production". Left in Testing, Google expires every refresh
       token after 7 days unconditionally, which would mean reconnecting weekly -
       Production removes that limit. Google's console will say directly at this
       step whether `photospicker.mediaitems.readonly` requires its own
       verification review to publish; if so, that's a one-time review to get
       through, not a recurring cost.
    4. Copy the Client ID and Client Secret from that credential into the Tools
       tab's "Connect Google Photos" panel, then click "Connect Google Photos" and
       approve access with the Google account whose shared albums you want to sync.
  - State lives in `picasaScreen.jsx` (`state.photoWatches`/`photoSyncSessions`),
    not `GooglePhotosTool`'s own component state - same reasoning as Upload Photos:
    a sync means the user goes off to a separate Google Photos tab to pick items,
    and the poll loop waiting for `mediaItemsSet` needs to keep running even if the
    Tools tab itself gets switched away from meanwhile.
  - No frontend OAuth token ever touches the browser - `WatchedAlbumSessionInitView`/
    `SessionPollView`/`SessionCompleteView` proxy Google's `sessions.create`/`get`/
    `mediaItems.list` server-side; the frontend only ever sees a `picker_uri` to open
    and a `session_id` to poll/complete against its own backend.
  - Follow-up not built: no reminder/staleness surfacing (e.g. "N days since last
    synced") beyond just displaying `last_synced_at` - Google's API gives no signal
    to page against, so there's nothing to actually watch for; this would be a pure
    UI nudge if ever wanted.
  - Soft-disabled in the sidebar (2026-09-11, per the user's own call): grayed out
    behind a double-click-to-unlock-for-this-session gate. It works for a user's
    own library/fully-added albums, but a shared-and-joined-but-not-saved album
    isn't reliably searchable in Google's own picker UI — a Google-side indexing
    gap with no fix available from this app. Not removed outright since it still
    works for the cases that do apply; just not presented as a seamless, fully-
    solved feature.
- **Session of 2026-09-03 through 2026-09-18** — a long batch of fixes/features
  landed on `vite_upgrade` after the 2026-09-01 entry above and were never
  written up here until now (found via `git log`, not from a live session
  memory — check commit bodies on `dev_facewire` for full detail on any of
  these). All of it is merged to `master`/deployed to prod as of 2026-09-18
  (confirmed: `origin/master` and `origin/vite_upgrade` point at the same
  commit, and both prod checkouts — `facewires_frontend` and `django_picasa` —
  are pulled and running containers built from it).
  - **Real bug, `gallery.jsx` (0620df5, 2026-09-04)**: `Gallery` never removed
    its document `keydown` listener on unmount. Since `ImageScreen` tears down
    and remounts a fresh `Gallery` on every person switch, every previous
    instance's listener stayed attached forever — a single keypress (V/A/X/C/
    R/Delete) fired every still-live stale instance's handler at once, each
    acting on whatever `state.imgsSelected`/`props.current_person_id` was
    frozen on it when it was last navigated away from, including a real
    `bulk_operation` PATCH against the live backend. This was the actual root
    cause of faces getting verified/actioned well beyond what was visibly
    selected — worse the longer a session ran. Fixed by adding the missing
    `componentWillUnmount`. Same commit also blocks the browser's native
    Ctrl/Cmd+A while viewing an unlabeled/unverified gallery (was indistinguishable
    from the plain `a` cluster-verify hotkey).
  - **"Group by cluster" verify mode** (a128c17/20b4124/03040d8, 2026-09-04):
    new checkbox alongside "Only Unverified Faces" that groups a person's
    unverified faces by `Face.verification_cluster_group` (the nightly
    `face_manager.cluster_unverified_faces` job's per-person visual-similarity
    groups — see `django_picasa`'s CLAUDE.md) so a whole coherent batch can be
    reviewed/verified together. One cluster is always expanded (its own
    un-virtualized section above the main grid, pre-selected into
    `imgsSelected` so the existing `V`/`verify_face` call needs no new bulk-
    action code); every other cluster collapses to one representative tile
    with a remaining-count badge. `A` verifies the expanded cluster and
    auto-advances to the next one (`advanceToNextCluster`); `V` is a no-op on
    an untouched, still-fully-auto-selected cluster (forces `A` for that case)
    but works normally once the selection's been manually adjusted. Cluster
    selection lives in its own `state.clusterSelected`, fully decoupled from
    the main grid's `imgsSelected` — two real bugs came from those being the
    same state before this: clicking any other tile while a cluster was
    expanded silently wiped the cluster selection down to just that other
    face, and shift-clicking a cluster tile swept in unrelated faces via the
    main grid's global range-select. Clusters are sorted largest-first and
    carry over across a person switch.
  - **Auth/session-flakiness fixes** (e2d2bdf, 0e142d2, 9a07d2a, ac75c9e,
    2026-09-03/11): Authelia's forward-auth serves an expired session's login
    page as a plain `200 OK` HTML body, not a 401/403 — axios treated that as
    success, so `PicasaScreen`'s initial fetches tried to parse HTML as JSON
    and threw a generic error a beat before `MainApp`'s own `isLoggedIn()`
    redirect kicked in, reading to the user as "we can't log you in right
    now" / "Something went wrong" for what was just a routine re-login. Fixed
    with a response interceptor (`axios_setup.jsx`) that synthesizes a 401 for
    any 2xx response with an HTML content-type, so every existing
    `isAuthFailure()` check (401/403-based) recognizes it uniformly, plus a
    3-attempt retry-with-backoff (1s/2s/4s) before treating a stale-cookie HTML
    response as a real logout — the same request often succeeds on its own a
    moment later if Authelia was just mid-refresh. Separately, the geocode
    review tool's correct-action PATCH was pulled out of `withRetry` — the
    backend's own Nominatim call already retries internally, so a second retry
    layer here just re-triggered that wait and pushed some calls past axios's
    15s timeout, losing a specific error message (e.g. a rate-limit cooldown)
    in favor of a generic timeout.
  - **Fast/accurate two-stage video-modal loading** (cadb63e, 2026-09-09):
    `face_source` now supports `fast=true` for video-sourced faces (~<1s
    approximate frame) alongside the existing accurate endpoint (~1-2s),
    sidecar-listed per id via a `video_face_ids` field on `paginate_obj_ids`
    responses (merged from both `face_declared` and `face_poss` fetches).
    `Gallery`'s `loadModalImage` opens the modal with the fast frame
    immediately for video-sourced faces and swaps to the accurate one once it
    resolves; ordinary photo faces skip the extra request entirely. This
    `video_face_ids` list is the same one later reused (2026-09-18) to split
    sidebar possibility counts by image/video — see below.
  - **`.ignore` gained a second sidebar sub-row**: "Flagged & unverified"
    (a597d17, 2026-09-10) — faces already declared to `.ignore` but not yet
    verified, that were also flagged via the mobile app's ignore-review flow.
    Mirrors the existing "Flagged for review" row's complementary-partition
    shape, one step further along the pipeline (declared-but-unverified
    instead of still-proposed).
  - **`.ignore`'s X button now distinguishes flag-vs-reject** (bd7cee6/backend
    `flag_for_review` bulk op, 2026-09-16, per explicit user request): X on a
    still-*proposed* (undeclared) `.ignore` candidate now sets
    `mobile_review_hidden` (same flag the "Flagged for review" row already
    filters on) instead of rejecting the candidate outright to
    Unassigned/reclassify. X on an already-*declared* `.ignore` face is
    unchanged (`close_assigned`, back to Unassigned) — "flag for review"
    doesn't apply to a face already committed to `.ignore`.
  - **Undo/redo skip-refetch optimization** (1841341, 2026-09-15): undo/redo
    used to unconditionally force a full `ImageScreen` refetch + `Gallery`
    remount, even though the affected faces are almost always already loaded.
    `PicasaScreen` now holds a ref to whichever `Gallery` is currently mounted
    and, when it matches the person the action originally fired from, patches
    its `hidden` set directly (`Gallery.applyUndoRedoPatch`) instead — falls
    back to the old refetch whenever the gallery doesn't match or the face
    isn't loaded there (e.g. still-unstreamed background page, see below).
  - **Streamed/paginated face galleries** (backend `6f96791` "Add real
    pagination to PersonParamView" + frontend `277593e` "Stream large face
    galleries page by page", 2026-09-15) — the change referenced in the
    correction note up in "Architecture" above. `.ignore` at ~100k faces used
    to block on one giant fetch before any tile could render. `ImageScreen`
    now mounts `Gallery` after just the first page and fetches subsequent
    pages sequentially in the background, appending via a new array reference
    each time so `gallery.jsx`'s existing `componentDidUpdate`/`buildItems()`
    picks them up unchanged. Every background page is still checked against
    `_fetchGeneration`, so a person/tab switch mid-load can't leak a stale
    page onto the wrong gallery.
  - **Confidence sort toggle for the unlabeled-faces queue** (7e305b1 →
    eb8ef51 → 2b0d8f1, 2026-09-16/17): a "Highest/Lowest confidence first"
    control in `.screenHeader`, shown only on "Only Unlabeled Faces" (the
    actual review flow the ordering matters for) — shares the same header
    slot as Folders' own sort toggle / the dead "Further Images Unlikely"
    checkbox rather than adding a fourth floated element. Since `face_poss` is
    now paginated (previous bullet), toggling can't just reverse an
    already-loaded array client-side — it restarts the fetch from page 1 with
    a new `order` param, using its own `_possFetchGeneration` so it doesn't
    also restart the unrelated `face_declared` chain. Went through two rounds
    of user-driven icon refinement (two always-visible arrows → one single
    icon-toggling button, final settled design).
  - **Image/video confirm-filter row** (44a31d5 + backend `000531a`,
    2026-09-18): new "Confirm from: Both / Images only / Video only" bar,
    shown only on "Only Unlabeled Faces", directly below `.screenHeader` in
    its own row (the user's own placement choice among options offered).
    Backend-driven (`media` param on `PersonParamView`), not client-side,
    since `face_poss` is paginated — filtering only what's already streamed in
    could look sparse/empty long before a huge queue like `.ignore` finishes
    loading. Same restart-from-page-1-on-change pattern as the sort toggle.
    New `--poss-media-filter-bar-height` CSS var + `.imageScreenWithFilterBar`
    modifier push the gallery's scroll area down/shorter only when the row is
    actually shown.
  - **Sidebar counts reflect the active media filter, live, for every person**
    (c205a4d → `03493d4` + backend `344b7dd`/`4fa9306`, 2026-09-18) — first
    shipped scoped to just the selected person (backed by a real `COUNT(*)` on
    page 1 of the fetch), then extended to every row per the user's explicit
    follow-up ("change it for all people in the list"), backed instead by two
    new correlated-subquery fields on `PersonListView`
    (`num_possibilities_video`/`num_possibilities_image`, mirroring the
    existing `num_possibilities` subquery pattern in
    `face_manager/live_counts.py` — see that file's own docstring on why a
    joined `Count(distinct=True)` there hung 10+ minutes on real data; a new
    covering index, `face_manager_face_poss_ident1_video_covering`, keeps the
    filtered subquery an index-only scan). The user explicitly chose **fully
    live, instant per-action updates** over a periodic-refresh alternative
    when asked: `gallery.jsx`'s `buildCountDeltas` now splits every
    `num_possibilities` delta into matching video/image deltas using
    `this._videoFaceIdSet` (the same set the two-stage video-modal loading
    above already builds). `possMediaFilter` moved from `ImageScreen` local
    state up to `PicasaScreen` (needs to be shared with the sibling
    `PersonSidebar`) and is no longer reset on person switch — it's a
    cross-person setting now, so switching to review someone else's videos
    while "Video only" is active keeps showing just their videos. Two real
    bugs found and fixed building this: `this._videoFaceIdSet` was built once
    in `Gallery`'s constructor on the now-false assumption that
    `videoFaceIds` was always complete by mount time (true before the
    pagination-streaming change above, false after — background pages can
    carry video ids in post-mount); now rebuilt in `componentDidUpdate`
    whenever the prop changes. Separately, `picasaScreen.jsx`'s
    `updatePersonCounts`/`negateDeltas` both filtered applied delta fields
    through a hardcoded whitelist that didn't include the two new fields —
    correctly-computed deltas were silently dropped before ever reaching
    `state.people`; both whitelists updated.
  - **Media filter extended to "Flagged for review", zero-count people hidden**
    (2026-09-22, backend `cbcc080` on `backend_upgrade` - **not yet promoted to
    prod as of this writing**, frontend `fe9d264` on `vite_upgrade`): the media
    filter above only ever adjusted the main possibility count - `.ignore`'s
    "Flagged for review" subordinate row kept showing its unfiltered total
    regardless of the active filter. `PersonListView` now also exposes
    `num_review_flagged_video`/`num_review_flagged_image` (reusing
    `num_flagged_video`, already computed there for `.ignore`'s own split -
    no new query), and `personSidebar.jsx`'s flagged-row renderer/
    `gallery.jsx`'s `buildCountDeltas` apply the same split/live-delta
    treatment the main rows already had. Since `facewire_dev` talks to the
    same prod API as `facewire` (`config.js`'s `API_URL` isn't
    dev/prod-branched, only `FRONTEND_URL` is), this half won't show real
    numbers on `facewire_dev` until `backend_upgrade` is promoted.
    Separately, per the same follow-up: `personSidebar.jsx`'s existing (but
    filter-blind) `only_unlabeled && num_possibilities === 0` sidebar-hide
    check now uses the *filtered* count instead of the raw total - a person
    with candidates overall but none matching the active filter now
    disappears from the list instead of showing "(0)". `.ignore` gets a
    carve-out mirroring the existing verify-screen one (it won't hide just
    because its own filtered count is 0 if "Flagged for review" still has
    something, since that row lives under `.ignore`'s own sidebar entry),
    and the person-list reassignment logic (`componentDidUpdate`) now also
    re-runs when `possMediaFilter` itself changes, so switching the filter
    out from under the currently-selected person correctly jumps to the
    next visible one. **Known, deliberately-accepted gap**: if you're
    actively viewing the "Flagged for review" sub-view and resolve its last
    item under the current filter, the row disappears with no auto-advance
    (unlike a person's own row, this one has no equivalent reassignment
    hook) - rare enough not to be worth the added complexity unless it
    actually comes up.
- **Full-size modal now shows the file path, 2026-10-01/02** (`c6b418b`,
  `e619bb4`, `d985405`): per the user's request, the modal's existing
  capture-date fetch (`&date=true`) was extended to also return `filename`
  (same response, same request - `fetchModalDate`/`modalDateFailed` in
  `gallery.jsx` renamed to `fetchModalMeta`/`modalMetaFailed` to reflect
  that it's no longer date-only) and a new `.modalFilenameLabel` renders it
  with an ellipsis + hover title for long paths. Placement went through one
  follow-up round: bottom-right first, then moved to stack above the date
  label on the left after the user reported it overlapping the bottom-center
  hotkey hint - clearing the hint's own full (up to 6-item) height, not just
  the date pill's ~30px, since the first fix attempt still collided.
  Separately (`d985405`, 2026-10-02): added `logInitialFetchFailure()` to
  `picasaScreen.jsx`'s three initial-fetch catch blocks, purely additive
  diagnostic logging (error code/message/whether a `response` exists/its
  status) - prompted by a report of "Couldn't reach the server" flashing
  briefly right after a fresh login then the app recovering on its own, with
  none of axios-retry's usual ~7s backoff visible and a clean 401/403 already
  ruled out by inspection. That shape (instant failure, no readable HTTP
  response) points at something before the request ever reaches Django - a
  CORS preflight rejection or an edge/Cloudflare failure - neither of which
  would appear in Django's own logs (24h of which turned up nothing); the new
  logging is there to catch it live next time rather than more guessing.
  Not yet resolved - watch for `error.code`/`hasResponse` in the console the
  next time this flashes.
- **Two sidebar media-filter count bugs, 2026-10-14**: (1) the pinned
  Unassigned row (`personSidebar.jsx`'s `render()`, the `index === -100`
  branch) called `makePerson()` without its `unverified`/`unlabeled`
  arguments, so `showMediaSplit` was always false there regardless of the
  active "Confirm from" filter - every other person row already respected
  it, just not this one. Fixed by passing `only_unverified`/`only_unlabeled`
  through like every other row does. (2) Exposed by fix (1) actually working:
  `mutableSelect.jsx`'s "send to other person" (`sourceCountDelta`, the R
  hotkey's reassign-by-name action) only ever adjusted the unfiltered
  `num_possibilities`, never `num_possibilities_video`/`num_possibilities_image`
  - under an active media filter, reassigning a face away from a person
  (most visibly Unassigned, now that its row actually displays the split
  count) silently left the sidebar number unchanged until the next periodic
  people-list poll. This was a known, previously-accepted gap (see the
  removed note under the 2026-09-22 entry above) - fixed now rather than
  left alone, since it became directly user-visible once (1) landed. Fixed
  by threading the same `_videoFaceIdSet` `gallery.jsx`'s own
  `buildCountDeltas`/`splitVideoImage` already uses down through
  `rowProps`/`lazyImg.jsx` and the modal's own `MutableSelect` mount as a
  new `videoFaceIdSet` prop, and giving `mutableSelect.jsx` its own
  `splitVideoImage()` (same shape) to back every `num_possibilities` delta
  in `sourceCountDelta` with a matching `_video`/`_image` delta -
  `sourceCountDelta` now takes the actual face-id array instead of just a
  count, so it can check each id's membership. `num_faces` deltas
  (declared-face moves) are untouched - there's no `num_faces_video`/`image`
  field to split, same as `buildCountDeltas` never splits those either.
- **Application-error notification bell, 2026-10-21** (`applicationErrorBell.jsx`,
  `css/applicationErrorBell.css`): a bell icon + red unread-count badge in the
  always-visible menu bar (`tabular_menu.jsx`, next to the logout button),
  surfacing the backend's `common.models.ApplicationError` log (`GET
  /api/application_errors/` undismissed by default, `POST .../<id>/dismiss/`)
  - a small, curated set of noteworthy problems a human should see, separate
  from full server logging. Fetch/poll (every 2 minutes) is lifted up to
  `picasaScreen.jsx`, same pattern as uploads/serverStats - stays live
  regardless of which tab is active, already warm by the time anyone clicks
  the bell. Dismissing is optimistic (removed from the list immediately,
  refetched on failure to recover the true state).
  - **Real bug found and fixed same day**: `ApplicationErrorViewSet` is a
    plain DRF `ViewSet`, unlike the custom `APIView`-based endpoints
    elsewhere in this app (people/server_stats/etc.) that hand-build their
    own JSON - it inherits the project's global `DEFAULT_PAGINATION_CLASS`,
    so the real response shape is `{count, next, previous, results}`, not a
    bare array. The first version set `applicationErrors` to that whole
    object; clicking the bell then called `.map()` on it in the dropdown's
    non-empty branch, which isn't a function on a plain object - an
    uncaught TypeError that crashed the entire React tree to a blank white
    screen. Fixed by reading `response.data.results` instead.
  - **Second bug, same session**: the dropdown was initially `position:
    absolute` relative to the bell, which put it inside `#menuBar` - whose
    own `overflow: hidden` + fixed height (`menubar.css`, needed for its own
    layout) clipped anything extending past its box, same category of bug
    `MutableSelect`'s dropdown and the per-tile context menu already hit
    (see their own write-ups above). Fixed the same way: `position: fixed`,
    portaled to `document.body`, with screen coordinates computed from the
    bell button's own `getBoundingClientRect()` at open time rather than
    tracked live (safe here since `#menuBar` itself is fixed/full-width, so
    the button's position within it can't shift while open).
  - Closes on an outside click too (`mousedown` listener, added only while
    open and always removed on close/unmount per this app's own listener-
    cleanup discipline) - checks both the button's and the portaled
    dropdown's refs, since a click on the dropdown isn't a DOM descendant
    of the bell's own wrapper once portaled.
  - **"Clear heartbeat too" on dismiss, 2026-10-30**: `GET
    /api/application_errors/` turned out to actually return a bare list, not
    the `{count, next, previous, results}` shape assumed when this feature
    was first built (see "Real bug found and fixed same day" above) -
    `fetchApplicationErrors` now reads `response.data` directly, with a
    defensive `results` fallback kept in case that ever changes back. Rows
    whose `related_heartbeat_task_name` is non-null (a `TaskHeartbeat` the
    error is about, e.g. "this scheduled job looks stuck") now show an extra
    checkbox - "I've confirmed this isn't actually stuck — clear it" -
    unchecked by default, deliberately opt-in rather than defaulted on.
    Checking it before hitting the row's dismiss (×) sends
    `{clear_heartbeat: true}` on the existing `POST .../dismiss/` call,
    which also clears the underlying heartbeat's stuck state server-side;
    an ordinary dismiss (checkbox left unchecked, or a row with no
    `related_heartbeat_task_name` at all) sends no body, unchanged from
    before.
  - **"Review deletion…" on held-deletion alerts, 2026-12-28 (AUDIT.md F1)**:
    when many photos/videos vanish from disk at once, the backend holds off on
    deleting their rows and raises an alert whose list row carries `held_root`
    (django_picasa_dev `filepopulator/removal_confirm.py`; see its CLAUDE.md).
    Those rows get a "Review deletion…" button opening `removalReview.jsx`
    (portaled dialog; calls in `removalActions.js`): what would go (photos,
    videos, faces, tagged faces and whose), the subfolders (click one to
    narrow the deletion to it), example paths. Only DB rows and the app's own
    thumbnails go - the library is mounted read-only server-side - and it
    can't be undone. Confirming needs "delete" typed; a **whole root** (root
    missing/empty or more than half of it gone - usually a disk that didn't
    mount) needs the root's path and the file count typed, and only unlocks
    24h after the scan flagged it (`report.confirm` says which; the server
    enforces all of it too). If the files changed since the report the server
    sends the new one (409). The deletion runs as a server task; the dialog
    polls `removal_status` (`REMOVAL_POLL_MS`) and, when one it started or saw
    running finishes, calls `PicasaScreen.handleRemovalDone` (re-reads the
    alerts, and the people list after `UNDO_RECOUNT_DELAY_MS`). The plain ×
    is still just "hide". Key presses inside the dialog are stopped from
    reaching the document so gallery hotkeys can't fire behind it. Tests:
    `removalReview.test.jsx`.
- **Tools tab: "Video Face Extraction", 2026-10-22** (`videoFaceExtractionTool.jsx`,
  `css/videoFaceExtraction.css`) - lists videos with `VideoFile.face_extraction_failed
  =True` (`GET /api/video_face_extraction/`, a plain `ViewSet` that hand-builds
  `{count, results}` itself rather than going through DRF's default pagination -
  confirmed from the backend source directly, not assumed, after the application-
  error bell's pagination-shape mistake just above) with a "Retry all" button and a
  per-row "Retry" (`POST .../` with `{}` or `{video_ids: [id]}`). Kept as local
  component state (not lifted to `picasaScreen.jsx`) - unlike Server Stats/uploads, a
  retry here is an infrequent, deliberate action with no reason to keep running warm
  across tab switches.
  - **No progress/status endpoint exists, and the naive "row vanished = succeeded"
    read of that is actually wrong** - confirmed by reading `face_manager/tasks.py`'s
    `process_video_faces` directly: when retried by id, it resets
    `face_extraction_failed=False` for every targeted video as soon as the task
    *starts*, before processing any of them individually. So a video disappearing
    from the list only means the task picked it up (still mid-processing, or
    genuinely done) - those two look identical here, and the tool doesn't pretend
    otherwise (no "N succeeded" claim anywhere). The one thing this *can* confirm:
    a video that disappears and later reappears has definitely failed again. A
    background poll (every 20s, stopping after 10 minutes or once nothing's left to
    watch, cleared on unmount) walks each retried id through exactly that
    disappear-then-reappear transition and flags a confirmed re-failure with a
    distinct "Failed again after retry" badge, re-enabling its Retry button - a
    still-queued (never-yet-disappeared) row just stays marked "Queued."
  - **TODO, reported 2026-10-22**: user tried this against the real backend and
    the retried videos all got reprocessed (left the failed list, one way or
    another) before they had a chance to see the outcome in the UI - so in
    practice the 20s poll window isn't actually catching the moment-of-interest
    for a fast-turnaround backend. Needs a closer look at what actually happened
    (e.g. a shorter poll interval, or surfacing partial poll state sooner/more
    visibly) before this can be considered working end-to-end - not yet
    investigated.
- **Tools tab: "Classification Settings", 2026-10-26** (`classificationSettingsTool.jsx`,
  `css/classificationSettings.css`) - two independent settings sections on one page,
  since they're scoped at different levels with no shared row identity:
  per-*person* windowed-classification toggle + window-days
  (`GET/POST /api/windowed_classification_config/[set_windowed/]`, pre-existing
  backend) and per-*collection* face-detection floors (`GET /api/photo_collection_config/`,
  `POST .../set_floors/`, backend built same day). Both number inputs (window days,
  and the two floor fields) commit on blur, not on every keystroke; a floor field
  left blank sends `null` ("no restriction") rather than omitting the key, and
  the two floor fields are always posted independently of each other so editing
  one can never clobber the other with a stale value.
- **Real backend bug found and fixed, 2026-10-26: image loads failing (429) on
  prod.** `KeyedImageView`'s `SlideshowMediaThrottle` (`api/throttles.py`/
  `api/views.py`, `django_picasa`) was written assuming "real session-authenticated
  requests (e.g. the face-assigning frontend) never hit these" - but this app's
  own gallery/modal/highlight images are all plain `<img src=...&access_key=...>`
  tags, which never sent the Authelia session cookie cross-subdomain without an
  explicit opt-in, so **every** image load here was hitting the backend as
  unauthenticated and sharing the same low per-IP rate meant for the public
  slideshow widget - throttling real logged-in usage under ordinary gallery
  scrolling. Fixed on the frontend by adding `crossOrigin='use-credentials'` to
  every `<img>`/`LazyLoadImage` that loads from `/keyed_image/...`
  (`lazyImg.jsx`'s `LazyImageComponent`, `gallery.jsx`'s `ClusterTile` and the
  full-size modal `<img>`, `imageScreen.jsx`'s `face_highlight` image - the two
  `peoplefacts.com` placeholder images are deliberately left alone, since that's
  a real third-party host with no reason to expect credentialed-CORS support),
  so the browser now actually attaches the session cookie and the backend can
  tell a real logged-in request apart from a genuinely public one.
  `access_key` is still sent as a fallback query param, unchanged - an expired
  session or a genuinely public caller still works, just correctly lands in the
  (now separately, more tightly throttled) public bucket instead of 404ing.
  Backend-side (`django_picasa`, deployed 2026-10-26): `slideshow_media` raised to
  60/min, a new, separate `access_key_media` scope added at 30/min for this
  exact fallback path, and authenticated requests bypass the throttle entirely.
  Once confirmed (checking prod logs for `face_array` hits with no `access_key=`
  present - i.e. real cookie-authenticated traffic) that this is actually working
  end-to-end, the plan is to drop `access_key_media` to 2/min for real, since
  by then almost nothing legitimate should still be hitting that fallback path.
- **Tools tab: "Rotation Review", 2026-11-06** (`rotationReviewTool.jsx`,
  `css/rotationReview.css`) - reviews images a backend landmark-geometry audit
  flagged as possibly rotated. Kept as local component state (not lifted to
  `picasaScreen.jsx`) - same reasoning as Video Face Extraction: an infrequent,
  deliberate review session with no reason to keep running warm across tab
  switches. Deliberately mirrors `gallery.jsx`'s unlabeled-faces grid/row
  pattern rather than inventing a new interaction, per the user's own request:
  - **Layout**: a CSS grid of fixed-size tiles, `columnCount` measured live
    from the container's actual width via a `ResizeObserver` (`handleResize`)
    divided by a tile size read once from this tool's own CSS custom
    properties (`--rotation-review-tile-width`/`--rotation-review-row-button-
    width`, `readSizeVars`) - same "single source of truth read via
    `getComputedStyle`" discipline as gallery.jsx's `--tile-size`/
    `--row-button-width` in `image_tile.css`. Each row ends in a pinned
    `.rowConfirmButton` (reusing that exact class/look from `image_tile.css`
    on purpose, so it reads as the same control).
  - **Infinite scroll**, not Previous/Next paging, per explicit user request:
    `fetchMore` triggers on scroll-near-bottom (`handleScroll`, <400px from
    the end) and appends a page rather than replacing the list - same
    streamed-paging shape `ImageScreen` already uses for large face
    galleries. Pages follow the backend's opaque `next_after` cursor over a
    per-session shuffled order (`seed`), not an offset (since 2026-12-17; an
    offset replayed or skipped images as the audit flagged new ones
    mid-session). When the cursor runs out, the grid is empty and the server
    still counts flagged images (ones flagged after the session started can
    sort before the cursor), it fetches again from the top; with nothing
    left it says "Nothing left to review." (2027-01-02, AUDIT.md L9 - it used
    to show "Loading more..." forever). Never from the top while tiles are
    on screen, which would repeat them.
  - **Tiles redraw one at a time (2027-01-02, AUDIT.md E7).** Each tile is a
    `RotationReviewTile` PureComponent whose props are its row, its own
    `tileState` entry and flags, and the tool's bound handlers, so a turn or
    a commit redraws that tile alone. The hovered tile (what Left/Right/A/D
    act on) is an instance field, not state, and its orange outline is CSS
    `:hover`, so moving the mouse re-renders nothing. It used to re-render
    the whole grid on every hover. Keep any new tile prop stable (a bound
    method, not an inline arrow), or every tile redraws again.
  - **Per-tile state is staged locally, committed by a separate row action** -
    the same "local-only toggle, committed by one separate action" shape as
    `gallery.jsx`'s `clusterSelected`/`verifyExpandedCluster`, extended to
    carry a value (direction) instead of just inclusion/exclusion. Every tile
    defaults to pending-confirm at a direction (`cw`/`ccw`/`180`, never a raw
    angle - the backend rejects anything else) snapped from
    `proposed_rotation_degrees` to the nearest 90° (`snapToDirection`),
    mirroring the same snap the backend itself applies when rendering
    `preview_url` - the default chip shown is genuinely what the preview is
    already showing. Small rotate-further buttons cycle the direction
    (`handleCycleDirection`, cw -> 180 -> ccw -> cw) and update the chip
    instantly; since rotations compose, the preview `<img>` also gets an
    extra CSS `rotate()` equal to the difference between the selected and
    default angles (`previewAdjustmentDegrees`) so the alternate result is
    shown accurately with no second backend render and no image refetch. A
    ✕ toggle marks a tile "not rotated" (dismiss) instead; clicking it again
    undoes that back to pending-confirm.
  - **"Confirm row" commits that row and everything above it**, not just that
    row's own tiles - exact same semantics as gallery.jsx's `handleRowAction`
    for Confirm row/Verify row. One `PATCH /api/rotation_review/bulk_action/`
    per click, built from whatever each swept tile's local state currently
    is (`{id, direction}` into `confirm`, or the id into `dismiss_ids`). Any
    row the backend rejects (`rejected: [{id, reason}]`) stays visible with
    its reason inline so it can be retried; everything else is removed from
    the grid instantly on success - no refetch, no re-render of that tile's
    preview image needed, since the row action already told us the outcome.
  - **Undo/redo (2026-12-31).** A commit (Confirm row, or a tile's ✓) goes
    through `faceActions.js`'s `reviewRotations` - the one-at-a-time face
    request queue, with a `request_id` - and its reply's `undo_token` becomes
    one entry on the app's Undo/Redo history (`rotationUndoRecord`: the
    committed rows, minus any the server rejected, and each tile's staged
    state). `picasaScreen.jsx`'s `stepRotationHistory` sends the token to
    `PATCH /api/rotation_review/restore/` (`restoreRotations`). The server
    restores an image only if it's still as the commit left it (undo) or found
    it (redo), like face undo; skipped images get a notice. If the tool is
    open (`PicasaScreen.rotationReviewRef`, passed through `ToolsScreen`),
    undo puts the restored tiles back at the top of the grid, staged as they
    were (`restoreCommittedRows`; `fetchMore` won't double one a later page
    brings round again), and redo takes them out (`removeCommittedRows`). If
    it's closed, it fetches them when it next opens. Undoing a confirm whose
    correction already ran moves that photo's faces back (boxes, landmarks,
    thumbnails) in the background within seconds, the same job as a confirm,
    in reverse (django_picasa_dev's `ImageFile.rotation_applied_degrees`).
    Tests: `rotationUndo.test.jsx`; backend `api/tests/test_rotation_undo.py`
    and `face_manager/tests/test_rotation_undo.py`.
  - Face-box data (position/thumbnail) for a just-confirmed image catches up
    slightly after via a backend job, usually within seconds - deliberately
    not polled for here, per the contract's own guidance that a brief
    stale/misaligned box afterward is expected and self-correcting.
