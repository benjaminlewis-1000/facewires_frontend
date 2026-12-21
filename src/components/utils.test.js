import { describe, it, expect, vi } from 'vitest';
import { mapWithConcurrency } from './concurrencyPool';
import { withRetry } from './apiRetry';
import { isAuthFailure } from './authRedirect';
import { extensionOf, isVideoFile, hasAcceptedExtension } from './uploadActions';

describe('mapWithConcurrency', () => {
  it('returns results in input order regardless of completion order', async () => {
    const delays = [30, 5, 20, 1];
    const out = await mapWithConcurrency(delays, 2, (ms, i) =>
      new Promise(resolve => setTimeout(() => resolve(i), ms)));
    expect(out).toEqual([0, 1, 2, 3]);
  });

  it('never runs more than `limit` workers at once', async () => {
    let inFlight = 0;
    let peak = 0;
    await mapWithConcurrency(Array.from({ length: 12 }), 3, async () => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise(resolve => setTimeout(resolve, 2));
      inFlight--;
    });
    expect(peak).toBe(3);
  });

  it('handles an empty list', async () => {
    expect(await mapWithConcurrency([], 5, () => 1)).toEqual([]);
  });
});

describe('withRetry', () => {
  const networkError = () => Object.assign(new Error('Network Error'), { response: undefined });
  const httpError = status => Object.assign(new Error(`HTTP ${status}`), { response: { status } });

  it('retries network errors and 5xx, then succeeds', async () => {
    const call = vi.fn()
      .mockRejectedValueOnce(networkError())
      .mockRejectedValueOnce(httpError(503))
      .mockResolvedValue('ok');
    await expect(withRetry(call, { delayMs: 0 })).resolves.toBe('ok');
    expect(call).toHaveBeenCalledTimes(3);
  });

  it('does not retry a 4xx', async () => {
    const call = vi.fn().mockRejectedValue(httpError(400));
    await expect(withRetry(call, { delayMs: 0 })).rejects.toThrow('HTTP 400');
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('gives up after `retries` attempts with the last error', async () => {
    const call = vi.fn().mockRejectedValue(httpError(500));
    await expect(withRetry(call, { retries: 3, delayMs: 0 })).rejects.toThrow('HTTP 500');
    expect(call).toHaveBeenCalledTimes(3);
  });
});

describe('isAuthFailure', () => {
  it('is true only for 401/403 responses', () => {
    expect(isAuthFailure({ response: { status: 401 } })).toBe(true);
    expect(isAuthFailure({ response: { status: 403 } })).toBe(true);
    expect(isAuthFailure({ response: { status: 500 } })).toBe(false);
    expect(isAuthFailure({ message: 'Network Error' })).toBe(false);
    expect(isAuthFailure(null)).toBe(false);
  });
});

describe('upload extension helpers', () => {
  it('reads extensions case-insensitively', () => {
    expect(extensionOf('IMG_1234.JPG')).toBe('jpg');
    expect(extensionOf('archive.tar.zip')).toBe('zip');
    expect(extensionOf('noextension')).toBe('');
  });

  it('classifies videos and accepted types', () => {
    expect(isVideoFile('clip.MOV')).toBe(true);
    expect(isVideoFile('photo.heic')).toBe(false);
    expect(hasAcceptedExtension('photo.heic')).toBe(true);
    expect(hasAcceptedExtension('bundle.zip')).toBe(true);
    expect(hasAcceptedExtension('notes.txt')).toBe(false);
  });
});
