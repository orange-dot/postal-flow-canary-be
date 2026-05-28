import { Hono } from "hono";
import { cors } from "hono/cors";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import {
  createPostalRun,
  type HealthResponse,
  normalizeScenario
} from "./domain/index.js";
import { emitRunLogs, emitStructuredLog, sendBetterStackLog } from "./observability.js";

const app = new Hono();

app.use(
  "*",
  cors({
    origin: process.env.ALLOWED_WEB_ORIGIN ?? "*",
    allowHeaders: ["Content-Type", "Authorization"],
    allowMethods: ["GET", "POST", "OPTIONS"]
  })
);

app.onError((error, c) => {
  const timestamp = new Date().toISOString();
  const correlationId = makeCorrelationId("backend-error");

  emitStructuredLog({
    timestamp,
    service: "postal-flow-canary-api",
    event: "backend_exception",
    severity: "error",
    correlationId,
    demoFailure: true,
    message: error.message,
    fields: {
      path: c.req.path,
      stack: process.env.NODE_ENV === "production" ? undefined : error.stack
    }
  });

  return c.json(
    {
      error: {
        message: "[demo failure] backend diagnostic exception",
        detail: error.message,
        correlationId,
        path: c.req.path,
        timestamp
      }
    },
    500
  );
});

app.get("/", (c) =>
  c.json({
    service: "postal-flow-canary-api",
    routes: {
      health: ["/health", "/health/degraded", "/health/flaky", "/health/down"],
      runs: "/api/runs?scenario=happy-path",
      diagnostics: [
        "/api/diagnostics/backend-error",
        "/api/diagnostics/slow-response",
        "/api/diagnostics/bad-json",
        "/api/diagnostics/upstream-unavailable",
        "/api/diagnostics/upstream-timeout",
        "/api/diagnostics/heartbeat-ok",
        "/api/diagnostics/heartbeat-fail"
      ]
    }
  })
);

app.get("/health", (c) => c.json(health("ok", false)));

app.get("/health/degraded", (c) =>
  c.json({
    ...health("degraded", true),
    checks: [
      {
        name: "sorter-lane-b",
        status: "degraded",
        message: "[demo warning] content check target for degraded uptime monitor"
      }
    ]
  })
);

app.get("/health/flaky", (c) => {
  const force = c.req.query("force");
  const shouldFail = force === "fail" || (force !== "ok" && Math.floor(Date.now() / 1000) % 3 === 0);
  const body = health(shouldFail ? "down" : "ok", shouldFail);

  return c.json(
    {
      ...body,
      checks: [
        {
          name: "flaky-demo-monitor",
          status: shouldFail ? "down" : "ok",
          message: shouldFail
            ? "[demo failure] intermittent health response"
            : "flaky monitor currently passing"
        }
      ]
    },
    shouldFail ? 503 : 200
  );
});

app.get("/health/down", (c) =>
  c.json(
    {
      ...health("down", true),
      checks: [
        {
          name: "manual-incident",
          status: "down",
          message: "[demo failure] stable down endpoint for uptime incident tests"
        }
      ]
    },
    503
  )
);

app.post("/api/runs", async (c) => {
  const scenario = normalizeScenario(c.req.query("scenario"));
  const run = createPostalRun(scenario);

  emitRunLogs(run);
  await sendBetterStackLog({
    timestamp: run.generatedAt,
    service: "postal-flow-canary-api",
    event: "postal_run_summary",
    severity: run.demoFailure ? "warning" : "info",
    correlationId: run.correlationId,
    manifestId: run.manifest.manifestId,
    scenario: run.scenario,
    durationMs: run.metrics.durationMs,
    demoFailure: run.demoFailure,
    message: `Scenario ${run.scenario} returned HTTP ${run.apiStatus}`,
    fields: {
      apiStatus: run.apiStatus,
      incidents: run.incidents.map((incident) => incident.title)
    }
  });

  return c.json(run, run.apiStatus as ContentfulStatusCode);
});

app.post("/api/diagnostics/backend-error", () => {
  throw new Error("[demo failure] explicit backend exception trigger");
});

app.post("/api/diagnostics/slow-response", async (c) => {
  const requestedMs = Number.parseInt(c.req.query("ms") ?? "1200", 10);
  const durationMs = clamp(Number.isFinite(requestedMs) ? requestedMs : 1200, 100, 2500);
  const timestamp = new Date().toISOString();
  const correlationId = makeCorrelationId("slow-response");

  await delay(durationMs);

  emitStructuredLog({
    timestamp,
    service: "postal-flow-canary-api",
    event: "slow_response_completed",
    severity: "warning",
    correlationId,
    durationMs,
    demoFailure: true,
    message: "[demo warning] controlled slow API response"
  });

  return c.json({
    diagnostic: "slow-response",
    correlationId,
    durationMs,
    demoFailure: true,
    message: "[demo warning] controlled slow API response"
  });
});

