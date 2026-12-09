// SEC-26 notification inbox / device token / campaign rules — local emulator only (demo-* project id).
// Document shapes mirror backend src/services/notification.service.ts (merge/local-into-main-20261209)
// and src/notifications/store.ts. Frontend queries mirror Happy_Farm_ERP_Frontend @ ed11f7f.
// Run: firebase emulators:exec --config ../firebase.json --only firestore --project demo-happyfarm-rules \
//        "node --test --test-concurrency=1 inbox-rules.emulator.test.mjs"
import { describe, it, before, beforeEach, after } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import {
  doc, setDoc, getDoc, getDocs, updateDoc, deleteDoc, collection, collectionGroup, query, where, orderBy, limit,
} from 'firebase/firestore';

const here = dirname(fileURLToPath(import.meta.url));
const RULES = readFileSync(process.env.RULES_FILE || resolve(here, '../firestore.rules'), 'utf8');
let env;
const as = (uid) => env.authenticatedContext(uid).firestore();
const anon = () => env.unauthenticatedContext().firestore();
const NOW = new Date().toISOString();

const item = (recipientUid, recipientRole, farmId, campaignId, senderUid) => ({
  notificationId: campaignId, campaignId, title: 'Vaccination today', message: 'Please vaccinate flock',
  category: 'operations', priority: 'INFO', senderUid, senderName: 'S', senderRole: 'supervisor',
  recipientUid, recipientRole, farmId, actionUrl: '/farmer', read: false, readAt: null,
  deliveryStatus: 'no_tokens', pushSuccessCount: 0, pushFailureCount: 0, createdAt: NOW,
});
const campaign = (campaignId, senderUid, senderRole, targetFarmIds) => ({
  campaignId, title: 't', message: 'm', category: 'operations', priority: 'INFO', senderUid, senderName: 'S',
  senderRole, targetType: 'farms', targetRoles: ['farmer'], targetFarmIds, targetUserIds: [],
  recipientCount: 1, inAppDeliveredCount: 1, pushAttemptedCount: 0, pushDeliveredCount: 0, pushFailedCount: 0,
  readCount: 0, readByUids: [], actionUrl: null, createdAt: NOW,
});

async function seed() {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const put = (p, d) => setDoc(doc(db, p), d);
    await put('users/admin', { role: 'admin', active: true, farmIds: [] });
    await put('users/sup', { role: 'supervisor', active: true, farmIds: ['AP12'] });
    await put('users/sup2', { role: 'supervisor', active: true, farmIds: ['AP15', 'AP16'] });
    await put('users/f12', { role: 'farmer', active: true, farmIds: ['AP12'] });
    await put('users/f12b', { role: 'farmer', active: true, farmIds: ['AP12'] });
    await put('users/f15', { role: 'farmer', active: true, farmIds: ['AP15'] });
    await put('users/fOff', { role: 'farmer', active: false, farmIds: ['AP12'] });
    await put('farms/AP12', { name: 'Farm 12' });
    await put('farms/AP15', { name: 'Farm 15' });

    await put('userNotifications/f12/items/c1', item('f12', 'farmer', 'AP12', 'c1', 'sup'));
    await put('userNotifications/f12/items/c4', { ...item('f12', 'farmer', 'AP12', 'c4', 'admin'), read: true, readAt: NOW });
    await put('userNotifications/f12b/items/c1', item('f12b', 'farmer', 'AP12', 'c1', 'sup'));
    await put('userNotifications/f15/items/c3', item('f15', 'farmer', 'AP15', 'c3', 'sup2'));
    await put('userNotifications/sup/items/c2', item('sup', 'supervisor', 'AP12', 'c2', 'admin'));
    await put('userNotifications/fOff/items/c1', item('fOff', 'farmer', 'AP12', 'c1', 'sup'));

    await put('notificationCampaigns/c1', campaign('c1', 'sup', 'supervisor', ['AP12']));
    await put('notificationCampaigns/c2', campaign('c2', 'admin', 'admin', []));
    await put('notificationCampaigns/c3', campaign('c3', 'sup2', 'supervisor', ['AP15']));

    await put('users/f12/fcmTokens/tok12', { token: 'x'.repeat(40), tokenId: 'tok12', platform: 'web', active: true, createdAt: NOW });
    await put('users/sup/fcmTokens/tokS', { token: 'y'.repeat(40), tokenId: 'tokS', platform: 'web', active: true, createdAt: NOW });

    await put('system_settings/notification_routing', { smsEnabled: true });
    await put('notification_deliveries/n1__SMS__f12', { status: 'sent', maskedTo: '98xxxxxx10' });
    await put('notification_sms_quota/AP12_2026-12-09', { count: 1 });

    // Existing alert collection (unchanged rules), as written by the frontend.
    await put('notifications/mortality_critical_AP12_2026-12-09', {
      type: 'mortality_critical', priority: 'CRITICAL', farmId: 'AP12', targetRoles: ['admin', 'supervisor'],
      title: 'x', message: 'y', createdAt: NOW, readBy: [], resolved: false,
    });
    await put('notifications/mortality_critical_AP15_2026-12-09', {
      type: 'mortality_critical', priority: 'CRITICAL', farmId: 'AP15', targetRoles: ['admin', 'supervisor'],
      title: 'x', message: 'y', createdAt: NOW, readBy: [], resolved: false,
    });
  });
}

