import { productClassification } from "./product-classification";
/**
 * The catalogue importer's thinking half.
 *
 * Everything here is plain data in, plain data out: read a spreadsheet's rows,
 * work out what each one means, decide which are new items and which top up an
 * existing one, and account for every single row that will not be saved.
 *
 * Nothing in this file touches the database, the screen or the network, so the
 * rules can be tested on their own and a large file can be worked through
 * without the till freezing.
 */
import type { Product } from "@/core/types/pos-types";
import { normaliseCode, productCodes } from "@/lib/product-lookup";
import { IMPORT_SOURCE_ROW, importSourceLine } from "./import-row-source";

/** A row that passed every check and is ready to be saved. */
export type ImportRow = {
  /** 1-based line in the spreadsheet, counting the header, for messages. */
  line: number;
  barcode: string;
  name: string;
  price: number;
  cost: number;
  category: string;
  stock: number;
  customPoints: number;
  /** Decimal tax rate (for example 0.05 for 5%); absent uses Settings. */
  taxRate?: number;
  unit?: string;
  /** Database identity captured during validation, when this is an existing item. */
  existingProductId?: string;
  /** Authoritative SQL record found during batch validation. */
  existingProduct?: Product;
  /** Apply reviewed source values to an incomplete/conflicting existing item. */
  updateExisting?: boolean;
  /** Matches something already in the catalogue — a restock, not a new item. */
  existing: boolean;
  /** Stable key for this row, so a resumed import recognises what it saved. */
  key: string;
};

/** A row that will not be saved, with the reason in plain words. */
export type RejectedRow = {
  line: number;
  barcode: string;
  name: string;
  reason: string;
};

export type ParsedImport = {
  /** Rows read from the file, including the bad ones. */
  total: number;
  rows: ImportRow[];
  skipped: RejectedRow[];
};

export type ImportField =
  | "barcode"
  | "name"
  | "price"
  | "cost"
  | "category"
  | "unit"
  | "stock"
  | "customPoints"
  | "taxRate";

export type ImportReviewStatus =
  | "ready"
  | "new_product"
  | "missing_information"
  | "conflict";

/**
 * Editable staging row shared by catalogue and purchasing imports. It keeps
 * source values, database values and validation issues separate so the UI can
 * ask only for fields that genuinely need attention.
 */
export type ImportReviewRow = {
  line: number;
  key: string;
  barcode: string;
  name: string;
  price: number | null;
  cost: number | null;
  category: string;
  unit: string;
  stock: number;
  customPoints: number;
  /** Percentage shown to the operator (for example 5 for 5%). */
  taxRate: number | null;
  existingProductId?: string;
  existingProduct?: Product;
  status: ImportReviewStatus;
  missingFields: ImportField[];
  conflictFields: ImportField[];
  issue?: string;
  /** Set after the operator explicitly accepts edits for an existing record. */
  updateExisting: boolean;
  quantityRequired?: boolean;
};

export type ImportReview = {
  total: number;
  rows: ImportReviewRow[];
  blankRows: number;
};

/** Canonical import fields. Required flags mirror the product save workflow. */
export const PRODUCT_IMPORT_FIELDS: ReadonlyArray<{
  key: ImportField;
  label: string;
  required: boolean;
}> = [
  { key: "barcode", label: "Barcode", required: true },
  { key: "name", label: "Product", required: true },
  { key: "price", label: "Selling price", required: true },
  { key: "cost", label: "Cost", required: false },
  { key: "category", label: "Category", required: false },
  { key: "unit", label: "Unit", required: false },
  { key: "stock", label: "Quantity", required: false },
  { key: "customPoints", label: "Points", required: false },
  { key: "taxRate", label: "Tax rate (%)", required: false },
] as const;

export const IMPORT_HEADERS = [
  "barcode",
  "name",
  "price",
  "cost",
  "category",
  "unit",
  "stock_quantity",
  "custom_points",
  "tax_rate_percent",
] as const;

