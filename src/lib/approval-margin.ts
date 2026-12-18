import { r2, type Product } from "@/core/types/pos-types";
import type { TicketSnapshot } from "./ticket-snapshot";
import type { TicketDiscount } from "./authorization";
import { needsCostReview } from "./inventory-metrics";
import { totalUnitCost, type TotalUnitCostSettings } from "./total-unit-cost";
import { catalogColumnPositions, tableColumnHidden } from "./table-column-policy";

const inventory = "routes/inventory#1";
const moneyColumns = catalogColumnPositions(inventory, ["Purchase Cost", "Total Unit Cost", "Margin", "Profit / unit"]);

export function marginColumnsAllowed(
  hidden: Record<string, string[]>, role: string, staffId: string | null,
  permissions: Record<string, unknown> | undefined,
) {
  return moneyColumns.every(column => !tableColumnHidden(hidden, inventory, column, role, staffId, permissions));
}

// The original snapshot carries SKU and quantity, not a saved cost. Never
// persist these estimates, use another branch's costs, or substitute zero.
export function approvalBillCost(
  ticket: TicketSnapshot, storeId: string, products: readonly Product[],
  visible: (product: Product, storeId: string) => boolean,
  rules: TotalUnitCostSettings | undefined, discounts: readonly TicketDiscount[],
): number | null {
  if (!storeId || ticket.storeId !== storeId || !ticket.lines?.length ||
      ticket.tax !== 0 || ticket.serviceCharge !== 0 || ticket.promoDiscount) return null;
  const gross = r2(ticket.lines.reduce((sum, line) => sum + line.unitPrice * line.qty, 0));
  if (!Number.isFinite(gross) || gross !== ticket.subtotal ||
      !Number.isFinite(ticket.discount) || ticket.discount < 0 ||
      ticket.total !== r2(ticket.subtotal - ticket.discount) || ticket.total < 0) return null;
  const needed = new Set(ticket.lines.map(line => line.sku?.trim() || ""));
  if (needed.has("")) return null;
  const found = new Map<string, Product>();
  for (const product of products) {
    const sku = product.sku?.trim();
    if (!sku || !needed.has(sku) || !visible(product, storeId)) continue;
    if (found.has(sku)) return null;
    found.set(sku, product);
  }
  const ids = new Map(discounts.filter(d => d.index >= 0).map(d => [d.index, d.productId]));
  let cost = 0;
  for (const [index, line] of ticket.lines.entries()) {
    const product = found.get(line.sku.trim());
    const id = ids.get(index);
    if (!product || (id && id !== product.id) || line.variantCode ||
        line.unitPrice < 0 || !Number.isFinite(line.qty) || line.qty <= 0 || needsCostReview(product.cost)) return null;
    const unit = totalUnitCost(product.cost, product.id, rules);
    if (unit === null) return null;
    cost += r2(unit * line.qty);
  }
  return Number.isFinite(cost) ? r2(cost) : null;
}

export function estimateApprovalMargin(cost: number | null, total: number | null) {
  if (cost === null || !Number.isFinite(cost) || cost <= 0 || total === null || !Number.isFinite(total) || total < 0) return null;
  const profit = r2(total - cost);
  return { profit, percent: total > 0 ? profit * 100 / total : null };
}
