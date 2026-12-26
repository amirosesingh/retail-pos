import { sessionEpoch } from "./session-epoch";

type Outcome = "ok" | "failed" | "timeout" | "cancelled";
type Sample = { outcome: Outcome; ms: number };
type Area = "Catalogue" | "Sales" | "Settings" | "Sync" | "Other API";
type Label = Area | `Windows · ${Area}`;
const windows = new Map<Label, Sample[]>();
let owner = -1;

function currentSession() {
  const epoch = sessionEpoch();
  if (epoch !== owner) {
    windows.clear();
    owner = epoch;
  }
  return epoch;
}

// Keep no URL, query, headers, identifiers, bodies, errors or staff data.
function areaOf(input: RequestInfo | URL): Area {
  try {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const path = new URL(url, "https://local.invalid").pathname;
    if (/^\/rest\/v1\/(products|product_barcodes|rpc\/pos_catalogue_page)$/.test(path)) return "Catalogue";
    if (/^\/rest\/v1\/(sales|sale_items|payment_transactions|rpc\/pos_sale_commit)$/.test(path)) return "Sales";
    if (/^\/rest\/v1\/(settings_scoped|settings_overrides|pos_settings|pos_store_settings)$/.test(path)) return "Settings";
    if (path === "/api/v1/pos/sync" || path === "/api/public/sync" || path === "/api/public/sync-health") return "Sync";
  } catch { /* Unknown inputs still go through the original transport. */ }
  return "Other API";
}

/** Never store samples in the shared Worker. */
export function beginApiTiming(input: RequestInfo | URL, start = performance.now(), desktop = false) {
  if (typeof window === "undefined") return (_outcome: Outcome, _end?: number) => {};
  const epoch = currentSession();
  const area: Label = desktop ? `Windows · ${areaOf(input)}` : areaOf(input);
  return (outcome: Outcome, end = performance.now()) => {
    if (epoch !== currentSession()) return;
    const samples = windows.get(area) ?? [];
    samples.push({ outcome, ms: Math.max(0, Math.round(end - start)) });
    if (samples.length > 200) samples.shift();
    windows.set(area, samples);
  };
}

export function latencySnapshot() {
  currentSession();
  return [...windows].map(([area, samples]) => {
    const times = samples.filter(s => s.outcome === "ok").map(s => s.ms).sort((a,b) => a - b);
    const count = (type: Outcome) => samples.filter(s => s.outcome === type).length;
    return {
      area, samples: times.length, p95: times.length ? times[Math.ceil(times.length * .95) - 1] : null,
      failed: count("failed"), timeout: count("timeout"), cancelled: count("cancelled"),
    };
  });
}

/** Observe the original promise without copying its request or consuming the response. */
export async function timeApiResponse(input: RequestInfo | URL, signal: AbortSignal,
  read: () => Promise<Response>, desktop = false): Promise<Response> {
  const finish = beginApiTiming(input, undefined, desktop);
  try {
    const response = await read();
    finish(response.ok ? "ok" : "failed");
    return response;
  } catch (error) {
    const name = error instanceof Error ? error.name : undefined;
    finish(name === "TimeoutError" || signal.reason?.name === "TimeoutError" ? "timeout"
      : signal.aborted || name === "AbortError" ? "cancelled" : "failed");
    throw error;
  }
}