/** Default rows per save. Small enough to stay responsive, large enough to be quick. */
export const DEFAULT_BATCH_SIZE = 200;

/** Failures that affect the whole import rather than one malformed row. */
export function isSystemicImportFailure(error: unknown): boolean {
  const value = error as { message?: string; code?: string; status?: number } | undefined;
  const message = String(value?.message ?? error ?? "").toLowerCase();
  const code = String(value?.code ?? "").toUpperCase();
  const status = Number(value?.status ?? 0);
  return (
    status === 401 ||
    status === 403 ||
    code === "42501" ||
    code === "PGRST301" ||
    // An unconfirmed write may have committed. Splitting it would submit the
    // same products again rather than isolate a known-invalid row.
    code === "SAVE_UNCONFIRMED" ||
    /jwt|session expired|not signed in|authentication|permission denied|row-level security/.test(message) ||
    /failed to fetch|network|offline|timeout|timed out|econn|connection lost/.test(message) ||
    /sql server.*(?:unavailable|not connected)|database bridge unavailable|local transaction storage unavailable/.test(message)
  );
}

/**
 * Save a batch atomically, then isolate rejected rows by bisecting the batch.
 * This keeps one invalid database row from discarding every valid neighbour.
 */
export async function persistBatchWithIsolation<T>(
  rows: T[],
  save: (rows: T[]) => Promise<unknown>,
  onSaved: (rows: T[]) => void | Promise<void>,
  onFailed: (rows: T[], error: unknown) => void | Promise<void>,
  isolateFailures = true,
): Promise<void> {
  if (!rows.length) return;
  try {
    await save(rows);
  } catch (error) {
    if (isolateFailures && rows.length > 1 && !isSystemicImportFailure(error)) {
      const middle = Math.ceil(rows.length / 2);
      await persistBatchWithIsolation(rows.slice(0, middle), save, onSaved, onFailed, true);
      await persistBatchWithIsolation(rows.slice(middle), save, onSaved, onFailed, true);
      return;
    }
    await onFailed(rows, error);
    return;
  }
  // A checkpoint after an acknowledged save is not a rejected database batch.
  // Propagate the callback failure rather than re-submitting committed rows.
  await onSaved(rows);
}

const headerKey = (h: string) => h.trim().toLowerCase().replace(/\s+/g, "_");

const hasImportData = (row: Record<string, unknown>) => Object.entries(row).some(([key, value]) =>
  key !== IMPORT_SOURCE_ROW && value != null && String(value).trim() !== "");
const textValue = (value: unknown) => String(value ?? "").trim();

const equalText = (a: string | undefined, b: string | undefined) =>
  textValue(a).localeCompare(textValue(b), undefined, { sensitivity: "accent" }) === 0;

const equalNumber = (a: number | undefined, b: number | null) =>
  b === null || Math.abs(Number(a ?? 0) - b) < 0.000001;

function decimalIdentity(text: string): string | null {
  if (text.length > 1024) return null;
  const match = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:e([+-]?\d+))?$/i.exec(text);
  if (!match) return null;
  const fraction = match[3] ?? match[4] ?? "";
  let digits = ((match[2] ?? "0") + fraction).replace(/^0+/, "");
  if (!digits) return "0";
  let exponent = BigInt(match[5] ?? "0") - BigInt(fraction.length);
  const withoutTrailing = digits.replace(/0+$/, "");
  exponent += BigInt(digits.length - withoutTrailing.length);
  digits = withoutTrailing;
  return `${match[1] === "-" ? "-" : ""}${digits}e${exponent}`;
}

/** Reject decimal text whose value would change on conversion to the product number contract. */
function unchangedNumber(text: string): number | null {
  const number = Number(text);
  return Number.isFinite(number) && decimalIdentity(text) !== null && decimalIdentity(text) === decimalIdentity(String(number)) ? number : null;
}

