# Final Audit — 2026-12-08 (findings before any fix)

## Scope: what was inspected
Production is assembled from three repositories, so all three were checked out and audited separately:

| Component | Source audited | How it was identified |
|---|---|---|
| Frontend (Vercel, `happy-farm-erp-frontend.vercel.app`) | `Happy_Farm_ERP_Frontend` @ `ed11f7f` (branch `safety/pre-p0-fix-20261129`) | Live bundle contains every `ed11f7f` marker: date-bounded `collectionGroup('dailyLogs')`, `sai_session_uid` logout purge, `array-contains-any` user scoping, `waitForPendingWrites`, `randomUUID` idempotency key. Git metadata in the bundle is **empty** (CLI deploy), so the exact SHA can't be proven. |
| Backend (Render, `happy-farm-erp-backend.onrender.com`) | `happy_farm_erp_backend` `main` @ `5258e3c` | **Not verifiable**: the connected Render account lists no services. Assumed `main`. |
| Firestore rules | this repo `firestore.rules` @ `132963c` | Byte-identical to the backup of live ruleset `38f9f8e6`. |

The monorepo's `frontend/` and `backend/` folders are **not** what runs in production: 87 frontend and 34 backend files differ from the deployed repos.

## Verification run (local, not production)
| Check | Result |
|---|---|
| Frontend `tsc --noEmit` (`ed11f7f`) | PASS |
| Frontend unit tests (vitest) | 518/519. The 1 failure (`notificationSync` Test 12) is a missing-file path. With the rules file present: **519/519** |
| Frontend `vite build` with `VITE_API_URL` | PASS (1.89 MB JS, single chunk) |
| Frontend build without `VITE_API_URL` | Fails as designed (guard works) |
| Backend `tsc --noEmit` (`5258e3c`) | PASS |
| Backend vitest | 300/300 tests, but 4 files fail to load (monorepo paths). With the paths provided: security suite 29/29 + 1 skipped |
| Backend `npm run lint` | **Cannot run**: no ESLint config in the backend repo |
| Rules emulator: `prod-p0` + legacy suites | 87/128. Matches the earlier report: 32/32 production-workflow tests pass; 41 failures are F1–F11 hardening tests written for a rules model that was never deployed |
| New `audit-final.emulator.test.mjs` (exact production payloads) | 9/16. The 7 failures are AUD-1 and AUD-2 below |

## Live production checks (read-only, unauthenticated)
| Check | Result |
|---|---|
| Frontend security headers (XFO, CSP frame-ancestors, nosniff, Referrer-Policy, Permissions-Policy, HSTS) | PASS |
| Backend `/health` | 200; **17.7 s cold start**, then 0.26 s |
| Backend `/api/v1/admin/users`, `/api/v1/notifications/tokens` without a token | 401 |
| MSG91 webhook with a bad token | 404 |
| Authenticated live tests | **Not run in this audit.** They need the user to sign in each role. Earlier live results (SEC-22/23, logout purge, feed-load idempotency) are from the previous audit and were not re-run. |

---

## Findings

### CRITICAL
None verified.

### HIGH

**AUD-1: Cross-farm tampering with `dailyReportLocks` (RBAC bypass, data integrity)**
- File: `firestore.rules` lines 185–192. `create, update` only check `hasFarmAccess(request.resource.data.farmId)`, the farmId the caller **writes**, not the document's existing farmId or its id.
- Repro (emulator, deployed rules): the farmer of AP12 runs `setDoc('dailyReportLocks/weekly_AP15_W5', {farmId:'AP12', bodyWeight:…}, {merge:true})`. **Allowed.** AP15's weekly body-weight/ammonia metrics are overwritten, and because farmId is relabelled, AP15's farmer and supervisor can no longer read them. Creating `weekly_AP15_W6` and daily-format ids `AP15_<date>` is also allowed.
- Evidence: `audit-final` AUD-1 tests 1–4 fail; the legacy suite's F1 tests fail the same way.

**AUD-2: Farmers and supervisors can never create alerts; only admins can**
- File: `firestore.rules` lines 376–381. Notification `read` evaluates `resource.data.farmId` with no null guard. `notificationService.commitNotificationWrites` (frontend) first does `transaction.get()` on the deterministic id, which does not exist yet, so the rule errors (`Null value error … for 'get' @ L376`) and the whole transaction is denied.
- Impact: CRITICAL mortality, egg-drop and feed-depletion alerts (which also drive SMS) aren't created when the farmer submits, or when a supervisor records a feed load that empties stock. Supervisor bootstrap (`missing_report`) fails the same way. Alerts appear only when an **admin** opens the dashboard (admin bootstrap regenerates the last 7 days). The error is swallowed (`console.error`) so the submission looks successful.
- Evidence: `audit-final` AUD-2 tests 1, 2 and 7 fail with the exact production transaction.

