import type { Product } from "@/core/types/pos-types";
import { canonicalStockMap } from "./branch-id";
import { importSourceLine, IMPORT_SOURCE_ROW } from "./import-row-source";
import { recordId } from "./sale-identity";
import { reviewHiddenRows, type VisibilityRules } from "./report-visibility";
import type { SizeBalance, SizeChange } from "./size-stock";

export const quantityHeaders = [
  "Barcode",
  "Hidden quantity",
  "Product name",
  "Selling price",
  "Counted quantity",
];
export const onHand = (p: Product, branch: string) =>
  canonicalStockMap(p.stockByStore)[recordId(branch)] ?? 0;
export const barcodes = (p: Product) => [
  { code: "", label: p.variants?.length ? "Main barcode" : "", barcode: p.barcode },
  ...(p.variants ?? []).map((v) => ({ code: v.code, label: v.label, barcode: v.code })),
];

export function fixedProgress(b: SizeBalance) {
  if (b.fixed === undefined || b.sold === undefined) return;
  const left = b.left!;
  return {
    selected: b.fixed,
    sold: b.sold,
    returned: b.sold + left - b.fixed - (b.adjustment ?? 0),
    left,
  };
}

type Entry = { count: string; hidden: string; line?: number };
export type QuantityReview = { name: string; change: SizeChange };
const whole = /^(0|[1-9][0-9]{0,8})$/;

export function reviewQuantity(
  p: Product,
  branch: string,
  rules: VisibilityRules,
  entries: Entry[],
): QuantityReview {
  const rule = rules.get(recordId(branch)),
    product = recordId(p.id);
  if (!rule?.stockIntake || !rule.sizes) throw Error("Reload Inventory to check quantity access.");
  if (rule.has(product)) throw Error("Restore the whole-product rule first.");
  const run = rule.sizes.get(product)?.find((r) => !Number.isFinite(r.until));
  if (
    run &&
    (run.review || !run.balances?.length || run.balances.some((b) => b.fixed === undefined))
  )
    throw Error("Review the existing rule in History first.");
  const stock = onHand(p, branch),
    codes = barcodes(p);
  if (!Number.isSafeInteger(stock) || p.archived) throw Error("Check the active stock record.");
  if (entries.length !== codes.length || !p.barcode?.trim())
    throw Error("Check the product barcodes.");
  const counts = codes.map(({ code, barcode }, i) => {
    const entry = entries[i]!;
    const source = entry.line ? "Row " + entry.line + " · " + barcode : barcode;
    const saved = run?.balances?.find((b) => b.code === code)?.onHand;
    const count =
      entry.count ||
      (saved !== undefined
        ? String(saved)
        : codes.length === 1 || stock === 0
          ? String(stock)
          : "");
    if (run && saved !== Number(count)) throw Error(source + " · Recheck the current balance.");
    if (!whole.test(count) && !(codes.length === 1 && /^-[1-9][0-9]{0,8}$/.test(count)))
      throw Error(source + " · Enter a whole counted quantity, including zero.");
    if (!whole.test(entry.hidden)) throw Error(source + " · Enter a whole hidden quantity.");
    const qty = Number(count),
      hidden = Number(entry.hidden);
    return { code, qty, units: hidden };
  });
  if (counts.reduce((sum, c) => sum + c.qty, 0) !== stock)
    throw Error("Counted quantities must add up to " + stock + " on hand.");
  const incoming = counts.reduce((n, c) => n + c.units, 0);
  if (incoming < 1 || incoming > 1000000)
    throw Error("Enter between 1 and 1,000,000 additional units.");
  return {
    name: p.name,
    change: {
      product,
      operation: crypto.randomUUID(),
      barcode: p.barcode,
      name: p.name,
      run: run?.run,
      counts,
      sizeAction: "intake",
    },
  };
}

const key = (s: string) => s.trim().toLowerCase();
export const quantitySheet = (rows: Record<string, unknown>[]) =>
  Object.keys(rows[0] ?? {}).some((k) =>
    ["hidden quantity", "counted quantity"].includes(key(k).replace(/[ _]+/g, " ")),
  );

/** Match only an exact stock barcode. Aliases can't prove a size allocation.
 * A sheet is reviewed in full before the first product can be confirmed. */
