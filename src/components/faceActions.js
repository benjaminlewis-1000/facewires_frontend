import store from 'store';
import axiosInstance from './axios_setup';
import { withRetry } from './apiRetry';

// Shared endpoint-construction for the two mutating calls used to move a
// face between people: a single-face reassignment, and the bulk
// operation used for confirm/verify/ignore/unassign. Pulled out here
// (rather than left inline in mutableSelect.jsx/gallery.jsx, which each
// had their own copy) so undo/redo in picasaScreen.jsx - which has no
// live Gallery/MutableSelect instance to call back into - can fire the
// exact same requests those components do.

export function assignFaceToPerson(faceId, personId) {
  const url = store.get('api_url') + '/faces/' + faceId + '/assign_face_to_person/';
  return withRetry(() => axiosInstance.patch(url, { declared_name_key: personId }));
}

export function bulkFaceOperation(actionType, faceIds, currentPersonId) {
  const url = store.get('api_url') + '/faces/bulk_operation/';
  return withRetry(() => axiosInstance.patch(url, {
    face_id_list: faceIds,
    operation: actionType,
    current_person_id: currentPersonId,
  }));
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