**AUD-3: Deployment traceability and drift**
- The frontend is deployed with the Vercel CLI from a non-default branch (`safety/pre-p0-fix-20261129`) of a separate repo. The bundle's git metadata is empty, so the deployed commit can't be proven from production.
- The backend's deployed commit can't be checked (no Render access).
- The monorepo's `frontend/` and `backend/` are stale divergent copies (87/34 files differ), and `firebase/firestore.rules` is an outdated rules copy. Merging to `master` deploys nothing, and deploying from the wrong folder would roll back fixes.

### MEDIUM

**M1: User status and supervisor-farm changes bypass the backend on any error**
- File (frontend): `src/services/userDataService.ts` `updateUserStatus` and `updateSupervisorAllocation`. Any non-2xx response, including a deliberate 400 rejection, falls back to a direct Firestore write. That skips the backend's last-admin and self-deactivation checks, refresh-token revocation, the `USER_DEACTIVATED` audit log, and farm-existence validation.
- Repro: backend returns 400 (or 5xx/timeout on cold start), and the client writes `users/{uid}.active` directly (rules allow any admin).

**M2: Farm inventory counters accept any value from farmers and supervisors**
- File: `firestore.rules` lines 82–95. A farmer may set `currentFeedKg`, `currentBirdCount` and `totalFeedConsumedKg` to any number (negative, huge, non-numeric). Previously noted as F10 (design risk). Fixing it needs delta validation that matches the client's report maths. **Not fixed here.**

**M3: Deleting a farmer is non-atomic and silently partial**
- File (backend): `src/services/userService.ts` `deleteUserAccount`. Each cascade step is a single `batch()` (500-op limit), wrapped in try/catch that only logs. A farmer with more than 500 daily logs or transactions leaves orphans, yet the farm, user and Auth account are still deleted and the response is 200. The farmer's entire report history is permanently deleted; `revisions` subcollections and `logs/{farmId}/feedLogs` are orphaned.

**M4: Tests can't run in the repos that are deployed**
- The frontend repo has no `vitest` dependency and no `test` script. Four backend test files and one frontend test import monorepo paths (`../../../frontend`, `../firestore.rules`). The backend has no ESLint config. There's no CI gate.

**M5: Performance (known, unchanged):** backend cold start 17.7 s; 1.89 MB single JS chunk.

### LOW
- **L1** `auditLogs` create is allowed for any authenticated user, including deactivated ones, as long as `userId` = own uid (forgeable audit entries). `firestore.rules` line 197.
- **L2** `feedTransactions` and `birdTransactions` create has no schema or ownership validation (farmers may write `FEED_LOAD` entries). Lines 98–108.
- **L3** A user may add arbitrary fields to their own profile (F11). Lines 67–72.
- **L4** `GET /api/v1/reports/daily/:id` loads the report before checking authorization (404 vs 403 reveals existence).
- **L5** `FeedLoadPage.handleConfirmEdit` has no synchronous in-flight guard. A double click writes a duplicate 0-kg correction transaction and audit entry (stock stays correct thanks to the transaction).
- **L6** Last-admin protection is check-then-act (two admins deactivating each other at once can both succeed).
- **L7** The historical-import conflict check still reads the whole `dailyLogs` collection group (admin-only).
- **L8** Storage rules depend on cross-service `firestore.get`; deployment state not verified.

## Previously reported issues: status
| Issue | Status | Basis |
|---|---|---|
| SEC-22 user enumeration | Fixed in rules | Emulator `prod-p0` 32/32 (live verified in the earlier audit, not re-run) |
| SEC-23 farm field writes | Fixed in rules | Same |
| A15 logout cache leak | Code present in live bundle | Live re-test not performed |
| A6/A8/A9 feed-load duplicate, stale stock, no live sync | Code present in live bundle | Live re-test not performed |
| U13 missing frontend headers | **Fixed, verified live today** | `curl -I` |
| P-1 unbounded dailyLogs reads | Fixed for dashboards (bundle) | L7 remains for import |
| P-2 per-document console logs | Fixed (0 occurrences in bundle) | grep |

---

