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

// Bulk requests go out one at a time, in the order they were made, so two
// quick actions on the same faces (an action and its undo, a confirm and a
// verify) reach the server in the order the user did them.
let bulkQueue = Promise.resolve();

function newRequestId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

// Resolves to the server's reply: { operation, applied: [{id, before, after}],
// skipped: [{id, reason}] }. "skipped" faces had changed since this page
// loaded them (moved elsewhere, deleted), so the action didn't apply to them.
// Retried on a network error or 5xx. Each try carries the same request_id,
// so if a reply was lost after the server had already done the work, the
// retry gets that original reply back instead of running again. axios-retry
// is off for this call, so withRetry's retries are the only ones.
export function bulkFaceOperation(actionType, faceIds, currentPersonId) {
  const url = store.get('api_url') + '/faces/bulk_operation/';
  const body = {
    face_id_list: faceIds,
    operation: actionType,
    current_person_id: currentPersonId,
    request_id: newRequestId(),
  };
  const send = () => withRetry(() => axiosInstance.patch(url, body, {
    timeout: BULK_TIMEOUT_MS,
    'axios-retry': { retries: 0 },
  })).then(response => response.data);
  const result = bulkQueue.then(send);
  bulkQueue = result.catch(() => {});
  return result;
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
// name (AUDIT.md M6). A failure is reported and the user decides.
export function createPersonFromFace(faceId, personName) {
  const url = store.get('api_url') + '/faces/' + faceId + '/face_to_new_person/';
  return axiosInstance.put(url, { person_name: personName }, { 'axios-retry': { retries: 0 } });
}
