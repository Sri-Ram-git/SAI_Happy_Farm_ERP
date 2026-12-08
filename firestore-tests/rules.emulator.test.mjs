// Firestore security rules regression suite — runs ONLY against the local emulator.
// The project id is a `demo-*` id, which the Firebase emulator never connects to production.
// Run: cd firestore-tests && npm ci && npm test
import { describe, it, before, beforeEach, after } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import {
  doc, setDoc, getDoc, updateDoc, getDocs, collection, collectionGroup, query, where,
  addDoc, writeBatch, arrayUnion,
} from 'firebase/firestore';

const PROJECT_ID = 'demo-happyfarm-rules';
const here = dirname(fileURLToPath(import.meta.url));
// RULES_FILE lets you run the suite against another rules file (e.g. a negative control).
const RULES = readFileSync(process.env.RULES_FILE || resolve(here, '../firestore.rules'), 'utf8');

// ---- Dates (client uses IST calendar dates: yesterday/today/tomorrow) ----
const istDate = (offsetDays = 0) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date(Date.now() + offsetDays * 86400000));
const TODAY = istDate(0);
const YESTERDAY = istDate(-1);
const TOMORROW = istDate(1);
const OLD = istDate(-10);
const NOW = new Date().toISOString();

let env;
const as = (uid) => env.authenticatedContext(uid).firestore();
const anon = () => env.unauthenticatedContext().firestore();

async function seed() {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const put = (p, d) => setDoc(doc(db, p), d);
    await put('users/admin', { role: 'admin', active: true, farmIds: [], name: 'Admin' });
    await put('users/sup', { role: 'supervisor', active: true, farmIds: ['A'], name: 'Sup' });
    await put('users/supB', { role: 'supervisor', active: true, farmIds: ['B'], name: 'SupB' });
    await put('users/fA', { role: 'farmer', active: true, farmIds: ['A'], name: 'FA', email: 'a@x', createdAt: '2026-01-01' });
    await put('users/fB', { role: 'farmer', active: true, farmIds: ['B'], name: 'FB' });
    await put('users/fX', { role: 'farmer', active: false, farmIds: ['A'], name: 'FX' });
    await put('farms/A', {
      name: 'Farm A', initialBirdCount: 1000, currentBirdCount: 900, currentFeedKg: 500,
      totalFeedLoadedKg: 800, totalFeedConsumedKg: 300, inventoryInitialized: true,
    });
    await put('farms/B', { name: 'Farm B', initialBirdCount: 1000, currentBirdCount: 1000, currentFeedKg: 100, inventoryInitialized: true });
    // Legacy farm with a malformed untouched field — must not block counter updates.
    await put('farms/L', { name: 'Legacy', currentBirdCount: 50, currentFeedKg: 10, totalFeedLoadedKg: 'n/a' });
    await put('users/fL', { role: 'farmer', active: true, farmIds: ['L'], name: 'FL' });
    await put('flocks/flA', { farmId: 'A', flockId: 'flA', currentBirds: 900, totalMortality: 10, totalCulling: 0, totalEggs: 100, status: 'active', initialBirds: 1000 });
    await put('dailyReportLocks/weekly_B_W1', { farmId: 'B', weekNumber: 1, submittedBy: 'fB' });
    await put('dailyReportLocks/weekly_A_W1', { farmId: 'A', weekNumber: 1, submittedBy: 'fA' });
    await put('dailyReports/fA', { userId: 'fA', farmId: 'A' });
    // An old submitted log (outside the report window).
    await put(`dailyReports/fA/dailyLogs/${OLD}`, { userId: 'fA', farmId: 'A', submissionDate: OLD, mortality: 5, status: 'submitted', submissionVersion: 1 });
    await put(`dailyReports/fA/dailyLogs/${OLD}/revisions/v1`, { userId: 'fA', farmId: 'A', mortality: 5 });
    // Yesterday's V1 log (inside the window, correctable once).
    await put(`dailyReports/fA/dailyLogs/${YESTERDAY}`, {
      userId: 'fA', submittedBy: 'fA', farmId: 'A', submissionDate: YESTERDAY, submissionMethod: 'DIGITAL_FORM',
      submissionVersion: 1, status: 'submitted', mortality: 2, culling: 0, feedKg: 50,
    });
    await put('notifications/mort_crit_A_2026-01-01', {
      id: 'mort_crit_A_2026-01-01', type: 'mort_crit', farmId: 'A', targetRoles: ['admin', 'supervisor'],
      channels: ['IN_APP'], message: 'old', createdAt: '2026-01-01', readBy: [],
    });
  });
}

