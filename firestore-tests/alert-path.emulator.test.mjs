// Threshold-alert write path, exactly as the deployed frontend (Happy_Farm_ERP_Frontend @ ed11f7f) does it:
// notificationService.commitNotificationWrites -> runTransaction(get(notifications/{id}); if !exists set(...)).
// Payload from baseNotification() + buildNotificationDeliveryChannels(). Local emulator only.
import { describe, it, before, beforeEach, after } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, setDoc, getDoc, runTransaction } from 'firebase/firestore';

const here = dirname(fileURLToPath(import.meta.url));
const RULES = readFileSync(process.env.RULES_FILE || resolve(here, '../firestore.rules'), 'utf8');
let env;
const as = (uid) => env.authenticatedContext(uid).firestore();
const NOW = new Date().toISOString();
const DAY = NOW.slice(0, 10);

function alert(type, priority, farmId, source) {
  const crit = priority === 'CRITICAL', warn = priority === 'WARNING';
  return {
    id: `${type}_${farmId}_${DAY}`, type, priority, title: 'High mortality', message: 'Mortality above threshold',
    farmId, farmName: farmId, reportDate: DAY, targetRoles: ['admin', 'supervisor'],
    channels: crit ? ['IN_APP', 'SMS', 'EMAIL'] : warn ? ['IN_APP', 'EMAIL'] : ['IN_APP'],
    delivery: {
      inApp: { enabled: true, status: 'delivered', provider: 'in_app_engine', deliveredAt: NOW, failureReason: null },
      sms: { enabled: crit, status: crit ? 'pending_provider' : 'disabled', provider: null, deliveredAt: null, failureReason: null },
      email: { enabled: crit || warn, status: crit || warn ? 'pending_provider' : 'disabled', provider: null, deliveredAt: null, failureReason: null },
    },
    createdAt: NOW, source, resolved: false, resolvedAt: null, resolvedBy: null, resolvedByName: null, resolutionNotes: null,
  };
}
// Mirror of commitNotificationWrites for one alert.
const frontendCommit = (db, a) => runTransaction(db, async (t) => {
  const ref = doc(db, 'notifications', a.id);
  const snap = await t.get(ref);
  if (!snap.exists()) t.set(ref, a);
});

before(async () => {
  const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':');
  env = await initializeTestEnvironment({ projectId: 'demo-happyfarm-rules', firestore: { rules: RULES, host, port: Number(port) } });
});
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'users/admin'), { role: 'admin', active: true, farmIds: [] });
    await setDoc(doc(db, 'users/sup'), { role: 'supervisor', active: true, farmIds: ['AP12'] });
    await setDoc(doc(db, 'users/f12'), { role: 'farmer', active: true, farmIds: ['AP12'] });
  });
});
after(async () => { await env?.cleanup(); });

describe('Threshold alert writes (frontend transaction path)', () => {
  it('farmer report submission: CRITICAL mortality alert via frontend transaction', () =>
    assertSucceeds(frontendCommit(as('f12'), alert('mortality_critical', 'CRITICAL', 'AP12', 'daily_report'))));
  it('farmer report submission: same alert as a plain create (no transaction read)', () => {
    const a = alert('mortality_critical', 'CRITICAL', 'AP12', 'daily_report');
    return assertSucceeds(setDoc(doc(as('f12'), 'notifications', a.id), a));
  });
  it('farmer feed change: feed_stock_depleted via frontend transaction', () =>
    assertSucceeds(frontendCommit(as('f12'), alert('feed_stock_depleted', 'CRITICAL', 'AP12', 'feed_inventory'))));
  it('supervisor bootstrap: alert for assigned farm via frontend transaction', () =>
    assertSucceeds(frontendCommit(as('sup'), alert('mortality_warning', 'WARNING', 'AP12', 'bootstrap'))));
  it('supervisor missing-report check via frontend transaction', () =>
    assertSucceeds(frontendCommit(as('sup'), alert('missing_report', 'WARNING', 'AP12', 'missing_report_check'))));
  it('admin bootstrap via frontend transaction', () =>
    assertSucceeds(frontendCommit(as('admin'), alert('production_drop', 'WARNING', 'AP12', 'bootstrap'))));
  it('farmer cannot raise an alert for another farm', () =>
    assertFails(frontendCommit(as('f12'), alert('mortality_critical', 'CRITICAL', 'AP15', 'daily_report'))));
});
