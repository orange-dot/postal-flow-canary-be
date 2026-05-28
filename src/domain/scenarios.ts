export const STATIONS = [
  "acceptance",
  "barcode-scan",
  "xray",
  "ocr-cn22",
  "customs",
  "sorter",
  "dispatch"
] as const;

export type Station = (typeof STATIONS)[number];

export const SCENARIOS = [
  "happy-path",
  "xray-timeout",
  "ocr-bad-read",
  "modbus-diverter-failure",
  "security-transfer-timeout",
  "lane-b-degraded"
] as const;

export type Scenario = (typeof SCENARIOS)[number];

export type Severity = "info" | "warning" | "error";
export type StationState = "ok" | "degraded" | "failed" | "held";
export type Product = "standard" | "registered" | "express";
export type Direction = "import" | "export";

export type ParcelStatus =
  | "created"
  | "accepted"
  | "scanned"
  | "xray_complete"
  | "xray_timeout"
  | "cn22_validated"
  | "cn22_rejected"
  | "customs_released"
  | "customs_held"
  | "sorted"
  | "sorter_failed"
  | "dispatched";

export interface Parcel {
  trackingId: string;
  product: Product;
  direction: Direction;
  declaredWeightGrams: number;
  declaredValue: number;
  destinationCountry: string;
  status: ParcelStatus;
  currentStation: Station;
  lane: "A" | "B" | "C";
  issue?: string;
}

export interface Manifest {
  manifestId: string;
  createdAt: string;
  parcelCount: number;
  source: "synthetic-demo";
  status: "processing" | "degraded" | "failed" | "completed";
}

export interface FlowEvent {
  eventId: string;
  timestamp: string;
  trackingId?: string;
  manifestId: string;
  station: Station;
  eventType: string;
  severity: Severity;
  message: string;
  correlationId: string;
  scenario: Scenario;
  durationMs: number;
}

export interface IncidentHint {
  incidentId: string;
  title: string;
  station: Station;
  severity: Severity;
  summary: string;
  scenario: Scenario;
  affectedTrackingIds: string[];
  reproducePath: string;
}

export interface StationSnapshot {
  station: Station;
  label: string;
  state: StationState;
  processedCount: number;
  durationMs: number;
  message: string;
}

export interface RunMetrics {
  totalParcels: number;
  dispatched: number;
  held: number;
  failed: number;
  degradedStations: number;
  durationMs: number;
}

export interface RunResponse {
  runId: string;
  correlationId: string;
  scenario: Scenario;
  generatedAt: string;
  apiStatus: number;
  demoFailure: boolean;
  manifest: Manifest;
  parcels: Parcel[];
  stations: StationSnapshot[];
  events: FlowEvent[];
  incidents: IncidentHint[];
  metrics: RunMetrics;
}

export interface HealthResponse {
  service: "postal-flow-canary-api";
  status: "ok" | "degraded" | "down";
  timestamp: string;
  demoFailure: boolean;
  checks: Array<{
    name: string;
    status: "ok" | "degraded" | "down";
    message: string;
  }>;
}

export interface ScenarioDefinition {
  scenario: Scenario;
  label: string;
  expectedStatus: number;
  severity: Severity;
  station?: Station;
}

export const SCENARIO_DEFINITIONS: ScenarioDefinition[] = [
  {
    scenario: "happy-path",
    label: "Happy path",
    expectedStatus: 200,
    severity: "info"
  },
  {
    scenario: "xray-timeout",
    label: "X-ray timeout",
    expectedStatus: 504,
    severity: "error",
    station: "xray"
  },
  {
    scenario: "ocr-bad-read",
    label: "OCR bad read",
    expectedStatus: 422,
    severity: "warning",
    station: "ocr-cn22"
  },
  {
    scenario: "modbus-diverter-failure",
    label: "Diverter failure",
    expectedStatus: 500,
    severity: "error",
    station: "sorter"
  },
  {
    scenario: "security-transfer-timeout",
    label: "Security timeout",
    expectedStatus: 504,
    severity: "error",
    station: "customs"
  },
  {
    scenario: "lane-b-degraded",
    label: "Lane B degraded",
    expectedStatus: 200,
    severity: "warning",
    station: "sorter"
  }
];

