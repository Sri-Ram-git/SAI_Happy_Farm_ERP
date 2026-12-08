# fix(security): sync repo with deployed Firestore rules (SEC-22/23), add dailyLogs index and production audit

## What changed
- **`firestore.rules`** now matches what is live in production (ruleset `38f9f8e6`, deployed 2026-12-08):
  - base = the previously live ruleset `e0b904df` (commit `5e850a5`), plus
  - **SEC-22**: supervisors may read only user profiles that share one of their farms;
  - **SEC-23**: non-admins may update only inventory counters on an assigned farm (farmer: report fields; supervisor: + feed-load fields).
- **`firestore.indexes.json`** (+ `firebase.json` entry): `dailyLogs.submissionDate` COLLECTION_GROUP index, used by date-bounded admin report queries. Deployed and READY.
- **`firestore-tests/`**: the 96-test emulator suite (from `9380cf8`) and a new 32-test `prod-p0.emulator.test.mjs` that mirrors the exact writes the deployed frontend makes.
- **`docs/audit/`**: production baseline, per-role live test results, before/after report, and rule/index backups for rollback.

## Why
A live production audit found that the deployed rules let supervisors list every user profile (emails, phone numbers, roles) and let supervisors and farmers rename farms or change non-inventory fields. The SEC-22..25 fixes in `4e353d5` were never deployed.

## Reviewer notes
- **This replaces master's `firestore.rules`, intentionally.** master's version lacks rules the live app depends on: feed-log creator ownership, the notification resolution model, and SAF-01 report binding with `keepsExistingFarmId`. Deploying master's rules would have broken feed-log edit/delete and notification resolution. master's SEC-24 variant (`canWriteOwnFarmReport`) is replaced by the live SAF-01 binding, which already blocks cross-user and cross-farm report writes (verified live).
- **Test results:** the new suite passes 32/32 on the candidate rules, while the old live rules fail 11 of those tests (the SEC-22/23 holes). The 96-test suite has no regressions (53 → 55 passing); the remaining failures are F1–F11 hardening that was never deployed.
- **Companion frontend change:** this PR doesn't include it, because the frontend lives in `Happy_Farm_ERP_Frontend`, branch `safety/pre-p0-fix-20261129` (`9951f81..ed11f7f`). It adds scoped supervisor user queries (needed for SEC-22), logout cache purge, idempotent feed loads, and date-bounded report queries.
- **Rollback:** re-release ruleset `e0b904df` (copy in `docs/audit/rules-backup/`); the index is additive.
- **Risk:** the main checkout's working-tree `firestore.rules` (uncommitted WIP from 2026-12-05) does **not** contain SEC-22/23. Do not deploy rules from it.

## How to run
```
cd firestore-tests && npm ci
firebase emulators:exec --config ../firebase.json --only firestore --project demo-happyfarm-rules "node --test --test-concurrency=1 prod-p0.emulator.test.mjs"
```

🤖 Generated with [Claude Code](https://claude.com/claude-code)
