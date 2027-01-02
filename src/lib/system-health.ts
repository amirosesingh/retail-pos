/**
 * Live health of the services the till depends on: the central database, the
 * realtime listener, the public member / redeem subdomains and the outbound
 * sync queue. Everything here is diagnostic — nothing blocks checkout.
 */
import { checkHealth } from "@/core/activation/connection-health";
import { isWebShell } from "@/platform-config/features";
import { readBusinessValue, writeBusinessValue } from "./business-storage";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { retryQuarantined } from "@/lib/sync-outbox";
import { readBrowserOutboxStatus } from "./browser-sync-outbox";
import { DOMAIN_HEALTH_HEADER, DOMAIN_HEALTH_PATH, DOMAIN_HEALTH_VALUE } from "./release-public-hosts";
import { browserSyncSummary, isNativeDatabaseSnapshot, nativeSyncSummary, type NativeDatabaseSnapshot, type NativeSyncSnapshot } from "./sync-status-summary";

export type ServiceId = "database" | "realtime" | "sync" | (string & {});
export type ServiceState = "ok" | "degraded" | "down" | "checking";

export type ServiceCheck = {
  id: ServiceId;
  label: string;
  state: ServiceState;
  detail: string;
  /** This service is intentionally switched off. No reachability claim. */
  disabled?: boolean;
  browserPending?: number | null;
  /** round trip in ms, when the check measured one */
  latency?: number;
  at: string;
  /** for public domain checks: the URL that was tested */
  url?: string;
};

export type HealthError = {
  id: string;
  at: string;
  service: ServiceId;
  code: string;
  detail: string;
};

const ERR_KEY = "pos.health.errors";
const MAX_ERRORS = 100;

export function listHealthErrors(): HealthError[] {
  if (typeof window === "undefined") return [];
  try {
    return JSON.parse(readBusinessValue(ERR_KEY) ?? "[]") as HealthError[];
  } catch {
    return [];
  }
}

export function clearHealthErrors() {
  if (typeof window !== "undefined") writeBusinessValue(ERR_KEY, null);
}

function recordError(service: ServiceId, code: string, detail: string) {
  if (typeof window === "undefined") return;
  const entry: HealthError = {
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    service,
    code,
    detail,
  };
  try {
    writeBusinessValue(
      ERR_KEY,
      JSON.stringify([entry, ...listHealthErrors()].slice(0, MAX_ERRORS)),
    );
  } catch {
    /* diagnostic only */
  }
}

const now = () => new Date().toISOString();

