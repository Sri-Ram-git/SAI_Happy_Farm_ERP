import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import type { AddressInfo } from 'net';
import type { Server } from 'http';

// Kept in its own file so the module-level API rate-limit counters start empty.
vi.mock('../config/firebase', () => ({
  initializeFirebase: vi.fn(),
  getFirebaseApp: vi.fn(),
  getFirestore: vi.fn(() => ({ doc: () => ({ get: async () => ({ exists: false }) }) })),
  getAuth: vi.fn(),
}));

import { createApp } from '../index';
import { getEnv } from '../config/environment';

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  const app = createApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('GET /health/ready and API rate limiting', () => {
  it('never consumes API rate-limit budget, and the limiter still guards other routes', async () => {
    const max = getEnv().RATE_LIMIT_MAX_REQUESTS;

    // Far more readiness probes than the whole API budget: all must succeed.
    for (let i = 0; i < max + 50; i++) {
      const res = await fetch(`${baseUrl}/health/ready`);
      expect(res.status).toBe(200);
    }

    // The full API budget is still available to a rate-limited route...
    for (let i = 0; i < max; i++) {
      const res = await fetch(`${baseUrl}/`);
      expect(res.status).toBe(200);
    }

    // ...and the limiter is genuinely active for it.
    const limited = await fetch(`${baseUrl}/`);
    expect(limited.status).toBe(429);

    // Readiness keeps answering even while this client is rate limited.
    const ready = await fetch(`${baseUrl}/health/ready`);
    expect(ready.status).toBe(200);
  }, 30_000);
});
