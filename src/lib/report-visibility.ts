import type { Product } from "@/core/types/pos-types";
import { recordId } from "./sale-identity";
import { IMPORT_SOURCE_ROW, importSourceLine } from "./import-row-source";

export type VisibilityRules = ReadonlyMap<string, ReadonlySet<string>>;
export type VisibilityRow = {
  id: string;
  barcode: string;
  name: string;
  line: number;
  price?: string;
};
export type VisibilityBatch = {
  staff: string;
  branch: string;
  branches: string[];
  scope: "cluster" | "branch";
  cluster?: string;
  operation: string;
  hidden: boolean;
  items: (VisibilityRow & { before: string[] })[];
};

export function readVisibility(value: unknown, branches: string[]): VisibilityRules {
  const invalid = () => Error("Could not verify every location. Reload report visibility.");
  if (!Array.isArray(value) || !branches.length || value.length !== branches.length)
    throw invalid();
  const needed = new Set(branches);
  const result = new Map<string, Set<string>>();
  for (const row of value) {
    if (
      !row ||
      !needed.delete(row.branch) ||
      !Array.isArray(row.products) ||
      !row.products.every((id: unknown) => typeof id === "string" && !!id.trim())
    )
      throw invalid();
    result.set(recordId(row.branch), new Set(row.products.map(recordId)));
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
) {
  if (!scope.branches.includes(scope.branch) || scope.branches.some((b) => !rules.has(recordId(b))))
    throw Error("Check visibility for every location before saving.");
  const items = rows
    .map((row) => ({ ...row, before: hiddenAt(rules, scope.branches, row.id) }))
    .filter((item) =>
      scope.hidden ? item.before.length < scope.branches.length : item.before.length > 0,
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

/** Dedicated hidden list. Existing product names/prices are checks only. */
export function reviewHiddenRows(
  data: Record<string, unknown>[],
  products: Product[],
  create: boolean,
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
        if (price && !create) throw Error("Leave selling price blank for existing products.");
        if ((name && name !== match.name) || (price && Number(price) !== match.price))
          throw Error("Name or selling price differs. Leave both blank for existing products.");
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
  return { rows: errors.length ? [] : rows, errors };
}
