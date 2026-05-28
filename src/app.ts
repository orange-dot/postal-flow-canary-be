import { Hono } from "hono";
import { cors } from "hono/cors";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import {
  createPostalRun,
  type HealthResponse,
  normalizeScenario
} from "./domain/index.js";
import {
  emitRunLogs,
  emitStructuredLog,
  sendBetterStackLog,
  type StructuredLog
} from "./observability.js";

type LogDelivery = Awaited<ReturnType<typeof sendBetterStackLog>>;

interface SemanticHealthResult {
  service: "postal-flow-canary-api";
  status: "ok" | "down";
  timestamp: string;
  correlationId: string;
  manifestId: string;
  apiStatus: number;
  parcelCount: number;
  eventCount: number;
  durationMs: number;
  demoFailure: boolean;
  message: string;
}

interface HeartbeatPingResult {
  configured: boolean;
  sent: boolean;
  target: "ok" | "fail";
  status?: number;
  error?: string;
}

interface MonitoringAuthResult {
  configured: boolean;
  authorized: boolean;
}

const app = new Hono();

app.use(
  "*",
  cors({
    origin: process.env.ALLOWED_WEB_ORIGIN ?? "*",
    allowHeaders: ["Content-Type", "Authorization", "x-monitoring-secret"],
    allowMethods: ["GET", "POST", "OPTIONS"]
  })
);

