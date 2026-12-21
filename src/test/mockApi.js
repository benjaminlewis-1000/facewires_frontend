// Fakes the backend for a test by attaching axios-mock-adapter to the app's
// shared axiosInstance (axios_setup.jsx), so requests still run through the
// real interceptors but never leave the process. Usage:
//
//   const api = mockApi()
//   api.onPatch(/\/faces\/bulk_operation\/$/).reply(200, {})
//   ... exercise code ...
//   expect(api.history.patch).toHaveLength(1)
//
// Restored automatically after each test.
import MockAdapter from 'axios-mock-adapter';
import { afterEach } from 'vitest';
import axiosInstance from '../components/axios_setup';

let current = null;

export function mockApi() {
  current = new MockAdapter(axiosInstance, { onNoMatch: 'throwException' });
  return current;
}

afterEach(() => {
  if (current) {
    current.restore();
    current = null;
  }
});
