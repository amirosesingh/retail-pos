import { saleNetRevenue } from "@/core/pricing/profit";
import { r2, type Sale } from "@/core/types/pos-types";
import { canonicalBranchId } from "./branch-id";

/** Bill revenue is known even when item allocation and its cost are unavailable. */
export function reportBillCoverage(bills: readonly Sale[]) {
  const shops = new Map<string, { id: string; revenue: number; missing: number }>();
  const affectedCashiers = new Set<string>();
  let missing = 0;
  let unallocated = 0;
  let revenue = 0;
  for (const bill of bills) {
    if (bill.refunded) continue;
    const amount = saleNetRevenue(bill);
    const id = canonicalBranchId(bill.storeId);
    const shop = shops.get(id) ?? { id: bill.storeId, revenue: 0, missing: 0 };
    revenue += amount;
    shop.revenue += amount;
    if (!bill.lines.length) {
      missing++;
      shop.missing++;
      unallocated += amount;
      affectedCashiers.add(bill.cashier || "Unknown");
    }
    shops.set(id, shop);
  }
  for (const shop of shops.values()) shop.revenue = r2(shop.revenue);
  return { missing, unallocated: r2(unallocated), revenue: r2(revenue), shops, affectedCashiers };
}