before(async () => {
  const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':');
  env = await initializeTestEnvironment({ projectId: PROJECT_ID, firestore: { rules: RULES, host, port: Number(port) } });
});
beforeEach(seed);
after(async () => { await env?.cleanup(); });

// ===================================================================
describe('Baseline protections (pre-existing)', () => {
  it('unauthenticated users cannot read farms', () => assertFails(getDoc(doc(anon(), 'farms/A'))));
  it('farmer cannot read another farm', () => assertFails(getDoc(doc(as('fA'), 'farms/B'))));
  it('inactive farmer cannot read own farm', () => assertFails(getDoc(doc(as('fX'), 'farms/A'))));
  it('farmer cannot escalate own role', () => assertFails(updateDoc(doc(as('fA'), 'users/fA'), { role: 'admin' })));
  it('farmer cannot change own farmIds', () => assertFails(updateDoc(doc(as('fA'), 'users/fA'), { farmIds: ['A', 'B'] })));
  it('farmer cannot write a report under another uid', () =>
    assertFails(setDoc(doc(as('fA'), `dailyReports/fB/dailyLogs/${TODAY}`), { userId: 'fA', farmId: 'A', submissionDate: TODAY })));
  it('farmer cannot write own report for an unassigned farm', () =>
    assertFails(setDoc(doc(as('fA'), `dailyReports/fA/dailyLogs/${TODAY}`), { userId: 'fA', farmId: 'B', submissionDate: TODAY })));
  it('farmer B cannot read farmer A log', () => assertFails(getDoc(doc(as('fB'), `dailyReports/fA/dailyLogs/${YESTERDAY}`))));
  it('collection-group query for another farm is denied', () =>
    assertFails(getDocs(query(collectionGroup(as('fA'), 'dailyLogs'), where('farmId', '==', 'B')))));
  it('farmer cannot read another farm lock', () => assertFails(getDoc(doc(as('fA'), 'dailyReportLocks/weekly_B_W1'))));
  it('non-admin cannot touch importBatches', () => assertFails(setDoc(doc(as('sup'), 'importBatches/x'), { a: 1 })));
  it('farmer cannot read notifications', () => assertFails(getDoc(doc(as('fA'), 'notifications/mort_crit_A_2026-01-01'))));
});

// ===================================================================
describe('F1 dailyReportLocks cross-farm tampering', () => {
  it('DENY farmer A overwriting farm B lock with farmId A', () =>
    assertFails(setDoc(doc(as('fA'), 'dailyReportLocks/weekly_B_W1'), { farmId: 'A', submittedBy: 'fA' })));
  it('DENY farmer A merge-updating farm B lock', () =>
    assertFails(setDoc(doc(as('fA'), 'dailyReportLocks/weekly_B_W1'), { farmId: 'A' }, { merge: true })));
  it('DENY farmer A squatting a future farm B lock id', () =>
    assertFails(setDoc(doc(as('fA'), 'dailyReportLocks/weekly_B_W9'), { farmId: 'A' })));
  it('DENY farmer creating a daily-format lock (admin import only)', () =>
    assertFails(setDoc(doc(as('fA'), `dailyReportLocks/A_${TODAY}`), { farmId: 'A' })));
  it('DENY lock-id prefix confusion (farm A claiming weekly_A_01_W1)', () =>
    assertFails(setDoc(doc(as('fA'), 'dailyReportLocks/weekly_A_01_W1'), { farmId: 'A' })));
  it('DENY farmer changing farmId of own lock', () =>
    assertFails(updateDoc(doc(as('fA'), 'dailyReportLocks/weekly_A_W1'), { farmId: 'B' })));
  it('ALLOW farmer creating own weekly lock', () =>
    assertSucceeds(setDoc(doc(as('fA'), 'dailyReportLocks/weekly_A_W5'), { farmId: 'A', weekNumber: 5, submittedBy: 'fA', updatedAt: NOW }, { merge: true })));
  it('ALLOW farmer merge-updating own weekly lock', () =>
    assertSucceeds(setDoc(doc(as('fA'), 'dailyReportLocks/weekly_A_W1'), { farmId: 'A', bodyWeight: { min: 1, max: 2, avg: 1.5 }, updatedAt: NOW }, { merge: true })));
  it('ALLOW farm B users still reading their own lock', () => assertSucceeds(getDoc(doc(as('fB'), 'dailyReportLocks/weekly_B_W1'))));
  it('ALLOW admin creating a daily import lock', () =>
    assertSucceeds(setDoc(doc(as('admin'), `dailyReportLocks/B_${OLD}`), { farmId: 'B', submissionDate: OLD })));
});

