import { describe, expect, it } from "vitest";
import type { Product, Sale } from "@/core/types/pos-types";
import { profitOf } from "@/core/pricing/profit";
import { comparisonFinancials } from "@/lib/shop-comparison";
import { sameBranchId } from "@/lib/branch-id";

describe("scoped shop comparison", () => {
  it("matches individual calculations across 728 shops with mixed-case UUIDs, missing costs, returns and refunds", () => {
    const shops = Array.from({ length: 728 }, (_, i) => ({
      id: "00000000-aaaa-4000-bbbb-" + String(i).padStart(12, "0"), name: "Shop " + i,
    }));
    const products = [{ id: "item", cost: 1.25 }, { id: "item", cost: 99 }] as Product[];
    const sales = shops.slice(0, -1).flatMap((shop, i) => [
      { storeId: shop.id.toUpperCase(), total: 10.73 + i, tax: 0.4, roundingAdjustment: -0.03,
        lines: [{ productId: "item", qty: 2 }, { productId: "item", qty: -1, cost: 0.75 }] },
      { storeId: shop.id, total: 50, tax: 1, lines: [], refunded: true },
    ]) as Sale[];
    sales.push({ storeId: "other", total: 999, tax: 0, lines: [] } as unknown as Sale);
    const actual = comparisonFinancials(shops, sales, products);
    expect(actual).toHaveLength(728);
    for (const [i, shop] of shops.entries()) {
      const totals = profitOf(sales.filter(sale => sameBranchId(sale.storeId, shop.id)), products);
      expect(actual[i]).toEqual({ ...shop, revenue: totals.revenue, cost: totals.cogs, profit: totals.profit, marginPct: totals.marginPct });
    }
  });
});