export function reviewQuantities(
  rows: Record<string, unknown>[],
  products: Product[],
  branch: string,
  rules: VisibilityRules,
  create: boolean,
) {
  if (!rows.length) throw Error("Choose a sheet with quantities.");
  const lookup = new Map<string, { p: Product; index: number } | null>();
  for (const p of products) {
    barcodes(p).forEach(({ barcode }, index) => {
      if (!barcode) return;
      const k = key(barcode);
      lookup.set(k, lookup.has(k) ? null : { p, index });
    });
  }
  for (const p of products)
    for (const alias of p.barcodes ?? []) {
      const found = lookup.get(key(alias));
      if (found && found.p.id !== p.id) lookup.set(key(alias), null);
    }
  const groups = new Map<Product, Map<number, Entry>>();
  const unknown: Record<string, unknown>[] = [];
  const newUnits = new Map<number, number>();
  for (const [index, row] of rows.entries()) {
    const line = importSourceLine(row, index);
    const fields = new Map(
      Object.entries(row)
        .filter(([k]) => k !== IMPORT_SOURCE_ROW)
        .map(([k, v]) => [key(k).replace(/[ _]+/g, " "), String(v ?? "").trim()]),
    );
    for (const k of fields.keys())
      if (!quantityHeaders.some((h) => key(h) === k))
        throw Error("Row " + line + " · Unexpected column " + k + ". Use the quantity template.");
    const barcode = fields.get("barcode") ?? "";
    const found = lookup.get(key(barcode));
    const name = fields.get("product name") ?? "",
      price = fields.get("selling price") ?? "";
    if (found === null) throw Error("Row " + line + " · Ambiguous barcode.");
    if (!found) {
      const units = fields.get("hidden quantity") ?? "";
      if (
        !whole.test(units) ||
        Number(units) < 1 ||
        Number(units) > 1000000 ||
        !["", "0"].includes(fields.get("counted quantity") ?? "")
      )
        throw Error(
          "Row " + line + " · New products need a positive quantity and no opening count.",
        );
      unknown.push({
        Barcode: barcode,
        "Product name": name,
        "Selling price": price,
        [IMPORT_SOURCE_ROW]: line,
      });
      newUnits.set(line, Number(units));
      continue;
    }
    if (name && name !== found.p.name)
      throw Error("Row " + line + " · Product name differs. Check the barcode.");
    if (
      price &&
      (!create || !/^\d{1,8}(?:\.\d{1,2})?$/.test(price) || Number(price) !== found.p.price)
    )
      throw Error(
        "Row " +
          line +
          " · Leave selling price blank for an existing product. Use the price editor for changes.",
      );
    const group = groups.get(found.p) ?? new Map<number, Entry>();
    if (group.has(found.index))
      throw Error("Row " + line + " · Duplicate barcode " + barcode + ".");
    group.set(found.index, {
      line,
      count: fields.get("counted quantity") ?? "",
      hidden: fields.get("hidden quantity") ?? "",
    });
    groups.set(found.p, group);
  }
  const result = Array.from(groups, ([p, group]) => {
    const first = group.values().next().value!.line;
    const entries = barcodes(p).map(({ barcode }, i) => {
      const entry = group.get(i);
      if (
        !entry &&
        (rules
          .get(recordId(branch))
          ?.sizes?.get(recordId(p.id))
          ?.some((r) => !Number.isFinite(r.until)) ||
          onHand(p, branch) === 0)
      )
        return { count: "", hidden: "0" };
      if (!entry)
        throw Error(
          "Row " +
            first +
            " · Include " +
            barcode +
            " and every size of " +
            p.name +
            ". Enter 0 for unselected sizes.",
        );
      return entry;
    });
    try {
      return reviewQuantity(p, branch, rules, entries);
    } catch (error) {
      const reason = (error as Error).message;
      throw Error(
        reason.startsWith("Row ") ? reason : "Row " + first + " · " + p.name + " · " + reason,
        { cause: error },
      );
    }
  });
  if (unknown.length) {
    const parsed = reviewHiddenRows(unknown, products, create);
    if (parsed.errors.length) throw Error(parsed.errors.join(" "));
    for (const row of parsed.rows) {
      if (row.price === undefined)
        throw Error("Row " + row.line + " · Use the exact stock barcode.");
      result.push({
        name: row.name,
        change: {
          sizeAction: "intake",
          barcode: row.barcode,
          name: row.name,
          price: row.price,
          product: row.id,
          operation: crypto.randomUUID(),
          counts: [{ code: "", qty: 0, units: newUnits.get(row.line)! }],
        },
      });
    }
  }
  return result;
}
