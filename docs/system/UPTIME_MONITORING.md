# Uptime Monitoring

Backend: `https://happy-farm-erp-backend.onrender.com` (Render)
Frontend: `https://happy-farm-erp-frontend.vercel.app` (Vercel)

## Health endpoints

| Endpoint | Checks | Use for |
|---|---|---|
| `GET /health` | Express process is running. Never touches Firestore. | Liveness only. Unchanged from before. |
| `GET /health/ready` | Firebase Admin SDK is initialised **and** Firestore answers a read within 3 s. | Uptime monitoring / alerting. |

### `GET /health/ready`

- **200** when Firestore is reachable:
  ```json
  {"status":"ready","checks":{"firestore":"ok"},"timestamp":"2026-12-09T01:34:07.170Z"}
  ```
- **503** when Firestore is unreachable, credentials are invalid, or Firebase Admin is not initialised:
  ```json
  {"status":"not_ready","checks":{"firestore":"unavailable"},"timestamp":"2026-12-09T01:34:07.170Z"}
  ```
- **503** when the probe takes longer than 3 seconds:
  ```json
  {"status":"not_ready","checks":{"firestore":"timeout"},"timestamp":"2026-12-09T01:34:07.170Z"}
  ```

Behaviour:

- **Read-only probe.** It does one `get()` of the document `_healthcheck/readiness`. That document does not need to exist and is never written. Each probe costs 1 Firestore read.
- **3-second hard timeout.** The timeout is capped in code, so a hung Firestore connection still returns 503 within about 3 s.
- **No internal details.** The response never contains error messages, codes, project IDs or credentials. The failure reason (`firestore` + gRPC error code) is logged server-side at `warn` level as `Readiness check failed`, so check Render logs for details.
- **Not rate limited.** The route is mounted before `rateLimitMiddleware`. Monitor probes never use up or get blocked by the API's per-IP budget.
- **Result cached for 10 s.** Because the route is not rate limited, the most recent result (pass or fail) is reused for 10 s, and concurrent requests share a single probe. That caps Firestore usage at 1 read per 10 s (at most about 8,640 reads/day) even if someone hammers the endpoint. A 5-minute monitor uses about 288 reads/day.
- `Cache-Control: no-store`, so CDNs and proxies never serve a stale status.

## UptimeRobot configuration

Create the account at uptimerobot.com (free plan is enough), then **Add New Monitor**:

### Monitor 1: Backend readiness (primary alert)

| Field | Value |
|---|---|
| Monitor Type | **HTTP(s)** |
| Friendly Name | `Happy Farm API – ready` |
| URL | `https://happy-farm-erp-backend.onrender.com/health/ready` |
| Monitoring Interval | **5 minutes** (free plan minimum) |
| Monitor Timeout | **30 seconds** (allows for a Render cold start; the endpoint itself answers within 3 s once the instance is up) |
| HTTP Method | `GET` (Advanced → HTTP method; `HEAD` also works, but `GET` is explicit) |
| Up HTTP status codes | `2xx` (default). A 503 counts as down. |
| Follow redirections | On (default) |
| SSL errors / expiry | Enable **SSL certificate errors** alerts if offered |
| Alert Contacts | Your email, plus the UptimeRobot mobile app for push alerts |
| Notify after | **2 consecutive failures** (Advanced → "Notify when down for X checks", if offered on your plan) to avoid alerts from a single cold start |

Optional stricter variant (Keyword monitor, if you want body validation):

| Field | Value |
|---|---|
| Monitor Type | **Keyword** |
| URL | `https://happy-farm-erp-backend.onrender.com/health/ready` |
| Keyword | `"status":"ready"` |
| Alert when | **Keyword not exists** |

Use either the HTTP(s) or the Keyword monitor, not both.

### Monitor 2: Frontend

| Field | Value |
|---|---|
| Monitor Type | **HTTP(s)** |
| Friendly Name | `Happy Farm Web` |
| URL | `https://happy-farm-erp-frontend.vercel.app/` |
| Monitoring Interval | 5 minutes |
| Monitor Timeout | 30 seconds |

### Status page (optional)

Status Pages → **Add Status Page** → select both monitors. Share the public URL with farm staff so they can check whether "the system is down" before calling.

## Render free-plan note

Free Render web services sleep after 15 minutes without traffic. A 5-minute monitor keeps the API awake, so users never hit the 30–60 s cold start. One always-on service is about 744 h/month, which fits within the 750 free instance-hours. If you add a second free Render service, the two together will exceed that.

## Troubleshooting a 503

1. Open Render → service → **Logs** and search for `Readiness check failed`. `firestore: "timeout"` points to network or Firestore latency. `"unavailable"` with `errorCode` `16` means bad or revoked credentials (`UNAUTHENTICATED`), `7` means missing IAM permission (`PERMISSION_DENIED`), and `14` means Firestore is unreachable (`UNAVAILABLE`).
2. Check the Render environment variable `FIREBASE_SERVICE_ACCOUNT_JSON` / `FIREBASE_SERVICE_ACCOUNT_BASE64` and that the service account key has not been deleted in Google Cloud → IAM.
3. Check https://status.firebase.google.com.