const STATION_LABELS: Record<Station, string> = {
  acceptance: "Acceptance",
  "barcode-scan": "Barcode scan",
  xray: "X-ray",
  "ocr-cn22": "OCR / CN22",
  customs: "Customs",
  sorter: "Sorter",
  dispatch: "Dispatch"
};

const BASE_DURATIONS: Record<Station, number> = {
  acceptance: 96,
  "barcode-scan": 84,
  xray: 142,
  "ocr-cn22": 118,
  customs: 176,
  sorter: 132,
  dispatch: 88
};

const COUNTRY_SEQUENCE = ["RS", "DE", "AT", "FR", "NL", "IT", "ES", "SI"];
const PRODUCT_SEQUENCE: Product[] = ["standard", "registered", "express", "standard"];
const DIRECTION_SEQUENCE: Direction[] = ["import", "export", "import", "import"];
const LANE_SEQUENCE: Array<"A" | "B" | "C"> = ["A", "B", "C", "B"];

export function normalizeScenario(input: string | null | undefined): Scenario {
  if (input && SCENARIOS.includes(input as Scenario)) {
    return input as Scenario;
  }

  return "happy-path";
}

export function createPostalRun(
  inputScenario: Scenario | string | null | undefined,
  options: { now?: Date } = {}
): RunResponse {
  const scenario = normalizeScenario(inputScenario);
  const now = options.now ?? new Date();
  const generatedAt = now.toISOString();
  const compact = compactTimestamp(now);
  const correlationId = `corr_${compact}_${shortScenario(scenario)}`;
  const manifestId = `MNF-${compact.slice(0, 8)}-${shortScenario(scenario).toUpperCase()}`;
  const runId = `run_${compact}_${shortScenario(scenario)}`;
  const affectedIndexes = affectedParcelIndexes(scenario);
  const parcels = buildParcels(compact, scenario, affectedIndexes);
  const stations = buildStations(scenario, parcels.length, affectedIndexes.length);
  const events = buildEvents({
    generatedAt,
    correlationId,
    manifestId,
    scenario,
    parcels,
    stations
  });
  const incidents = buildIncidents(scenario, parcels, affectedIndexes);
  const metrics = calculateMetrics(parcels, stations);
  const apiStatus = scenarioStatus(scenario);
  const demoFailure = scenario !== "happy-path";
  const manifestStatus: Manifest["status"] =
    apiStatus >= 500 ? "failed" : demoFailure ? "degraded" : "completed";

  return {
    runId,
    correlationId,
    scenario,
    generatedAt,
    apiStatus,
    demoFailure,
    manifest: {
      manifestId,
      createdAt: generatedAt,
      parcelCount: parcels.length,
      source: "synthetic-demo",
      status: manifestStatus
    },
    parcels,
    stations,
    events,
    incidents,
    metrics
  };
}

function compactTimestamp(date: Date): string {
  return date.toISOString().replace(/\D/g, "").slice(0, 14);
}

function shortScenario(scenario: Scenario): string {
  return scenario
    .split("-")
    .map((part) => part.slice(0, 3))
    .join("");
}

function affectedParcelIndexes(scenario: Scenario): number[] {
  switch (scenario) {
    case "xray-timeout":
      return [1, 4];
    case "ocr-bad-read":
      return [0, 3, 6];
    case "modbus-diverter-failure":
      return [2, 5];
    case "security-transfer-timeout":
      return [1, 2, 7];
    case "lane-b-degraded":
      return [1, 3, 7];
    case "happy-path":
      return [];
  }
}

function scenarioStatus(scenario: Scenario): number {
  switch (scenario) {
    case "xray-timeout":
    case "security-transfer-timeout":
      return 504;
    case "ocr-bad-read":
      return 422;
    case "modbus-diverter-failure":
      return 500;
    case "happy-path":
    case "lane-b-degraded":
      return 200;
  }
}

