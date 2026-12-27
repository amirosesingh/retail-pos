/**
 * Durable crash evidence.
 *
 * The audit found the till could die with nothing on disk to explain it:
 * native crashes produced no minidump, the local app server's output only ever
 * reached a console nobody sees, and a renderer that vanished was inferred a
 * boot later. Everything here writes to files in the user data folder that the
 * recovery screen's "Open log folder" button already reveals, so a shop can
 * send evidence without a developer on the phone.
 *
 * Nothing in this module may throw: it runs on the crash path.
 */
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");

const MAX_BYTES = 512 * 1024;

let baseDir = null;
let crashDir = null;
let sequence = 0;

function dir() {
  if (baseDir) return baseDir;
  try {
    const { app } = require("electron");
    baseDir = app.getPath("userData");
  } catch {
    baseDir = os.tmpdir();
  }
  return baseDir;
}

/** Keeps one generation of history; a log that grows forever is its own fault. */
function rotate(file) {
  try {
    if (fs.statSync(file).size < MAX_BYTES) return;
    fs.renameSync(file, `${file}.1`);
  } catch {
    /* missing file, or a rename we can live without */
  }
}

/** Append a line. Synchronous on purpose — a crash gives us no second tick. */
function append(name, line) {
  try {
    const file = path.join(dir(), name);
    rotate(file);
    fs.appendFileSync(file, `${new Date().toISOString()} ${line}\n`);
  } catch {
    /* logging must never be the reason the till stops */
  }
}

const logCrash = (event, detail = {}) => logConnection(`application.${event}`, {
  ...detail, category: "application", stage: "runtime",
  message: detail.error ?? detail.reason ?? event,
  failed: event !== "window.responsive",
});

const logServer = (line) => logConnection("server.output", {
  category: "server", message: String(line),
  failed: /^(?:ERR\b|exited with code (?!0\b))|\b(?:error|fatal|exception)\b/i.test(String(line)),
});

function connectionFailed(event, detail) {
  if (typeof detail.failed === "boolean") return detail.failed;
  if (/\.(?:succeeded|success)$/.test(event)) return false;
  if (/(?:failed|failure|error|unresponsive|timeout|migration_required)/i.test(event)) return true;
  const state = String(detail.state ?? "");
  if (["enabled_unconfigured", "enabled_validating", "enabled_connecting", "disabled", "disconnected"].includes(state)) return false;
  return Boolean(detail.code) || detail.connected === false || /(?:failed|failure|error|timeout|migration_required)/i.test(state);
}

const BOOTSTRAP_PHASES = new Set(["download", "local_apply"]);
const BOOTSTRAP_ORIGINS = new Set(["prefetch", "gap_recovery", "job", "refresh"]);
const TRANSPORT_FIELDS = {
  transportOperation: new Set(["feed", "bootstrap", "graph", "count", "upload", "other"]),
  transportStage: new Set(["fetch", "body"]),
  transportCode: new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "UND_ERR_SOCKET", "ABORT_ERR"]),
  transportErrorName: new Set(["TypeError", "TimeoutError", "AbortError", "Error"]),
};
const ownValue = (object, key) => {
  try { return Object.getOwnPropertyDescriptor(object, key)?.value; } catch { return undefined; }
};
// Best effort on crash/reporting paths. Lazy loading also keeps source-extracted
// diagnostic harnesses independent of the caller's module-resolution context.
function sqlErrorDiagnostic(error) {
  try { return require("./db/sql-error-diagnostic.cjs").sqlErrorDiagnostic(error); }
  catch { return {}; }
}