// ===================================================================
describe('F2 revisions are append-only', () => {
  it('DENY farmer overwriting an existing revision', () =>
    assertFails(updateDoc(doc(as('fA'), `dailyReports/fA/dailyLogs/${OLD}/revisions/v1`), { userId: 'fA', farmId: 'A', mortality: 0 })));
  it('DENY farmer creating a revision with a non-archive id', () =>
    assertFails(setDoc(doc(as('fA'), `dailyReports/fA/dailyLogs/${YESTERDAY}/revisions/v9`), { userId: 'fA', farmId: 'A' })));
  it('DENY farmer creating a revision outside the report window', () =>
    assertFails(setDoc(doc(as('fA'), `dailyReports/fA/dailyLogs/${istDate(-20)}/revisions/v1`), { userId: 'fA', farmId: 'A' })));
  it('ALLOW admin updating a revision', () =>
    assertSucceeds(updateDoc(doc(as('admin'), `dailyReports/fA/dailyLogs/${OLD}/revisions/v1`), { note: 'admin' })));
});

// ===================================================================
describe('F3 daily log history protection', () => {
  it('DENY farmer rewriting an old (out-of-window) log', () =>
    assertFails(updateDoc(doc(as('fA'), `dailyReports/fA/dailyLogs/${OLD}`), { userId: 'fA', farmId: 'A', mortality: 0 })));
  it('DENY farmer back-dating a new log', () =>
    assertFails(setDoc(doc(as('fA'), `dailyReports/fA/dailyLogs/${istDate(-15)}`), { userId: 'fA', farmId: 'A' })));
  it('DENY farmer creating a far-future log', () =>
    assertFails(setDoc(doc(as('fA'), `dailyReports/fA/dailyLogs/${istDate(5)}`), { userId: 'fA', farmId: 'A' })));
  it('DENY submissionDate that disagrees with the path date', () =>
    assertFails(setDoc(doc(as('fA'), `dailyReports/fA/dailyLogs/${TODAY}`), { userId: 'fA', farmId: 'A', submissionDate: OLD })));
  it('DENY re-homing a log to another farm on update', async () => {
    await env.withSecurityRulesDisabled((c) => updateDoc(doc(c.firestore(), 'users/fA'), { farmIds: ['A', 'B'] }));
    await assertFails(updateDoc(doc(as('fA'), `dailyReports/fA/dailyLogs/${YESTERDAY}`), { userId: 'fA', farmId: 'B' }));
  });
  it('DENY a second correction once the log is corrected (V2)', async () => {
    await env.withSecurityRulesDisabled((c) =>
      updateDoc(doc(c.firestore(), `dailyReports/fA/dailyLogs/${YESTERDAY}`), { submissionVersion: 2, status: 'corrected' }));
    await assertFails(setDoc(doc(as('fA'), `dailyReports/fA/dailyLogs/${YESTERDAY}`), { userId: 'fA', farmId: 'A', mortality: 9 }, { merge: true }));
  });
  it('DENY finalized log edits by farmer', async () => {
    await env.withSecurityRulesDisabled((c) => updateDoc(doc(c.firestore(), `dailyReports/fA/dailyLogs/${YESTERDAY}`), { status: 'finalized' }));
    await assertFails(setDoc(doc(as('fA'), `dailyReports/fA/dailyLogs/${YESTERDAY}`), { userId: 'fA', farmId: 'A', mortality: 9 }, { merge: true }));
  });
  it('ALLOW admin editing any log', () =>
    assertSucceeds(updateDoc(doc(as('admin'), `dailyReports/fA/dailyLogs/${OLD}`), { remarks: 'admin note' })));
});

