import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { AddressInfo } from 'net';
import type { Server } from 'http';

// Firestore is fully faked: these tests never touch a real project and never write.
const fb = vi.hoisted(() => ({
  getFirestore: vi.fn(),
}));

vi.mock('../config/firebase', () => ({
  initializeFirebase: vi.fn(),
  getFirebaseApp: vi.fn(),
  getFirestore: fb.getFirestore,
  getAuth: vi.fn(),
}));

import { createApp } from '../index';

function dbWithProbe(get: () => Promise<unknown>) {
  const docGet = vi.fn(get);
  const doc = vi.fn(() => ({ get: docGet }));
  return { db: { doc }, doc, docGet };
}

let server: Server;
let baseUrl: string;

async function start(): Promise<void> {
  const app = createApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

beforeEach(async () => {
  fb.getFirestore.mockReset();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  await start();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function expectReadinessShape(body: Record<string, unknown>): void {
  expect(Object.keys(body).sort()).toEqual(['checks', 'status', 'timestamp']);
  expect(Object.keys(body['checks'] as object)).toEqual(['firestore']);
  expect(new Date(body['timestamp'] as string).toISOString()).toBe(body['timestamp']);
}

describe('GET /health/ready', () => {
  it('returns 200 ready when Firestore is reachable', async () => {
    const { db, doc, docGet } = dbWithProbe(async () => ({ exists: false }));
    fb.getFirestore.mockReturnValue(db);

    const res = await fetch(`${baseUrl}/health/ready`);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(body).toMatchObject({ status: 'ready', checks: { firestore: 'ok' } });
    expectReadinessShape(body);
    expect(doc).toHaveBeenCalledWith('_healthcheck/readiness');
    expect(docGet).toHaveBeenCalledTimes(1);
  });

  it('returns 503 when Firestore is unavailable, without leaking the error', async () => {
    const { db } = dbWithProbe(async () => {
      throw Object.assign(new Error('14 UNAVAILABLE: connect ECONNREFUSED 10.0.0.5:443'), { code: 14 });
    });
    fb.getFirestore.mockReturnValue(db);

    const res = await fetch(`${baseUrl}/health/ready`);
    const text = await res.text();
    const body = JSON.parse(text);

    expect(res.status).toBe(503);
    expect(body).toMatchObject({ status: 'not_ready', checks: { firestore: 'unavailable' } });
    expectReadinessShape(body);
    // Case-sensitive: the public status value "unavailable" is expected; the raw gRPC text is not.
    expect(text).not.toMatch(/UNAVAILABLE|ECONNREFUSED|10\.0\.0\.5|stack|Error/);
  });

  it('returns 503 for invalid Firebase configuration (Admin SDK not initialised)', async () => {
    fb.getFirestore.mockImplementation(() => {
      throw new Error('Firebase not initialized. Call initializeFirebase() first.');
    });

    const res = await fetch(`${baseUrl}/health/ready`);
    const text = await res.text();

    expect(res.status).toBe(503);
    expect(JSON.parse(text)).toMatchObject({ status: 'not_ready', checks: { firestore: 'unavailable' } });
    expect(text).not.toMatch(/initiali[sz]/i);
  });

  it('returns 503 for invalid credentials, never exposing credential details', async () => {
    const { db } = dbWithProbe(async () => {
      throw Object.assign(
        new Error(
          '16 UNAUTHENTICATED: invalid_grant for firebase-adminsdk@farm-form.iam.gserviceaccount.com ' +
            'private_key=-----BEGIN PRIVATE KEY-----abc',
        ),
        { code: 16 },
      );
    });
    fb.getFirestore.mockReturnValue(db);

    const res = await fetch(`${baseUrl}/health/ready`);
    const text = await res.text();

    expect(res.status).toBe(503);
    expect(JSON.parse(text)).toMatchObject({ status: 'not_ready', checks: { firestore: 'unavailable' } });
    expect(text).not.toMatch(/UNAUTHENTICATED|invalid_grant|private|gserviceaccount|farm-form|test-project/i);
  });

  it('returns 503 timeout within the 3 second limit when Firestore hangs', async () => {
    const { db } = dbWithProbe(() => new Promise(() => undefined));
    fb.getFirestore.mockReturnValue(db);

    const started = Date.now();
    const res = await fetch(`${baseUrl}/health/ready`);
    const elapsed = Date.now() - started;
    const body = await res.json();

    expect(res.status).toBe(503);
    expect(body).toMatchObject({ status: 'not_ready', checks: { firestore: 'timeout' } });
    expect(elapsed).toBeGreaterThanOrEqual(2900);
    expect(elapsed).toBeLessThan(3500);
  }, 10_000);

  it('reuses one probe across rapid and concurrent requests (bounded Firestore reads)', async () => {
    const { db, docGet } = dbWithProbe(async () => ({ exists: false }));
    fb.getFirestore.mockReturnValue(db);

    const responses = await Promise.all(
      Array.from({ length: 20 }, () => fetch(`${baseUrl}/health/ready`)),
    );
    await fetch(`${baseUrl}/health/ready`);

    expect(responses.every((r) => r.status === 200)).toBe(true);
    expect(docGet).toHaveBeenCalledTimes(1);
  });

  it('does not fail open: a ready result is not reported after a failed probe', async () => {
    fb.getFirestore.mockImplementation(() => {
      throw new Error('boom');
    });

    const first = await fetch(`${baseUrl}/health/ready`);
    const second = await fetch(`${baseUrl}/health/ready`);

    expect(first.status).toBe(503);
    expect(second.status).toBe(503);
  });
});

describe('GET /health (unchanged)', () => {
  it('still returns 200 {"status":"ok"} without touching Firestore', async () => {
    const res = await fetch(`${baseUrl}/health`);
    const text = await res.text();

    expect(res.status).toBe(200);
    expect(text).toBe('{"status":"ok"}');
    expect(fb.getFirestore).not.toHaveBeenCalled();
  });

  it('still returns 200 even when Firestore is down', async () => {
    fb.getFirestore.mockImplementation(() => {
      throw new Error('down');
    });

    const res = await fetch(`${baseUrl}/health`);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });
});