app.post("/api/diagnostics/bad-json", () => {
  emitStructuredLog({
    timestamp: new Date().toISOString(),
    service: "postal-flow-canary-api",
    event: "bad_json_response",
    severity: "warning",
    demoFailure: true,
    message: "[demo warning] returning intentionally malformed JSON"
  });

  return new Response('{"demoFailure":true,"message":"[demo warning] malformed JSON"', {
    status: 200,
    headers: {
      "Content-Type": "application/json"
    }
  });
});

app.post("/api/diagnostics/upstream-unavailable", (c) => {
  const timestamp = new Date().toISOString();
  const correlationId = makeCorrelationId("upstream-unavailable");

  emitStructuredLog({
    timestamp,
    service: "postal-flow-canary-api",
    event: "upstream_unavailable",
    severity: "error",
    correlationId,
    demoFailure: true,
    message: "[demo failure] upstream parcel boundary unavailable",
    fields: {
      boundary: "external-security-transfer",
      reproducePath: "/api/diagnostics/upstream-unavailable"
    }
  });

  return c.json(
    {
      diagnostic: "upstream-unavailable",
      correlationId,
      timestamp,
      demoFailure: true,
      boundary: "external-security-transfer",
      reproducePath: "/api/diagnostics/upstream-unavailable",
      message: "[demo failure] upstream parcel boundary unavailable"
    },
    502
  );
});

app.post("/api/diagnostics/upstream-timeout", async (c) => {
  const requestedMs = Number.parseInt(c.req.query("ms") ?? "1400", 10);
  const durationMs = clamp(Number.isFinite(requestedMs) ? requestedMs : 1400, 100, 2500);
  const timestamp = new Date().toISOString();
  const correlationId = makeCorrelationId("upstream-timeout");

  await delay(durationMs);

  emitStructuredLog({
    timestamp,
    service: "postal-flow-canary-api",
    event: "upstream_timeout",
    severity: "error",
    correlationId,
    durationMs,
    demoFailure: true,
    message: "[demo failure] upstream parcel boundary timed out",
    fields: {
      boundary: "external-security-transfer",
      reproducePath: "/api/diagnostics/upstream-timeout"
    }
  });

  return c.json(
    {
      diagnostic: "upstream-timeout",
      correlationId,
      timestamp,
      durationMs,
      demoFailure: true,
      boundary: "external-security-transfer",
      reproducePath: "/api/diagnostics/upstream-timeout",
      message: "[demo failure] upstream parcel boundary timed out"
    },
    504
  );
});

app.post("/api/diagnostics/heartbeat-ok", async (c) => {
  const heartbeatUrl = process.env.BETTER_STACK_HEARTBEAT_URL;
  const correlationId = makeCorrelationId("heartbeat-ok");
  let heartbeatSent = false;
  let heartbeatError: string | undefined;

  if (heartbeatUrl) {
    try {
      const response = await fetch(heartbeatUrl);
      heartbeatSent = response.ok;
      heartbeatError = response.ok ? undefined : `heartbeat returned ${response.status}`;
    } catch (error) {
      heartbeatError = error instanceof Error ? error.message : "unknown heartbeat error";
    }
  }

  emitStructuredLog({
    timestamp: new Date().toISOString(),
    service: "postal-flow-canary-api",
    event: "heartbeat_ok",
    severity: heartbeatError ? "warning" : "info",
    correlationId,
    demoFailure: false,
    message: heartbeatSent
      ? "manifest-import heartbeat sent"
      : "manifest-import heartbeat ok path exercised without configured Better Stack URL",
    fields: {
      configured: Boolean(heartbeatUrl),
      heartbeatSent,
      heartbeatError
    }
  });

  return c.json({
    diagnostic: "heartbeat-ok",
    correlationId,
    configured: Boolean(heartbeatUrl),
    heartbeatSent,
    heartbeatError,
    message: "manifest-import heartbeat ok path"
  });
});

app.post("/api/diagnostics/heartbeat-fail", (c) => {
  const correlationId = makeCorrelationId("heartbeat-fail");

  emitStructuredLog({
    timestamp: new Date().toISOString(),
    service: "postal-flow-canary-api",
    event: "heartbeat_failed",
    severity: "error",
    correlationId,
    demoFailure: true,
    message: "[demo failure] manifest-import heartbeat failure path"
  });

  return c.json(
    {
      diagnostic: "heartbeat-fail",
      correlationId,
      demoFailure: true,
      message: "[demo failure] manifest-import heartbeat failure path"
    },
    500
  );
});

function health(status: HealthResponse["status"], demoFailure: boolean): HealthResponse {
  return {
    service: "postal-flow-canary-api",
    status,
    timestamp: new Date().toISOString(),
    demoFailure,
    checks: [
      {
        name: "api",
        status,
        message: status === "ok" ? "API reachable" : "[demo failure] health endpoint intentionally degraded"
      }
    ]
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function makeCorrelationId(label: string): string {
  const compact = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
  return `corr_${compact}_${label.replace(/[^a-z0-9]+/gi, "_").toLowerCase()}`;
}

export default app;
