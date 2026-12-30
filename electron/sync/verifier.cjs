const { createHash } = require("node:crypto");
const { comparisonWhere } = require("../db/branch-scope.cjs");
const { toCloudRow } = require("./row-codec.cjs");
const { readPage } = require("./page-policy.cjs");

const MOD = 1n << 256n;
const PAGE = 500;

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object" && !(value instanceof Date))
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]));
  return value;
}

function decimal(value) {
  let text = String(value).trim().toLowerCase();
  if (!/[e.]/.test(text)) return text.replace(/^(-?)0+(?=\d)/, "$1") || "0";
  const number = Number(text);
  return Number.isFinite(number) ? number.toString() : text;
}

// Compare only the mirror's stored precision. Never change signed values,
// the authorization amount itself, or the lossless financial graph codec.
function isAmount(table, column) {
  return column.sqlServerType === "decimal(38,12)" &&
    ((table.cloudTable === "authorization_requests" && ["requested_amount","approved_amount"].includes(column.cloudColumn)) ||
     (table.cloudTable === "activity_events" && column.cloudColumn === "amount"));
}

function storedAmount(value) {
  const raw = String(value).trim();
  const token = require("./shift-recovery-exact.cjs").decimal(raw);
  if (token === "0") return "0";
  if (!token) return "invalid:" + raw;
  const [digits, exponent] = token.split("e");
  const places = Number(exponent) + 12;
  if (digits.replace("-", "").length + places > 38) return "overflow:" + token;
  const magnitude = BigInt(digits.replace("-", ""));
  const factor = 10n ** BigInt(Math.abs(places));
  const units = places < 0 ? (magnitude + factor / 2n) / factor : magnitude * factor;
  return String(digits.startsWith("-") ? -units : units);
}

function amountProjection(table, alias) {
  return table.columns.some(c => isAmount(table,c)) ? table.columns.map(c => {
    const name = "[" + c.sqlServerColumn + "]";
    return isAmount(table,c) ? "CONVERT(varchar(50)," + alias + "." + name + ") AS " + name : alias + "." + name;
  }).join(",") : alias + ".*";
}

function normalize(column, value, table) {
  if (value === null || value === undefined) return null;
  const type = String(column.cloudType ?? "").toLowerCase();
  // SQL Server's ODBC driver commonly returns uniqueidentifier values in
  // uppercase while PostgreSQL/Supabase serializes uuid values in lowercase.
  // UUID text is case-insensitive, so canonicalize it before hashing or an
  // identical row is reported as a completely different primary key.
  if (type === "uuid") return String(value).toLowerCase();
  if (/timestamp|date|time/.test(type)) {
    const date = value instanceof Date ? value : new Date(String(value));
    return Number.isNaN(date.valueOf()) ? String(value) : date.toISOString();
  }
  if (isAmount(table, column)) return storedAmount(value);
  if (/int|numeric|decimal|real|double/.test(type)) return decimal(value);
  if (type === "boolean") return value === true || value === 1 || String(value).toLowerCase() === "true";
  if (type === "jsonb" || type.endsWith("[]")) {
    if (typeof value === "string") {
      try { return stable(JSON.parse(value)); } catch { return value; }
    }
    return stable(value);
  }
  return String(value);
}

function canonicalRow(table, row) {
  return JSON.stringify(Object.fromEntries(table.columns.map((column) => [
    column.cloudColumn,
    normalize(column, row[column.cloudColumn] ?? row[column.sqlServerColumn], table),
  ])));
}

function accumulator() { return { count: 0n, sum: 0n, xor: 0n }; }
function add(state, table, row) {
  const hex = createHash("sha256").update(canonicalRow(table, row)).digest("hex");
  const value = BigInt(`0x${hex}`);
  state.count += 1n;
  state.sum = (state.sum + value) % MOD;
  state.xor ^= value;
}
function finish(state) {
  return `${state.count}:${state.sum.toString(16).padStart(64, "0")}:${state.xor.toString(16).padStart(64, "0")}`;
}
function signatureRows(table, rows) {
  const state = accumulator();
  for (const row of rows) add(state, table, row);
  return finish(state);
}

function keyset(primary, alias = "source") {
  return primary.map((column, index) => `(${primary.slice(0, index).map((prior, part) => `${alias}.[${prior.sqlServerColumn}]=@cursor${part}`).concat(`${alias}.[${column.sqlServerColumn}]>@cursor${index}`).join(" AND ")})`).join(" OR ");
}