/** Private, best-effort breadcrumbs must never replace an error or affect sync. */
function tagBootstrapDiagnostic(error, fields) {
  try {
    if (!error || (typeof error !== "object" && typeof error !== "function")) return error;
    const previous = ownValue(error, "bootstrapDiagnostic");
    const next = {};
    for (const key of ["table", "phase", "origin", "httpStatus", "nonJsonResponse", ...Object.keys(TRANSPORT_FIELDS)]) {
      const value = ownValue(fields, key) ?? ownValue(previous, key);
      if (TRANSPORT_FIELDS[key]?.has(value)) next[key] = value;
      if (key === "table" && typeof value === "string" && /^[a-z][a-z0-9_]{0,62}$/.test(value)) next[key] = value;
      if (key === "phase" && BOOTSTRAP_PHASES.has(value)) next[key] = value;
      if (key === "origin" && BOOTSTRAP_ORIGINS.has(value)) next[key] = value;
      if (key === "httpStatus" && Number.isInteger(value) && value >= 100 && value <= 599) next[key] = value;
      if (key === "nonJsonResponse" && typeof value === "boolean") next[key] = value;
    }
    Object.defineProperty(error, "bootstrapDiagnostic", { value: Object.freeze(next), configurable: true, writable: true, enumerable: false });
  } catch { /* Frozen, primitive or foreign failures retain their exact behavior. */ }
  return error;
}

/** Only registered table names and fixed primitive fields may reach the log. */
function bootstrapDiagnostic(error, registeredTables) {
  try {
    const value = ownValue(error, "bootstrapDiagnostic");
    const safe = {};
    const table = ownValue(value, "table");
    if (typeof table === "string" && /^[a-z][a-z0-9_]{0,62}$/.test(table) && registeredTables.includes(table)) safe.table = table;
    const phase = ownValue(value, "phase"), origin = ownValue(value, "origin");
    const status = ownValue(value, "httpStatus"), nonJson = ownValue(value, "nonJsonResponse");
    if (BOOTSTRAP_PHASES.has(phase)) safe.bootstrapPhase = phase;
    if (BOOTSTRAP_ORIGINS.has(origin)) safe.bootstrapOrigin = origin;
    if (Number.isInteger(status) && status >= 100 && status <= 599) safe.httpStatus = status;
    if (typeof nonJson === "boolean") safe.nonJsonResponse = nonJson;
    for (const [key, values] of Object.entries(TRANSPORT_FIELDS)) {
      const field = ownValue(value, key);
      if (values.has(field)) safe[key] = field;
    }
    return safe;
  } catch { return {}; }
}

/** Durable, credential-free evidence for local SQL/cloud routing failures. */
function logConnection(event, detail = {}) {
  const safe = {};
  const allowed = ["state", "connected", "scope", "code", "stage", "category", "message", "latencyMs", "table", "sqlNumber", "reason", "exitCode", "type", "window", "bootstrapPhase", "bootstrapOrigin", "httpStatus", "nonJsonResponse", ...Object.keys(TRANSPORT_FIELDS)];
  for (const key of allowed) {
    const value = ownValue(detail, key);
    if (value == null) continue;
    if (TRANSPORT_FIELDS[key] && !TRANSPORT_FIELDS[key].has(value)) continue;
    if (key === "bootstrapPhase" && !BOOTSTRAP_PHASES.has(value)) continue;
    if (key === "bootstrapOrigin" && !BOOTSTRAP_ORIGINS.has(value)) continue;
    if (key === "httpStatus" && (!Number.isInteger(value) || value < 100 || value > 599)) continue;
    if (key === "nonJsonResponse" && typeof value !== "boolean") continue;
    if (key === "sqlNumber" && (!Number.isSafeInteger(value) || value <= 0 || value > 2147483647)) continue;
    safe[key] = typeof value === "string"
      ? value
          .replace(/https?:\/\/[^\s]+/gi, "[url]")
          .replace(/(apikey|authorization|token|password|pin|secret|pwd|key)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]")
          .replace(/[\r\n\t]+/g, " ")
          .slice(0, 600)
      : value;
  }
  const name = String(event ?? "connection").replace(/[\r\n\t]+/g, " ").slice(0, 100);
  const failed = connectionFailed(name, detail);
  safe.outcome = failed ? "failure" : "success";
  safe.sequence = ++sequence;
  append(failed ? "failure.log" : "success.log", `${name} ${JSON.stringify(safe)}`);
}

/**
 * Returns recent database failures without requiring SQL Server to be online.
 * Success and failure logs are merged only for recovery classification. Older
 * connection.log history remains readable without rewriting or deleting it.
 * even when the database that normally stores jobs cannot be opened.
 */
