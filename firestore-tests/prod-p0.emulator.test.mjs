// Production P0 regression suite (2026-12-08) — local emulator only (demo-* project id).
// Mirrors the exact writes the deployed frontend (Happy_Farm_ERP_Frontend @ 9951f81 + fixes) performs,
// so a rules change cannot silently break a real workflow, and pins SEC-22 / SEC-23 closed.
// Run: firebase emulators:exec --config ../firebase.json --only firestore --project demo-happyfarm-rules \
//        "node --test --test-concurrency=1 prod-p0.emulator.test.mjs"
import { describe, it, before, beforeEach, after } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import {
  doc, setDoc, getDoc, getDocs, updateDoc, collection, collectionGroup, query, where, runTransaction,
} from 'firebase/firestore';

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
    await put('users/admin', { role: 'admin', active: true, farmIds: [], email: 'admin@x' });
    await put('users/sup', { role: 'supervisor', active: true, farmIds: ['AP12'], email: 'sup@x', phone_no: '1' });
    await put('users/sup2', { role: 'supervisor', active: true, farmIds: ['AP16', 'AP15'], email: 'sup2@x' });
    await put('users/f12', { role: 'farmer', active: true, farmIds: ['AP12'], email: 'f12@x', phone_no: '2' });
    await put('users/f15', { role: 'farmer', active: true, farmIds: ['AP15'], email: 'f15@x', phone_no: '3' });
    await put('users/legacy', { role: 'farmer', active: true, email: 'nofarmids@x' }); // no farmIds field
    await put('farms/AP12', { name: 'Farm Alpha 12', currentBirdCount: 6990, currentFeedKg: 975, totalFeedLoadedKg: 1350, totalFeedConsumedKg: 375, initialBirdCount: 7000, weekNumber: 54 });
    await put('farms/AP15', { name: 'happy_farm', currentBirdCount: 100, currentFeedKg: 1000, totalFeedLoadedKg: 1000 });
    await put('flocks/fl12', { farmId: 'AP12', flockId: 'fl12', currentBirds: 6990, initialBirds: 7000, status: 'active' });
  });
}

before(async () => {
  const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':');
  env = await initializeTestEnvironment({ projectId: 'demo-happyfarm-rules', firestore: { rules: RULES, host, port: Number(port) } });
});
beforeEach(seed);
after(async () => { await env?.cleanup(); });

describe('SEC-22 supervisor access to user profiles', () => {
  it('ALLOW supervisor reading own profile', () => assertSucceeds(getDoc(doc(as('sup'), 'users/sup'))));
  it('ALLOW supervisor reading farmer on shared farm', () => assertSucceeds(getDoc(doc(as('sup'), 'users/f12'))));
  it('DENY supervisor reading farmer on another farm', () => assertFails(getDoc(doc(as('sup'), 'users/f15'))));
  it('DENY supervisor reading admin profile', () => assertFails(getDoc(doc(as('sup'), 'users/admin'))));
  it('DENY supervisor reading another supervisor (no shared farm)', () => assertFails(getDoc(doc(as('sup'), 'users/sup2'))));
  it('DENY supervisor reading legacy profile without farmIds', () => assertFails(getDoc(doc(as('sup'), 'users/legacy'))));
  it('DENY supervisor listing the whole users collection', () => assertFails(getDocs(collection(as('sup'), 'users'))));
  it('ALLOW supervisor scoped list query (array-contains-any own farmIds)', async () => {
    const snap = await assertSucceeds(getDocs(query(collection(as('sup'), 'users'), where('farmIds', 'array-contains-any', ['AP12']))));
    const ids = snap.docs.map((d) => d.id).sort();
    if (JSON.stringify(ids) !== JSON.stringify(['f12', 'sup'])) throw new Error('unexpected ids ' + ids);
  });
  it('ALLOW multi-farm supervisor scoped list query', () =>
    assertSucceeds(getDocs(query(collection(as('sup2'), 'users'), where('farmIds', 'array-contains-any', ['AP16', 'AP15'])))));
  it('DENY supervisor scoped query that includes a farm they do not own', () =>
    assertFails(getDocs(query(collection(as('sup'), 'users'), where('farmIds', 'array-contains-any', ['AP12', 'AP15'])))));
  it('ALLOW admin listing all users', () => assertSucceeds(getDocs(collection(as('admin'), 'users'))));
  it('DENY farmer reading supervisor profile', () => assertFails(getDoc(doc(as('f12'), 'users/sup'))));
  it('DENY farmer listing users', () => assertFails(getDocs(collection(as('f12'), 'users'))));
});

