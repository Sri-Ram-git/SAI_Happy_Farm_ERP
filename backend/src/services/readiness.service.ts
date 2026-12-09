import type * as admin from 'firebase-admin';

/** Hard upper bound for the Firestore probe. Uptime monitors must get an answer well inside their own timeout. */
export const READINESS_TIMEOUT_MS = 3000;

/**
 * Document probed by the readiness check. It is only ever READ, never written,
 * and does not need to exist: a successful `get()` of a missing document still
 * proves credentials are valid and Firestore is reachable. Billed as 1 read.
 */
export const READINESS_PROBE_PATH = '_healthcheck/readiness';

export type FirestoreCheckStatus = 'ok' | 'unavailable' | 'timeout';

export interface ReadinessResult {
  ready: boolean;
  firestore: FirestoreCheckStatus;
  /** Internal-only failure detail for server logs. Never sent to clients. */
  errorCode?: string;
}

class ReadinessTimeoutError extends Error {
  constructor() {
    super('Readiness probe timed out');
    this.name = 'ReadinessTimeoutError';
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new ReadinessTimeoutError()), timeoutMs);
  });
  // Promise.race attaches handlers to both promises, so a late rejection of the
  // probe after the timeout wins does not become an unhandled rejection.
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function errorCodeOf(err: unknown): string {
  if (err && typeof err === 'object') {
    const code = (err as { code?: unknown }).code;
    if (typeof code === 'string' || typeof code === 'number') return String(code);
    const name = (err as { name?: unknown }).name;
    if (typeof name === 'string') return name;
  }
  return 'unknown';
}

/**
 * Verifies Firebase Admin SDK initialisation and Firestore connectivity with a
 * single read-only document lookup, bounded by `timeoutMs` (capped at 3s).
 * Never throws.
 */
export async function checkFirestoreReadiness(
  getDb: () => admin.firestore.Firestore,
  timeoutMs: number = READINESS_TIMEOUT_MS,
): Promise<ReadinessResult> {
  const boundedTimeout = Math.min(Math.max(timeoutMs, 1), READINESS_TIMEOUT_MS);
  try {
    // getDb() itself throws when Firebase Admin was never initialised.
    const probe = Promise.resolve().then(() => getDb().doc(READINESS_PROBE_PATH).get());
    await withTimeout(probe, boundedTimeout);
    return { ready: true, firestore: 'ok' };
  } catch (err) {
    if (err instanceof ReadinessTimeoutError) {
      return { ready: false, firestore: 'timeout', errorCode: 'timeout' };
    }
    return { ready: false, firestore: 'unavailable', errorCode: errorCodeOf(err) };
  }
}