function databaseErrors(limit = 100) {
  const size = Math.max(200, Math.min(Number(limit) * 16, 3200));
  const source = ["connection.log.1", "connection.log", "success.log.1", "success.log", "failure.log.1", "failure.log"]
    .flatMap(name => tail(name, size)).sort((left, right) =>
      left.slice(0, 24).localeCompare(right.slice(0, 24)) ||
      Number(left.match(/"sequence":(\d+)/)?.[1] ?? 0) - Number(right.match(/"sequence":(\d+)/)?.[1] ?? 0));
  const lastStart = source.map((line) => /\sapplication\.started\s/.test(line)).lastIndexOf(true);
  const active = new Map();
  for (const line of source.slice(lastStart < 0 ? 0 : lastStart + 1)) {
    const match = String(line).match(/^(\S+)\s+(\S+)\s+(\{.*\})$/);
    if (!match) continue;
    let detail;
    try { detail = JSON.parse(match[3]); } catch { continue; }
    const event = match[2];
    const text = `${event} ${detail?.state ?? ""} ${detail?.code ?? ""} ${detail?.message ?? ""}`;
    const category = detail?.category ?? (/sync/i.test(text) ? "synchronization" : /migrat/i.test(text) ? "migration" : /validat|schema/i.test(text) ? "validation" : "connection");
    if (/\.succeeded$/i.test(event)) {
      for (const [key, row] of active) {
        if (row.category !== category) continue;
        if (detail?.stage && row.stage !== detail.stage) continue;
        active.delete(key);
      }
      continue;
    }
    if (event === "database.state" && detail?.state === "enabled_ready" && !detail?.code && !detail?.message) {
      // A healthy local SQL connection resolves local setup failures, but it
      // does not prove that a later cloud synchronization attempt succeeded.
      for (const [key, row] of active) {
        if (["connection", "validation", "migration"].includes(row.category)) active.delete(key);
      }
      continue;
    }
    if (detail.outcome === "success") continue;
    const normalUnconfiguredState = String(detail?.state ?? "").toLowerCase() === "enabled_unconfigured";
    const isFailure = (!normalUnconfiguredState && detail?.connected === false) || Boolean(detail?.code) || Boolean(detail?.message) || /(?:error|failed|failure|timeout|migration_required)/i.test(text);
    if (!isFailure || /(?:validating|connecting|disconnect(?:ed)?|disabled)$/i.test(String(detail?.state ?? ""))) continue;
    const stage = detail?.stage ?? null;
    // A single mirror hold is also observed by the SQL state transition
    // and the enclosing sync action. Keep raw events on disk, but let only
    // a completed bootstrap retire the one actionable hold in this view.
    if(detail?.code==="ESYNC_PAUSED" && (category==="synchronization" || detail.bootstrapOrigin==="gap_recovery"))continue;
    const mirrorHold = ["ELOCAL_UPLOAD_PENDING","ELOCAL_PENDING_UNVERIFIED","ESYNC_GAP_REVIEW","SYNC_BRANCH_FORBIDDEN"].includes(detail?.code) &&
      ["database.state","synchronization.bootstrap.failed","synchronization.automatic.failed","synchronization.manual.failed"].includes(event) &&
      detail?.bootstrapOrigin==="gap_recovery" && detail.table;
    const signature = mirrorHold ? JSON.stringify(["mirror",detail.table,detail.code,detail.message]) :
      [category, stage ?? event, detail?.code ?? "", detail?.message ?? ""].join("|");
    const previous = active.get(signature);
    if(mirrorHold && previous?.stage==="bootstrap" && stage!=="bootstrap")continue;
    active.set(signature, {
      id: `${match[1]}:${event}:${signature}`,
      occurred_at: match[1],
      event,
      category,
      stage,
      state: detail?.state ?? null,
      code: detail?.code ?? null,
      message: detail?.message ?? "The database operation did not complete.",
      occurrences: Number(previous?.occurrences ?? 0) + 1,
      ...(mirrorHold?{table:detail.table,bootstrapOrigin:"gap_recovery"}:{}),
      ...sqlErrorDiagnostic(detail),
      ...Object.fromEntries(Object.entries(TRANSPORT_FIELDS).flatMap(([key, values]) => values.has(ownValue(detail, key)) ? [[key, ownValue(detail, key)]] : [])),
    });
  }
  return [...active.values()]
    .sort((left, right) => String(right.occurred_at).localeCompare(String(left.occurred_at)))
    .slice(0, Math.max(1, Math.min(Number(limit) || 100, 500)));
}