describe('SEC-23 farm document writes', () => {
  it('ALLOW farmer report-submission farm write (exact deployed payload)', () =>
    assertSucceeds(setDoc(doc(as('f12'), 'farms/AP12'), {
      currentBirdCount: 6988, currentFeedKg: 950, totalFeedConsumedKg: 400, inventoryUpdatedAt: NOW, updatedAt: NOW,
    }, { merge: true })));
  it('ALLOW farmer report write inside a transaction', () =>
    { const db = as('f12'); return assertSucceeds(runTransaction(db, async (t) => {
      const ref = doc(db, 'farms/AP12'); const s = await t.get(ref);
      t.set(ref, { currentBirdCount: s.data().currentBirdCount - 1, currentFeedKg: 900, totalFeedConsumedKg: 450, inventoryUpdatedAt: NOW, updatedAt: NOW }, { merge: true });
    })); });
  it('DENY farmer renaming the farm', () => assertFails(updateDoc(doc(as('f12'), 'farms/AP12'), { name: 'x' })));
  it('DENY farmer changing totalFeedLoadedKg', () => assertFails(updateDoc(doc(as('f12'), 'farms/AP12'), { totalFeedLoadedKg: 1 })));
  it('DENY farmer changing weekNumber', () => assertFails(updateDoc(doc(as('f12'), 'farms/AP12'), { weekNumber: 1 })));
  it('DENY farmer writing another farm', () => assertFails(updateDoc(doc(as('f12'), 'farms/AP15'), { currentFeedKg: 1 })));
  it('ALLOW supervisor feed-load farm write (exact deployed payload)', () =>
    assertSucceeds(setDoc(doc(as('sup'), 'farms/AP12'), {
      currentFeedKg: 1000, totalFeedLoadedKg: 1375, inventoryUpdatedAt: NOW, lastTransactionDate: TODAY, updatedAt: NOW,
    }, { merge: true })));
  it('ALLOW supervisor feed-load transaction incl. idempotent feed log + transaction docs', () =>
    { const db = as('sup'); return assertSucceeds(runTransaction(db, async (t) => {
      const farmRef = doc(db, 'farms/AP12');
      const logRef = doc(db, 'logs/AP12/feedLogs/idem-key-123');
      const txRef = doc(db, 'farms/AP12/feedTransactions/idem-key-123');
      const s = await t.get(farmRef); const existing = await t.get(logRef);
      if (existing.exists()) return;
      t.set(farmRef, { currentFeedKg: s.data().currentFeedKg + 25, totalFeedLoadedKg: s.data().totalFeedLoadedKg + 25, inventoryUpdatedAt: NOW, lastTransactionDate: TODAY, updatedAt: NOW }, { merge: true });
      t.set(logRef, { logId: 'idem-key-123', farmId: 'AP12', quantityKg: 25, createdByUid: 'sup', recordedBy: 'sup', loadedAt: NOW });
      t.set(txRef, { farmId: 'AP12', type: 'FEED_LOAD', feedKg: 25, createdAt: NOW });
    })); });
  it('DENY supervisor renaming the farm', () => assertFails(updateDoc(doc(as('sup'), 'farms/AP12'), { name: 'x' })));
  it('DENY supervisor changing initialBirdCount', () => assertFails(updateDoc(doc(as('sup'), 'farms/AP12'), { initialBirdCount: 1 })));
  it('DENY supervisor writing unassigned farm', () => assertFails(updateDoc(doc(as('sup'), 'farms/AP15'), { currentFeedKg: 1 })));
  it('ALLOW admin renaming a farm', () => assertSucceeds(updateDoc(doc(as('admin'), 'farms/AP12'), { name: 'Renamed' })));
});

describe('Unchanged protections', () => {
  it('DENY farmer escalating own role', () => assertFails(updateDoc(doc(as('f12'), 'users/f12'), { role: 'admin' })));
  it('DENY supervisor adding farms to self', () => assertFails(updateDoc(doc(as('sup'), 'users/sup'), { farmIds: ['AP12', 'AP15'] })));
  it('DENY farmer creating a feed log (supervisor/admin only)', () =>
    assertFails(setDoc(doc(as('f12'), 'logs/AP12/feedLogs/x'), { farmId: 'AP12', quantityKg: 1, createdByUid: 'f12', recordedBy: 'f12' })));
  it('ALLOW farmer own daily log for assigned farm', () =>
    assertSucceeds(setDoc(doc(as('f12'), `dailyReports/f12/dailyLogs/${TODAY}`), { userId: 'f12', farmId: 'AP12', submissionDate: TODAY })));
  it('DENY farmer daily log under another uid', () =>
    assertFails(setDoc(doc(as('f12'), `dailyReports/f15/dailyLogs/${TODAY}`), { userId: 'f12', farmId: 'AP12', submissionDate: TODAY })));
  it('ALLOW supervisor farm-scoped dailyLogs collection-group date query', () =>
    assertSucceeds(getDocs(query(collectionGroup(as('sup'), 'dailyLogs'), where('farmId', 'in', ['AP12']), where('submissionDate', '>=', '2026-12-01'), where('submissionDate', '<=', TODAY)))));
  it('ALLOW admin dailyLogs collection-group date query', () =>
    assertSucceeds(getDocs(query(collectionGroup(as('admin'), 'dailyLogs'), where('submissionDate', '>=', '2026-12-01'), where('submissionDate', '<=', TODAY)))));
});