// ===================================================================
describe('F4 farm inventory value validation', () => {
  it('DENY farmer setting bird count above initialBirdCount', () =>
    assertFails(updateDoc(doc(as('fA'), 'farms/A'), { currentBirdCount: 999999 })));
  it('DENY farmer setting a negative bird count', () =>
    assertFails(updateDoc(doc(as('fA'), 'farms/A'), { currentBirdCount: -1 })));
  it('DENY farmer setting a negative feed stock', () =>
    assertFails(updateDoc(doc(as('fA'), 'farms/A'), { currentFeedKg: -5 })));
  it('DENY non-numeric counter', () =>
    assertFails(updateDoc(doc(as('fA'), 'farms/A'), { currentFeedKg: '400' })));
  it('DENY farmer touching totalFeedLoadedKg (supervisor field)', () =>
    assertFails(updateDoc(doc(as('fA'), 'farms/A'), { totalFeedLoadedKg: 9000 })));
  it('ALLOW decrease on an inconsistent legacy farm (current > initial)', async () => {
    await env.withSecurityRulesDisabled((c) => updateDoc(doc(c.firestore(), 'farms/A'), { currentBirdCount: 1200 }));
    await assertSucceeds(updateDoc(doc(as('fA'), 'farms/A'), { currentBirdCount: 1195, updatedAt: NOW }));
  });
  it('DENY increase on an inconsistent legacy farm beyond initialBirdCount', async () => {
    await env.withSecurityRulesDisabled((c) => updateDoc(doc(c.firestore(), 'farms/A'), { currentBirdCount: 1200 }));
    await assertFails(updateDoc(doc(as('fA'), 'farms/A'), { currentBirdCount: 1300 }));
  });
  it('ALLOW correction increase up to initialBirdCount', () =>
    assertSucceeds(updateDoc(doc(as('fA'), 'farms/A'), { currentBirdCount: 1000 })));
  it('ALLOW untouched malformed legacy field not blocking a counter update', () =>
    assertSucceeds(setDoc(doc(as('fL'), 'farms/L'), { currentBirdCount: 49, inventoryUpdatedAt: NOW, updatedAt: NOW }, { merge: true })));
});

// ===================================================================
describe('F5 flock update allow-list', () => {
  it('DENY farmer setting negative totals', () =>
    assertFails(updateDoc(doc(as('fA'), 'flocks/flA'), { totalMortality: -50 })));
  it('DENY farmer adding an arbitrary field', () =>
    assertFails(updateDoc(doc(as('fA'), 'flocks/flA'), { notes: 'x' })));
  it('DENY farmer changing protected status', () =>
    assertFails(updateDoc(doc(as('fA'), 'flocks/flA'), { status: 'closed' })));
  it('DENY non-numeric currentBirds', () =>
    assertFails(updateDoc(doc(as('fA'), 'flocks/flA'), { currentBirds: 'many' })));
  it('ALLOW admin flock status toggle (AdminFlocksPage.updateFlock)', () =>
    assertSucceeds(updateDoc(doc(as('admin'), 'flocks/flA'), { status: 'closed', updatedAt: NOW })));
});

// ===================================================================
describe('F6/F7 transactions and feed logs', () => {
  it('DENY farmer creating a FEED_LOAD feedTransaction', () =>
    assertFails(addDoc(collection(as('fA'), 'farms/A/feedTransactions'), { farmId: 'A', type: 'FEED_LOAD', feedKg: 1e6, loadedBy: 'fA' })));
  it('DENY farmer creating a feedLog', () =>
    assertFails(addDoc(collection(as('fA'), 'logs/A/feedLogs'), { farmId: 'A', type: 'FEED_LOAD', quantityKg: 1e6, recordedBy: 'fA' })));
  it('DENY feedTransaction whose body farmId differs from the path', () =>
    assertFails(addDoc(collection(as('fA'), 'farms/A/feedTransactions'), { farmId: 'B', type: 'FEED_USAGE', feedKg: 1, userId: 'fA' })));
  it('DENY negative FEED_USAGE', () =>
    assertFails(addDoc(collection(as('fA'), 'farms/A/feedTransactions'), { farmId: 'A', type: 'FEED_USAGE', feedKg: -1, userId: 'fA' })));
  it('DENY FEED_USAGE stamped with another uid', () =>
    assertFails(addDoc(collection(as('fA'), 'farms/A/feedTransactions'), { farmId: 'A', type: 'FEED_USAGE', feedKg: 1, userId: 'fB' })));
  it('DENY supervisor FEED_LOAD on unassigned farm', () =>
    assertFails(addDoc(collection(as('sup'), 'farms/B/feedTransactions'), { farmId: 'B', type: 'FEED_LOAD', feedKg: 1, loadedBy: 'sup' })));
  it('DENY birdTransaction with mismatched farmId', () =>
    assertFails(addDoc(collection(as('fA'), 'farms/A/birdTransactions'), { farmId: 'B', type: 'MORTALITY', count: 1, userId: 'fA' })));
  it('DENY negative birdTransaction count', () =>
    assertFails(addDoc(collection(as('fA'), 'farms/A/birdTransactions'), { farmId: 'A', type: 'MORTALITY', count: -9999, userId: 'fA' })));
  it('DENY fractional birdTransaction count', () =>
    assertFails(addDoc(collection(as('fA'), 'farms/A/birdTransactions'), { farmId: 'A', type: 'CULLING', count: 1.5, userId: 'fA' })));
  it('DENY non-admin FLOCK_CREATION birdTransaction', () =>
    assertFails(addDoc(collection(as('sup'), 'farms/A/birdTransactions'), { farmId: 'A', type: 'FLOCK_CREATION', count: 10, userId: 'sup' })));
});

