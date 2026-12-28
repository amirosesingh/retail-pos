import { lineDiscountTotal, r2, type CartLine } from "@/core/types/pos-types";

/** Mirror the signed, whole-line checkout amount. A clearance offer is
 * already in line.price, so it must never be deducted from the bill again. */
export function registerLineAmounts(line: CartLine) {
  const gross = r2(line.price * line.qty);
  const discount = lineDiscountTotal(line);
  const total = r2(gross - (line.qty < 0 ? -discount : discount));
  const regularSale = line.qty > 0 && !line.credit && !line.foc;
  const base = regularSale && !line.priceOverridden && !line.bookingId && !line.bookingRef
    ? line.itemSaleBasePrice
    : undefined;
  const original = base !== undefined && base > line.price ? r2(base * line.qty) : gross;
  return {
    original,
    total,
    offerSaving: r2(original - gross),
    saving: regularSale ? Math.max(0, r2(original - total)) : 0,
  };
}
