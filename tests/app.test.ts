import { describe, expect, it } from "vitest";
import app from "../src/app";

describe("postal-flow-canary API", () => {
  it("returns healthy status", async () => {
    const response = await app.request("/health");
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.status).toBe("ok");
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
});
