# Production Deployment Traceability

Verified 2026-12-08 (~17:45 UTC) from the hosting providers themselves, not from local branches. Read-only: nothing was deployed or changed.

| Component | Status | Deployed version | How it was verified |
|---|---|---|---|
| Firestore rules (`farm-form`) | **VERIFIED** | ruleset `3b959894-ab7a-400a-aff0-305c484dc013`, released 2026-12-08 17:06:45 UTC; source = `firestore.rules` @ monorepo commit `788f64f288f8d841f6fe940fc381e3b377f8cd93` | Ruleset source fetched via the Firebase Rules API. Identical to the committed blob after line-ending normalisation (live: CRLF, sha256 `3c31ec72…fa981`; git blob: LF, sha256 `114475dd…e518c`; 421 CR bytes are the only difference) |
| Frontend (Vercel, `happy-farm-erp-frontend.vercel.app`) | **VERIFIED** | deployment `dpl_4V61DyjwatvqH5291rNuaywbmq5m` (target production, READY, created 2026-12-08 08:10:11 UTC); commit `ed11f7feaf186b95b45f3a865e19f79748421c48` ("perf(reports): bound admin dailyLogs collection-group reads by submissionDate") | Vercel API `GET /v13/deployments`: `source: cli`, meta `gitCommitSha = ed11f7f…`, `gitCommitRef = fix/prod-p0-20261208`. Vercel API `GET /v6/deployments/…/files`: **139/139** uploaded source files are byte-identical to `ed11f7f` (only `.gitignore` not uploaded), so the CLI upload had no uncommitted changes |
| Frontend commit on GitHub | **VERIFIED** | `ed11f7f` is the head of `Sri-Ram-git/Happy_Farm_ERP_Frontend` branch `safety/pre-p0-fix-20261129` | `git ls-remote`. The recorded ref `fix/prod-p0-20261208` is a **local** branch name and does not exist on GitHub |
| Backend (Render, `happy-farm-erp-backend.onrender.com`) | **BLOCKED** | unknown | Host confirmed as Render (`x-render-origin-server: Render`, `/health` 200). Not verifiable: the connected Render workspace lists no services, no Render CLI is installed, the API exposes no commit, and the GitHub repo `happy_farm_erp_backend` is private (no `gh` auth). `main` @ `5258e3c` is the **assumed** source only |
| Storage rules | **BLOCKED** (not checked) | unknown | – |
| Firestore indexes | not re-checked | `dailyLogs.submissionDate` COLLECTION_GROUP reported READY on 2026-12-08 (earlier audit) | – |

## Gaps to close (AUD-3)
1. The frontend is deployed with `vercel --prod` from a local checkout of a non-default branch. Connect the Vercel project to Git and deploy only from a protected production branch.
2. The backend deployed commit can only be checked from the Render dashboard (Service → Events/Deploys). The repo owner should record the live deploy's commit here, or add `RENDER_GIT_COMMIT` to the `/health` response.
3. The monorepo's `frontend/` and `backend/` folders are not deployed and differ from production. Mark them as archived or remove them so fixes aren't merged into the wrong place.
4. The monorepo `firebase/firestore.rules` is an outdated copy. Deploy rules only from the root `firestore.rules`.

## Rollback references
- Firestore rules: re-release ruleset `38f9f8e6-aad4-4ffb-b668-ebd36c9c9a1d` (backup in `rules-backup/PREDEPLOY_LIVE_38f9f8e6_2026-12-08_final.rules`).
- Frontend: `vercel promote <previous deployment id>` (previous production per the earlier audit, not re-verified today: `dpl_DQEzJdFX56DfUVeRhKFhXZFRSWWy`, commit `9a16d34`).
