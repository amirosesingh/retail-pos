/** Checkout arithmetic shared with native bill verification. */
export const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

// Decimal half-up on the discount, not the amount due. Whole-line discounts
// subtract the coupon first and round only once, including fractional units.
function ratio(value) {
  const [digits, exponent = "0"] = String(value).split("e");
  const [whole, fraction = ""] = digits.split(".");
  const places = fraction.length - Number(exponent);
  return [BigInt(whole + fraction) * BigInt(10) ** BigInt(Math.max(0, -places)),
    BigInt(10) ** BigInt(Math.max(0, places))];
}

export function percentDiscount(price, percent, qty = 1, coupon = 0) {
  if (![price, percent, qty, coupon].every(Number.isFinite)) return NaN;
  if (!coupon && price >= 0 && qty >= 0 && percent >= 0 && Number.isSafeInteger(price * 100) && Number.isSafeInteger(qty) &&
      Number.isSafeInteger(percent) && Number.isSafeInteger(price * 100 * qty * percent)) {
    return Math.round(price * 100 * qty * percent / 100) / 100;
  }
  const [p, ps] = ratio(price), [n, ns] = ratio(qty);
  const [rate, rs] = ratio(percent), [off, os] = ratio(coupon);
  const gross = p * n * os;
  const deducted = off * ps * ns;
  const denominator = ps * ns * os * rs;
  const cents = deducted * BigInt(100) * rs + (gross - deducted) * rate;
  const rounded = ((cents < 0 ? -cents : cents) + denominator / BigInt(2)) / denominator;
  return Number(cents < 0 ? -rounded : rounded) / 100;
}

export const lineDiscountTotal = (l) => {
  const qty = Math.abs(l.qty ?? 1);
  const gross = Math.abs(l.price) * qty;
  const coupon = Math.min(gross, Math.abs(l.couponDiscount || 0));
  if (l.discountType === "percent" && l.discount > 0) {
    return percentDiscount(Math.abs(l.price), Math.min(100, l.discount), qty, coupon);
  }
  const own = Math.min(gross - coupon, Math.max(0, l.discount || 0) * qty);
  return r2(Math.min(gross, coupon + own));
};
