import { Router } from 'express';
import type * as admin from 'firebase-admin';
import { getFirestore } from '../config/firebase';
import {
  checkFirestoreReadiness,
  READINESS_TIMEOUT_MS,
  ReadinessResult,
} from '../services/readiness.service';
import { logger } from '../utils/logger';

export interface HealthRouterOptions {
  getDb?: () => admin.firestore.Firestore;
  timeoutMs?: number;
  /**
   * How long a probe result is reused. This route is deliberately exempt from
   * the API rate limiter, so the cache bounds Firestore reads (and cost) to at
   * most one per window no matter how often the endpoint is hit.
   */
  cacheMs?: number;
}

export const READINESS_CACHE_MS = 10_000;

/**
 * Readiness endpoint for uptime monitors: GET /health/ready.
 * Mount BEFORE the rate-limit middleware so monitor traffic never consumes
 * API rate-limit budget.
 */
export function createHealthRouter(options: HealthRouterOptions = {}): Router {
  const getDb = options.getDb ?? getFirestore;
  const timeoutMs = options.timeoutMs ?? READINESS_TIMEOUT_MS;
  const cacheMs = options.cacheMs ?? READINESS_CACHE_MS;

  let cached: { result: ReadinessResult; expiresAt: number } | null = null;
  let inFlight: Promise<ReadinessResult> | null = null;

  async function getReadiness(): Promise<ReadinessResult> {
    if (cached && Date.now() < cached.expiresAt) return cached.result;
    // Concurrent requests share one probe instead of each reading Firestore.
    if (!inFlight) {
      inFlight = checkFirestoreReadiness(getDb, timeoutMs)
        .then((result) => {
          cached = { result, expiresAt: Date.now() + cacheMs };
          if (!result.ready) {
            logger.warn('Readiness check failed', {
              firestore: result.firestore,
              errorCode: result.errorCode,
            });
          }
          return result;
        })
        .finally(() => {
          inFlight = null;
        });
    }
    return inFlight;
  }

  const router = Router();

  router.get('/health/ready', (_req, res) => {
    // getReadiness() never rejects (checkFirestoreReadiness catches everything).
    void getReadiness().then((result) => {
      res.setHeader('Cache-Control', 'no-store');
      res.status(result.ready ? 200 : 503).json({
        status: result.ready ? 'ready' : 'not_ready',
        checks: { firestore: result.firestore },
        timestamp: new Date().toISOString(),
      });
    });
  });

  return router;
}