/** Numbers arrive as "RM 12.50", "1,200" or blank; read what is really there. */
export function readNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!raw) return null;
  const accounting = /^\(.*\)$/.test(raw);
  let numeric = accounting ? raw.slice(1, -1).trim() : raw;
  const currency = "(?:RMB|RM|MYR|BND|USD|SGD|EUR|GBP|AUD|CAD|INR|JPY|CNY|PHP|[$€£¥₹₱])";
  numeric = numeric.replace(new RegExp(`^${currency}\\s*`, "i"), "")
    .replace(new RegExp(`\\s*${currency}$`, "i"), "").trim();
  if (/[\s\u00a0\u202f]/.test(numeric)) {
    if (!/^[+-]?\d{1,3}(?:[\s\u00a0\u202f]\d{3})+(?:[.,]\d+)?$/.test(numeric)) return null;
    numeric = numeric.replace(/[\s\u00a0\u202f]/g, "");
  }
  if (accounting) {
    if (/^[+-]/.test(numeric)) return null;
    numeric = `-${numeric}`;
  }
  if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)e[+-]?\d+$/i.test(numeric)) return unchangedNumber(numeric);
  let cleaned = numeric;
  if (cleaned.includes(",") && cleaned.includes(".")) {
    if (/^[+-]?\d{1,3}(?:\.\d{3})+,\d+$/.test(cleaned)) cleaned = cleaned.replace(/\./g, "").replace(",", ".");
    else if (/^[+-]?\d{1,3}(?:,\d{3})+\.\d+$/.test(cleaned)) cleaned = cleaned.replace(/,/g, "");
    else return null;
  } else if (cleaned.includes(",")) {
    if (/^[+-]?\d{1,3}(,\d{3})+$/.test(cleaned)) cleaned = cleaned.replace(/,/g, "");
    else if (/^[+-]?(?:\d+,\d*|,\d+)$/.test(cleaned)) cleaned = cleaned.replace(",", ".");
    else return null;
  }
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(cleaned)) return null;
  return unchangedNumber(cleaned);
}

/** Invalid supplied values must remain invalid, never fall back to database/default amounts. */
function importedNumber(value: unknown): number | null {
  const blank = value == null || typeof value === "string" && value.trim() === "";
  return blank ? null : readNumber(value) ?? Number.NaN;
}

/** One spreadsheet row, indexed by tidy header name. */
function fieldReader(raw: Record<string, unknown>) {
  const map = new Map<string, unknown>();
  for (const [h, v] of Object.entries(raw)) map.set(headerKey(h), v);
  return (...names: string[]) => names.map(name => map.get(name))
    .find(value => value != null && !(typeof value === "string" && value.trim() === ""));
}

function validateReviewRow(row: ImportReviewRow): ImportReviewRow {
  const missingFields: ImportField[] = [];
  if (!row.barcode.trim()) missingFields.push("barcode");
  if (!row.name.trim()) missingFields.push("name");
  if (row.price === null || !Number.isFinite(row.price) || row.price <= 0) missingFields.push("price");
  if (row.cost !== null && (!Number.isFinite(row.cost) || row.cost < 0)) missingFields.push("cost");
  if (row.taxRate !== null && (!Number.isFinite(row.taxRate) || row.taxRate < 0 || row.taxRate > 100)) missingFields.push("taxRate");
  if (!Number.isFinite(row.stock) || row.stock < 0 || (row.quantityRequired && row.stock <= 0))
    missingFields.push("stock");
  if (!Number.isFinite(row.customPoints)) missingFields.push("customPoints");

  let status: ImportReviewStatus;
  if (row.issue || row.conflictFields.length) status = "conflict";
  else if (missingFields.length) status = "missing_information";
  else status = row.existingProductId ? "ready" : "new_product";
  return { ...row, missingFields, status };
}

/** Revalidate one row after an inline edit or a bulk fill-down operation. */
export function updateReviewRow(
  row: ImportReviewRow,
  patch: Partial<Pick<ImportReviewRow, ImportField>>,
): ImportReviewRow {
  const changed = Object.keys(patch) as ImportField[];
  return validateReviewRow({
    ...row,
    ...patch,
    issue: changed.includes("barcode") ? undefined : row.issue,
    conflictFields: row.conflictFields.filter((field) => !changed.includes(field)),
    updateExisting: row.updateExisting || (!!row.existingProductId && changed.length > 0),
  });
}