// ===================================================================
describe('F8/F9 notifications', () => {
  const id = `mort_crit_A_${TODAY}`;
  const alert = (over = {}) => ({
    id, type: 'mort_crit', priority: 'CRITICAL', title: 't', message: 'm', farmId: 'A', farmName: 'Farm A',
    reportDate: TODAY, targetRoles: ['admin', 'supervisor'], channels: ['IN_APP'],
    delivery: { inApp: 'active', email: 'future', sms: 'future' }, createdAt: NOW, source: 'daily_report', ...over,
  });
  it('ALLOW farmer creating a deterministic alert for own farm', () =>
    assertSucceeds(setDoc(doc(as('fA'), `notifications/${id}`), alert(), { merge: true })));
  it('ALLOW (W1) farmer refreshing an existing alert via merge write', () =>
    assertSucceeds(setDoc(doc(as('fA'), 'notifications/mort_crit_A_2026-01-01'),
      alert({ id: 'mort_crit_A_2026-01-01', message: 'new', reportDate: '2026-01-01' }), { merge: true })));
  it('DENY farmer forging a non-deterministic id', () =>
    assertFails(setDoc(doc(as('fA'), 'notifications/fake1'), alert({ id: 'fake1' }))));
  it('DENY farmer creating an unknown alert type', () =>
    assertFails(setDoc(doc(as('fA'), `notifications/admin_override_A_${TODAY}`), alert({ id: `admin_override_A_${TODAY}`, type: 'admin_override' }))));
  it('DENY farmer squatting another farm alert id', () =>
    assertFails(setDoc(doc(as('fA'), `notifications/mort_crit_B_${TODAY}`), alert({ id: `mort_crit_B_${TODAY}` }))));
  it('DENY alert targeting farmers or non-IN_APP channels', () =>
    assertFails(setDoc(doc(as('fA'), `notifications/${id}`), alert({ targetRoles: ['farmer'] }))));
  it('DENY supervisor moving an alert to another farm', () =>
    assertFails(updateDoc(doc(as('sup'), 'notifications/mort_crit_A_2026-01-01'), { farmId: 'B' })));
  it('DENY supervisor changing alert type', () =>
    assertFails(updateDoc(doc(as('sup'), 'notifications/mort_crit_A_2026-01-01'), { type: 'mort_warn' })));
  it('DENY supervisor marking read on behalf of another user', () =>
    assertFails(updateDoc(doc(as('sup'), 'notifications/mort_crit_A_2026-01-01'), { readBy: ['someoneElse'] })));
  it('DENY supervisor of another farm updating the alert', () =>
    assertFails(updateDoc(doc(as('supB'), 'notifications/mort_crit_A_2026-01-01'), { readBy: arrayUnion('supB') })));
  it('ALLOW supervisor markAsRead (arrayUnion own uid)', () =>
    assertSucceeds(updateDoc(doc(as('sup'), 'notifications/mort_crit_A_2026-01-01'), { readBy: arrayUnion('sup') })));
  it('ALLOW supervisor markAsRead fallback (explicit array append)', () =>
    assertSucceeds(updateDoc(doc(as('sup'), 'notifications/mort_crit_A_2026-01-01'), { readBy: ['sup'] })));
  it('ALLOW supervisor bootstrap merge write (missing_report)', () =>
    assertSucceeds(setDoc(doc(as('sup'), `notifications/missing_report_A_${TODAY}`),
      alert({ id: `missing_report_A_${TODAY}`, type: 'missing_report', source: 'bootstrap' }), { merge: true })));
  it('ALLOW supervisor notification query scoped by farmId in [...]', () =>
    assertSucceeds(getDocs(query(collection(as('sup'), 'notifications'), where('farmId', 'in', ['A'])))));
  it('ALLOW admin creating any notification id', () =>
    assertSucceeds(setDoc(doc(as('admin'), 'notifications/custom1'), alert({ id: 'custom1' }))));
});

// ===================================================================
describe('F10 auditLogs are Admin-SDK only', () => {
  it('DENY inactive user writing an audit log', () =>
    assertFails(addDoc(collection(as('fX'), 'auditLogs'), { userId: 'fX', action: 'FAKE' })));
  it('DENY active farmer writing an audit log', () =>
    assertFails(addDoc(collection(as('fA'), 'auditLogs'), { userId: 'fA', action: 'FAKE' })));
  it('DENY admin client writing an audit log (backend uses Admin SDK)', () =>
    assertFails(addDoc(collection(as('admin'), 'auditLogs'), { userId: 'admin', action: 'X' })));
  it('ALLOW admin reading audit logs', () => assertSucceeds(getDocs(collection(as('admin'), 'auditLogs'))));
  it('DENY supervisor reading audit logs', () => assertFails(getDocs(collection(as('sup'), 'auditLogs'))));
});

