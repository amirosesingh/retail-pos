import type { Product } from "@/core/types/pos-types";
import type { SheetGroup } from "@/core/api/catalogue-update";
import { recordId } from "./sale-identity";
import { readSizeRules, type SizeRules } from "./size-stock";
import { IMPORT_SOURCE_ROW, importSourceLine } from "./import-row-source";

type Period = { from: number; until: number; operation: string };
type BranchRules = ReadonlySet<string> &
  Partial<SizeRules> & {
    periods?: ReadonlyMap<string, Period[]>;
    scheduled?: ReadonlyMap<string, string>;
  };
export type VisibilityRules = ReadonlyMap<string, BranchRules>;

/** The set tracks active or scheduled settings for the editor. Report
 * membership always uses the bill's actual sale instant, including returns. */
export function hiddenAtSale(rules: BranchRules, product: string, at: number) {
  const periods = rules.periods?.get(product);
  return periods ? periods.some((p) => at >= p.from && at < p.until) : rules.has(product);
}
export type VisibilityRow = {
  id: string;
  barcode: string;
  name: string;
  line: number;
  price?: string;
};
export type VisibilityBatch = {
  pricing?: Omit<SheetGroup["request"], "staff"> & { plan: SheetGroup["plan"] };
  staff: string;
  branch: string;
  branches: string[];
  scope: "cluster" | "branch";
  cluster?: string;
  operation: string;
  hidden: boolean;
  from?: string;
  until?: string;
  reason?: string;
  correct?: string;
  previousEnd?: string;
  items: (VisibilityRow & { before: string[]; revisions?: Record<string, string | null> })[];
};

export function readVisibility(value: unknown, branches: string[], dated = false): VisibilityRules {
  const invalid = () => Error("Could not verify every location. Reload report visibility.");
  if (!Array.isArray(value) || !branches.length || value.length !== branches.length)
    throw invalid();
  const needed = new Set(branches);
  const result = new Map<string, BranchRules>();
  for (const row of value) {
    if (
      !row ||
      !needed.delete(row.branch) ||
      !Array.isArray(row.products) ||
      !row.products.every((id: unknown) => typeof id === "string" && !!id.trim())
    )
      throw invalid();
    const products = new Set<string>(row.products.map(recordId));
    if (dated && !Array.isArray(row.periods))
      throw Error("Update the report visibility database before using dated filters.");
    if (row.periods === undefined) {
      result.set(recordId(row.branch), products);
      continue;
    }
    const asOf = Date.parse(row.asOf);
    if (!Number.isFinite(asOf) || !Array.isArray(row.periods)) throw invalid();
    const periods = new Map<string, Period[]>();
    const scheduled = new Map<string, string>();
    for (const p of row.periods) {
      if (
        typeof p?.product !== "string" ||
        !p.product.trim() ||
        typeof p.operation !== "string" ||
        !p.operation ||
        (p.from !== null && typeof p.from !== "string") ||
        (p.until !== null && typeof p.until !== "string")
      )
        throw invalid();
      const product = recordId(p.product);
      const from = p.from === null ? -Infinity : Date.parse(p.from);
      const until = p.until === null ? Infinity : Date.parse(p.until);
      const ranges = periods.get(product) ?? [];
      if (
        !(from < until) ||
        (ranges.length && ranges[ranges.length - 1]!.until > from) ||
        products.has(product)
      )
        throw invalid();
      ranges.push({ from, until, operation: p.operation });
      periods.set(product, ranges);
      if (until > asOf) {
        products.add(product);
        scheduled.set(product, p.operation);
      }
    }
    result.set(
      recordId(row.branch),
      Object.assign(
        products,
        { periods, scheduled, stockIntake: row.stockIntake === true, restoreIntake: row.restoreIntake === true },
        row.sizePeriods === undefined ? {} : readSizeRules(row.sizePeriods),
      ),
    );
  }
  if (needed.size || result.size !== branches.length) throw invalid();
  return result;
}

export function hiddenAt(rules: VisibilityRules, branches: string[], id: string) {
  return branches.filter((b) => rules.get(recordId(b))?.has(recordId(id)));
}

export function visibilityBatches(
  rows: VisibilityRow[],
  rules: VisibilityRules,
  scope: Omit<VisibilityBatch, "items" | "operation">,
  priceCandidates?: ReadonlySet<string>,
) {
  if (!scope.branches.includes(scope.branch) || scope.branches.some((b) => !rules.has(recordId(b))))
    throw Error("Check visibility for every location before saving.");
  const items = rows
    .map((row) => {
      const before = hiddenAt(rules, scope.branches, row.id);
      const revisions = Object.fromEntries(
        before.map((branch) => [
          branch,
          rules.get(recordId(branch))?.scheduled?.get(recordId(row.id)) ?? null,
        ]),
      );
      return { ...row, before, revisions };
    })
    .filter(
      (item) =>
        scope.correct ||
        priceCandidates?.has(item.id) ||
        (scope.hidden ? item.before.length < scope.branches.length : item.before.length > 0),
    );
  const batches: VisibilityBatch[] = [];
  for (let i = 0; i < items.length; i += 100)
    batches.push({ ...scope, items: items.slice(i, i + 100), operation: crypto.randomUUID() });
  return batches;
}

