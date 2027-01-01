import store from 'store';
import axiosInstance from './axios_setup';
import { withRetry } from './apiRetry';

// The calls that move faces between people. Pulled out here (rather than
// left inline in mutableSelect.jsx/gallery.jsx, which each had their own
// copy) so undo/redo in picasaScreen.jsx - which has no live
// Gallery/MutableSelect instance to call back into - can fire the exact
// same requests those components do.

// bulk_operation does the work before it replies (2026-12-25; it used to
// queue it and reply at once). Usually well under a second, even for
// thousands of faces; the longer timeout is only a safety margin.
export const BULK_TIMEOUT_MS = 60000;

// Face-changing requests go out one at a time, in the order they were made,
// so two quick actions on the same faces (an action and its undo, a confirm
// and a verify) reach the server in the order the user did them.
let bulkQueue = Promise.resolve();
let inFlight = 0;

function enqueue(send) {
  inFlight += 1;
  const result = bulkQueue.then(send);
  bulkQueue = result.catch(() => {});
  const done = () => { inFlight -= 1; };
  result.then(done, done);
  return result;
}

// How many face-changing requests are queued or on their way.
export function faceRequestsInFlight() {
  return inFlight;
}

// Resolves once no face-changing request is queued or on its way - after
// the callers' own handlers for the last one have run (they were attached
// before this waits), so e.g. its undo entry has been recorded.
export async function whenFaceRequestsSettle() {
  while (inFlight > 0) {
    await bulkQueue;
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}

function newRequestId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

// A merge moves every face of a person in one request - a couple of seconds
// for the biggest people, so this is only a safety margin.
export const MERGE_TIMEOUT_MS = 120000;

// Sends one face-changing request in its turn. Retried on a network error or
// 5xx. Each try carries the same request_id, so if a reply was lost after
// the server had already done the work, the retry gets that original reply
// back instead of running again. axios-retry is off for these calls, so
// withRetry's retries are the only ones.
function queuedSend(method, path, body, timeout = BULK_TIMEOUT_MS) {
  const url = store.get('api_url') + path;
  const withId = { ...body, request_id: newRequestId() };
  return enqueue(() => withRetry(() => axiosInstance[method](url, withId, {
    timeout,
    'axios-retry': { retries: 0 },
  })).then(response => response.data));
}

function queuedPatch(path, body) {
  return queuedSend('patch', path, body);
}

// Resolves to the server's reply: { operation, applied: [{id, before, after}],
// skipped: [{id, reason}], undo_token }. "skipped" faces had changed since
// this page loaded them (moved elsewhere, deleted), so the action didn't
// apply to them. undo_token (null if no face changed) is what
// restoreFaceState sends back to undo or redo the action.
export function bulkFaceOperation(actionType, faceIds, currentPersonId) {
  return queuedPatch('/faces/bulk_operation/', {
    face_id_list: faceIds,
    operation: actionType,
    current_person_id: currentPersonId,
  });
}

// Undo (direction 'undo') or redo ('redo') one user action, given the
// undo_tokens of its requests in the order they were made (AUDIT.md H1,
// 2026-12-26). The server puts each face back only if nothing about it has
// changed since; the rest come back under "skipped" ({id, reason}). Queued
// behind any face action still in flight, like every other face change.
export function restoreFaceState(undoTokens, direction) {
  return queuedPatch('/faces/restore/', { undo_tokens: undoTokens, direction });
}

// Merge person sourceId into targetId, in one request (AUDIT.md H3/M9, plan
// step 4): every face declared to the source moves to the target and stays
// verified or not; the source's suggestions become the target's, still
// unconfirmed; the source is hidden and deleted by the server a day later.
// Resolves to { source, target, faces, verified, suggestions, rejections,
// remove_after, undo_token }. Queued like every other face change.
export function mergePeople(sourceId, targetId) {
  return queuedSend('post', `/people/${sourceId}/merge/`, { target_id: targetId }, MERGE_TIMEOUT_MS);
}

// Undo a merge, given its undo_token: the source comes back and each face
// goes back to how it was, unless it's changed since. Resolves to { source,
// target, applied (a count), skipped: [{id, reason}] }. Redo is mergePeople
// again.
export function undoMergePeople(undoToken) {
  return queuedSend('post', '/people/undo_merge/', { undo_token: undoToken }, MERGE_TIMEOUT_MS);
}

// What merging this person would move: { faces, verified, suggestions,
// rejections }. Read-only, so not queued.
export function fetchMergePreview(sourceId) {
  return axiosInstance.get(store.get('api_url') + `/people/${sourceId}/merge_preview/`).then(r => r.data);
}

// "Send to other person" for any number of faces, in one request (AUDIT.md
// M6 - it used to be one assign_face_to_person PATCH per face, all at once).
// On the server, bulk_operation's confirm_proposed is the same
// face.associate_person(personId) that assign_face_to_person runs, applied to
// each face in the list - so it works for any face, not only one that was
// suggested for personId.
export function sendFacesToPerson(faceIds, personId) {
  return bulkFaceOperation('confirm_proposed', faceIds, personId);
}

// Never retried, at either layer: if the reply is lost after the server has
// already created the person, a retry creates a second person with the same
// name (AUDIT.md M6). A failure is reported and the user decides. Queued
// like the other face changes, since it assigns the face too. Resolves to
// the axios response; response.data.undo_token undoes the face's move.
export function createPersonFromFace(faceId, personName) {
  const url = store.get('api_url') + '/faces/' + faceId + '/face_to_new_person/';
  return enqueue(() => axiosInstance.put(url, { person_name: personName }, { 'axios-retry': { retries: 0 } }));
}

// Rotation Review's commit: confirm: [{id, direction}], dismissIds: [id].
// Resolves to { confirmed, dismissed, rejected: [{id, reason}], undo_token }.
// In the same queue as the face changes, so Ctrl+Z pressed while a commit is
// on its way waits for it (picasaScreen.jsx's stepUndoHistory), and an undo
// always reaches the server after the commit it undoes.
export function reviewRotations(confirm, dismissIds) {
  return queuedPatch('/rotation_review/bulk_action/', { confirm, dismiss_ids: dismissIds });
}

// Undo or redo a Rotation Review commit, given its undo_token. Resolves to
// { direction, applied: [image ids], skipped: [{id, reason}] }; an image
// changed since the commit is skipped and left as it is. The server moves
// the faces of an image whose correction this changes, in the background.
export function restoreRotations(undoToken, direction) {
  return queuedPatch('/rotation_review/restore/', { undo_token: undoToken, direction });
}
