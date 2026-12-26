import { currentRelayRequestContext } from "@/core/api/relay-request-context.server";

// A Worker processes overlapping requests. Never use another request's most
// recent exception or retain an Error, stack, request, payload or SQL text.
type Evidence = { requestId: string; summary?: string };
const evidence = new WeakMap<object, Evidence>();

function currentEvidence() {
  const context = currentRelayRequestContext();
  if (!context) return undefined;
  let entry = evidence.get(context);
  if (!entry) {
    entry = { requestId: crypto.randomUUID() };
    evidence.set(context,entry);
  }
  return entry;
}

const codes = new Set(["42501","23503","23505","40001","40P01","57014","53300","PGRST116",
  "PGRST202","ETIMEDOUT","ECONNRESET","EAI_AGAIN","ECONNREFUSED","ENOTFOUND"]);
type Phase = "handler" | "framework" | "worker" | "unhandled";

export function describeError(error: unknown, phase: Phase = "framework"): string {
  let code: string | undefined;
  let status: number | undefined;
  let kind = "unexpected";
  let cause = error;
  for (let depth = 0; depth < 5 && cause !== null && typeof cause === "object"; depth++) {
    try {
      const value = cause as Record<string, unknown>;
      const http = value.status ?? value.statusCode;
      if (typeof http === "number" && Number.isInteger(http) && http >= 400 && http <= 599) status ??= http;
      if (typeof value.code === "string" && codes.has(value.code)) code ??= value.code;
      if (value.name === "TimeoutError") kind = "timeout";
      else if (value.name === "AbortError") kind = "cancelled";
      else if (value.name === "SupabaseConfigError") kind = "configuration";
      else if (kind === "unexpected" && value.name === "TypeError") kind = "type";
      cause = value.cause;
    } catch {
      // Accessors on unknown thrown values may themselves throw.
      break;
    }
  }
  return JSON.stringify({ event: "pos.request.failure", phase, requestId: currentEvidence()?.requestId, kind, code, status });
}

export function captureFailure(error: unknown, phase: Phase = "framework") {
  const summary = describeError(error, phase);
  const current = currentEvidence();
  if (current) current.summary = summary;
  return summary;
}

// h3 can swallow a server exception and return a generic 500. Keep its
// classification for that request and never expand a nested error message.
const originalConsoleError = console.error.bind(console);
console.error = (...args: unknown[]) => {
  const error = args.find(arg => arg instanceof Error);
  if (error) originalConsoleError(captureFailure(error));
  else originalConsoleError(...args);
};

if (typeof globalThis.addEventListener === "function") {
  globalThis.addEventListener("error", event => captureFailure((event as ErrorEvent).error, "unhandled"));
  globalThis.addEventListener("unhandledrejection", event =>
    captureFailure((event as PromiseRejectionEvent).reason, "unhandled"));
}

export function consumeLastCapturedError(): string | undefined {
  const current = currentEvidence();
  if (!current) return undefined;
  const summary = current.summary;
  current.summary = undefined;
  return summary;
}
