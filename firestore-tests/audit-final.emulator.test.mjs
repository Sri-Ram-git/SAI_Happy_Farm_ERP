// Final audit regression suite (2026-12-08) — local emulator only (demo-* project id).
// Replays exact payloads of the deployed frontend (Happy_Farm_ERP_Frontend @ ed11f7f).
// Run: firebase emulators:exec --config ../firebase.json --only firestore --project demo-happyfarm-rules \
//        "node --test --test-concurrency=1 audit-final.emulator.test.mjs"
import { describe, it, before, beforeEach, after } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, setDoc, getDoc, getDocs, collection, query, where, runTransaction } from 'firebase/firestore';

const here = dirname(fileURLToPath(import.meta.url));
const RULES = readFileSync(process.env.RULES_FILE || resolve(here, '../firestore.rules'), 'utf8');
let env;
const as = (uid) => env.authenticatedContext(uid).firestore();
const NOW = new Date().toISOString();
const TODAY = NOW.slice(0, 10);

async function seed() {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const put = (p, d) => setDoc(doc(db, p), d);
    await put('users/admin', { role: 'admin', active: true, farmIds: [] });
    await put('users/sup', { role: 'supervisor', active: true, farmIds: ['AP12'] });
    await put('users/f12', { role: 'farmer', active: true, farmIds: ['AP12'] });
    await put('users/f1', { role: 'farmer', active: true, farmIds: ['AP1'] });
    await put('users/f15', { role: 'farmer', active: true, farmIds: ['AP15'] });
    await put('farms/AP12', { name: 'A12', currentFeedKg: 0 });
    await put('farms/AP15', { name: 'A15', currentFeedKg: 10 });
    await put('dailyReportLocks/weekly_AP15_W5', { farmId: 'AP15', weekNumber: 5, bodyWeight: { min: 1, max: 2, avg: 1.5 }, submittedBy: 'f15' });
    await put('dailyReportLocks/weekly_AP12_W54', { farmId: 'AP12', weekNumber: 54, submittedBy: 'f12' });
    await put(`notifications/existing_AP12_${TODAY}`, {
      id: `existing_AP12_${TODAY}`, farmId: 'AP12', source: 'daily_report', type: 'existing', createdAt: NOW,
      targetRoles: ['admin', 'supervisor'], channels: ['IN_APP'], priority: 'INFO', readBy: [],
    });
    await put(`notifications/missing_report_AP12_${TODAY}`, {
      id: `missing_report_AP12_${TODAY}`, farmId: 'AP12', source: 'missing_report_check', type: 'missing_report', createdAt: NOW,
      targetRoles: ['admin', 'supervisor'], channels: ['IN_APP'], priority: 'WARNING', readBy: [],
    });
  });
}

before(async () => {
  const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':');
  env = await initializeTestEnvironment({ projectId: 'demo-happyfarm-rules', firestore: { rules: RULES, host, port: Number(port) } });
});
beforeEach(seed);
after(async () => { await env?.cleanup(); });

// Weekly metrics lock written by reportService (transaction.set merge) for the farmer's own farm.
const weekly = (farmId, n, by) => ({
  farmId, weekNumber: n, reportDate: TODAY, bodyWeight: { min: 1, max: 2, avg: 1.5 }, ammoniaPpm: null,
  submittedBy: by, submittedAt: NOW, updatedAt: NOW,
});

describe('AUD-1 dailyReportLocks cross-farm tampering', () => {
  it('DENY farmer AP12 overwriting farm AP15 weekly lock (farmId relabelled to AP12)', () =>
    assertFails(setDoc(doc(as('f12'), 'dailyReportLocks/weekly_AP15_W5'), weekly('AP12', 5, 'f12'), { merge: true })));
  it('DENY farmer AP12 creating a lock under farm AP15 id', () =>
    assertFails(setDoc(doc(as('f12'), 'dailyReportLocks/weekly_AP15_W6'), weekly('AP12', 6, 'f12'))));
  it('DENY prefix confusion (farm AP1 claiming weekly_AP12_W7)', () =>
    assertFails(setDoc(doc(as('f1'), 'dailyReportLocks/weekly_AP12_W7'), weekly('AP1', 7, 'f1'))));
  it('DENY farmer creating a daily lock for another farm', () =>
    assertFails(setDoc(doc(as('f12'), `dailyReportLocks/AP15_${TODAY}`), { farmId: 'AP12', submissionDate: TODAY })));
  it('ALLOW farmer creating own weekly lock (deployed payload)', () =>
    assertSucceeds(setDoc(doc(as('f12'), 'dailyReportLocks/weekly_AP12_W55'), weekly('AP12', 55, 'f12'), { merge: true })));
  it('ALLOW farmer updating own weekly lock inside a transaction', () => {
    const db = as('f12');
    return assertSucceeds(runTransaction(db, async (t) => {
      const ref = doc(db, 'dailyReportLocks/weekly_AP12_W54');
      await t.get(ref);
      t.set(ref, weekly('AP12', 54, 'f12'), { merge: true });
    }));
  });
  it('ALLOW farmer reading own weekly lock', () => assertSucceeds(getDoc(doc(as('f12'), 'dailyReportLocks/weekly_AP12_W54'))));
  it('ALLOW supervisor writing assigned farm weekly lock', () =>
    assertSucceeds(setDoc(doc(as('sup'), 'dailyReportLocks/weekly_AP12_W56'), weekly('AP12', 56, 'sup'), { merge: true })));
  it('ALLOW admin writing any lock id', () =>
    assertSucceeds(setDoc(doc(as('admin'), 'dailyReportLocks/custom-import-key'), { farmId: 'AP15', submissionDate: TODAY })));
});

