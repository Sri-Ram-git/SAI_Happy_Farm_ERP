import { describe, it, expect, vi, afterEach } from 'vitest';
import type * as admin from 'firebase-admin';
import {
  checkFirestoreReadiness,
  READINESS_PROBE_PATH,
  READINESS_TIMEOUT_MS,
} from './readiness.service';

function fakeDb(get: () => Promise<unknown>) {
  const docGet = vi.fn(get);
  const doc = vi.fn(() => ({ get: docGet }));
  const set = vi.fn();
  const db = { doc, collection: vi.fn(), batch: vi.fn(), runTransaction: vi.fn(), set };
  return { db: db as unknown as admin.firestore.Firestore, doc, docGet, raw: db };
}

describe('checkFirestoreReadiness', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reports ready when the read-only probe succeeds', async () => {
    const { db, doc, docGet, raw } = fakeDb(async () => ({ exists: false }));

    const result = await checkFirestoreReadiness(() => db);

    expect(result).toEqual({ ready: true, firestore: 'ok' });
    expect(doc).toHaveBeenCalledWith(READINESS_PROBE_PATH);
    expect(docGet).toHaveBeenCalledTimes(1);
    // Read-only: nothing that could write is ever touched.
    expect(raw.collection).not.toHaveBeenCalled();
    expect(raw.batch).not.toHaveBeenCalled();
    expect(raw.runTransaction).not.toHaveBeenCalled();
  });

  it('reports unavailable when Firestore rejects (e.g. UNAVAILABLE)', async () => {
    const err = Object.assign(new Error('14 UNAVAILABLE: No connection established'), { code: 14 });
    const { db } = fakeDb(async () => {
      throw err;
    });

    const result = await checkFirestoreReadiness(() => db);

    expect(result).toEqual({ ready: false, firestore: 'unavailable', errorCode: '14' });
  });

  it('reports unavailable when Firebase Admin is not initialised', async () => {
    const result = await checkFirestoreReadiness(() => {
      throw new Error('Firebase not initialized. Call initializeFirebase() first.');
    });

    expect(result).toEqual({ ready: false, firestore: 'unavailable', errorCode: 'Error' });
  });

  it('reports unavailable when credentials are invalid', async () => {
    const err = Object.assign(new Error('16 UNAUTHENTICATED: invalid_grant'), { code: 16 });
    const { db } = fakeDb(async () => {
      throw err;
    });

    const result = await checkFirestoreReadiness(() => db);

    expect(result.ready).toBe(false);
    expect(result.firestore).toBe('unavailable');
  });

  it('times out after the configured timeout and never throws', async () => {
    vi.useFakeTimers();
    const { db } = fakeDb(() => new Promise(() => undefined));

    const pending = checkFirestoreReadiness(() => db, 1000);
    await vi.advanceTimersByTimeAsync(999);
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toEqual({
      ready: false,
      firestore: 'timeout',
      errorCode: 'timeout',
    });
  });

  it('caps the timeout at 3 seconds even if a larger value is passed', async () => {
    vi.useFakeTimers();
    const { db } = fakeDb(() => new Promise(() => undefined));

    const pending = checkFirestoreReadiness(() => db, 60_000);
    await vi.advanceTimersByTimeAsync(READINESS_TIMEOUT_MS);

    await expect(pending).resolves.toMatchObject({ ready: false, firestore: 'timeout' });
  });

  it('does not leak an unhandled rejection when the probe fails after timing out', async () => {
    vi.useFakeTimers();
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    let rejectProbe: (e: Error) => void = () => undefined;
    const { db } = fakeDb(
      () =>
        new Promise((_resolve, reject) => {
          rejectProbe = reject;
        }),
    );

    const pending = checkFirestoreReadiness(() => db, 500);
    await vi.advanceTimersByTimeAsync(500);
    await expect(pending).resolves.toMatchObject({ firestore: 'timeout' });

    rejectProbe(new Error('late failure'));
    vi.useRealTimers();
    await new Promise((r) => setImmediate(r));
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });
});
