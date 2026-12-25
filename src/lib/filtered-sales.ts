import { profitLineRevenues, saleLineTaxes } from "@/core/pricing/profit";
import { r2, type Sale } from "@/core/types/pos-types";
import { recordId, uniqueSales } from "./sale-identity";
import { canonicalBranchId } from "./branch-id";
import { hiddenAtSale, type VisibilityRules } from "./report-visibility";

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
    const hidden = saved?.get(canonicalBranchId(sale.storeId));
    const at = Date.parse(sale.createdAt);
    if (!valid || ((saved || hiddenOnly) && (!hidden || !Number.isFinite(at)))) {
      unresolved.push(sale);
      continue;
    }
    const before = rows.length;
    for (const { line, product, index, amount } of lines) {
      if ((hidden && hiddenAtSale(hidden, product, at) !== hiddenOnly) || exclude.products.has(product)) continue;
      rows.push({ sale, index, name: line.name, quantity: line.qty, amount: amount / 100 });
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