// ===================================================================
describe('F11 user profile self-update allow-list', () => {
  it('DENY farmer adding arbitrary profile fields', () =>
    assertFails(updateDoc(doc(as('fA'), 'users/fA'), { farmID: ['B'], isSuperUser: true })));
  it('DENY farmer changing email', () => assertFails(updateDoc(doc(as('fA'), 'users/fA'), { email: 'evil@x' })));
  it('DENY farmer changing createdAt (drives report-week calculation)', () =>
    assertFails(updateDoc(doc(as('fA'), 'users/fA'), { createdAt: '2020-01-01' })));
  it('ALLOW farmer updating own display name', () =>
    assertSucceeds(updateDoc(doc(as('fA'), 'users/fA'), { name: 'New Name', updatedAt: NOW })));
  it('ALLOW admin updating status / allocation', () =>
    assertSucceeds(updateDoc(doc(as('admin'), 'users/sup'), { farmIds: ['A', 'B'], active: true, updatedAt: NOW })));
});

// ===================================================================
describe('F12 user list queries (documented behaviour)', () => {
  it('ALLOW supervisor scoped list (getScopedUserQueries: array-contains-any)', () =>
    assertSucceeds(getDocs(query(collection(as('sup'), 'users'), where('farmIds', 'array-contains-any', ['A'])))));
  it('DENY supervisor unscoped role query (getUsersByRole — no callers; latent)', () =>
    assertFails(getDocs(query(collection(as('sup'), 'users'), where('role', '==', 'farmer')))));
  it('ALLOW admin unscoped role query', () =>
    assertSucceeds(getDocs(query(collection(as('admin'), 'users'), where('role', '==', 'farmer')))));
});

