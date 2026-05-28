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
- `ALLOWED_WEB_ORIGIN`