/** Resolve every differing imported value against the current database row. */
export function resolveReviewConflict(
  row: ImportReviewRow,
  source: "database" | "import",
): ImportReviewRow {
  if (!row.existingProduct) return validateReviewRow({ ...row, conflictFields: [], issue: undefined });
  const existing = row.existingProduct;
  const patch: Partial<Pick<ImportReviewRow, ImportField>> = {};
  if (source === "database") {
    for (const field of row.conflictFields) {
      if (field === "name") patch.name = existing.name;
      if (field === "price") patch.price = existing.price;
      if (field === "cost") patch.cost = existing.cost;
      if (field === "category") patch.category = existing.category ?? "";
      if (field === "unit") patch.unit = existing.unit ?? "";
      if (field === "taxRate") patch.taxRate = existing.taxRate * 100;
    }
  }
  return validateReviewRow({
    ...row,
    ...patch,
    issue: undefined,
    conflictFields: [],
    updateExisting: source === "import" && row.conflictFields.length > 0,
  });
}

/**
 * Build an editable review model without discarding incomplete rows. Existing
 * database values fill blanks; contradictory source values stay visible until
 * the operator chooses which side wins.
 */
export function planImportReview(
  records: Record<string, unknown>[],
  catalogue: Product[],
  options: { quantityRequired?: boolean } = {},
): ImportReview {
  const byCode = new Map<string, Product>();
  for (const product of catalogue) {
    for (const code of productCodes(product)) if (!byCode.has(code)) byCode.set(code, product);
  }

  const rows: ImportReviewRow[] = [];
  const seen = new Map<string, number>();
  let blankRows = 0;

  records.forEach((raw, index) => {
    const line = importSourceLine(raw, index);
    const field = fieldReader(raw);
    const barcode = textValue(field("barcode", "sku", "code"));
    const importedName = textValue(field("name", "product_name", "item_name", "product", "description"));
    if (!barcode && !importedName && !hasImportData(raw)) {
      blankRows += 1;
      return;
    }

    const key = normaliseCode(barcode);
    const existing = key ? byCode.get(key) : undefined;
    const importedPrice = importedNumber(field("price", "selling_price", "retail"));
    const importedCost = importedNumber(field("cost", "cost_price", "unit_cost"));
    const importedCategory = textValue(field("category"));
    const importedUnit = textValue(field("unit") ?? field("uom"));
    const stock = importedNumber(
      field("stock_quantity", "quantity", "qty", "received"),
    );
    const importedTaxRate = importedNumber(field("tax_rate_percent", "tax_rate"));
    const duplicateLine = key ? seen.get(key) : undefined;
    if (key && duplicateLine === undefined) seen.set(key, line);

    const conflictFields: ImportField[] = [];
    if (existing) {
      if (importedName && !equalText(importedName, existing.name)) conflictFields.push("name");
      if (!equalNumber(existing.price, importedPrice)) conflictFields.push("price");
      if (!equalNumber(existing.cost, importedCost)) conflictFields.push("cost");
      if (importedCategory && !equalText(importedCategory, existing.category))
        conflictFields.push("category");
      if (importedUnit && !equalText(importedUnit, existing.unit)) conflictFields.push("unit");
      if (!equalNumber(existing.taxRate * 100, importedTaxRate)) conflictFields.push("taxRate");
    }

    rows.push(
      validateReviewRow({
        line,
        key: key || `line:${line}`,
        barcode,
        name: importedName || existing?.name || "",
        price: importedPrice ?? existing?.price ?? null,
        cost: importedCost ?? existing?.cost ?? null,
        category: productClassification(importedCategory || existing?.category),
        unit: importedUnit || existing?.unit || "",
        stock: Math.max(0, Math.round(stock ?? 0)),
        customPoints: importedNumber(field("custom_points")) ?? existing?.customPoints ?? 0,
        taxRate: importedTaxRate ?? (existing ? existing.taxRate * 100 : null),
        existingProductId: existing?.id,
        existingProduct: existing,
        status: "ready",
        missingFields: [],
        conflictFields,
        issue:
          duplicateLine === undefined
            ? undefined
            : `Duplicate barcode — the same code is already on line ${duplicateLine}`,
        updateExisting: false,
        quantityRequired: options.quantityRequired,
      }),
    );
  });

  return { total: records.length, rows, blankRows };
}