before(async () => {
  const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':');
  env = await initializeTestEnvironment({ projectId: 'demo-happyfarm-rules', firestore: { rules: RULES, host, port: Number(port) } });
});
beforeEach(seed);
after(async () => { await env?.cleanup(); });

const ids = (snap) => snap.docs.map((d) => d.id).sort().join(',');
const expectIds = (snap, want) => { if (ids(snap) !== want) throw new Error(`expected ${want}, got ${ids(snap)}`); };

describe('Inbox items: authorized access', () => {
  it('ALLOW farmer reading own inbox item', () => assertSucceeds(getDoc(doc(as('f12'), 'userNotifications/f12/items/c1'))));
  it('ALLOW supervisor reading own inbox item', () => assertSucceeds(getDoc(doc(as('sup'), 'userNotifications/sup/items/c2'))));
  it('ALLOW admin reading own (empty) inbox', () => assertSucceeds(getDocs(collection(as('admin'), 'userNotifications/admin/items'))));
  it('ALLOW owner listing inbox newest-first (expected client query shape)', async () => {
    const snap = await assertSucceeds(getDocs(query(collection(as('f12'), 'userNotifications/f12/items'), orderBy('createdAt', 'desc'), limit(50))));
    expectIds(snap, 'c1,c4');
  });
  it('ALLOW owner listing unread items only', async () => {
    const snap = await assertSucceeds(getDocs(query(collection(as('f12'), 'userNotifications/f12/items'), where('read', '==', false))));
    expectIds(snap, 'c1');
  });
});

describe('Inbox items: cross-user and cross-farm isolation', () => {
  it('DENY farmer reading another farmer on the SAME farm', () => assertFails(getDoc(doc(as('f12'), 'userNotifications/f12b/items/c1'))));
  it('DENY farmer reading a farmer on ANOTHER farm', () => assertFails(getDoc(doc(as('f12'), 'userNotifications/f15/items/c3'))));
  it('DENY farmer listing another farmer inbox', () => assertFails(getDocs(collection(as('f15'), 'userNotifications/f12/items'))));
  it('DENY supervisor reading an assigned farmer inbox', () => assertFails(getDoc(doc(as('sup'), 'userNotifications/f12/items/c1'))));
  it('DENY supervisor reading an unassigned farmer inbox', () => assertFails(getDoc(doc(as('sup'), 'userNotifications/f15/items/c3'))));
  it('DENY admin reading a user inbox directly (backend only)', () => assertFails(getDoc(doc(as('admin'), 'userNotifications/f12/items/c1'))));
  it('DENY collection-group query over all inboxes (farmer)', () => assertFails(getDocs(collectionGroup(as('f12'), 'items'))));
  it('DENY collection-group query filtered to own uid', () =>
    assertFails(getDocs(query(collectionGroup(as('f12'), 'items'), where('recipientUid', '==', 'f12')))));
  it('DENY collection-group query over all inboxes (admin)', () => assertFails(getDocs(collectionGroup(as('admin'), 'items'))));
  it('DENY reading the inbox container document', () => assertFails(getDoc(doc(as('f12'), 'userNotifications/f12'))));
  it('DENY listing the userNotifications collection', () => assertFails(getDocs(collection(as('admin'), 'userNotifications'))));
});

describe('Inbox items: account state', () => {
  it('DENY deactivated user reading own inbox', () => assertFails(getDoc(doc(as('fOff'), 'userNotifications/fOff/items/c1'))));
  it('DENY signed-in user with no profile', () => assertFails(getDocs(collection(as('ghost'), 'userNotifications/ghost/items'))));
  it('DENY unauthenticated read', () => assertFails(getDoc(doc(anon(), 'userNotifications/f12/items/c1'))));
});