app.onError(async (error, c) => {
  const timestamp = new Date().toISOString();
  const correlationId = makeCorrelationId("backend-error");

  await recordStructuredLog({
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
      health: [
        "/health",
        "/health/ready",
        "/health/semantic",
        "/health/degraded",
        "/health/flaky",
        "/health/down"
      ],
      runs: "/api/runs?scenario=happy-path",
      monitoring: [
        "/api/monitoring/app-heartbeat",
        "/api/monitoring/heartbeat",
        "/api/monitoring/heartbeat/dry-run"
      ],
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

app.get("/health/ready", (c) => c.json(health("ok", false)));

app.get("/health/semantic", async (c) => {
  const { payload, logDelivery } = await runSemanticHealthCheck("health_semantic_check");

  return c.json({
    ...payload,
    logConfigured: logDelivery.configured,
    logSent: logDelivery.sent,
    logError: logDelivery.error
  });
});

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

app.post("/api/monitoring/heartbeat", async (c) => {
  const auth = authorizeMonitoringTrigger(
    c.req.header("authorization"),
    c.req.header("x-monitoring-secret"),
    c.req.query("secret")
  );

  if (!auth.authorized) {
    const timestamp = new Date().toISOString();
    const correlationId = makeCorrelationId("monitoring-unauthorized");
    await recordStructuredLog({
      timestamp,
      service: "postal-flow-canary-api",
      event: "monitoring_heartbeat_unauthorized",
      severity: "warning",
      correlationId,
      demoFailure: true,
      message: "[demo warning] monitoring heartbeat rejected by secret check"
    });

    return c.json(
      {
        diagnostic: "monitoring-heartbeat",
        configured: auth.configured,
        authorized: false,
        correlationId,
        message: "[demo warning] monitoring heartbeat rejected by secret check"
      },
      401
    );
  }

  const { payload, logDelivery } = await runSemanticHealthCheck("monitoring_semantic_check");

  if (!auth.configured) {
    const noopLog = await recordStructuredLog({
      timestamp: new Date().toISOString(),
      service: "postal-flow-canary-api",
      event: "monitoring_heartbeat_noop",
      severity: "warning",
      correlationId: payload.correlationId,
      durationMs: payload.durationMs,
      demoFailure: false,
      message: "monitoring trigger secret is not configured; heartbeat ping skipped",
      fields: {
        apiStatus: payload.apiStatus,
        heartbeatConfigured: Boolean(process.env.BETTER_STACK_HEARTBEAT_URL)
      }
    });

    return c.json({
      diagnostic: "monitoring-heartbeat",
      configured: false,
      authorized: true,
      dryRun: false,
      heartbeatConfigured: Boolean(process.env.BETTER_STACK_HEARTBEAT_URL),
      heartbeatSent: false,
      semantic: payload,
      logConfigured: logDelivery.configured || noopLog.configured,
      logSent: logDelivery.sent || noopLog.sent,
      logError: logDelivery.error ?? noopLog.error,
      message: "monitoring trigger secret is not configured; heartbeat ping skipped"
    });
  }

  const heartbeat = await sendMonitoringHeartbeat(payload);
  const event = heartbeat.sent ? "monitoring_heartbeat_success" : "monitoring_heartbeat_failed";
  const severity = heartbeat.sent || !heartbeat.configured ? "info" : "error";
  const heartbeatLog = await recordStructuredLog({
    timestamp: new Date().toISOString(),
    service: "postal-flow-canary-api",
    event,
    severity,
    correlationId: payload.correlationId,
    durationMs: payload.durationMs,
    demoFailure: !heartbeat.sent && heartbeat.configured,
    message: heartbeat.sent
      ? "monitoring heartbeat sent"
      : "monitoring heartbeat did not send",
    fields: {
      apiStatus: payload.apiStatus,
      heartbeatConfigured: heartbeat.configured,
      heartbeatTarget: heartbeat.target,
      heartbeatStatus: heartbeat.status,
      heartbeatError: heartbeat.error
    }
  });

  return c.json({
    diagnostic: "monitoring-heartbeat",
    configured: true,
    authorized: true,
    dryRun: false,
    heartbeatConfigured: heartbeat.configured,
    heartbeatSent: heartbeat.sent,
    heartbeatTarget: heartbeat.target,
    heartbeatStatus: heartbeat.status,
    heartbeatError: heartbeat.error,
    semantic: payload,
    logConfigured: logDelivery.configured || heartbeatLog.configured,
    logSent: logDelivery.sent || heartbeatLog.sent,
    logError: logDelivery.error ?? heartbeatLog.error,
    message: heartbeat.sent ? "monitoring heartbeat sent" : "monitoring heartbeat did not send"
  });
});

app.post("/api/monitoring/heartbeat/dry-run", async (c) => {
  const { payload, logDelivery } = await runSemanticHealthCheck("monitoring_heartbeat_dry_run");

  const dryRunLog = await recordStructuredLog({
    timestamp: new Date().toISOString(),
    service: "postal-flow-canary-api",
    event: "monitoring_heartbeat_dry_run",
    severity: "info",
    correlationId: payload.correlationId,
    durationMs: payload.durationMs,
    demoFailure: false,
    message: "monitoring heartbeat dry run completed without sending heartbeat",
    fields: {
      apiStatus: payload.apiStatus,
      heartbeatConfigured: Boolean(process.env.BETTER_STACK_HEARTBEAT_URL)
    }
  });

  return c.json({
    diagnostic: "monitoring-heartbeat-dry-run",
    configured: Boolean(readMonitoringSecret()),
    authorized: false,
    dryRun: true,
    heartbeatConfigured: Boolean(process.env.BETTER_STACK_HEARTBEAT_URL),
    heartbeatSent: false,
    semantic: payload,
    logConfigured: logDelivery.configured || dryRunLog.configured,
    logSent: logDelivery.sent || dryRunLog.sent,
    logError: logDelivery.error ?? dryRunLog.error,
    message: "monitoring heartbeat dry run completed without sending heartbeat"
  });
});

app.post("/api/monitoring/app-heartbeat", async (c) => {
  const { payload, logDelivery } = await runSemanticHealthCheck("monitoring_app_heartbeat");
  const heartbeat = await sendMonitoringHeartbeat(payload);
  const heartbeatLog = await recordStructuredLog({
    timestamp: new Date().toISOString(),
    service: "postal-flow-canary-api",
    event: heartbeat.sent ? "monitoring_app_heartbeat_sent" : "monitoring_app_heartbeat_failed",
    severity: heartbeat.sent || !heartbeat.configured ? "info" : "error",
    correlationId: payload.correlationId,
    durationMs: payload.durationMs,
    demoFailure: heartbeat.configured && !heartbeat.sent,
    message: heartbeat.sent
      ? "monitoring app heartbeat sent"
      : "monitoring app heartbeat did not send",
    fields: {
      apiStatus: payload.apiStatus,
      heartbeatConfigured: heartbeat.configured,
      heartbeatTarget: heartbeat.target,
      heartbeatStatus: heartbeat.status,
      heartbeatError: heartbeat.error,
      origin: c.req.header("origin"),
      userAgent: c.req.header("user-agent")
    }
  });

  return c.json(
    {
      diagnostic: "monitoring-app-heartbeat",
      source: "web-dashboard",
      intervalSeconds: 60,
      heartbeatConfigured: heartbeat.configured,
      heartbeatSent: heartbeat.sent,
      heartbeatTarget: heartbeat.target,
      heartbeatStatus: heartbeat.status,
      heartbeatError: heartbeat.error,
      semantic: payload,
      logConfigured: logDelivery.configured || heartbeatLog.configured,
      logSent: logDelivery.sent || heartbeatLog.sent,
      logError: logDelivery.error ?? heartbeatLog.error,
      message: heartbeat.sent
        ? "monitoring app heartbeat sent"
        : "monitoring app heartbeat did not send"
    },
    heartbeat.configured && !heartbeat.sent ? 502 : 200
  );
});

app.post("/api/diagnostics/slow-response", async (c) => {
  const requestedMs = Number.parseInt(c.req.query("ms") ?? "1200", 10);
  const durationMs = clamp(Number.isFinite(requestedMs) ? requestedMs : 1200, 100, 2500);
  const timestamp = new Date().toISOString();
  const correlationId = makeCorrelationId("slow-response");

  await delay(durationMs);

  await recordStructuredLog({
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

app.post("/api/diagnostics/bad-json", async () => {
  await recordStructuredLog({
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

app.post("/api/diagnostics/upstream-unavailable", async (c) => {
  const timestamp = new Date().toISOString();
  const correlationId = makeCorrelationId("upstream-unavailable");

  await recordStructuredLog({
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

  await recordStructuredLog({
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

  await recordStructuredLog({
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

app.post("/api/diagnostics/heartbeat-fail", async (c) => {
  const heartbeatUrl = process.env.BETTER_STACK_HEARTBEAT_URL;
  const correlationId = makeCorrelationId("heartbeat-fail");
  let heartbeatSent = false;
  let heartbeatStatus: number | undefined;
  let heartbeatError: string | undefined;

  if (heartbeatUrl) {
    try {
      const response = await fetch(toHeartbeatFailUrl(heartbeatUrl));
      heartbeatSent = response.ok;
      heartbeatStatus = response.status;
      heartbeatError = response.ok ? undefined : `heartbeat returned ${response.status}`;
    } catch (error) {
      heartbeatError = error instanceof Error ? error.message : "unknown heartbeat error";
    }
  }

  await recordStructuredLog({
    timestamp: new Date().toISOString(),
    service: "postal-flow-canary-api",
    event: "heartbeat_failed",
    severity: "error",
    correlationId,
    demoFailure: true,
    message: "[demo failure] manifest-import heartbeat failure path",
    fields: {
      configured: Boolean(heartbeatUrl),
      heartbeatSent,
      heartbeatTarget: "fail",
      heartbeatStatus,
      heartbeatError
    }
  });

  return c.json(
    {
      diagnostic: "heartbeat-fail",
      correlationId,
      configured: Boolean(heartbeatUrl),
      heartbeatSent,
      heartbeatTarget: "fail",
      heartbeatStatus,
      heartbeatError,
      demoFailure: true,
      message: "[demo failure] manifest-import heartbeat failure path"
    },
    500
  );
});

async function runSemanticHealthCheck(event: string): Promise<{
  payload: SemanticHealthResult;
  logDelivery: LogDelivery;
}> {
  const run = createPostalRun("happy-path");
  const payload: SemanticHealthResult = {
    service: "postal-flow-canary-api",
    status: run.apiStatus === 200 ? "ok" : "down",
    timestamp: run.generatedAt,
    correlationId: run.correlationId,
    manifestId: run.manifest.manifestId,
    apiStatus: run.apiStatus,
    parcelCount: run.parcels.length,
    eventCount: run.events.length,
    durationMs: run.metrics.durationMs,
    demoFailure: run.demoFailure,
    message:
      run.apiStatus === 200
        ? "semantic happy-path flow completed"
        : "[demo failure] semantic happy-path flow failed"
  };

  const logDelivery = await recordStructuredLog({
    timestamp: payload.timestamp,
    service: "postal-flow-canary-api",
    event,
    severity: payload.status === "ok" ? "info" : "error",
    correlationId: payload.correlationId,
    manifestId: payload.manifestId,
    durationMs: payload.durationMs,
    demoFailure: payload.demoFailure,
    message: payload.message,
    fields: {
      apiStatus: payload.apiStatus,
      parcelCount: payload.parcelCount,
      eventCount: payload.eventCount
    }
  });

  return { payload, logDelivery };
}

async function sendMonitoringHeartbeat(payload: SemanticHealthResult): Promise<HeartbeatPingResult> {
  const successUrl = process.env.BETTER_STACK_HEARTBEAT_URL;
  const target = payload.status === "ok" ? "ok" : "fail";

  if (!successUrl) {
    return { configured: false, sent: false, target };
  }

  const targetUrl = target === "ok" ? successUrl : toHeartbeatFailUrl(successUrl);

  try {
    const response = await fetch(targetUrl);
    return {
      configured: true,
      sent: response.ok,
      target,
      status: response.status,
      error: response.ok ? undefined : `heartbeat returned ${response.status}`
    };
  } catch (error) {
    return {
      configured: true,
      sent: false,
      target,
      error: error instanceof Error ? error.message : "unknown heartbeat error"
    };
  }
}

function toHeartbeatFailUrl(heartbeatUrl: string): string {
  return `${heartbeatUrl.replace(/\/+$/, "")}/fail`;
}

function authorizeMonitoringTrigger(
  authorization: string | undefined,
  headerSecret: string | undefined,
  querySecret: string | undefined
): MonitoringAuthResult {
  const expected = readMonitoringSecret();

  if (!expected) {
    return { configured: false, authorized: true };
  }

  const provided = extractBearerToken(authorization) ?? headerSecret ?? querySecret;
  return {
    configured: true,
    authorized: provided?.trim() === expected
  };
}

function readMonitoringSecret(): string | undefined {
  const secret = process.env.MONITORING_TRIGGER_SECRET ?? process.env.CRON_SECRET;
  const trimmed = secret?.trim();
  return trimmed ? trimmed : undefined;
}

function extractBearerToken(authorization: string | undefined): string | undefined {
  if (!authorization) {
    return undefined;
  }

  const match = authorization.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim();
}

async function recordStructuredLog(log: StructuredLog): Promise<LogDelivery> {
  emitStructuredLog(log);
  return sendBetterStackLog(log);
}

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
