# Postal Flow Canary Backend

Hono API for the Postal Flow Canary observability demo.

## Local Development

```bash
npm install
npm run dev
```

Default local URL: `http://127.0.0.1:8787`.

## Verification

```bash
npm run typecheck
npm test
npm run build
```

## API Surface

Health:

- `GET /health`
- `GET /health/ready`
- `GET /health/semantic`
- `GET /health/degraded`
- `GET /health/flaky`
- `GET /health/down`

Simulation:

- `POST /api/runs?scenario=happy-path`
- `POST /api/runs?scenario=xray-timeout`
- `POST /api/runs?scenario=ocr-bad-read`
- `POST /api/runs?scenario=modbus-diverter-failure`
- `POST /api/runs?scenario=security-transfer-timeout`
- `POST /api/runs?scenario=lane-b-degraded`

Monitoring:

- `POST /api/monitoring/app-heartbeat`
- `POST /api/monitoring/heartbeat`
- `POST /api/monitoring/heartbeat/dry-run`

Diagnostics:

- `POST /api/diagnostics/backend-error`
- `POST /api/diagnostics/slow-response`
- `POST /api/diagnostics/bad-json`
- `POST /api/diagnostics/upstream-unavailable`
- `POST /api/diagnostics/upstream-timeout`
- `POST /api/diagnostics/heartbeat-ok`
- `POST /api/diagnostics/heartbeat-fail`

## Better Stack Hooks

Set these environment variables to exercise external Better Stack ingestion and
heartbeat paths:

- `BETTER_STACK_SOURCE_TOKEN`
- `BETTER_STACK_INGESTING_HOST`
- `BETTER_STACK_HEARTBEAT_URL`
- `MONITORING_TRIGGER_SECRET`
- `ALLOWED_WEB_ORIGIN`

`POST /api/monitoring/heartbeat` accepts `Authorization: Bearer <secret>`,
`x-monitoring-secret`, or `?secret=` when `MONITORING_TRIGGER_SECRET` is set.
The dry-run endpoint never sends the external heartbeat.

`POST /api/monitoring/app-heartbeat` is intended for the frontend dashboard's
60 second app-owned pulse. The Better Stack heartbeat URL stays in
`BETTER_STACK_HEARTBEAT_URL` on the API deployment and is never exposed to the
browser. Explicit failure reporting uses the Better Stack `/fail` suffix on
that heartbeat URL.