export const visibilityHeaders = ["Barcode", "Product name", "Selling price"];
export const existingRow = (p: Product, line: number): VisibilityRow => ({
  id: recordId(p.id),
  barcode: p.barcode,
  name: p.name,
  line,
});

const key = (text: string) => text.trim().toLowerCase();
const digits = (text: string) => text.replace(/^0+(?=\d)/, "");

export type PriceDifference = {
  id: string;
  line: number;
  barcode: string;
  name: string;
  current: number;
  excel: number;
  revision?: string;
};

export function filterPriceDifferences(rows: PriceDifference[], search: string) {
  const q = key(search);
  if (!q) return rows;
  const exact = rows.find((row) => key(row.barcode) === q);
  return exact
    ? [exact]
    : rows.filter((row) => key(row.barcode).includes(q) || key(row.name).includes(q));
}

/** Keep existing price decisions separate from the new-product price field. */
export function reviewHiddenRows(
  data: Record<string, unknown>[],
  products: Product[],
  create: boolean,
  canReviewPrices = false,
) {
  const codes = new Map<string, Product | null>();
  const reserved = new Set<string>();
  for (const product of products) {
    for (const raw of [
      product.barcode,
      ...(product.barcodes ?? []),
      ...(product.variants?.map((v) => v.code) ?? []),
    ]) {
      if (!raw) continue;
      const code = key(raw);
      if (!codes.has(code)) codes.set(code, product);
      else if (codes.get(code)?.id !== product.id) codes.set(code, null);
      if (/^\d+$/.test(code)) reserved.add(digits(code));
    }
    if (product.sku) reserved.add(key(product.sku));
  }
  const seen = new Map<string, number>();
  const rows: VisibilityRow[] = [];
  const differences: PriceDifference[] = [];
  const errors: string[] = [];
  for (const [index, row] of data.entries()) {
    const line = importSourceLine(row, index);
    try {
      const fields = new Map(
        Object.entries(row)
          .filter(([k]) => k !== IMPORT_SOURCE_ROW)
          .map(([k, v]) => [key(k).replace(/[ _]+/g, " "), String(v ?? "").trim()]),
      );
      for (const k of fields.keys())
        if (!visibilityHeaders.some((h) => key(h) === k))
          throw Error("Unexpected column " + k + ". Use the hidden products template.");
      const barcode = fields.get("barcode") ?? "";
      const code = key(barcode);
      const name = (fields.get("product name") ?? "").replace(/\s+/g, " ");
      const price = fields.get("selling price") ?? "";
      if (!code) throw Error("Barcode is required.");
      const match = codes.get(code);
      if (match === null) throw Error("Barcode matches several products.");
      const identity = match ? "id:" + recordId(match.id) : "new:" + code;
      if (seen.has(identity))
        throw Error("Barcode repeats the product on row " + seen.get(identity) + ".");
      seen.set(identity, line);
      if (price && !/^\d{1,8}(?:\.\d{1,2})?$/.test(price))
        throw Error("Selling price needs a number with up to two decimals.");
      if (match) {
        if (price && !create && !canReviewPrices)
          throw Error("Leave selling price blank for existing products.");
        if (name && name !== match.name)
          throw Error("Product name differs. Check the barcode or leave the name blank.");
        if (price && Number(price) !== match.price) {
          if (!canReviewPrices)
            throw Error(
              "The selling price differs. Leave it blank or review prices as an authorized web administrator.",
            );
          if (!(Number(price) > 0) || !Number.isFinite(match.price))
            throw Error("Check the saved price and enter a positive selling price.");
          differences.push({
            id: recordId(match.id),
            name: match.name,
            barcode,
            line,
            current: match.price,
            excel: Number(price),
            revision: match.mergeRevision?.rowVersion,
          });
        }
        rows.push(existingRow(match, line));
      } else {
        if (!create)
          throw Error(
            "Unknown barcode. Create new products through an authorized online Inventory session.",
          );
        if (!/^[a-z0-9._/-]{1,80}$/i.test(barcode)) throw Error("Check the new barcode.");
        if (reserved.has(code) || (/^\d+$/.test(code) && reserved.has(digits(code))))
          throw Error("Possible SKU or existing barcode. Check leading zeros.");
        if (!name || name.length > 120 || !(Number(price) > 0))
          throw Error(
            "Unknown barcode. Enter a product name and positive selling price to create it.",
          );
        if (/^\d+$/.test(code)) reserved.add(digits(code));
        rows.push({ id: crypto.randomUUID(), line, barcode, name, price });
      }
    } catch (error) {
      errors.push("Row " + line + " · " + (error as Error).message);
    }
  }
  if (!data.length) errors.push("Choose a sheet with product rows.");
  return { rows: errors.length ? [] : rows, differences: errors.length ? [] : differences, errors };
}
