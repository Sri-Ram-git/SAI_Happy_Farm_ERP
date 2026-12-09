# SEC-26: Firestore rules for the notification inbox, device tokens and sent campaigns

Status: **not deployed.** Branch `security/inbox-rules-20261209`. `firestore.rules` is the live ruleset `3b959894` (deployed 2026-12-08 17:06 UTC, committed as 8d86e73, includes AUD-1 and AUD-2) plus the SEC-26 block only. The first version (8ec6545) was written on the older ruleset `38f9f8e6` and was rebased in 042d10e so deploying it does not undo AUD-1/AUD-2.

## Collections and access patterns (inspected 2026-12-09)

| Collection | Written by | Client reads today |
|---|---|---|
| `userNotifications/{uid}/items/{campaignId}` | backend `NotificationService.sendTargetedNotification` (Admin SDK), one doc per recipient | none (no frontend code reads it) |
| `users/{uid}/fcmTokens/{sha256-40}` | backend `POST/DELETE /api/v1/notifications/tokens` | none (frontend `fcmService.ts` calls the API) |
| `notificationCampaigns/{campaignId}` | backend, on send | none |
| `system_settings/notification_routing`, `notification_deliveries`, `notification_sms_quota` | backend MSG91 worker | none |
| `notifications/{type_farm_date}` (threshold alerts, **unchanged**) | frontend (browser) | admin: all; supervisor: `where('farmId','in',myFarms)` |

## Access matrix (client SDK; the backend's Admin SDK bypasses rules)

| Resource | Admin | Supervisor | Farmer | Inactive / no profile / signed out |
|---|---|---|---|---|
| Own inbox items: get, list | ✅ | ✅ | ✅ | ❌ |
| Another user's inbox items (same farm or not) | ❌ | ❌ | ❌ | ❌ |
| Inbox items: create, update (incl. mark read), delete | ❌ | ❌ | ❌ | ❌ |
| Collection-group query over `items` | ❌ | ❌ | ❌ | ❌ |
| Device tokens: any read or write, own or others' | ❌ | ❌ | ❌ | ❌ |
| Campaigns: get / list | ✅ all | ✅ own sent only (list must filter `senderUid == uid`) | ❌ | ❌ |
| Campaigns: create, update, delete | ❌ | ❌ | ❌ | ❌ |
| SMS settings, deliveries, quota | ❌ | ❌ | ❌ | ❌ |
| `notifications` alerts | unchanged | unchanged | unchanged | unchanged |

Farm isolation: inbox items are per recipient, and the backend picks recipients by role and farm (a supervisor can target only their own farms). Owner-only access is therefore the isolation boundary. The rules do not check the item's `farmId`, because the backend sets it to the recipient's first farm even for all-user broadcasts, and a farm check would make a reassigned user's whole inbox query fail.

Marking an item read goes through `PATCH /api/v1/notifications/inbox/:id/read`; clients cannot write items.

## Test evidence (Firestore emulator, firebase-tools, project `demo-happyfarm-rules`)

### Final: live rules 3b959894 + SEC-26 (this branch)

| Suite | This branch | Live rules 3b959894 |
|---|---|---|
| `inbox-rules` (77) | **77 pass, 0 fail, 0 skipped** | 65 pass, 12 fail (the 12 ALLOW cases) |
| `alert-path` (7) | 7 pass | 7 pass |
| `prod-p0` (32) | 32 pass | 32 pass |
| `rules` (96) | 60 pass, 36 fail | 60 pass, 36 fail, identical failing set |

### First version, on the older ruleset 38f9f8e6

| Suite | New rules | Deployed rules (control) |
|---|---|---|
| `inbox-rules.emulator.test.mjs` (new, 77) | **77 pass, 0 fail, 0 skipped** | 65 pass, 12 fail (exactly the 12 ALLOW cases: deployed rules refuse everything here) |
| `prod-p0.emulator.test.mjs` (32) | 32 pass, 0 fail, 0 skipped | 32 pass, 0 fail |
| `rules.emulator.test.mjs` (96, from undeployed design 9380cf8) | 55 pass, 41 fail, 0 skipped | 55 pass, 41 fail, **identical failing set** |
| `alert-path.emulator.test.mjs` (7, diagnostic) | 3 pass, 4 fail | 3 pass, 4 fail |

The new rules change nothing outside the new match blocks: the existing 128 tests give identical results on both rule sets.

## Finding (fixed by AUD-2 on 2026-12-08 17:06 UTC): threshold alerts from farmers and supervisors were refused

The frontend writes alerts in a transaction that first reads `notifications/{id}` (`commitNotificationWrites`). The deployed read rule allows only admins and assigned supervisors, and a read of a not-yet-existing alert fails for supervisors too (the rule reads `resource.data.farmId` on a missing document). So the transaction is refused for:
- farmer report submission (`daily_report`) and feed changes (`feed_inventory`), and
- supervisor bootstrap and missing-report checks.

Only an admin's session writes alerts. The same alert written as a plain create passes, so the create rule is fine and the read-before-write is the blocker.

Production (read-only queries, 2026-12-09): 33 alerts in total, 31 `missing_report_check` and 2 `bootstrap`, none from `daily_report` or `feed_inventory`.

## Finding: MSG91 SMS has never sent or attempted a message

- `notification_deliveries` has 0 documents. The worker records every send and every skip there, and 31 recent missing-report alerts qualify for farmer SMS by default.
- So in production the worker is disabled (`SMS_NOTIFICATIONS_ENABLED`) or missing MSG91 configuration.
- `system_settings/notification_routing` does not exist (defaults apply).

The inbox and MSG91 SMS are separate systems. The inbox is filled only by manual sends (`POST /api/v1/notifications/send`); threshold alerts never create inbox items. The inbox currently holds 0 items and 0 campaigns.

## Update 2026-12-09

- AUD-2 (live ruleset 3b959894) allows the alert transaction's read, and `alert-path` now passes 7/7 against the live rules. No report-generated alert has been seen in production yet: only one report was submitted since 2026-12-08, before AUD-2 went live.
- AUD-2 allows `get` of a missing alert but denies an existing alert on another farm. Alert IDs follow `type_farm_date`, so a farmer can tell whether another farm had a given alert on a given day (existence only, no content). Low severity; found by reading the rule, not tested.
- SMS: `notification_deliveries` still has 0 documents, so the MSG91 worker is still not sending in production.