describe('Inbox items: missing documents', () => {
  it('ALLOW owner get of a missing own item (returns not-found, no data)', async () => {
    const s = await assertSucceeds(getDoc(doc(as('f12'), 'userNotifications/f12/items/nope')));
    if (s.exists()) throw new Error('should not exist');
  });
  it('DENY get of a missing item in another inbox (no existence oracle)', () => assertFails(getDoc(doc(as('f12'), 'userNotifications/f15/items/nope'))));
  it('ALLOW owner listing an empty inbox', () => assertSucceeds(getDocs(collection(as('f15'), 'userNotifications/f15/items'))));
});

describe('Inbox items: unauthorized writes', () => {
  it('DENY owner creating an item in own inbox', () => assertFails(setDoc(doc(as('f12'), 'userNotifications/f12/items/fake'), item('f12', 'farmer', 'AP12', 'fake', 'admin'))));
  it('DENY supervisor creating an item in an assigned farmer inbox', () => assertFails(setDoc(doc(as('sup'), 'userNotifications/f12/items/fake'), item('f12', 'farmer', 'AP12', 'fake', 'sup'))));
  it('DENY admin creating an item directly', () => assertFails(setDoc(doc(as('admin'), 'userNotifications/f12/items/fake'), item('f12', 'farmer', 'AP12', 'fake', 'admin'))));
  it('DENY owner marking own item read directly (use PATCH /inbox/:id/read)', () => assertFails(updateDoc(doc(as('f12'), 'userNotifications/f12/items/c1'), { read: true, readAt: NOW })));
  it('DENY owner rewriting the message', () => assertFails(updateDoc(doc(as('f12'), 'userNotifications/f12/items/c1'), { message: 'tampered' })));
  it('DENY owner deleting own item', () => assertFails(deleteDoc(doc(as('f12'), 'userNotifications/f12/items/c1'))));
  it('DENY admin deleting an item', () => assertFails(deleteDoc(doc(as('admin'), 'userNotifications/f12/items/c1'))));
  it('DENY writing the inbox container document', () => assertFails(setDoc(doc(as('f12'), 'userNotifications/f12'), { x: 1 })));
});

describe('Device tokens: no client access', () => {
  it('DENY owner reading own token', () => assertFails(getDoc(doc(as('f12'), 'users/f12/fcmTokens/tok12'))));
  it('DENY owner listing own tokens', () => assertFails(getDocs(collection(as('f12'), 'users/f12/fcmTokens'))));
  it('DENY owner registering a token directly', () => assertFails(setDoc(doc(as('f12'), 'users/f12/fcmTokens/new'), { token: 'z'.repeat(40), active: true })));
  it('DENY owner deleting own token directly', () => assertFails(deleteDoc(doc(as('f12'), 'users/f12/fcmTokens/tok12'))));
  it('DENY supervisor reading an assigned farmer token', () => assertFails(getDoc(doc(as('sup'), 'users/f12/fcmTokens/tok12'))));
  it('DENY admin reading tokens', () => assertFails(getDocs(collection(as('admin'), 'users/f12/fcmTokens'))));
  it('DENY farmer planting a token on another user', () => assertFails(setDoc(doc(as('f12'), 'users/sup/fcmTokens/evil'), { token: 'z'.repeat(40), active: true })));
  it('DENY collection-group token query (admin)', () => assertFails(getDocs(collectionGroup(as('admin'), 'fcmTokens'))));
});

