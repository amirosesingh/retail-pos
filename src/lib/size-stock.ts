import type { Sale } from "@/core/types/pos-types";
import { recordId } from "./sale-identity";

export type SizeCount = { code: string; qty: number; separate: boolean };
export type SizeBalance = Omit<SizeCount, "qty"> & {
  opening: number;
  onHand: number;
  remaining: number;
};
export type SizeChange = {
  product: string;
  operation: string;
  sizeAction: "open" | "close";
  counts?: SizeCount[];
  run?: string;
  barcode?: string;
};
export type SizePeriod = {
  product: string;
  run: string;
  from: number;
  until: number;
  review: boolean;
  balances?: SizeBalance[];
};
export type SizeAllocation = {
  product: string;
  sale: string;
  item: string;
  run: string;
  code: string;
  qty: number;
  prior: number;
  separate: boolean;
};
export type SizeRules = {
  sizes: Map<string, SizePeriod[]>;
  allocations: Map<string, SizeAllocation[]>;
};

const invalid = () =>
  Error("Cannot verify size allocations. Refresh or review this shop’s size counts.");
const id = (v: unknown): v is string => typeof v === "string" && !!v.trim();
const integer = Number.isSafeInteger;
export function readSizeRules(rows: unknown): SizeRules {
  const sizes = new Map<string, SizePeriod[]>();
  if (!Array.isArray(rows)) throw invalid();
  for (const row of rows) {
    if (
      !id(row?.product) ||
      !id(row.run) ||
      typeof row.review !== "boolean" ||
      typeof row.from !== "string" ||
      !(row.until === null || typeof row.until === "string")
    )
      throw invalid();
    const from = Date.parse(row.from),
      until = row.until === null ? Infinity : Date.parse(row.until);
    if (!Number.isFinite(from) || !(until >= from)) throw invalid();
    const product = recordId(row.product),
      periods = sizes.get(product) ?? [];
    if (periods.length && periods[periods.length - 1]!.until > from) throw invalid();
    if (row.balances !== undefined) {
      if (!Array.isArray(row.balances) || !row.balances.length) throw invalid();
      for (const b of row.balances)
        if (
          typeof b?.code !== "string" ||
          typeof b.separate !== "boolean" ||
          !integer(b.opening) ||
          !integer(b.onHand) ||
          !integer(b.remaining) ||
          b.opening < 0 ||
          b.remaining < 0
        )
          throw invalid();
    }
    periods.push({
      product,
      run: row.run,
      from,
      until,
      review: row.review,
      balances: row.balances,
    });
    sizes.set(product, periods);
  }
  return { sizes, allocations: new Map() };
}
export function salesWithSizes(sales: Sale[], rules: ReadonlyMap<string, Partial<SizeRules>>) {
  return [
    ...new Set(
      sales
        .filter((s) =>
          s.lines.some((l) => rules.get(recordId(s.storeId))?.sizes?.has(recordId(l.productId))),
        )
        .map((s) => recordId(s.id)),
    ),
  ].sort();
}
export function acceptAllocations(
  rules: ReadonlyMap<string, Partial<SizeRules>>,
  receipts: string[],
  rows: unknown,
) {
  if (!Array.isArray(rows)) throw invalid();
  const wanted = new Set(receipts),
    items = new Set<string>();
  for (const row of rows) {
    if (
      !id(row?.branch) ||
      !id(row.product) ||
      !id(row.sale) ||
      !id(row.item) ||
      !id(row.run) ||
      !wanted.has(row.sale) ||
      !integer(row.qty) ||
      !row.qty ||
      !integer(row.prior) ||
      typeof row.separate !== "boolean" ||
      typeof row.code !== "string" ||
      Math.abs(row.prior) > Math.abs(row.qty) ||
      row.prior * row.qty < 0 ||
      items.has(row.item)
    )
      throw invalid();
    const rule = rules.get(recordId(row.branch));
    if (!rule?.allocations || !rule.sizes?.get(row.product)?.some((p) => p.run === row.run))
      throw invalid();
    items.add(row.item);
    const list = rule.allocations.get(row.sale) ?? [];
    list.push(row);
    rule.allocations.set(row.sale, list);
  }
}

/** A missing or ambiguous match never reclassifies a sale. Older clients
 * sometimes have a sale id but no item id. Accept only a unique match. */
export function sizeShare(rules: Partial<SizeRules>, sale: Sale, index: number) {
  const line = sale.lines[index]!,
    product = recordId(line.productId),
    periods = rules.sizes?.get(product);
  if (!periods) return undefined;
  const at = Date.parse(sale.createdAt),
    code = line.variantCode ?? "";
  const period = periods.find((p) => p.from <= at && at < p.until);
  const candidates = (rules.allocations?.get(recordId(sale.id)) ?? []).filter(
    (a) =>
      a.product === product &&
      (line.saleItemId
        ? a.item === recordId(line.saleItemId)
        : a.code === code && a.qty === line.qty),
  );
  if (!period && !candidates.length) return undefined;
  if (!period || candidates.some((a) => a.run !== period.run)) return null;
  const allocation = candidates[0];
  if (
    !allocation ||
    candidates.length !== 1 ||
    allocation.code !== code ||
    allocation.qty !== line.qty ||
    (!line.saleItemId &&
      sale.lines.filter(
        (l) =>
          recordId(l.productId) === product && (l.variantCode ?? "") === code && l.qty === line.qty,
      ).length !== 1)
  )
    return null;
  return allocation.separate ? line.qty - allocation.prior : 0;
}

/** Apportion whole cents after discounts, taxes and rounding. Assign the
 * complementary share by subtraction so the pair always equals the bill. */
export function partCents(total: number, units: number, qty: number) {
  const n = BigInt(Math.abs(qty)),
    numerator = BigInt(Math.abs(total)) * BigInt(Math.abs(units));
  return Math.sign(total) * Number((numerator + n / 2n) / n);
}
