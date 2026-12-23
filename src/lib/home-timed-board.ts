import type { CostedBills } from "./profit-report";
import { indexProducts, lineCost, profitLineRevenues } from "@/core/pricing/profit";
import { receiptDiscount } from "@/core/pricing/receipt-discounts";
import { type Product, type Sale, type Store } from "@/core/types/pos-types";
import type { BoardData } from "./analytics-board";
import { canonicalBranchId } from "./branch-id";
import { comparisonSalesDays, comparisonSalesHours } from "./shop-comparison";
import { posDayKey } from "./time-zone";

/** Partial days cannot be cut out of a daily aggregate. Use the same
 * confirmed, scoped receipts and historical cost rules as the Dashboard. */
export function timedBoard(
  sales: Sale[],
  products: Product[],
  stores: Store[],
  showCost: boolean,
  costed?: CostedBills,
): BoardData {
  const storeNames = Object.fromEntries(
    stores.map((store) => [canonicalBranchId(store.id), store.name]),
  );
  const liveStoreIds = Object.keys(storeNames);
  const lookup = indexProducts(products);
  const rows = sales.filter(
    (s) => !s.refunded && Object.hasOwn(storeNames, canonicalBranchId(s.storeId)),
  );
  const storeDays = comparisonSalesDays(rows, products, costed);
  const byDay = new Map(storeDays.map((r) => [JSON.stringify([r.sale_day, r.store_id]), r]));
  const itemDays: BoardData["itemDays"] = [];
  const bills = rows.map((s) => {
    const store_id = canonicalBranchId(s.storeId);
    const sale_day = posDayKey(s.createdAt);
    const day = byDay.get(JSON.stringify([sale_day, store_id]))!;
    const discount = receiptDiscount(s);
    const amounts = profitLineRevenues(s);
    const priced = costed ? costed.get(s) : s;
    let couponLeft = Math.max(0, s.couponDiscount ?? 0);
    let giftCoupons = 0;
    s.lines.forEach((line, i) => {
      const product = lookup.get(line.productId);
      const revenue = amounts[i] ?? 0;
      const cost = priced ? lineCost(priced.lines[i]!, lookup) : 0;
      const gift = line.foc ? Math.abs(line.price * line.qty) : 0;
      // Item coupons are also included in the saved bill coupon amount.
      const coupon = Math.min(couponLeft, Math.abs(line.couponDiscount ?? 0), Math.abs(line.price * line.qty));
      couponLeft -= coupon;
      if (line.foc) {
        giftCoupons += coupon;
        if (!gift) day.unpricedGifts = (day.unpricedGifts ?? 0) + line.qty;
      }
      day.discount += line.foc ? gift : (discount(line) - coupon) * Math.sign(line.qty);
      day.foc_value += gift;
      day.units += line.qty;
      itemDays.push({
        sale_day,
        store_id,
        product_id: line.productId,
        product_name: line.name,
        product_category: product?.category || "Uncategorized",
        units: line.qty,
        revenue,
        cost,
        profit: priced ? revenue - cost : 0,
      });
    });
    return {
      store_id,
      store_name: storeNames[store_id]!,
      created_at: s.createdAt,
      total: s.total,
      discount_amount: s.discount,
      coupon_discount: Math.max(0, (s.couponDiscount ?? 0) - giftCoupons),
    };
  });
  return {
    storeDays,
    storeNames,
    liveStoreIds,
    itemDays,
    bills,
    hourlyRows: showCost ? comparisonSalesHours(rows, products, costed) : undefined,
  };
}