function buildParcels(
  compact: string,
  scenario: Scenario,
  affectedIndexes: number[]
): Parcel[] {
  return Array.from({ length: 8 }, (_, index) => {
    const affected = affectedIndexes.includes(index);
    const base: Parcel = {
      trackingId: `PFC${compact.slice(2, 8)}${String(index + 1).padStart(4, "0")}`,
      product: PRODUCT_SEQUENCE[index % PRODUCT_SEQUENCE.length],
      direction: DIRECTION_SEQUENCE[index % DIRECTION_SEQUENCE.length],
      declaredWeightGrams: 420 + index * 175,
      declaredValue: 18 + index * 11,
      destinationCountry: COUNTRY_SEQUENCE[index % COUNTRY_SEQUENCE.length],
      status: "dispatched",
      currentStation: "dispatch",
      lane: LANE_SEQUENCE[index % LANE_SEQUENCE.length]
    };

    if (!affected) {
      return base;
    }

    switch (scenario) {
      case "xray-timeout":
        return {
          ...base,
          status: "xray_timeout",
          currentStation: "xray",
          issue: "[demo failure] X-ray handoff exceeded station timeout"
        };
      case "ocr-bad-read":
        return {
          ...base,
          status: "cn22_rejected",
          currentStation: "ocr-cn22",
          issue: "[demo failure] CN22 text confidence below validation threshold"
        };
      case "modbus-diverter-failure":
        return {
          ...base,
          status: "sorter_failed",
          currentStation: "sorter",
          issue: "[demo failure] Sorter diverter returned simulated Modbus fault"
        };
      case "security-transfer-timeout":
        return {
          ...base,
          status: "customs_held",
          currentStation: "customs",
          issue: "[demo failure] External security transfer did not acknowledge manifest"
        };
      case "lane-b-degraded":
        return {
          ...base,
          status: "sorted",
          currentStation: "sorter",
          issue: "[demo warning] Lane B running degraded but still dispatchable"
        };
      case "happy-path":
        return base;
    }
  });
}

function buildStations(
  scenario: Scenario,
  parcelCount: number,
  affectedCount: number
): StationSnapshot[] {
  return STATIONS.map((station) => {
    const override = stationOverride(scenario, station, affectedCount);
    return {
      station,
      label: STATION_LABELS[station],
      state: override.state,
      processedCount: parcelCount - override.blockedCount,
      durationMs: BASE_DURATIONS[station] + override.extraDurationMs,
      message: override.message
    };
  });
}

function stationOverride(
  scenario: Scenario,
  station: Station,
  affectedCount: number
): { state: StationState; extraDurationMs: number; blockedCount: number; message: string } {
  if (scenario === "xray-timeout" && station === "xray") {
    return {
      state: "failed",
      extraDurationMs: 920,
      blockedCount: affectedCount,
      message: "[demo failure] handoff timeout at X-ray boundary"
    };
  }

  if (scenario === "ocr-bad-read" && station === "ocr-cn22") {
    return {
      state: "degraded",
      extraDurationMs: 340,
      blockedCount: affectedCount,
      message: "[demo warning] OCR confidence spike produced CN22 rejects"
    };
  }

  if (scenario === "modbus-diverter-failure" && station === "sorter") {
    return {
      state: "failed",
      extraDurationMs: 480,
      blockedCount: affectedCount,
      message: "[demo failure] sorter diverter fault at equipment boundary"
    };
  }

  if (scenario === "security-transfer-timeout" && station === "customs") {
    return {
      state: "failed",
      extraDurationMs: 1100,
      blockedCount: affectedCount,
      message: "[demo failure] external security transfer timeout"
    };
  }

  if (scenario === "lane-b-degraded" && station === "sorter") {
    return {
      state: "degraded",
      extraDurationMs: 520,
      blockedCount: 0,
      message: "[demo warning] lane B lag detected"
    };
  }

  return {
    state: "ok",
    extraDurationMs: 0,
    blockedCount: 0,
    message: "nominal synthetic flow"
  };
}

