// Usage: node rules-live-test.cjs <npmRoot> <rulesetId>  -- evaluates test cases on a deployed ruleset (no data access)
const [,, npmRoot, rulesetId] = process.argv;
const fs = require('fs'), path = require('path'), os = require('os');
const auth = require(path.join(npmRoot, 'firebase-tools/lib/auth.js'));
const D = '/databases/(default)/documents';
const users = {
  admin: { role: 'admin', active: true, farmIds: [] },
  sup: { role: 'supervisor', active: true, farmIds: ['AP12'] },
  f12: { role: 'farmer', active: true, farmIds: ['AP12'] },
  f1: { role: 'farmer', active: true, farmIds: ['AP1'] },
  f15: { role: 'farmer', active: true, farmIds: ['AP15'] },
};
const mocks = Object.entries(users).map(([uid, data]) => ({
  function: 'get', args: [{ exactValue: `${D}/users/${uid}` }], result: { value: { data } },
}));
const T = '2026-12-08';
const weekly = (farmId) => ({ farmId, weekNumber: 5, reportDate: T, submittedBy: 'x' });
const alert = (farmId, source) => ({
  id: 'a', type: 'feed_stock_depleted', priority: 'CRITICAL', farmId, source, createdAt: T,
  targetRoles: ['admin', 'supervisor'], channels: ['IN_APP', 'SMS', 'EMAIL'],
  delivery: { inApp: { status: 'delivered' }, sms: { enabled: true, status: 'pending_provider', provider: null, deliveredAt: null },
    email: { enabled: true, status: 'pending_provider', provider: null, deliveredAt: null } },
});
const c = (name, expectation, uid, method, p, reqData, resData) => ({ name, tc: {
  expectation, functionMocks: mocks,
  request: { auth: { uid }, method, path: `${D}/${p}`, ...(reqData ? { resource: { data: reqData } } : {}) },
  ...(resData ? { resource: { data: resData } } : {}),
} });
const cases = [
  // AUD-1
  c('AUD-1 farmer AP12 overwrites AP15 weekly lock relabelled AP12', 'DENY', 'f12', 'update', 'dailyReportLocks/weekly_AP15_W5', weekly('AP12'), weekly('AP15')),
  c('AUD-1 farmer AP12 creates lock under AP15 id', 'DENY', 'f12', 'create', 'dailyReportLocks/weekly_AP15_W6', weekly('AP12')),
  c('AUD-1 prefix confusion AP1 -> weekly_AP12_W7', 'DENY', 'f1', 'create', 'dailyReportLocks/weekly_AP12_W7', weekly('AP1')),
  c('AUD-1 farmer creates daily lock for other farm', 'DENY', 'f12', 'create', `dailyReportLocks/AP15_${T}`, { farmId: 'AP12', submissionDate: T }),
  c('AUD-1 farmer creates own weekly lock', 'ALLOW', 'f12', 'create', 'dailyReportLocks/weekly_AP12_W55', weekly('AP12')),
  c('AUD-1 farmer updates own weekly lock', 'ALLOW', 'f12', 'update', 'dailyReportLocks/weekly_AP12_W54', weekly('AP12'), weekly('AP12')),
  c('AUD-1 supervisor writes assigned-farm weekly lock', 'ALLOW', 'sup', 'create', 'dailyReportLocks/weekly_AP12_W56', weekly('AP12')),
  c('AUD-1 admin writes any lock', 'ALLOW', 'admin', 'create', 'dailyReportLocks/custom-import-key', { farmId: 'AP15', submissionDate: T }),
  c('AUD-1 farmer reads own weekly lock', 'ALLOW', 'f12', 'get', 'dailyReportLocks/weekly_AP12_W54', null, weekly('AP12')),
  c('AUD-1 farmer reads other farm lock', 'DENY', 'f12', 'get', 'dailyReportLocks/weekly_AP15_W5', null, weekly('AP15')),
  // AUD-2
  c('AUD-2 farmer get non-existent alert id (transaction probe)', 'ALLOW', 'f12', 'get', `notifications/feed_stock_depleted_AP12_${T}`),
  c('AUD-2 farmer creates alert for own farm', 'ALLOW', 'f12', 'create', `notifications/feed_stock_depleted_AP12_${T}`, alert('AP12', 'feed_inventory')),
  c('AUD-2 supervisor get non-existent alert id', 'ALLOW', 'sup', 'get', `notifications/feed_stock_depleted_AP12_${T}`),
  c('AUD-2 supervisor creates alert for assigned farm', 'ALLOW', 'sup', 'create', `notifications/feed_stock_depleted_AP12_${T}`, alert('AP12', 'feed_inventory')),
  c('AUD-2 farmer gets existing own-farm report alert', 'ALLOW', 'f12', 'get', `notifications/x_AP12_${T}`, null, alert('AP12', 'daily_report')),
  c('AUD-2 farmer creates alert for other farm', 'DENY', 'f12', 'create', `notifications/feed_stock_depleted_AP15_${T}`, alert('AP15', 'feed_inventory')),
  c('AUD-2 farmer gets missing_report alert of own farm', 'DENY', 'f12', 'get', `notifications/missing_report_AP12_${T}`, null, alert('AP12', 'missing_report_check')),
  c('AUD-2 farmer gets other farm alert', 'DENY', 'f15', 'get', `notifications/x_AP12_${T}`, null, alert('AP12', 'daily_report')),
  c('AUD-2 farmer lists notifications', 'DENY', 'f12', 'list', 'notifications/x', null, alert('AP12', 'daily_report')),
  c('AUD-2 supervisor gets unassigned-farm alert', 'DENY', 'sup', 'get', 'notifications/x_AP15', null, alert('AP15', 'daily_report')),
  c('AUD-2 supervisor gets assigned-farm alert', 'ALLOW', 'sup', 'get', 'notifications/x_AP12', null, alert('AP12', 'daily_report')),
  c('AUD-2 farmer deletes alert', 'DENY', 'f12', 'delete', 'notifications/x_AP12', null, alert('AP12', 'daily_report')),
  // Role permissions (regression)
  c('ROLE admin reads any user', 'ALLOW', 'admin', 'get', 'users/f15', null, users.f15),
  c('ROLE supervisor reads farmer on shared farm (SEC-22)', 'ALLOW', 'sup', 'get', 'users/f12', null, users.f12),
  c('ROLE supervisor reads farmer on other farm (SEC-22)', 'DENY', 'sup', 'get', 'users/f15', null, users.f15),
  c('ROLE farmer escalates own role', 'DENY', 'f12', 'update', 'users/f12', { ...users.f12, role: 'admin' }, users.f12),
  c('ROLE farmer renames farm (SEC-23)', 'DENY', 'f12', 'update', 'farms/AP12', { name: 'x', currentFeedKg: 1 }, { name: 'A12', currentFeedKg: 1 }),
  c('ROLE farmer updates own farm stock', 'ALLOW', 'f12', 'update', 'farms/AP12', { name: 'A12', currentFeedKg: 0 }, { name: 'A12', currentFeedKg: 1 }),
  c('ROLE supervisor feed-load field on assigned farm', 'ALLOW', 'sup', 'update', 'farms/AP12', { name: 'A12', totalFeedLoadedKg: 9 }, { name: 'A12', totalFeedLoadedKg: 1 }),
  c('ROLE supervisor writes unassigned farm', 'DENY', 'sup', 'update', 'farms/AP15', { currentFeedKg: 9 }, { currentFeedKg: 1 }),
  c('ROLE farmer writes own report', 'ALLOW', 'f12', 'create', `dailyReports/f12/dailyLogs/${T}`, { farmId: 'AP12', submissionDate: T }),
  c('ROLE farmer writes report under other uid', 'DENY', 'f12', 'create', `dailyReports/f15/dailyLogs/${T}`, { farmId: 'AP12', submissionDate: T }),
  c('ROLE admin deletes farm', 'ALLOW', 'admin', 'delete', 'farms/AP15', null, { name: 'A15' }),
  c('ROLE supervisor deletes farm', 'DENY', 'sup', 'delete', 'farms/AP12', null, { name: 'A12' }),
];
(async () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.config/configstore/firebase-tools.json'), 'utf8'));
  const t = await auth.getAccessToken(cfg.tokens.refresh_token, ['https://www.googleapis.com/auth/cloud-platform']);
  const r = await fetch(`https://firebaserules.googleapis.com/v1/projects/farm-form/rulesets/${rulesetId}:test`, {
    method: 'POST', headers: { Authorization: 'Bearer ' + t.access_token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ testSuite: { testCases: cases.map((x) => x.tc) } }),
  });
  const j = await r.json();
  if (!j.testResults) { console.error(JSON.stringify(j).slice(0, 2000)); process.exit(1); }
  let pass = 0;
  j.testResults.forEach((res, i) => {
    const ok = res.state === 'SUCCESS'; if (ok) pass++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  [expect ${cases[i].tc.expectation}] ${cases[i].name}${ok ? '' : '  :: ' + (res.debugMessages || []).join(' | ').slice(0, 160)}`);
  });
  console.log(`ruleset ${rulesetId}: ${pass}/${cases.length} as expected`);
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