# Fixes and before/after (local and emulator only, NOT deployed)

| ID | Fix | Where | Status |
|---|---|---|---|
| AUD-1 | Non-admins may create or update only `weekly_<ownFarmId>_W<n>` locks; on update the existing farmId must be theirs and can't change. Admin unchanged. | `firestore.rules` `dailyReportLocks` | Fixed in repo; **not deployed** |
| AUD-2 | Split notification `read` into `list` (unchanged) and `get`: also allows getting a **non-existent** id (farmer/supervisor), and lets a farmer get own-farm alerts whose source is `daily_report`/`feed_inventory`. Farmers still can't list, or read `missing_report` or other farms' alerts. | `firestore.rules` `notifications` | Fixed in repo; **not deployed** |
| M1 | Backend 4xx/5xx is surfaced to the admin and no longer overridden by a direct Firestore write; only a network failure still falls back (existing behaviour kept). | frontend `src/services/userDataService.ts` | Patch `docs/audit/patches/frontend-final-audit-20261208.patch` (base `ed11f7f`); **not pushed or deployed** |
| L5 | Synchronous in-flight guard on feed-load edit confirm. | frontend `src/pages/admin/FeedLoadPage.tsx` | Same patch |

Not fixed (need a product decision or belong to another repo): AUD-3, M2, M3, M4, M5, L1–L4, L6–L8.

## Test results before and after
| Suite | Before | After |
|---|---|---|
| `audit-final.emulator.test.mjs` (new, exact production payloads) | 9/16 | **19/19** (3 tests added) |
| `prod-p0.emulator.test.mjs` | 32/32 | 32/32 |
| `rules.emulator.test.mjs` (legacy hardening suite) | 55/96 | 60/96 (+5 F1 lock tests); **0 newly failing tests** |
| Frontend vitest (`ed11f7f` + patch) | 519/519* | **524/524*** (+5 M1 tests) |
| Frontend `tsc` / `vite build` | PASS / PASS | PASS / PASS |
| Backend (untouched) | 300/300 + 29/29 security* | unchanged |

\* with the monorepo files (`firestore.rules`, `frontend/`) provided at the paths the tests expect (see M4).

The 36 remaining legacy-suite failures are the never-deployed F2–F11 hardening model, plus 3 "workflow" tests whose payloads lack `createdByUid`, which the live feed-log rule requires (the production code sends it).

## Deploying (requires approval; not done)
1. Rules: `firebase deploy --only firestore:rules --project farm-form` from this repo root. Rollback: re-release `38f9f8e6` (`docs/audit/rules-backup/LIVE_firestore_38f9f8e6-…rules`). The rules change is backward compatible with the deployed frontend (all production-workflow tests pass), so it can go first.
2. Frontend: apply the patch to `Happy_Farm_ERP_Frontend` (`git apply`) on top of `ed11f7f`, push, deploy to Vercel. Rollback: `vercel promote dpl_4V61DyjwatvqH5291rNuaywbmq5m`.
3. After deploy, live re-test as each role: farmer submission that creates a CRITICAL alert, supervisor feed load to 0 kg, supervisor mark-as-read, a lock write to another farm (expect 403).

---

# Rules deployment — 2026-12-08 (approved by user; Firestore rules only)