async function localSignature({ connectionManager, registry, table, branchId, historyDays, terminalId = "",historyScope=null,
  assertSource = () => {}, maxRows = Infinity, maxPages = Infinity, projectRow = (_table, row) => row }) {
  const primary = table.columns.filter((column) => column.primaryKey);
  if (!primary.length) throw new Error(`No stable key is registered for ${table.sqlServerTable}.`);
  const state = accumulator();
  let cursor = null;
  const cutoff = new Date(Date.now() - Math.max(30, Number(historyDays) || 90) * 86400000);
  for (let pages = 0; ; pages++) {
    assertSource();
    if (pages >= maxPages) throw new Error("The inventory source verification reached its page limit.");
    const request = connectionManager.pool.request().input("branch", String(branchId)).input("terminal", String(terminalId ?? "")).input("cutoff", cutoff).input("limit", PAGE);
    if(table.cloudTable==='change_history')request.input('history_organization',require('./history-read-scope.cjs').historyOrganization(historyScope));
    if (cursor) primary.forEach((column, index) => request.input(`cursor${index}`, cursor[column.sqlServerColumn]));
    const scope = comparisonWhere(registry, table, { historyDays, alias: "source",historyScope });
    const after = cursor ? ` AND (${keyset(primary)})` : "";
    const order = primary.map((column) => `source.[${column.sqlServerColumn}]`).join(",");
    const result = await request.query(`SELECT TOP (@limit) ${amountProjection(table,'source')} FROM dbo.[${table.sqlServerTable}] source WHERE ${scope}${after} ORDER BY ${order};`);
    const rows = result.recordset ?? [];
    assertSource();
    if (Number(state.count) + rows.length > maxRows) throw new Error("The inventory source verification reached its row limit.");
    for (const row of rows) add(state, table, projectRow(table, toCloudRow(table, row), branchId));
    if (rows.length < PAGE) break;
    cursor = Object.fromEntries(primary.map((column) => [column.sqlServerColumn, rows.at(-1)[column.sqlServerColumn]]));
  }
  return finish(state);
}

async function cloudSignature({ cloud, table, branchId, historyDays, assertSource = () => {}, maxRows = Infinity, maxPages = Infinity, onPage, inspectRows,
  projectRow = (_table, row) => row }) {
  const state = accumulator();
  let cursor = null;
  let pages = 0;
  let limit = PAGE;
  do {
    assertSource();
    if (pages++ >= maxPages) throw new Error("The inventory source verification reached its page limit.");
    const fetch = size => {
      assertSource();
      return cloud.bootstrapPage({ table: table.cloudTable, branchId, historyDays, cursor, limit: size });
    };
    // Verification must be able to read the same bounded JSON pages as
    // recovery, including retries on a large response or timeout.
    const page = await readPage(fetch, limit, {table:table.cloudTable});
    const batch = page.batch;
    // Keep a smaller successful size for subsequent pages in this pass.
    limit=page.limit;
    if (Number.isFinite(maxPages) && (!Array.isArray(batch?.rows) ||
        (batch.cursor != null && (typeof batch.cursor !== "string" || !batch.cursor.length || batch.cursor === cursor || !batch.rows.length))))
      throw new Error("The inventory source verification page is incomplete.");
    const rows = batch.rows ?? [];
    assertSource();
    if (Number(state.count) + rows.length > maxRows) throw new Error("The inventory source verification reached its row limit.");
    if(inspectRows){
      if(rows.length>limit || batch?.error || batch?.ok===false || (batch.cursor==null && batch.continuation))
        throw new Error("The verification response was incomplete.");
      await inspectRows(table,rows);
      assertSource();
    }
    for (const row of rows) add(state, table, projectRow(table, row, branchId));
    onPage?.(Number(state.count),pages);
    cursor = batch.cursor ?? null;
  } while (cursor);
  return finish(state);
}

async function verifyTables({ connectionManager, registry, cloud, branchId, historyDays = 90, tableNames = null, onTable = null,
  assertSource, maxRows, maxPages, projectRow, onPage, inspectRows }) {
  const wanted = tableNames?.length ? new Set(tableNames.map(String)) : null;
  const tables = [];
  for (const table of registry.tables) {
    if (wanted && !wanted.has(table.cloudTable)) continue;
    const [localSignatureValue, cloudSignatureValue] = await Promise.all([
      localSignature({ connectionManager, registry, table, branchId, historyDays, assertSource, maxRows, maxPages, projectRow, terminalId: cloud.terminalId?.() ?? "",
        historyScope:table.cloudTable==='change_history'?require('./history-read-scope.cjs').captureHistoryScope(cloud,connectionManager,branchId):null }),
      cloudSignature({ cloud, table, branchId, historyDays, assertSource, maxRows, maxPages, projectRow, onPage, inspectRows }),
    ]);
    const result = {
      table: table.cloudTable,
      localSignature: localSignatureValue,
      cloudSignature: cloudSignatureValue,
      status: localSignatureValue === cloudSignatureValue ? "VERIFIED" : "DIFFERENT",
      verified: localSignatureValue === cloudSignatureValue,
      verifiedAt: new Date().toISOString(),
    };
    tables.push(result);
    onTable?.(result, tables);
  }
  return { verified: tables.every((table) => table.verified), verifiedAt: new Date().toISOString(), tables };
}

module.exports = { amountProjection, canonicalRow, signatureRows, localSignature, cloudSignature, verifyTables };
