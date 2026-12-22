/** Exact ratio of a finite decimal as supplied by the catalogue or receipt. */
export function decimalRatio(value: number): [bigint, bigint] {
  const [digits, exponent = "0"] = String(value).split("e");
  const [whole, fraction = ""] = digits.split(".");
  const places = fraction.length - Number(exponent);
  const scale = BigInt(10) ** BigInt(Math.abs(places));
  const integer = BigInt(whole + fraction);
  return places < 0 ? [integer * scale, BigInt(1)] : [integer, scale];
}

/** Signed credits reverse the same cost as a sale, including half cents. */
export function extendedCost(unit: number, quantity: number): number {
  const cents = unit * 100;
  if (Number.isSafeInteger(cents) && Number.isSafeInteger(quantity) && Number.isSafeInteger(cents * quantity))
    return (cents * quantity) / 100;
  if (!Number.isFinite(unit) || !Number.isFinite(quantity)) return NaN;
  const [amount, scale] = decimalRatio(Math.abs(unit));
  const [qty, qtyScale] = decimalRatio(Math.abs(quantity));
  const denominator = scale * qtyScale;
  const rounded = Number((amount * qty * BigInt(100) + denominator / BigInt(2)) / denominator);
  return rounded === 0 ? 0 : Math.sign(unit) * Math.sign(quantity) * rounded / 100;
}