| Step | Evidence |
|---|---|
| Project and account | `farm-form`, project number 429169430487 (matches the app's Firebase config); CLI account verified with `firebase login:list` |
| Live rules before | ruleset `38f9f8e6-aad4-4ffb-b668-ebd36c9c9a1d` (released 2026-12-08 07:58:24 UTC), read through the Rules API; identical to the pre-fix `HEAD:firestore.rules`. Backup: `rules-backup/PREDEPLOY_LIVE_38f9f8e6_2026-12-08_final.rules` |
| Tested file | `firestore.rules` sha256 `3c31ec72…fa981` = `rules-backup/CANDIDATE_final-audit_2026-12-08.rules` |
| Pre-deploy tests (emulator) | `audit-final` 19/19 + `prod-p0` 32/32 = 51/51 |
| Deploy | `firebase deploy --only firestore:rules --project farm-form`: compiled (1 warning: unused `isSupervisor`, pre-existing), released |
| Live rules after | ruleset `3b959894-ab7a-400a-aff0-305c484dc013`, released 2026-12-08 17:06:45 UTC; read back, sha256 **identical** to the tested file |
| Rollback | Re-release ruleset `38f9f8e6-aad4-4ffb-b668-ebd36c9c9a1d` (still stored in the project), or deploy the backup file |
| Not touched | frontend, backend, indexes, storage rules, data |

## Live rules-engine verification (Firebase Rules API `test` on the deployed ruleset; no data read or written)
`scripts/firestore-rules-live-test.cjs`, 34 cases:

| Ruleset | As expected |
|---|---|
| Before, `38f9f8e6` | 27/34 (AUD-1: 4 cross-farm writes ALLOWED; AUD-2: 3 failures) |
| After, `3b959894` | **32/34** (all AUD-1 cases correct; role/SEC-22/SEC-23 cases unchanged and correct) |

The 2 remaining cases ("get a non-existent alert id" as farmer/supervisor) fail on both rulesets with `Null value error` at the `resource == null` guard. A control proves this is the test API's model of a missing document, not production behaviour: the long-standing `flocks` read rule (same guard, works in production) fails identically. The emulator runs this exact transaction with real request semantics and passes.

## Live smoke (unauthenticated, after deploy)
Anonymous list of users/farms/notifications/dailyReportLocks: 403. Anonymous get of a missing notification: 403. Frontend `/login`: 200.

## Results
| Item | Result |
|---|---|
| Rules deployed and match the tested file | **PASS** |
| AUD-1 cross-farm lock writes denied (live rules engine) | **PASS** |
| AUD-2 alert create permissions (live rules engine) | **PASS** for create/read scoping; the existence-read step is proven on the emulator only |
| Admin / Supervisor / Farmer permission regression (live rules engine) | **PASS** |
| End-to-end live alert creation by a real farmer/supervisor session | **BLOCKED**: needs the user to sign in dedicated test accounts (the agent doesn't enter production passwords) and an isolated audit farm |
| Production data preserved | **PASS**: no document was read or written by these tests |

## Live session verification (production, ruleset `3b959894`, 2026-12-08)
The user signed in each account in the browser pane; the agent never handled a password. **Both test accounts are assigned to real farms** (supervisor `m33aNS…` → AP12, farmer `cxrPUr…` → AP25), so no real feed load, report or alert was created.

**Method (no data can commit):** each probe is sent as a REST `:commit` together with a *sentinel*: a rules-allowed write to the caller's own farm whose `updateTime` precondition (`2000-01-01`) can never match. Firestore checks rules for every write first. A denied probe gives `403 PERMISSION_DENIED`; an allowed probe gives `400 FAILED_PRECONDITION`, and the commit is aborted. Calibrated per session: the sentinel alone gives 400, and an own-farm weekly lock gives 400. Afterwards it was confirmed on the server that no probe document exists and the farms' `updatedAt` is unchanged.

| Check | Supervisor (AP12) | Farmer (AP25) | Result |
|---|---|---|---|
| AUD-2 transaction read of a not-yet-existing alert (the step that failed before) | allowed | allowed | **PASS** |
| AUD-2 create alert, exact production payload, own/assigned farm | allowed (400) | allowed (400), `feed_inventory` and `daily_report` | **PASS** |
| AUD-2 create alert for another farm | 403 | 403 | **PASS** |
| AUD-2 farmer alert with disallowed source (`bootstrap`) | – | 403 | **PASS** |
| AUD-2 farmer lists notifications | – | denied | **PASS** |
| AUD-1 overwrite other farm's weekly lock (relabelled farmId) | 403 | 403 | **PASS** |
| AUD-1 new lock under other farm's id | 403 | 403 | **PASS** |
| AUD-1 daily-format lock for other farm | 403 | 403 | **PASS** |
| Own-farm weekly lock (workflow kept) | allowed (400) | allowed (400) | **PASS** |
| Role escalation | 403 | 403 | **PASS** |
| Farm rename (SEC-23) | – | 403 | **PASS** |
| Report under another uid | – | 403 | **PASS** |
| List all users (SEC-22) | denied | denied | **PASS** |
| Read other farm | – | denied | **PASS** |
| Supervisor data in device cache after logout → farmer login | – | none (AP12 farm doc not in cache, 0 AP12 notifications in cache; supervisor profile check not valid, used a placeholder id) | **PASS** |
| Data written by tests | none | none | **PASS** |

**Not done:** a real alert *document* created end to end by a non-admin. That would write a permanent, undeletable notification on a real farm, and no isolated audit farm or account was available. The rule-level path is proven live (transaction read + exact-payload create both allowed). An admin session was not re-tested live; admin rule paths are unchanged and pass in the Rules API run.