/** Can we read from the central database with the configured key? */
export async function checkDatabase(): Promise<ServiceCheck> {
  // The web connectivity monitor already checks the configured public endpoint.
  // Share its current result, never a duplicate request on the staff Auth lock.
  // A permission/schema refusal can establish connectivity but cannot establish
  // a successful public data read, let alone access to business data.
  if (typeof window !== "undefined" && isWebShell()) {
    const report = await checkHealth();
    const readVerified = report.cloud && report.cloudDiagnosis?.issue === "none" && report.cloudDiagnosis.status === undefined;
    const state: ServiceState = readVerified ? "ok" : report.cloud ? "degraded" : "down";
    const detail = readVerified ? "The central database responded."
      : report.cloud ? "The configured database responded, but the public data read was not verified."
      : report.cloudVerdict === "rejected" ? "The central database rejected the configured connection."
      : report.cloudVerdict === "unconfigured" ? "The central database connection is not configured."
      : report.cloudDiagnosis?.issue === "timeout" ? "Database check timed out."
      : "Could not verify the central database connection.";
    if (state !== "ok") recordError("database", report.cloud ? "DB_PUBLIC_READ_UNCONFIRMED" : "DB_UNREACHABLE", detail);
    return {
      id: "database", label: "Central POS database", state, detail,
      latency: report.cloudLatency, at: new Date(report.at).toISOString(),
    };
  }
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const { error } = await supabaseExternal
      .from("public_flags")
      .select("key")
      .limit(1)
      .abortSignal(controller.signal);
    if (error) throw error;
    return {
      id: "database",
      label: "Central POS database",
      state: "ok",
      detail: "The central database responded.",
      latency: Date.now() - started,
      at: now(),
    };
  } catch (e) {
    const detail = controller.signal.aborted ? "Database check timed out." : "Could not reach the central database.";
    recordError("database", "DB_UNREACHABLE", detail);
    return {
      id: "database",
      label: "Central POS database",
      state: "down",
      detail,
      latency: Date.now() - started,
      at: now(),
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Open a throwaway realtime channel to prove the websocket is alive. */
export function checkRealtime(timeoutMs = 6000): Promise<ServiceCheck> {
  return new Promise((resolve) => {
    const started = Date.now();
    let finished = false;
    const finish = (state: ServiceState, detail: string) => {
      if (finished) return;
      finished = true;
      window.clearTimeout(timer);
      try {
        void supabaseExternal.removeChannel(channel).catch(() => undefined);
      } catch {
        /* already gone */
      }
      if (state !== "ok") recordError("realtime", "WS_NOT_CONNECTED", detail);
      resolve({
        id: "realtime",
        label: "Realtime listener",
        state,
        detail,
        latency: Date.now() - started,
        at: now(),
      });
    };
    const channel = supabaseExternal.channel(`health-${crypto.randomUUID()}`);
    const timer = window.setTimeout(
      () => finish("degraded", "Websocket did not connect in time — updates may lag."),
      timeoutMs,
    );
    channel.subscribe((status) => {
      if (status === "SUBSCRIBED") finish("ok", "Realtime connection available.");
      else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT")
        finish("down", `Websocket status ${status}.`);
    });
  });
}

/** Accept "member.example.com" as well as a full URL. */
export function normaliseDomain(input: string): { url: string; host: string } | null {
  const raw = (input ?? "").trim();
  if (!raw) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    return { url: url.origin, host: url.hostname };
  } catch {
    return null;
  }
}

/** Is one public domain serving? One check per domain so the UI can name it. */
export async function checkDomain(input: string, label: string): Promise<ServiceCheck> {
  const started = Date.now();
  const parsed = normaliseDomain(input);
  const base = { id: `domain:${parsed?.host ?? label}`, label, at: now() };

  if (!parsed) {
    return {
      ...base,
      state: "down",
      detail: `"${input}" is not a valid address — fix it in Subdomains & API configuration.`,
    };
  }
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    return {
      ...base,
      url: parsed.url,
      state: "degraded",
      detail: `Unknown — this terminal is offline, so ${parsed.host} could not be tested.`,
    };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const response = await fetch(parsed.url + DOMAIN_HEALTH_PATH, {
      method: "HEAD", mode: "cors", credentials: "omit", referrerPolicy: "no-referrer",
      cache: "no-store", redirect: "error", signal: controller.signal,
    });
    if (response.status !== 204 || response.headers.get(DOMAIN_HEALTH_HEADER) !== DOMAIN_HEALTH_VALUE) {
      const detail = `${parsed.host} returned an unexpected service response (HTTP ${response.status}).`;
      recordError(base.id, "DOMAIN_UNVERIFIED", detail);
      return { ...base, url: parsed.url, state: "degraded", detail, latency: Date.now() - started };
    }
    return {
      ...base,
      url: parsed.url,
      state: "ok",
      detail: `${parsed.host} is responding.`,
      latency: Date.now() - started,
    };
  } catch {
    const detail = controller.signal.aborted
      ? `The connection check for ${parsed.host} timed out.`
      : `Could not verify ${parsed.host}. Check the connection and domain settings.`;
    recordError(base.id, controller.signal.aborted ? "DOMAIN_TIMEOUT" : "DOMAIN_UNREACHABLE", detail);
    return {
      ...base,
      url: parsed.url,
      state: "down",
      detail,
      latency: Date.now() - started,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function readNativeStatus<T>(read: () => Promise<T> | undefined): Promise<T | undefined> {
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(read),
      new Promise<never>((_, reject) => { deadline = setTimeout(() => reject(new Error("Native status did not answer.")), 5_000); }),
    ]);
  } finally { clearTimeout(deadline); }
}

