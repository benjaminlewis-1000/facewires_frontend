// Held deletions (AUDIT.md F1, 2026-12-28): when many photos or videos go
// missing from disk at once, the backend's removal pass holds off on
// deleting their rows and raises an alert in the bell. These calls back the
// bell's "Review deletion" dialog (removalReview.jsx). Backend:
// django_picasa_dev filepopulator/removal_confirm.py, served by
// ApplicationErrorViewSet's removal_report / confirm_removal / removal_status.
import store from 'store';
import axiosInstance from './axios_setup';

// The report checks every file under the folder (about 1.5s per 200k files)
// and counts faces, so it can take longer than the default 15s on a big root.
export const REMOVAL_REPORT_TIMEOUT_MS = 60000;

function alertUrl(alertId, action) {
  return `${store.get('api_url')}/application_errors/${alertId}/${action}/`;
}

// What would go if the missing files under `folder` (the alert's root when
// omitted) were deleted, plus what it takes to confirm it (report.confirm)
// and any deletion already under way (report.job).
export function fetchRemovalReport(alertId, folder) {
  return axiosInstance.get(alertUrl(alertId, 'removal_report'), {
    params: folder ? { folder } : {},
    timeout: REMOVAL_REPORT_TIMEOUT_MS,
  }).then(response => response.data);
}

// Starts the deletion in the background. body: {folder, fingerprint} from
// the report, plus {confirm_root, confirm_count} for a whole root. Not
// retried: a retry after a lost reply would only get "already under way".
export function confirmRemoval(alertId, body) {
  return axiosInstance.post(alertUrl(alertId, 'confirm_removal'), body, {
    timeout: REMOVAL_REPORT_TIMEOUT_MS,
    'axios-retry': { retries: 0 },
  }).then(response => response.data);
}

// {job, alert_dismissed} - polled while a deletion runs.
export function fetchRemovalStatus(alertId) {
  return axiosInstance.get(alertUrl(alertId, 'removal_status')).then(response => response.data);
}