/**
 * Native minidumps.
 *
 * A segfault in the GPU or a native module never reaches JavaScript, so
 * without this the process simply disappears. Uploads stay off: the dumps are
 * for the local folder only, never sent anywhere.
 */
function startCrashReporter() {
  try {
    const { crashReporter } = require("electron");
    crashReporter.start({
      productName: "Retail",
      companyName: "Lucky Charm SDN BHD",
      submitURL: "",
      uploadToServer: false,
      compress: true,
    });
    try {
      const { app } = require("electron");
      crashDir = app.getPath("crashDumps");
    } catch {
      crashDir = null;
    }
    return true;
  } catch (error) {
    logCrash("crash-reporter.unavailable", { error: error?.message ?? String(error) });
    return false;
  }
}

/** Records a renderer or utility process dying, at the moment it happens. */
function watchWindow(win, label) {
  try {
    win.webContents.on("render-process-gone", (_event, details) => {
      logCrash("render-process-gone", {
        window: label,
        reason: details?.reason,
        exitCode: details?.exitCode,
      });
    });
    win.webContents.on("unresponsive", () => logCrash("window.unresponsive", { window: label }));
    win.webContents.on("responsive", () => logCrash("window.responsive", { window: label }));
  } catch {
    /* a window we cannot instrument is still a window that works */
  }
}

function watchApp(app) {
  try {
    app.on("child-process-gone", (_event, details) => {
      logCrash("child-process-gone", {
        type: details?.type,
        reason: details?.reason,
        exitCode: details?.exitCode,
      });
    });
  } catch {
    /* older Electron without the event */
  }
}

const listOf = (folder) => {
  try {
    return fs.readdirSync(folder);
  } catch {
    return [];
  }
};

const tail = (name, lines) => {
  try {
    const text = fs.readFileSync(path.join(dir(), name), "utf8").trimEnd().split("\n");
    return text.slice(-lines);
  } catch {
    return [];
  }
};

/**
 * One text file a shop can email in.
 *
 * Deliberately no credentials: connection logs already redact them, and this
 * only ever copies existing log tails plus machine facts.
 */
function writeReport(extra = {}) {
  const report = [
    "Retail diagnostic report",
    `generated: ${new Date().toISOString()}`,
    `platform:  ${process.platform} ${process.arch} (${os.release()})`,
    `electron:  ${process.versions.electron ?? "n/a"}  node: ${process.versions.node}`,
    `app data:  ${dir()}`,
    `minidumps: ${crashDir ? `${crashDir} (${listOf(crashDir).length} file(s))` : "not enabled"}`,
    "",
    ...Object.entries(extra).map(([key, value]) => `${key}: ${JSON.stringify(value)}`),
    "",
    "--- failure.log (last 200) ---",
    ...tail("failure.log", 200),
    "",
    "--- success.log (last 80) ---",
    ...tail("success.log", 80),
    "",
    "--- legacy crash.log (last 80) ---",
    ...tail("crash.log", 80),
    "",
    "--- connection.log (last 200) ---",
    ...tail("connection.log", 200),
    "",
    "--- server.log (last 80) ---",
    ...tail("server.log", 80),
    "",
  ].join("\n");
  const file = path.join(dir(), "diagnostic-report.txt");
  try {
    fs.writeFileSync(file, report);
    return { ok: true, file };
  } catch (error) {
    return { ok: false, file, error: error?.message ?? String(error) };
  }
}

module.exports = {
  sqlErrorDiagnostic,
  tagBootstrapDiagnostic,
  bootstrapDiagnostic,
  logCrash,
  logServer,
  logConnection,
  databaseErrors,
  startCrashReporter,
  watchWindow,
  watchApp,
  writeReport,
  logDirectory: dir,
};
