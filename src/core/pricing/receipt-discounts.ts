import { lineDiscountTotal, lineUnitDiscount, r2, type CartLine, type Sale } from "@/core/types/pos-types";

// Earlier POS receipts store a percentage and the combined discount, without
// the rounded line amount. Reconstruct the earlier rule only for saved bills.
function earlierLineDiscount(line: CartLine): number {
  if (line.discountType !== "percent" || !(line.discount > 0)) return lineDiscountTotal(line);
  const gross = Math.abs(line.price * line.qty);
  const coupon = Math.min(gross, Math.abs(line.couponDiscount || 0));
  const own = ((gross - coupon) * Math.min(100, line.discount)) / 100;
  return r2(Math.min(gross, coupon + own));
}

export type ReceiptDiscount = (line: CartLine) => number;

export function receiptDiscount(sale: Sale): ReceiptDiscount {
  if (!sale.lines.some(line => line.discountType === "percent" && line.discount > 0)) return lineDiscountTotal;
  const signedSum = (discount: ReceiptDiscount) =>
    r2(sale.lines.reduce((sum, line) => sum + (line.qty < 0 ? -1 : 1) * discount(line), 0));
  const billCoupon = sale.couponScope === "bill" ? sale.couponDiscount ?? 0 : 0;
  const available = r2(sale.discount - billCoupon);
  // A bill discount can add to the line discounts, never subtract from them.
  // Never infer a pricing version from a receipt date, or mix rules per line.
  if (signedSum(lineDiscountTotal) > available &&
      r2(sale.lines.reduce((sum, line) => sum + line.price * line.qty, 0)) === r2(sale.subtotal) &&
      signedSum(earlierLineDiscount) === available) return earlierLineDiscount;
  return lineDiscountTotal;
}

export function receiptUnitDiscount(line: CartLine, discount: ReceiptDiscount): number {
  if (discount === lineDiscountTotal || !line.qty || discount(line) === lineDiscountTotal(line)) return lineUnitDiscount(line);
  return r2(discount(line) / Math.abs(line.qty));
}

export function receiptLineRevenue(line: CartLine, discount: ReceiptDiscount): number {
  if (line.foc) return 0;
  const net = r2(Math.abs(line.price * line.qty) - discount(line));
  return line.qty < 0 ? -net : net;
}
