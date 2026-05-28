import type { FlowEvent, RunResponse, Severity } from "./domain/index.js";

export interface StructuredLog {
  timestamp: string;
  service: "postal-flow-canary-api";
  event: string;
  severity: Severity;
  correlationId?: string;
  manifestId?: string;
  trackingId?: string;
  station?: string;
  scenario?: string;
  durationMs?: number;
  demoFailure?: boolean;
  message: string;
  fields?: Record<string, unknown>;
}

export function emitStructuredLog(log: StructuredLog): void {
  console.log(JSON.stringify(log));
}

export function emitRunLogs(run: RunResponse): void {
  emitStructuredLog({
    timestamp: run.generatedAt,
    service: "postal-flow-canary-api",
    event: "postal_run_completed",
    severity: run.demoFailure ? "warning" : "info",
    correlationId: run.correlationId,
    manifestId: run.manifest.manifestId,
    scenario: run.scenario,
    durationMs: run.metrics.durationMs,
    demoFailure: run.demoFailure,
    message: `Postal run completed with HTTP ${run.apiStatus}`,
    fields: {
      apiStatus: run.apiStatus,
      totalParcels: run.metrics.totalParcels,
      dispatched: run.metrics.dispatched,
      held: run.metrics.held,
      failed: run.metrics.failed,
      degradedStations: run.metrics.degradedStations
    }
  });

  for (const event of run.events) {
    emitFlowEventLog(event);
  }
}

export async function sendBetterStackLog(log: StructuredLog): Promise<{
  configured: boolean;
  sent: boolean;
  error?: string;
}> {
  const sourceToken = process.env.BETTER_STACK_SOURCE_TOKEN;
  const ingestHost = process.env.BETTER_STACK_INGESTING_HOST;

  if (!sourceToken || !ingestHost) {
    return { configured: false, sent: false };
  }

  const url = ingestHost.startsWith("http") ? ingestHost : `https://${ingestHost}`;

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${sourceToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(log)
    });

    return {
      configured: true,
      sent: response.ok,
      error: response.ok ? undefined : `Better Stack ingestion returned ${response.status}`
    };
  } catch (error) {
    return {
      configured: true,
      sent: false,
      error: error instanceof Error ? error.message : "Unknown Better Stack ingestion error"
    };
  }
}

function emitFlowEventLog(event: FlowEvent): void {
  emitStructuredLog({
    timestamp: event.timestamp,
    service: "postal-flow-canary-api",
    event: event.eventType,
    severity: event.severity,
    correlationId: event.correlationId,
    manifestId: event.manifestId,
    trackingId: event.trackingId,
    station: event.station,
    scenario: event.scenario,
    durationMs: event.durationMs,
    demoFailure: event.severity !== "info",
    message: event.message
  });
}
