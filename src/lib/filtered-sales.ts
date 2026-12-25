import { profitLineRevenues, saleLineTaxes } from "@/core/pricing/profit";
import { r2, type Sale } from "@/core/types/pos-types";
import { recordId, uniqueSales } from "./sale-identity";
import { canonicalBranchId } from "./branch-id";
import { hiddenAtSale, type VisibilityRules } from "./report-visibility";
import { partCents, sizeShare } from "./size-stock";

export type Exclusions = { products: ReadonlySet<string>; bills: ReadonlySet<string> };
export const noExclusions: Exclusions = { products: new Set(), bills: new Set() };

const cents = (value: number) => Math.round(r2(value) * 100);

/** Allocate the original bill once, before excluding anything. Never build a
 * substitute receipt or attribute split payments to a subset of the lines. */
export function prepareSalesView(sales: Sale[]) {
  return uniqueSales(sales)
    .filter((sale) => !sale.refunded)
    .map((sale) => {
      const net = profitLineRevenues(sale);
      const taxes = saleLineTaxes(sale);
      const lines = sale.lines.map((line, index) => ({
        line,
        index,
        product: recordId(line.productId),
        tax: cents(taxes[index]!),
        amount: cents(net[index]!) + cents(taxes[index]!),
      }));
      const ticket = cents(sale.subtotal - sale.discount);
      const settled = cents(sale.total - (sale.roundingAdjustment ?? 0));
      const valid =
        lines.length > 0 &&
        (ticket === settled || ticket + cents(sale.tax) === settled) &&
        lines.every(
          ({ line, amount }) =>
            line.productId?.trim() && Number.isFinite(line.qty) && Number.isSafeInteger(amount),
        ) &&
        cents(sale.lines.reduce((sum, line) => sum + line.price * line.qty, 0)) ===
          cents(sale.subtotal) &&
        taxes.reduce((sum, tax) => sum + cents(tax), 0) === cents(sale.tax) &&
        lines.reduce((sum, line) => sum + line.amount, 0) === cents(sale.total);
      return { sale, id: recordId(sale.id), lines, valid };
    });
}

/** Split only a report copy. Each pair of views sums to the original cents,
 * tax and signed quantity, even for a single mixed-size exchange bill. */
export function selectReportLines(
  sale: Sale,
  lines: ReturnType<typeof prepareSalesView>[number]["lines"],
  rules: VisibilityRules,
  hiddenOnly: boolean,
) {
  const branch = rules.get(canonicalBranchId(sale.storeId)),
    at = Date.parse(sale.createdAt);
  if (!branch || !Number.isFinite(at)) return null;
  const selected: typeof lines = [];
  for (const entry of lines) {
    const share = sizeShare(branch, sale, entry.index);
    if (share === null) return null;
    if (share === undefined) {
      if (hiddenAtSale(branch, entry.product, at) === hiddenOnly) selected.push(entry);
      continue;
    }
    const original = entry.line.qty;
    if (!Number.isSafeInteger(original) || original === 0) return null;
    const qty = hiddenOnly ? share : original - share;
    if (!qty) continue;
    if (qty === original) {
      selected.push(entry);
      continue;
    }
    const part = (cents: number) => {
      const prior = partCents(cents, original - share, original);
      return hiddenOnly ? cents - prior : prior;
    };
    selected.push({
      ...entry,
      amount: part(entry.amount),
      tax: part(entry.tax),
      line: { ...entry.line, qty },
    });
  }
  return selected;
}

export function filteredSales(
  bills: ReturnType<typeof prepareSalesView>,
  exclude: Exclusions,
  saved?: VisibilityRules,
  hiddenOnly = false,
) {
  const rows: { sale: Sale; index: number; name: string; quantity: number; amount: number }[] = [];
  const unresolved: Sale[] = [];
  let total = 0,
    included = 0,
    quantity = 0,
    count = 0;
  for (const { sale, id, lines, valid } of bills) {
    total += cents(sale.total);
    if (exclude.bills.has(id)) continue;
    if (!valid) {
      unresolved.push(sale);
      continue;
    }
    const chosen = saved
      ? selectReportLines(sale, lines, saved, hiddenOnly)
      : hiddenOnly
        ? null
        : lines;
    if (!chosen) {
      unresolved.push(sale);
      continue;
    }
    const before = rows.length;
    for (const { line, product, index, amount } of chosen) {
      if (exclude.products.has(product)) continue;
      const name = line.variantCode ? `${line.name} · ${line.variantCode}` : line.name;
      rows.push({ sale, index, name, quantity: line.qty, amount: amount / 100 });
      included += amount;
      quantity += line.qty;
    }
    if (rows.length > before) count++;
  }
  return {
    total: total / 100,
    rows,
    unresolved,
    totals: unresolved.length
      ? null
      : {
          included: included / 100,
          excluded: (total - included) / 100,
          quantity,
          count,
        },
  };
}