/** Read existing transport status once during the existing diagnostic run.
 * Neither a journal count nor a renderer compatibility stub proves all records
 * uploaded. Online fallback can have both native and browser work to report. */
export async function checkSync(): Promise<ServiceCheck> {
  const online = typeof navigator === "undefined" ? true : navigator.onLine;
  const bridge = typeof window === "undefined" ? undefined : (window as unknown as {
    pos?: { database?: { getState?(): Promise<NativeDatabaseSnapshot> };
      sync?: { getStatus?(): Promise<NativeSyncSnapshot> } };
  }).pos;
  const native = typeof bridge?.database?.getState === "function" || typeof bridge?.sync?.getStatus === "function";
  const [browserResult, databaseResult, syncResult] = await Promise.allSettled([
    readBrowserOutboxStatus(),
    native ? readNativeStatus(() => bridge?.database?.getState?.()) : Promise.resolve(undefined),
    native ? readNativeStatus(() => bridge?.sync?.getStatus?.()) : Promise.resolve(undefined),
  ]);
  const browser = browserSyncSummary(browserResult.status === "fulfilled" ? browserResult.value
    : { state: "unavailable", pending: null }, online);
  const database = databaseResult.status === "fulfilled" && isNativeDatabaseSnapshot(databaseResult.value)
    ? databaseResult.value : null;
  const snapshot = syncResult.status === "fulfilled" && syncResult.value && typeof syncResult.value === "object"
    ? syncResult.value : null;
  const local = native ? nativeSyncSummary(snapshot, database ?? {},
    !database || syncResult.status === "rejected" || !snapshot) : null;
  const summaries = local ? [local, browser] : [browser];
  return {
    id: "sync",
    label: "POS sync queue",
    browserPending: browser.pending,
    state: summaries.some(summary => summary.state === "degraded") ? "degraded"
      : summaries.some(summary => summary.state === "checking") ? "checking" : "ok",
    detail: local ? `Local SQL: ${local.detail} Browser: ${browser.detail}` : browser.detail,
    at: now(),
  };
}

/** Worst state across every service, used for the top-bar pill. */
export { retryQuarantined };

export function overallState(checks: ServiceCheck[]): ServiceState {
  if (!checks.length) return "checking";
  if (checks.some((c) => c.state === "down")) return "down";
  if (checks.some((c) => c.state === "degraded" || c.state === "checking")) return "degraded";
  return "ok";
}

export const STATE_LABEL: Record<ServiceState, string> = {
  ok: "Connected",
  degraded: "Degraded / offline mode",
  down: "Disconnected",
  checking: "Checking…",
};

export async function checkServices(
  domains: Array<string | { url: string; label: string }>,
): Promise<ServiceCheck[]> {
  const entries = domains.map((d) =>
    typeof d === "string" ? { url: d, label: normaliseDomain(d)?.host ?? d } : d,
  );
  const probes = [
    { id: "database", label: "Central POS database", read: checkDatabase },
    { id: "realtime", label: "Realtime listener", read: checkRealtime },
    ...entries.map(({ url, label }) => ({ id: "domain:" + label, label, read: () => checkDomain(url, label) })),
  ];
  return Promise.all(probes.map(async ({ id, label, read }): Promise<ServiceCheck> => {
    try { return { ...await read(), id }; }
    catch { return { id, label, state: "degraded", detail: "Check unavailable. Retrying automatically.", at: now() }; }
  }));
}

export async function runDiagnostics(domains: Parameters<typeof checkServices>[0]): Promise<ServiceCheck[]> {
  const [services, sync] = await Promise.all([checkServices(domains), checkSync()]);
  return [...services, sync];
}