// ===================================================================
// Legitimate ERP workflows — mirror the exact client write sets in frontend/src/services.
describe('Workflows (must keep working)', () => {
  it('farmer initial submission V1 (reportService transaction write set)', async () => {
    const db = as('fA');
    const b = writeBatch(db);
    b.set(doc(db, 'flocks/flA'), { currentBirds: 895, totalMortality: 13, totalCulling: 2, totalEggs: 400, updatedAt: NOW }, { merge: true });
    b.set(doc(db, 'dailyReports/fA'), { userId: 'fA', farmId: 'A', flockId: 'flA', lastSubmissionDate: TODAY, updatedAt: NOW }, { merge: true });
    b.set(doc(db, `dailyReports/fA/dailyLogs/${TODAY}`), {
      userId: 'fA', submittedBy: 'fA', farmId: 'A', flockId: 'flA', submissionDate: TODAY, submissionMethod: 'DIGITAL_FORM',
      submissionVersion: 1, status: 'submitted', mortality: 3, culling: 2, feedKg: 40, closingBirdCount: 895, createdAt: NOW, updatedAt: NOW,
    }, { merge: true });
    b.set(doc(db, 'dailyReportLocks/weekly_A_W2'), { farmId: 'A', weekNumber: 2, reportDate: TODAY, bodyWeight: { min: 1, max: 2, avg: 1.5 }, submittedBy: 'fA', submittedAt: NOW, updatedAt: NOW }, { merge: true });
    b.set(doc(collection(db, 'farms/A/birdTransactions')), { farmId: 'A', flockId: 'flA', type: 'MORTALITY', count: 3, reportDate: TODAY, createdAt: NOW, userId: 'fA' });
    b.set(doc(collection(db, 'farms/A/birdTransactions')), { farmId: 'A', flockId: 'flA', type: 'CULLING', count: 2, reportDate: TODAY, createdAt: NOW, userId: 'fA' });
    b.set(doc(db, 'farms/A'), { currentBirdCount: 895, currentFeedKg: 460, totalFeedConsumedKg: 340, inventoryUpdatedAt: NOW, updatedAt: NOW }, { merge: true });
    b.set(doc(collection(db, 'farms/A/feedTransactions')), { farmId: 'A', flockId: 'flA', type: 'FEED_USAGE', feedKg: 40, reportDate: TODAY, createdAt: NOW, userId: 'fA' });
    await assertSucceeds(b.commit());
  });

  it('farmer submits for tomorrow (IST window edge)', () =>
    assertSucceeds(setDoc(doc(as('fA'), `dailyReports/fA/dailyLogs/${TOMORROW}`), { userId: 'fA', farmId: 'A', submissionDate: TOMORROW, submissionVersion: 1 }, { merge: true })));

  it('farmer V2 correction (archive v1 + signed FEED_USAGE_CORRECTION + corrected log)', async () => {
    const db = as('fA');
    const b = writeBatch(db);
    b.set(doc(db, `dailyReports/fA/dailyLogs/${YESTERDAY}/revisions/v1`), {
      userId: 'fA', submittedBy: 'fA', farmId: 'A', submissionDate: YESTERDAY, mortality: 2, feedKg: 50, archivedAt: NOW, archivedReason: 'FARMER_CORRECTION_V2',
    });
    b.set(doc(db, 'flocks/flA'), { currentBirds: 901, totalMortality: 9, totalCulling: 0, totalEggs: 100, updatedAt: NOW }, { merge: true });
    b.set(doc(db, 'farms/A'), { currentBirdCount: 901, currentFeedKg: 510, totalFeedConsumedKg: 290, inventoryUpdatedAt: NOW, updatedAt: NOW }, { merge: true });
    b.set(doc(collection(db, 'farms/A/feedTransactions')), { farmId: 'A', flockId: 'flA', type: 'FEED_USAGE_CORRECTION', feedKg: -10, reportDate: YESTERDAY, createdAt: NOW, userId: 'fA' });
    b.set(doc(db, 'dailyReports/fA'), { userId: 'fA', farmId: 'A', flockId: 'flA', lastSubmissionDate: YESTERDAY, updatedAt: NOW }, { merge: true });
    b.set(doc(db, `dailyReports/fA/dailyLogs/${YESTERDAY}`), {
      farmId: 'A', flockId: 'flA', userId: 'fA', submittedBy: 'fA', submissionDate: YESTERDAY, submissionMethod: 'DIGITAL_FORM',
      submissionVersion: 2, status: 'corrected', updatedAt: NOW, correctedAt: NOW, mortality: 1, feedKg: 40,
      previousVersionData: { mortality: 2, culling: 0, submittedAt: NOW },
    }, { merge: true });
    b.set(doc(db, 'dailyReportLocks/weekly_A_W1'), { farmId: 'A', weekNumber: 1, reportDate: YESTERDAY, submittedBy: 'fA', updatedAt: NOW }, { merge: true });
    await assertSucceeds(b.commit());
  });

  it('farmer V1 digital submission over an admin import (incl. CONFLICT rows stamped v2)', async () => {
    await env.withSecurityRulesDisabled((c) => setDoc(doc(c.firestore(), `dailyReports/fA/dailyLogs/${TODAY}`), {
      userId: 'fA', submittedBy: 'admin', farmId: 'A', submissionDate: TODAY, submissionMethod: 'HISTORICAL_IMPORT',
      submissionVersion: 2, status: 'submitted', mortality: 4, importBatchId: 'b1',
    }));
    const db = as('fA');
    const b = writeBatch(db);
    b.set(doc(db, `dailyReports/fA/dailyLogs/${TODAY}/revisions/imported_v1`), {
      userId: 'fA', submittedBy: 'admin', farmId: 'A', submissionMethod: 'HISTORICAL_IMPORT', mortality: 4,
      archivedAt: NOW, archivedReason: 'FARMER_INITIAL_DIGITAL_SUBMISSION_OVER_IMPORT',
    });
    b.set(doc(db, `dailyReports/fA/dailyLogs/${TODAY}`), {
      userId: 'fA', submittedBy: 'fA', farmId: 'A', submissionDate: TODAY, submissionMethod: 'DIGITAL_FORM',
      submissionVersion: 1, status: 'submitted', mortality: 3, updatedAt: NOW,
    }, { merge: true });
    b.set(doc(db, 'farms/A'), { currentBirdCount: 897, currentFeedKg: 480, totalFeedConsumedKg: 320, inventoryUpdatedAt: NOW, updatedAt: NOW }, { merge: true });
    b.set(doc(collection(db, 'farms/A/birdTransactions')), { farmId: 'A', flockId: 'flA', type: 'MORTALITY', count: 3, reportDate: TODAY, createdAt: NOW, userId: 'fA' });
    await assertSucceeds(b.commit());
  });

  it('supervisor feed load (inventoryService.addFeedLoad write set)', async () => {
    const db = as('sup');
    const b = writeBatch(db);
    b.set(doc(db, 'farms/A'), { currentFeedKg: 700, totalFeedLoadedKg: 1000, inventoryUpdatedAt: NOW, lastTransactionDate: TODAY, updatedAt: NOW }, { merge: true });
    const logRef = doc(collection(db, 'logs/A/feedLogs'));
    b.set(logRef, { logId: logRef.id, farmId: 'A', quantityKg: 200, previousStockKg: 500, newStockKg: 700, loadedAt: NOW, recordedBy: 'sup', notes: '', type: 'FEED_LOAD' });
    b.set(doc(collection(db, 'farms/A/feedTransactions')), { farmId: 'A', type: 'FEED_LOAD', feedKg: 200, reportDate: TODAY, createdAt: NOW, loadedBy: 'sup', notes: '' });
    await assertSucceeds(b.commit());
  });

  it('admin feed load on any farm', async () => {
    const db = as('admin');
    const b = writeBatch(db);
    b.set(doc(db, 'farms/B'), { currentFeedKg: 300, totalFeedLoadedKg: 300, updatedAt: NOW }, { merge: true });
    b.set(doc(collection(db, 'logs/B/feedLogs')), { farmId: 'B', quantityKg: 200, recordedBy: 'admin', type: 'FEED_LOAD' });
    b.set(doc(collection(db, 'farms/B/feedTransactions')), { farmId: 'B', type: 'FEED_LOAD', feedKg: 200, loadedBy: 'admin' });
    await assertSucceeds(b.commit());
  });

  it('admin createFlock (flock + farm + FLOCK_CREATION tx + flockLog)', async () => {
    const db = as('admin');
    const b = writeBatch(db);
    const fl = doc(collection(db, 'flocks'));
    b.set(fl, { farmId: 'A', flockId: fl.id, initialBirds: 500, currentBirds: 500, status: 'active', createdAt: NOW });
    b.set(doc(db, 'farms/A'), { currentBirdCount: 1400, initialBirdCount: 1500, inventoryInitialized: true, inventoryUpdatedAt: NOW, updatedAt: NOW }, { merge: true });
    b.set(doc(collection(db, 'farms/A/birdTransactions')), { farmId: 'A', flockId: fl.id, type: 'FLOCK_CREATION', count: 500, createdAt: NOW });
    b.set(doc(db, `logs/A/flockLogs/${fl.id}`), { farmId: 'A', flockId: fl.id, type: 'FLOCK_CREATION' });
    await assertSucceeds(b.commit());
  });

  it('admin historical import batch (old dates, other farmer, locks, feed logs, batch record)', async () => {
    const db = as('admin');
    const b = writeBatch(db);
    b.set(doc(db, 'dailyReports/fB'), { userId: 'fB', farmId: 'B', updatedAt: NOW }, { merge: true });
    b.set(doc(db, `dailyReports/fB/dailyLogs/${OLD}`), { userId: 'fB', submittedBy: 'admin', farmId: 'B', submissionDate: OLD, submissionMethod: 'HISTORICAL_IMPORT', submissionVersion: 1 }, { merge: true });
    b.set(doc(db, `dailyReportLocks/B_${OLD}`), { farmId: 'B', submissionDate: OLD, reportId: 'r', importBatchId: 'b1', createdAt: NOW });
    b.set(doc(db, 'dailyReportLocks/weekly_B_W3'), { farmId: 'B', weekNumber: 3, submittedBy: 'fB', importBatchId: 'b1' });
    b.set(doc(collection(db, 'logs/B/feedLogs')), { farmId: 'B', type: 'FEED_USAGE', quantityKg: 10 });
    b.set(doc(collection(db, 'farms/B/feedTransactions')), { farmId: 'B', type: 'FEED_USAGE', feedKg: 10, importBatchId: 'b1' });
    b.set(doc(db, 'importBatches/b1'), { batchId: 'b1', status: 'IMPORTED' });
    await assertSucceeds(b.commit());
  });

  it('supervisor reads assigned farm data and farmer logs', async () => {
    const db = as('sup');
    await assertSucceeds(getDoc(doc(db, 'farms/A')));
    await assertSucceeds(getDoc(doc(db, `dailyReports/fA/dailyLogs/${YESTERDAY}`)));
    await assertSucceeds(getDocs(query(collectionGroup(db, 'dailyLogs'), where('farmId', '==', 'A'))));
    await assertSucceeds(getDocs(query(collectionGroup(db, 'revisions'), where('farmId', '==', 'A'))));
    await assertSucceeds(getDocs(query(collection(db, 'farms/A/feedTransactions'))));
  });

  it('farmer reads own farm, flocks and weekly lock', async () => {
    const db = as('fA');
    await assertSucceeds(getDoc(doc(db, 'farms/A')));
    await assertSucceeds(getDocs(query(collection(db, 'flocks'), where('farmId', '==', 'A'))));
    await assertSucceeds(getDoc(doc(db, 'dailyReportLocks/weekly_A_W1')));
  });
});
