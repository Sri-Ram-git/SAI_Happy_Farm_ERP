# Production Baseline Audit — 2026-12-08

Scope: live production only. Frontend https://happy-farm-erp-frontend.vercel.app, backend https://happy-farm-erp-backend.onrender.com, Firebase project `farm-form`.
Phase 1 covers **unauthenticated** checks only. No records were created, changed or deleted. No credentials were used or stored.

## 0. What is actually deployed (critical context)

| Item | Value |
|---|---|
| Frontend repo | `Sri-Ram-git/Happy_Farm_ERP_Frontend` (remote `frontend-remote`) |
| Deployed branch / commit | `safety/pre-p0-fix-20261129` @ `9951f81` (read from the live bundle's embedded `VITE_VERCEL_GIT_*` vars) |
| Vercel deployment | `dpl_E1SobqCrcCFDq7yXNqaFfSuT9zQH`, last modified 2026-12-08 06:59 GMT |
| Relation to this repo's `master` | **Not an ancestor of master.** The SEC-22..25 fixes (commit `4e353d5`) live in this monorepo; whether the live Firestore rules include them is unverified until authenticated tests run. |

**Risk:** three repos (monorepo, frontend repo, backend repo) plus a fourth (`vercel-target`) means fixes merged here do not reach production automatically. Any fix needs an explicit target repo/branch.

## 1. Results (unauthenticated)

| # | Test | Result | Evidence |
|---|---|---|---|
| U1 | Protected admin route `/admin/users` without session | PASS | Redirected to `/management/login` |
| U2 | Protected supervisor route `/supervisor/farms` | PASS | Redirected to `/management/login` |
| U3 | Farmer route `/farmer/form` | PASS | Redirected to `/login` |
| U4 | Dev route `/dev/notifications` | PASS | Redirected to `/login` |
| U5 | Firestore REST read, 13 collections (users, farms, flocks, dailyReports, dailyReportLocks, auditLogs, importBatches, logs, notifications, feedLoads, farmers, settings, config) | PASS | All `403 PERMISSION_DENIED` |
| U6 | Firestore REST anonymous create | PASS | `403 PERMISSION_DENIED` |
| U7 | Storage bucket anonymous list | PASS | 404 |
| U8 | Backend admin/farms/flocks/import endpoints without token (GET, POST, DELETE) | PASS | All `401 AUTHENTICATION_REQUIRED` |
| U9 | Backend with forged `alg:none` JWT | PASS | `401 Authentication failed` |
| U10 | Backend CORS from foreign origin | PASS | No `Access-Control-Allow-Origin` returned |
| U11 | Backend CORS from production origin | PASS | Allowed, credentials true |
| U12 | Backend security headers | PASS | helmet: CSP, HSTS, nosniff, X-Frame-Options |
| U13 | Frontend security headers (Vercel) | **FAIL** | Only HSTS. No CSP, X-Frame-Options, X-Content-Type-Options, Referrer-Policy. `firebase.json` headers don't apply on Vercel; `vercel.json` has none |
| U14 | Backend rate-limit headers | INFO | None exposed on `/api/v1/farms` (limiter may still be active; not load-tested) |
| U15 | Console errors on login page | PASS | 0 errors, 1 deprecation warning (`enableMultiTabIndexedDbPersistence`) |

## 2. Latency (measured)

Frontend HTML (`/`), 10 sequential curl samples from this machine:
- TTFB: 0.143–0.752 s. Median ≈ 0.21 s, mean 0.26 s; the 0.75 s first sample was a cold connection. p95 not meaningful at n=10.

Browser load of `/management/login` (one sample, warm CDN): TTFB 135 ms, DOMContentLoaded 541 ms, FCP 804 ms, JS heap 9 MB, 538 KB transferred.

Backend:
- **Cold start: 17.7 s** for the first request (Render free/sleeping instance). Warm: 0.16–0.34 s.

Firestore REST round-trip (denied reads): 0.24–0.65 s.

## 3. Findings from bundle and source (production code at `9951f81`)

| ID | Severity | Finding |
|---|---|---|
| P-1 | High (perf/cost) | `reportDataService` reads and subscribes to the **entire** `collectionGroup('dailyLogs')` with no `where`/date/limit, then filters by date in JS. Reads and memory grow with total history; each admin dashboard open re-reads everything. |
| P-2 | Medium (perf) | `console.log` per loaded report document in production (`[Daily Report Loaded] Path: …`); 18 `console.log` call sites in services. |
| P-3 | Medium (perf) | Main JS bundle 1.89 MB raw / 516 KB compressed, single chunk; plus ~225 KB Firebase compat SDK from CDN (incl. messaging). No route code-splitting. |
| P-4 | Medium (perf) | Hashed `/assets/*` served with `max-age=0, must-revalidate` — every visit revalidates; should be `immutable, max-age=31536000`. |
| P-5 | Medium (ops) | Backend cold start 17.7 s: first admin action after idle (user create/delete, export) may look frozen or time out. |
| S-1 | Medium (security) | Missing frontend security headers (U13). Clickjacking possible on admin pages. |
| S-2 | Low (info leak) | Whole `import.meta.env` is embedded in the bundle, incl. git branch, commit message and author name. Firebase web keys are public by design and are not a finding. |
| O-1 | High (process) | Deployment drift: production frontend built from a non-master branch in a separate repo (section 0). |

## 4. Not yet tested — requires authenticated sessions
Login/logout/back-button, CRUD, role changes, cross-role direct URL access, Firestore rule enforcement per role (incl. SEC-22..25 live), multi-tab, concurrency, authenticated latency (dashboard, CRUD), listener counts.

**Why blocked:** the agent does not type passwords into a production site. The user signs in each role in the browser pane; the agent then drives the authenticated session.

---

# Phase 2 — Admin session (authenticated, live production)

Signed in by the user in the browser pane; the agent never handled the password. Audit records: farmer `audit_20261208_farmer@example.com` (uid prefix `LmhxsY`), farm `AUDIT_20261208`. No customer records were modified.

## Results

| # | Test | Result | Evidence |
|---|---|---|---|
| A1 | Admin login, role resolves to admin/active | PASS | `users/{uid}` role=admin, active=true; redirected to `/admin` |
| A2 | Session persists across full reloads (5×) | PASS | stayed on `/admin` |
| A3 | Create farmer + farm (UI → backend) | PASS (slow) | 201 after **24,737 ms**; farm, user (farmIds=[AUDIT_20261208]) and opening flock all created consistently |
| A4 | Farm name preserved as entered | **FAIL (minor)** | entered `AUDIT_20261208 Farm`, stored `AUDIT20261208 Farm`; underscore silently stripped |
| A5 | Deactivate / reactivate user via backend (3 cycles) | PASS | 6× 200; final active=true |
| A6 | Feed Load records once per submit | **FAIL** | 3 rapid clicks → **2** feed logs of 25 kg (stock 50→100, expected 75). Root cause: `FeedLoadPage.tsx` guards with React state `submitting`, which is not set until re-render, so clicks in the same frame all pass |
| A7 | Feed counters consistent with log | PASS | currentFeedKg=totalFeedLoadedKg=sum(logs) on server |
| A8 | Feed Load page shows true stock after save | **FAIL** | after +10 kg the page showed **85 kg**, server **110 kg**. Page adjusts a local number instead of reading the saved value, so it misses concurrent and duplicate writes |
| A9 | Second tab sees changes live | **FAIL** | tab 2 stayed at 100 kg for >60 s. Page loads farms once (`getAllFarms`), with no listener |
| A10 | Session shared across tabs | PASS | tab 2 authenticated without login |
| A11 | Logout | PASS | → `/management/login`, `currentUser=null` |
| A12 | Logout propagates to other tabs | PASS | tab 2 → `/management/login` |
| A13 | Browser Back after logout | PASS | stays on login; no admin content rendered |
| A14 | Direct URL `/admin/users` after logout | PASS | → `/management/login` |
| A15 | Data cleared from device on logout | **FAIL (High, security)** | logged out, read from the Firestore IndexedDB cache: users=11 (email, phone_no, role, farmIds), farms=7, dailyLogs=381. `enablePersistence` is on and logout never calls `clearPersistence()` |

## Latency (admin)

| Operation | n | Samples (ms) | Median | Mean |
|---|---|---|---|---|
| `/admin` full reload to stable content | 5 | 1096, 1205, 1251, 1440, 1520 | 1251 | 1302 |
| SPA nav, first visit: farms / analytics / submissions / users | 1 each | 1977 / 1649 / 805 / 739 | – | – |
| SPA nav, repeat visits, all 10 pages | 20 | 102–1111 | ~220 | – |
| Backend `GET /admin/users` (warm) | 10 | 501, 506, 515, 521, 536, 576, 613, 633, 647, 1241 | 556 | 629 (p95 ≈ 1241, n too small) |
| Backend `PATCH users/:uid/status` (warm) | 6 | 704, 713, 789, 1024, 1433, 1858 | 907 | 1087 |
| Backend create farmer (after idle) | 1 | 24,737 | – | – |
| Firestore one-off query, no listener | 5 | 147, 173, 284, 292, 523 | 284 | 284 |

The create-farmer delay is mostly Render cold start (~17.7 s measured in phase 1), plus 4 duplicate checks run one after another (`farmer.service.ts`: farmId, farmName, email, phone) before `createUser` and the transaction.

## Reads and listeners (admin)
- Each admin page load reads all **381** `dailyLogs` docs (May 31 – Dec 6, ~331 KB) to show **2** in the default 7-day window (0.5 %).
- Live listeners on the entire `dailyLogs` collection group, `users` and `farms`. Repeat queries return in 0–16 ms because they are already synced.
- **~6,400 console messages** over ~6 page loads (one `[Daily Report Loaded]` line per doc per load).

# Phase 3 — Supervisor session (same browser as admin, on purpose)

Supervisor uid prefix `m33aNS`, farmIds=[AP12]. Signed in by the user.

**Write-probe method:** REST `PATCH` with the supervisor's own ID token and a deliberately false precondition `currentDocument.updateTime=2000-01-01T00:00:00Z`. Calibrated: a known-denied write returned `403 PERMISSION_DENIED`, a known-allowed write `400 FAILED_PRECONDITION`. So rules are evaluated first, and **no probe can commit**. Verified afterwards on the server: AP12 name/feed and the supervisor's own doc unchanged.

| # | Test | Result | Evidence |
|---|---|---|---|
| S1 | UI scoped to assigned farm | PASS | overview shows "All Farms (1) — AP12" only |
| S2 | Read own user / AP12 farmer profile | PASS | allowed |
| S3 | **SEC-22** read admin / other supervisor / unrelated farmer profile | **FAIL (High)** | all ALLOWED |
| S4 | **SEC-22** list whole `users` collection | **FAIL (High)** | ALLOWED, 11 docs (email, phone_no, role, farmIds) |
| S5 | Read farm AP12 | PASS | allowed |
| S6 | Read farm AP15 / AUDIT_20261208 / list all farms | PASS | DENIED |
| S7 | Unfiltered `collectionGroup('dailyLogs')` | PASS | DENIED |
| S8 | auditLogs / importBatches | PASS | DENIED |
| S9 | Notifications for AP12 | PASS | allowed (10) |
| S10 | Escalate own role → admin | PASS | 403 |
| S11 | Change own farmIds | PASS | 403 |
| S12 | **SEC-23** change AP12 `name` (non-inventory field) | **FAIL (High)** | rules ALLOWED (FAILED_PRECONDITION). On live rules any field of an assigned farm is writable by a supervisor |
| S13 | Write inventory field on unassigned AUDIT farm | PASS | 403 |
| S14 | Change another farmer's role | PASS | 403 |
| S15 | **SEC-24** write a daily report under AP12 farmer's uid | PASS | 403 |
| S16 | Backend admin endpoints (list/delete/create admin/status/import) with supervisor token | PASS | all `403 AUTHORIZATION_DENIED` |
| S17 | Backend `GET /farms` scoping | PASS | returns [AP12] only |
| S18 | Direct URL `/admin/users`, `/admin/feed-load`, `/farmer/form` | PASS | redirected to `/supervisor`, no admin data rendered |
| S19 | Direct URL `/supervisor/farms/AP15`, `/AUDIT_20261208` | PASS (UX nit) | denied; shows raw "Missing or insufficient permissions." |
| S20 | Cross-user cached data | **FAIL** (same root cause as A15) | supervisor session could read the admin's cached users list from IndexedDB without any server call |
| S21 | Farm-filtered `collectionGroup('dailyLogs').where('farmId','==','AP12')` | INFO | `failed-precondition` (no collection-group index on farmId). The app doesn't use this query today, but any fix for P-1 needs that index |

**Conclusion: the live Firestore rules are the pre-SEC-22..25 version.** SEC-24 holds; SEC-22 and SEC-23 do not. The fixes in commit `4e353d5` were never deployed.

## Latency (supervisor)

| Operation | n | Samples (ms) | Median | Mean |
|---|---|---|---|---|
| `/supervisor` full reload | 5 | 1120, 1151, 1346, 2262, 2570 | 1346 | 1690 |
| SPA nav, 7 pages × 2 | 14 | 211–811 | ~510 | – |
| Backend 403 responses (warm) | 6 | 523–1035 | ~700 | – |
| JS heap after navigation | – | 43 MB | – | – |

Each navigation to the overview logs the same report twice (duplicate emission or double subscription). No polling loop: 0 reloads during 15 s idle.

# Phase 4 — Farmer session (same browser after admin + supervisor)

Farmer uid prefix `88yHcd`, farmIds=[AP12]. Signed in by the user. Same no-commit write-probe method; for create probes the precondition is `currentDocument.exists=true` on a non-existent doc.

| # | Test | Result | Evidence |
|---|---|---|---|
| F1 | Login → `/farmer/form`, farm AP12 only | PASS | role=farmer, active, no other farm/user strings rendered |
| F2 | Leftover admin/supervisor data rendered in farmer UI | PASS | none rendered |
| F3 | Leftover data readable on device | **FAIL** (A15) | 11 user profiles still readable from cache inside the farmer session |
| F4 | Read own profile / own 134 reports / AP12 farm / AP12 feed logs | PASS | allowed |
| F5 | Read supervisor, admin, user list, AP15, other farmer's reports, all dailyLogs, auditLogs, AUDIT feed logs | PASS | all DENIED |
| F6 | Notifications for own farm | INFO | DENIED (by design: admin/supervisor only) |
| F7 | Escalate own role / change own farmIds | PASS | 403 |
| F8 | **SEC-23** farmer writes AP12 `name` | **FAIL (High)** | rules ALLOWED |
| F9 | **SEC-23** farmer writes AP12 `totalFeedLoadedKg` | **FAIL** | rules ALLOWED (should be supervisor/admin only) |
| F10 | Farmer writes AP12 `currentFeedKg` | INFO (design risk) | allowed by both rule versions; any value is accepted (no delta check), so a farmer can set stock to anything |
| F11 | Write to AP15 | PASS | 403 |
| F12 | **SEC-24** report for another farm / under another uid | PASS | 403 |
| F13 | Feed log on unassigned farm, flock write, spoofed auditLog userId, notification for AP15 | PASS | 403 |
| F14 | Direct URL `/admin`, `/supervisor/farms/AP12`, `/notifications`, `/dev/notifications` | PASS | all redirected to `/farmer/form` |
| F15 | Backend admin endpoints with farmer token | PASS | 403 `AUTHORIZATION_DENIED` |

## Latency (farmer)
| Operation | n | Samples (ms) | Median | Mean |
|---|---|---|---|---|
| `/farmer/form` full reload until form ready | 5 | 683, 696, 968, 1071, 1518 | 968 | 987 |
| JS heap | – | 26 MB | – | – |

---

# Phase 5 — Fixes deployed and re-verified on production (2026-12-08)

## What was deployed

| Item | Before | After | Rollback |
|---|---|---|---|
| Firestore rules | ruleset `e0b904df` (commit `5e850a5`, released 2026-11-10) | ruleset `38f9f8e6`, released 2026-12-08 07:58 UTC = live rules + SEC-22 + SEC-23 | re-release `e0b904df` (copy in `docs/audit/rules-backup/`) |
| Firestore indexes | none | `dailyLogs.submissionDate` COLLECTION_GROUP ASC (`firestore.indexes.json`) | additive; remove the override |
| Frontend (Vercel prod, CLI deploy) | `dpl_E1SobqCrcCFDq7yXNqaFfSuT9zQH` (`9951f81`) | `dpl_DQEzJdFX56DfUVeRhKFhXZFRSWWy` (`9a16d34`, branch `fix/prod-p0-20261208` on top of `safety/pre-p0-fix-20261129`) | `vercel promote dpl_E1SobqCrcCFDq7yXNqaFfSuT9zQH` |

**Why not master's rules:** live rules came from `5e850a5` (another branch) and contain feed-log creator ownership, the notification resolution model and SAF-01 report binding. master has none of these, and deploying it would have broken feed-log edit/delete and notification resolution in the live app. The candidate is the live rules plus SEC-22/23 only.

**Deploy order:** frontend first (scoped user queries work under both rule versions), then rules. Otherwise supervisor dashboards would have failed while rules were ahead of code.

## Pre-deploy verification
- New production-workflow emulator suite `firestore-tests/prod-p0.emulator.test.mjs`: candidate **32/32 pass**; live rules 21/32 (the 11 failures are the SEC-22/23 holes).
- Existing 96-test suite (`9380cf8`): live 53 pass → candidate 55 pass, **0 regressions** (+ "farmer touching totalFeedLoadedKg", + "supervisor unscoped role query").
- Frontend unit tests: 518/519, the same 1 pre-existing failure as unmodified code (`notificationSync` Test 12). `tsc` clean, `vite build` OK.

## After-fix production results (re-tested live)

| Test | Before | After |
|---|---|---|
| Supervisor lists whole `users` collection (SEC-22) | FAIL — allowed, 11 profiles | **PASS** — denied |
| Supervisor scoped user query (own farms) | n/a | **PASS** — 2 profiles (self + AP12 farmer) |
| Supervisor renames AP12 (SEC-23) | FAIL — allowed | **PASS** — 403 |
| Supervisor sets AP12 `initialBirdCount` | FAIL — allowed | **PASS** — 403 |
| Supervisor feed-load fields on AP12 | allowed | allowed (required) |
| Farmer renames AP12 (SEC-23) | FAIL — allowed | **PASS** — 403 |
| Farmer sets `totalFeedLoadedKg` | FAIL — allowed | **PASS** — 403 |
| Farmer report stock field `currentFeedKg` | allowed | allowed (required) |
| Farmer escalates own role | PASS | PASS |
| All 7 supervisor pages load, no permission errors | – | **PASS** (214–898 ms, 0 console errors) |
| Farmer form loads after rules change | – | **PASS** |
| Cached data after farmer logout (users/farms/dailyLogs) | FAIL 11/7/381 | **PASS 0/0/0** |
| Cached data after supervisor logout | FAIL | **PASS 0/0/0** |
| Back after logout | PASS | PASS |
| Triple-click Record Feed Load (25 kg) | FAIL — 2 logs, +50 kg | **PASS** — 1 log, 110→135 kg |
| Feed Load page stock equals server | FAIL — 85 vs 110 | **PASS** — 135 = 135 |
| Second tab sees new stock | FAIL — never (>60 s) | **PASS** — **457 ms** after save |
| Vercel security headers (XFO, CSP frame-ancestors, nosniff, Referrer-Policy, Permissions-Policy) | FAIL | **PASS** |
| Hashed assets cache | `max-age=0` | **`max-age=31536000, immutable`** |
| Per-doc `[Daily Report Loaded]` console logs | ~1,000 per page load | **0** in bundle |
| Login email/uid logged to console | yes | removed |

## Data cleanup
Audit farmer (uid `LmhxsY…`) deleted via the backend admin endpoint: 200 in 7,322 ms, cascade deleted farm `AUDIT_20261208`, its flock and feed transactions. 6 audit feed logs deleted by admin (creator). One `missing_report_AUDIT_20261208_2026-12-08` notification cannot be deleted by any role (by design), so it was marked resolved with an audit note. Real farms after cleanup: AP12, AP15, AP16, AP2, AP25, AP5 (unchanged). AP12 name/stock verified unchanged after all probes.

## Report loading (P1) — deployed `ed11f7f`, `dpl_4V61DyjwatvqH5291rNuaywbmq5m`
- Data check on production: 381/381 `dailyLogs` have `submissionDate` as `YYYY-MM-DD`.
- Accuracy: server range query = old full scan + JS filter for 3 windows: 7 d = 2/2, 30 d = 7/7, all-time = 381/381. Admin overview KPIs identical before/after deploy (bird population 20,162; egg production 72.5 %; mortality 0 %; feed 124 g/day; egg weight 61.0 g; submissions 2/42).
- Index build: CREATING → READY in ~80 s; took a further few minutes to serve queries.

## Before / after performance (production, same machine)

| Metric | Before | After |
|---|---|---|
| dailyLogs docs read per admin page load (7-day default) | 381 | **2** (−99.5 %) |
| Range query latency (n=3) | full scan 150–190 ms | 7 d: 138–151 ms; 30 d: 107–134 ms |
| `/admin` full reload (n=5) | 1096, 1205, 1251, 1440, 1520 — median 1251 | 2555 (first, new bundle), 1126, 1231, 1316, 1525 — median 1316 |
| JS heap on `/admin` | 26–36 MB | 21–25 MB |
| Repeat-visit JS/CSS transfer | revalidated each load | 0 bytes (immutable cache) |
| Console log lines per load | ~1,000 | ~0 (per-doc logging removed) |
| Second-tab stock sync | never | 457 ms |

Wall-clock dashboard load is **not measurably faster** at today's data size (381 docs): the medians are within run-to-run noise. The gain is in reads, cost and memory, and it grows with history: before, reads scaled with all-time reports; after, with the selected window.

## Backend cold start (investigated, not changed)
- Measured: first request after ~18 min idle 17.7 s (`/`), and create-farmer 24.7 s. Warm: 0.15–0.35 s `/health`, 0.5–1.2 s admin APIs. User delete (warm) 7.3 s.
- Cause: the Render instance sleeps when idle (free-tier behaviour) and wakes on the next request. Create-farmer then runs 4 sequential duplicate checks (farmId, farmName, email, phone) before `createUser` + transaction + audit log.
- Zero-cost options (not applied, need approval): (1) parallelise the 4 pre-checks with `Promise.all` in `farmer.service.ts` (backend repo `render-backend`), saving ~3 network round trips; (2) a scheduled ping every 10–14 min during business hours (e.g. GitHub Actions cron hitting `/health`). Note that Render free-tier instance hours are capped per month, so 24/7 pinging may exceed them; business-hours only is safer. (3) Paid always-on instance: removes it, but is a recurring cost — not done.

## Remaining risks
1. **Rules drift (High):** the main checkout's working-tree `firestore.rules` (other agent's WIP, 2026-12-05) has **no SEC-22/23**. Deploying from there would silently reopen both holes. The deployed source of truth is now `firestore.rules` on branch `claude/production-audit-multi-user-c9dd0f`.
2. **Frontend drift (High):** the local `Happy_Farm_ERP/frontend` checkout is still at `9951f81`. A `vercel --prod` from there would roll back all fixes. Pull `safety/pre-p0-fix-20261129` (now `ed11f7f`) first.
3. Devices that logged out **before** this deploy still hold old cached data until the next login/logout cycle on that device (the purge triggers on a session marker set by the new code).
4. Farmer can still set `currentFeedKg` / `currentBirdCount` on their own farm to any value (needed by client-side report transactions). Fixing this needs server-side report submission or value checks in rules (the F4 tests in the 96-test suite).
5. The supervisor feed-load path and dashboards use scoped queries now; a supervisor with more than 30 farms is handled by chunking, but this is untested live.
6. Not executed: simultaneous three-account concurrency and a controlled load test (needs three separate browsers or an emulator load harness). Role-change propagation (admin edits supervisor farms) also not re-run.
7. The single-chunk 1.9 MB bundle is unchanged (code-splitting not in scope).
8. Pre-existing unit-test failure: `notificationSync.test.ts` Test 12.
