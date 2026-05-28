import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../src/app";

describe("postal-flow-canary API", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.MONITORING_TRIGGER_SECRET;
    delete process.env.CRON_SECRET;
    delete process.env.BETTER_STACK_HEARTBEAT_URL;
    delete process.env.BETTER_STACK_SOURCE_TOKEN;
    delete process.env.BETTER_STACK_INGESTING_HOST;
  });

  afterEach(() => {
    process.env = originalEnv;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("returns healthy status", async () => {
    const response = await app.request("/health");
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.status).toBe("ok");
  });

  it("returns readiness status", async () => {
    const response = await app.request("/health/ready");
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.status).toBe("ok");
    expect(body.checks[0].message).toBe("API reachable");
  });

  it("returns semantic health from a synthetic happy-path run", async () => {
    const response = await app.request("/health/semantic");
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.status).toBe("ok");
    expect(body.apiStatus).toBe(200);
    expect(body.parcelCount).toBe(8);
    expect(body.eventCount).toBeGreaterThan(0);
    expect(body.correlationId).toContain("happat");
  });

  it("returns a run body even for controlled backend-like scenario failures", async () => {
    const response = await app.request("/api/runs?scenario=modbus-diverter-failure", {
      method: "POST"
    });
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body.demoFailure).toBe(true);
    expect(body.incidents[0].title).toBe("Sorter diverter failure");
  });

  it("supports deterministic flaky health checks for monitor setup", async () => {
    const response = await app.request("/health/flaky?force=fail");
    const body = await response.json();

    expect(response.status).toBe(503);
    expect(body.status).toBe("down");
  });

  it("returns malformed JSON from the bad-json diagnostic", async () => {
    const response = await app.request("/api/diagnostics/bad-json", {
      method: "POST"
    });
    const text = await response.text();

    expect(response.status).toBe(200);
    expect(() => JSON.parse(text)).toThrow();
  });

  it("returns a structured upstream unavailable boundary failure", async () => {
    const response = await app.request("/api/diagnostics/upstream-unavailable", {
      method: "POST"
    });
    const body = await response.json();

    expect(response.status).toBe(502);
    expect(body.diagnostic).toBe("upstream-unavailable");
    expect(body.correlationId).toContain("upstream_unavailable");
    expect(body.boundary).toBe("external-security-transfer");
  });

  it("returns a bounded upstream timeout boundary failure", async () => {
    const response = await app.request("/api/diagnostics/upstream-timeout?ms=100", {
      method: "POST"
    });
    const body = await response.json();

    expect(response.status).toBe(504);
    expect(body.diagnostic).toBe("upstream-timeout");
    expect(body.durationMs).toBe(100);
    expect(body.correlationId).toContain("upstream_timeout");
  });

  it("rejects protected monitoring heartbeat when the configured secret is missing", async () => {
    process.env.MONITORING_TRIGGER_SECRET = "monitor-secret";

    const response = await app.request("/api/monitoring/heartbeat", {
      method: "POST"
    });
    const body = await response.json();

    expect(response.status).toBe(401);
    expect(body.configured).toBe(true);
    expect(body.authorized).toBe(false);
  });

  it("runs monitoring heartbeat as no-op when no trigger secret is configured", async () => {
    const response = await app.request("/api/monitoring/heartbeat", {
      method: "POST"
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.configured).toBe(false);
    expect(body.heartbeatSent).toBe(false);
    expect(body.semantic.apiStatus).toBe(200);
  });

  it("sends monitoring heartbeat when authorized and heartbeat URL is configured", async () => {
    process.env.MONITORING_TRIGGER_SECRET = "monitor-secret";
    process.env.BETTER_STACK_HEARTBEAT_URL = "https://uptime.betterstack.test/heartbeat";
    const fetchMock = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await app.request("/api/monitoring/heartbeat", {
      method: "POST",
      headers: {
        Authorization: "Bearer monitor-secret"
      }
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.configured).toBe(true);
    expect(body.heartbeatConfigured).toBe(true);
    expect(body.heartbeatSent).toBe(true);
    expect(body.semantic.apiStatus).toBe(200);
    expect(fetchMock).toHaveBeenCalledWith("https://uptime.betterstack.test/heartbeat");
  });

  it("keeps monitoring dry-run from sending heartbeat pings", async () => {
    process.env.MONITORING_TRIGGER_SECRET = "monitor-secret";
    process.env.BETTER_STACK_HEARTBEAT_URL = "https://uptime.betterstack.test/heartbeat";
    const fetchMock = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await app.request("/api/monitoring/heartbeat/dry-run", {
      method: "POST"
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.dryRun).toBe(true);
    expect(body.heartbeatConfigured).toBe(true);
    expect(body.heartbeatSent).toBe(false);
    expect(body.semantic.apiStatus).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("lets the web app send a backend-owned heartbeat pulse", async () => {
    process.env.BETTER_STACK_HEARTBEAT_URL = "https://uptime.betterstack.test/heartbeat";
    const fetchMock = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await app.request("/api/monitoring/app-heartbeat", {
      method: "POST",
      headers: {
        Origin: "https://postal-flow-canary-fe.vercel.app"
      }
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.diagnostic).toBe("monitoring-app-heartbeat");
    expect(body.intervalSeconds).toBe(60);
    expect(body.heartbeatConfigured).toBe(true);
    expect(body.heartbeatSent).toBe(true);
    expect(body.semantic.apiStatus).toBe(200);
    expect(fetchMock).toHaveBeenCalledWith("https://uptime.betterstack.test/heartbeat");
  });

  it("reports explicit heartbeat diagnostic failures with the Better Stack fail suffix", async () => {
    process.env.BETTER_STACK_HEARTBEAT_URL = "https://uptime.betterstack.test/heartbeat";
    const fetchMock = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await app.request("/api/diagnostics/heartbeat-fail", {
      method: "POST"
    });
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body.heartbeatTarget).toBe("fail");
    expect(body.heartbeatSent).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith("https://uptime.betterstack.test/heartbeat/fail");
  });
});