/** Convert a completed review row into the existing batched save contract. */
export function reviewRowToImport(row: ImportReviewRow): ImportRow | null {
  if (row.status === "missing_information" || row.status === "conflict") return null;
  if (row.price === null) return null;
  return {
    line: row.line,
    barcode: row.barcode.trim(),
    name: row.name.trim(),
    price: row.price,
    cost: row.cost ?? 0,
    category: productClassification(row.category),
    stock: row.stock,
    customPoints: row.customPoints,
    taxRate: row.taxRate === null ? undefined : row.taxRate / 100,
    existing: !!row.existingProductId,
    key: normaliseCode(row.barcode),
    existingProductId: row.existingProductId,
    existingProduct: row.existingProduct,
    unit: row.unit.trim() || undefined,
    updateExisting: row.updateExisting,
  };
}

/**
 * Turn raw spreadsheet rows into a saveable plan.
 *
 * Duplicate codes inside the same file are reported rather than saved twice,
 * and a row that matches a catalogue item is marked as a restock.
 */
export function planImport(records: Record<string, unknown>[], catalogue: Product[]): ParsedImport {
  // One pass over the catalogue builds the lookup, instead of scanning the
  // whole catalogue once per row.
  const byCode = new Map<string, Product>();
  for (const p of catalogue) {
    for (const code of productCodes(p)) if (!byCode.has(code)) byCode.set(code, p);
  }

  const rows: ImportRow[] = [];
  const skipped: RejectedRow[] = [];
  const seen = new Map<string, number>();

  records.forEach((raw, index) => {
    const line = importSourceLine(raw, index);
    const field = fieldReader(raw);
    const barcode = String(field("barcode", "sku") ?? "").trim();
    const name = String(field("name", "product_name", "item_name", "product", "description") ?? "").trim();

    if (!barcode && !name && !hasImportData(raw)) return; // a blank trailing line is not an error
    if (!barcode) {
      skipped.push({ line, barcode, name, reason: "Missing barcode" });
      return;
    }
    if (!name) {
      skipped.push({ line, barcode, name, reason: "Missing product name" });
      return;
    }

    const code = normaliseCode(barcode);
    const firstSeen = seen.get(code);
    if (firstSeen !== undefined) {
      skipped.push({
        line,
        barcode,
        name,
        reason: `Duplicate barcode — the same code is already on line ${firstSeen}`,
      });
      return;
    }

    const price = readNumber(field("price"));
    if (price === null) {
      skipped.push({ line, barcode, name, reason: "Missing price" });
      return;
    }
    if (price < 0) {
      skipped.push({ line, barcode, name, reason: "Price cannot be negative" });
      return;
    }
    const cost = readNumber(field("cost"));
    if (cost !== null && cost < 0) {
      skipped.push({ line, barcode, name, reason: "Cost cannot be negative" });
      return;
    }
    const stock = readNumber(field("stock_quantity")) ?? 0;
    if (!Number.isFinite(stock)) {
      skipped.push({ line, barcode, name, reason: "Invalid stock quantity" });
      return;
    }

    seen.set(code, line);
    rows.push({
      line,
      barcode,
      name,
      price,
      cost: cost ?? Number((price * 0.6).toFixed(2)),
      category: productClassification(String(field("category") ?? "")),
      stock: Math.round(stock),
      customPoints: readNumber(field("custom_points")) ?? 0,
      taxRate: (() => {
        const percent = readNumber(field("tax_rate_percent") ?? field("tax_rate"));
        return percent === null ? undefined : Math.min(100, Math.max(0, percent)) / 100;
      })(),
      existing: byCode.has(code),
      key: code,
    });
  });

  return { total: records.length, rows, skipped };
}