describe('Sent campaigns', () => {
  it('ALLOW admin reading any campaign', () => assertSucceeds(getDoc(doc(as('admin'), 'notificationCampaigns/c1'))));
  it('ALLOW admin listing all campaigns', async () => expectIds(await assertSucceeds(getDocs(collection(as('admin'), 'notificationCampaigns'))), 'c1,c2,c3'));
  it('ALLOW admin get of a missing campaign', () => assertSucceeds(getDoc(doc(as('admin'), 'notificationCampaigns/nope'))));
  it('ALLOW supervisor reading own campaign', () => assertSucceeds(getDoc(doc(as('sup'), 'notificationCampaigns/c1'))));
  it('ALLOW supervisor listing own campaigns with senderUid filter', async () =>
    expectIds(await assertSucceeds(getDocs(query(collection(as('sup'), 'notificationCampaigns'), where('senderUid', '==', 'sup')))), 'c1'));
  it('DENY supervisor listing campaigns without senderUid filter', () => assertFails(getDocs(collection(as('sup'), 'notificationCampaigns'))));
  it('DENY supervisor querying another sender', () => assertFails(getDocs(query(collection(as('sup'), 'notificationCampaigns'), where('senderUid', '==', 'sup2')))));
  it('DENY supervisor reading another supervisor campaign (other farm)', () => assertFails(getDoc(doc(as('sup'), 'notificationCampaigns/c3'))));
  it('DENY supervisor reading an admin campaign', () => assertFails(getDoc(doc(as('sup'), 'notificationCampaigns/c2'))));
  it('DENY supervisor get of a missing campaign', () => assertFails(getDoc(doc(as('sup'), 'notificationCampaigns/nope'))));
  it('DENY farmer reading a campaign that targeted them', () => assertFails(getDoc(doc(as('f12'), 'notificationCampaigns/c1'))));
  it('DENY farmer listing campaigns', () => assertFails(getDocs(collection(as('f12'), 'notificationCampaigns'))));
  it('DENY deactivated user reading campaigns', () => assertFails(getDoc(doc(as('fOff'), 'notificationCampaigns/c1'))));
  it('DENY admin creating a campaign directly', () => assertFails(setDoc(doc(as('admin'), 'notificationCampaigns/new'), campaign('new', 'admin', 'admin', []))));
  it('DENY supervisor creating a campaign directly', () => assertFails(setDoc(doc(as('sup'), 'notificationCampaigns/new'), campaign('new', 'sup', 'supervisor', ['AP12']))));
  it('DENY supervisor editing own campaign', () => assertFails(updateDoc(doc(as('sup'), 'notificationCampaigns/c1'), { readCount: 99 })));
  it('DENY supervisor taking over a campaign (senderUid change)', () => assertFails(updateDoc(doc(as('sup'), 'notificationCampaigns/c3'), { senderUid: 'sup' })));
  it('DENY admin deleting a campaign', () => assertFails(deleteDoc(doc(as('admin'), 'notificationCampaigns/c1'))));
});

describe('Role escalation', () => {
  it('DENY farmer promoting self to admin', () => assertFails(updateDoc(doc(as('f12'), 'users/f12'), { role: 'admin' })));
  it('DENY farmer promoting self to supervisor', () => assertFails(updateDoc(doc(as('f12'), 'users/f12'), { role: 'supervisor' })));
  it('DENY farmer adding a farm to self', () => assertFails(updateDoc(doc(as('f12'), 'users/f12'), { farmIds: ['AP12', 'AP15'] })));
  it('DENY deactivated user re-activating self', () => assertFails(updateDoc(doc(as('fOff'), 'users/fOff'), { active: true })));
  it('DENY supervisor promoting self to admin', () => assertFails(updateDoc(doc(as('sup'), 'users/sup'), { role: 'admin' })));
  it('DENY farmer forging a campaign as the supervisor', () => assertFails(setDoc(doc(as('f12'), 'notificationCampaigns/forged'), campaign('forged', 'sup', 'supervisor', ['AP12']))));
});

describe('Backend-only SMS collections', () => {
  for (const p of ['system_settings/notification_routing', 'notification_deliveries/n1__SMS__f12', 'notification_sms_quota/AP12_2026-12-09']) {
    it(`DENY admin read ${p.split('/')[0]}`, () => assertFails(getDoc(doc(as('admin'), p))));
    it(`DENY supervisor read ${p.split('/')[0]}`, () => assertFails(getDoc(doc(as('sup'), p))));
    it(`DENY admin write ${p.split('/')[0]}`, () => assertFails(setDoc(doc(as('admin'), p), { x: 1 })));
  }
  it('DENY listing deliveries', () => assertFails(getDocs(collection(as('admin'), 'notification_deliveries'))));
});

describe('Existing alert queries still work (frontend @ ed11f7f)', () => {
  it('ALLOW admin role query: where(targetRoles array-contains admin)', async () =>
    expectIds(await assertSucceeds(getDocs(query(collection(as('admin'), 'notifications'), where('targetRoles', 'array-contains', 'admin')))),
      'mortality_critical_AP12_2026-12-09,mortality_critical_AP15_2026-12-09'));
  it('ALLOW supervisor farm query: where(farmId in own farms)', async () =>
    expectIds(await assertSucceeds(getDocs(query(collection(as('sup'), 'notifications'), where('farmId', 'in', ['AP12'])))),
      'mortality_critical_AP12_2026-12-09'));
  it('DENY supervisor farm query including another farm', () =>
    assertFails(getDocs(query(collection(as('sup'), 'notifications'), where('farmId', 'in', ['AP12', 'AP15'])))));
  it('ALLOW supervisor marking an alert read (readBy self)', () =>
    assertSucceeds(updateDoc(doc(as('sup'), 'notifications/mortality_critical_AP12_2026-12-09'), { readBy: ['sup'] })));
  it('DENY farmer reading alerts (unchanged)', () => assertFails(getDoc(doc(as('f12'), 'notifications/mortality_critical_AP12_2026-12-09'))));
});