function buildEvents(input: {
  generatedAt: string;
  correlationId: string;
  manifestId: string;
  scenario: Scenario;
  parcels: Parcel[];
  stations: StationSnapshot[];
}): FlowEvent[] {
  const eventRows: FlowEvent[] = input.stations.map((station, index) => ({
    eventId: `${input.correlationId}_evt_${String(index + 1).padStart(2, "0")}`,
    timestamp: offsetTimestamp(input.generatedAt, index * 7),
    manifestId: input.manifestId,
    station: station.station,
    eventType: station.state === "ok" ? "station.completed" : `station.${station.state}`,
    severity: station.state === "failed" ? "error" : station.state === "degraded" ? "warning" : "info",
    message: station.message,
    correlationId: input.correlationId,
    scenario: input.scenario,
    durationMs: station.durationMs
  }));

  const affected = input.parcels.filter((parcel) => parcel.issue);
  affected.forEach((parcel, index) => {
    eventRows.push({
      eventId: `${input.correlationId}_parcel_${String(index + 1).padStart(2, "0")}`,
      timestamp: offsetTimestamp(input.generatedAt, 56 + index * 3),
      trackingId: parcel.trackingId,
      manifestId: input.manifestId,
      station: parcel.currentStation,
      eventType: "parcel.exception",
      severity: input.scenario === "lane-b-degraded" || input.scenario === "ocr-bad-read" ? "warning" : "error",
      message: parcel.issue ?? "synthetic parcel exception",
      correlationId: input.correlationId,
      scenario: input.scenario,
      durationMs: 0
    });
  });

  return eventRows;
}

function buildIncidents(
  scenario: Scenario,
  parcels: Parcel[],
  affectedIndexes: number[]
): IncidentHint[] {
  if (scenario === "happy-path") {
    return [];
  }

  const affectedTrackingIds = affectedIndexes.map((index) => parcels[index]?.trackingId).filter(Boolean);
  const incident = incidentForScenario(scenario, affectedTrackingIds);
  return incident ? [incident] : [];
}

function incidentForScenario(
  scenario: Scenario,
  affectedTrackingIds: string[]
): IncidentHint | null {
  const base = {
    incidentId: `inc_${shortScenario(scenario)}`,
    scenario,
    affectedTrackingIds,
    reproducePath: `/api/runs?scenario=${scenario}`
  };

  switch (scenario) {
    case "xray-timeout":
      return {
        ...base,
        title: "X-ray handoff timeout",
        station: "xray",
        severity: "error",
        summary: "Synthetic parcels stopped at the X-ray boundary after a controlled timeout."
      };
    case "ocr-bad-read":
      return {
        ...base,
        title: "OCR bad read spike",
        station: "ocr-cn22",
        severity: "warning",
        summary: "CN22 validation rejected low-confidence synthetic OCR reads."
      };
    case "modbus-diverter-failure":
      return {
        ...base,
        title: "Sorter diverter failure",
        station: "sorter",
        severity: "error",
        summary: "The sorter station emitted a simulated Modbus-style diverter fault."
      };
    case "security-transfer-timeout":
      return {
        ...base,
        title: "Security transfer timeout",
        station: "customs",
        severity: "error",
        summary: "The external security transfer boundary did not acknowledge the manifest."
      };
    case "lane-b-degraded":
      return {
        ...base,
        title: "Lane B degraded",
        station: "sorter",
        severity: "warning",
        summary: "Lane B stayed available but added controlled routing latency."
      };
    case "happy-path":
      return null;
  }
}

function calculateMetrics(parcels: Parcel[], stations: StationSnapshot[]): RunMetrics {
  return {
    totalParcels: parcels.length,
    dispatched: parcels.filter((parcel) => parcel.status === "dispatched").length,
    held: parcels.filter((parcel) => parcel.status === "customs_held" || parcel.status === "cn22_rejected").length,
    failed: parcels.filter((parcel) => parcel.status === "xray_timeout" || parcel.status === "sorter_failed").length,
    degradedStations: stations.filter((station) => station.state !== "ok").length,
    durationMs: stations.reduce((total, station) => total + station.durationMs, 0)
  };
}

function offsetTimestamp(timestamp: string, seconds: number): string {
  return new Date(new Date(timestamp).getTime() + seconds * 1000).toISOString();
}
