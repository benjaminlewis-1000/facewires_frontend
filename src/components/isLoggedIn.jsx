import axiosInstance from './axios_setup';
import { isAuthFailure } from './authRedirect';

// Is the Django/Authelia session still good? Three possible answers
// (AUDIT.md M5):
//   true  - the backend answered with real JSON
//   false - the backend says no: its login page (HTML), or a 401/403.
//           axios_setup.jsx's interceptor retries an HTML reply a few times
//           and then turns it into a 401, so both cases arrive here as an
//           auth failure.
//   null  - couldn't tell: no response at all (network still down after a
//           laptop wakes, a timeout) or a 5xx (backend restarting).
// Callers must only log the user out on `false`. This used to return false
// for every failure, so waking the laptop before Wi-Fi reconnected, or a
// backend restart landing on the 10-minute heartbeat, bounced a perfectly
// good session through the login page.
const isLoggedIn = async () => {
  try {
    const response = await axiosInstance.get('/parameters/');
    const contentType = response.headers['content-type'] || '';
    return !contentType.includes('text/html');
  } catch (error) {
    if (isAuthFailure(error)) return false;
    console.warn('Session check could not reach the server - not treating it as a logout', error?.code || error?.message);
    return null;
  }
};

export default isLoggedIn;