// notificationService.commitNotificationWrites: transaction.get(id) then set if missing.
const critical = (id, farmId, source) => ({
  id, type: 'feed_stock_depleted', priority: 'CRITICAL', title: 'Feed Stock Depleted', message: 'm',
  farmId, farmName: farmId, reportDate: TODAY, targetRoles: ['admin', 'supervisor'], channels: ['IN_APP', 'SMS', 'EMAIL'],
  delivery: {
    inApp: { enabled: true, status: 'delivered', provider: 'in_app_engine', deliveredAt: NOW, failureReason: null },
    sms: { enabled: true, status: 'pending_provider', provider: null, deliveredAt: null, failureReason: null },
    email: { enabled: true, status: 'pending_provider', provider: null, deliveredAt: null, failureReason: null },
  },
  createdAt: NOW, source, resolved: false, resolvedAt: null, resolvedBy: null, resolvedByName: null, resolutionNotes: null,
});
const commitLikeProduction = (uid, id, data) => {
  const db = as(uid);
  return runTransaction(db, async (t) => {
    const ref = doc(db, `notifications/${id}`);
    const snap = await t.get(ref);
    if (!snap.exists()) t.set(ref, data);
  });
};

describe('AUD-2 farmer-triggered alerts (exact production transaction)', () => {
  it('ALLOW farmer creating a new feed-stock alert for own farm', () =>
    assertSucceeds(commitLikeProduction('f12', `feed_stock_depleted_AP12_${TODAY}`, critical(`feed_stock_depleted_AP12_${TODAY}`, 'AP12', 'feed_inventory'))));
  it('ALLOW farmer re-submitting when the report alert already exists (no-op)', () =>
    assertSucceeds(commitLikeProduction('f12', `existing_AP12_${TODAY}`, critical(`existing_AP12_${TODAY}`, 'AP12', 'daily_report'))));
  it('DENY farmer creating an alert for another farm', () =>
    assertFails(commitLikeProduction('f12', `feed_stock_depleted_AP15_${TODAY}`, critical(`feed_stock_depleted_AP15_${TODAY}`, 'AP15', 'feed_inventory'))));
  it('DENY farmer reading a non-report alert of own farm (missing_report)', () =>
    assertFails(getDoc(doc(as('f12'), `notifications/missing_report_AP12_${TODAY}`))));
  it('DENY farmer listing notifications', () =>
    assertFails(getDocs(query(collection(as('f12'), 'notifications'), where('farmId', '==', 'AP12')))));
  it('DENY farmer reading another farm alert id', () =>
    assertFails(getDoc(doc(as('f15'), `notifications/existing_AP12_${TODAY}`))));
  it('ALLOW supervisor reading assigned-farm alert (markAsRead path)', () =>
    assertSucceeds(getDoc(doc(as('sup'), `notifications/missing_report_AP12_${TODAY}`))));
  it('DENY supervisor reading alert of an unassigned farm', async () => {
    await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'notifications/x_AP15'), { farmId: 'AP15', source: 'daily_report', createdAt: NOW }));
    await assertFails(getDoc(doc(as('sup'), 'notifications/x_AP15')));
  });
  it('DENY supervisor listing notifications without farm scope', () =>
    assertFails(getDocs(collection(as('sup'), 'notifications'))));
  it('ALLOW supervisor creating alert for assigned farm', () =>
    assertSucceeds(commitLikeProduction('sup', `feed_stock_depleted_AP12_${TODAY}`, critical(`feed_stock_depleted_AP12_${TODAY}`, 'AP12', 'feed_inventory'))));
});