/** Split the plan into save-sized groups. */
export function batches<T>(items: T[], size = DEFAULT_BATCH_SIZE): T[][] {
  const safe = Math.max(1, Math.floor(size));
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += safe) out.push(items.slice(i, i + safe));
  return out;
}

/** What happened to a whole import, row for row. */
export type ImportOutcome = {
  importId: string;
  fileName: string;
  startedAt: string;
  finishedAt?: string;
  total: number;
  created: number;
  restocked: number;
  skipped: RejectedRow[];
  failed: RejectedRow[];
  /** Rows never attempted — the run stopped or was interrupted. */
  pending: RejectedRow[];
};

/** Reads back as a sentence, for the summary card and the toast. */
export function describeOutcome(o: ImportOutcome): string {
  const done = o.created + o.restocked;
  const left = o.failed.length + o.pending.length;
  return left
    ? `${done} of ${o.total} rows saved · ${left} still to sort out`
    : `${done} of ${o.total} rows saved`;
}

/** Every rejected row as a spreadsheet-friendly table. */
export function outcomeReportRows(o: ImportOutcome): string[][] {
  const rows: string[][] = [["line", "barcode", "name", "status", "reason"]];
  for (const r of o.skipped) rows.push([String(r.line), r.barcode, r.name, "skipped", r.reason]);
  for (const r of o.failed) rows.push([String(r.line), r.barcode, r.name, "failed", r.reason]);
  for (const r of o.pending) rows.push([String(r.line), r.barcode, r.name, "pending", r.reason]);
  return rows;
}

/** How the store should run a batch import. */
export type ImportProductsOptions = {
  /** Rows per save. */
  batchSize?: number;
  /** Row keys a previous, interrupted run already stored. */
  alreadyDone?: string[];
  /** Ties the audit entries of one run together. */
  importId?: string;
  /** Stop after the first failed batch instead of carrying on. */
  stopOnBatchFailure?: boolean;
  /** Purchasing validates/creates catalogue rows now and posts stock only when the invoice closes. */
  applyStock?: boolean;
  onProgress?: (done: number, total: number) => void;
  onBatchSaved?: (keys: string[], totals: { created: number; restocked: number }) => void;
};

export type ImportProductsResult = {
  created: number;
  restocked: number;
  failed: RejectedRow[];
  pending: RejectedRow[];
  /** Row keys genuinely stored in this run. */
  savedKeys: string[];
  /** Final product records for successful rows, used to link receiving lines. */
  savedProducts: Product[];
};

/** Plain wording for why a batch would not save. */
export function importFailureReason(error: unknown): string {
  const value = error as { message?: string; code?: string; status?: number } | undefined;
  const message = String(value?.message ?? error ?? "").trim();
  const lower = message.toLowerCase();
  if (String(value?.code ?? "").toUpperCase() === "SAVE_UNCONFIRMED")
    return "The product save could not be confirmed. Review the original import and stored products before retrying";
  if (!message) return "The database refused the batch without saying why";
  if (
    Number(value?.status ?? 0) === 401 ||
    String(value?.code ?? "").toUpperCase() === "PGRST301" ||
    /jwt|session expired|not signed in|authentication/.test(lower)
  )
    return "Your sign-in expired while saving. Sign in again, then resume this import";
  if (lower.includes("permission") || lower.includes("row-level security"))
    return "Not allowed to add products here";
  if (lower.includes("duplicate key") || lower.includes("unique"))
    return "A code in this batch is already used by another product";
  if (lower.includes("network") || lower.includes("fetch") || lower.includes("offline"))
    return "Connection lost while saving this batch";
  if (lower.includes("violates") || lower.includes("constraint"))
    return `The database rejected this batch: ${message}`;
  return message;
}
