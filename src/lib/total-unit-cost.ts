import { decimalRatio } from "@/core/pricing/decimal-cost";

/** Configured unit cost for catalog margin; stock valuation and recorded sales keep their own cost snapshots. */
export type UnitCostRule = { percent: number; amount: number };
export type TotalUnitCostSettings = {
  defaultRule: UnitCostRule;
  overrides: Record<string, UnitCostRule | null>;
};
export const emptyUnitCostSettings: TotalUnitCostSettings = { defaultRule: { percent: 0, amount: 0 }, overrides: {} };
export function validUnitCostRule(rule: UnitCostRule): boolean {
  return Number.isFinite(rule.percent) && rule.percent >= 0 && rule.percent <= 10000 &&
    Number.isFinite(rule.amount) && rule.amount >= 0 && rule.amount <= 100000000;
}
export function totalUnitCost(cost: number, id: string, settings: TotalUnitCostSettings = emptyUnitCostSettings): number | null {
  const rule = settings.overrides?.[id] ?? settings.defaultRule;
  if (!Number.isFinite(cost) || cost < 0 || !rule || !validUnitCostRule(rule)) return null;
  // The intermediate price can sit just below a half cent in binary
  // (e.g. 1.90 + 15%). Use integer cents and basis points on the hot path.
  const cents = cost * 100;
  const points = rule.percent * 100;
  const flat = rule.amount * 100;
  const scaled = cents * (10000 + points) + flat * 10000;
  if (Number.isSafeInteger(cents) && Number.isSafeInteger(points) && Number.isSafeInteger(flat) &&
      Number.isSafeInteger(scaled + 5000))
    return Math.floor((scaled + 5000) / 10000) / 100;
  // Keep extra decimal places on imported prices and charges until the
  // final rounding step. Do not silently pre-round to two decimal places.
  const [base, baseScale] = decimalRatio(cost);
  const [percent, percentScale] = decimalRatio(rule.percent);
  const [amount, amountScale] = decimalRatio(rule.amount);
  const numerator = base * (BigInt(100) * percentScale + percent) * amountScale
    + BigInt(100) * amount * baseScale * percentScale;
  const denominator = baseScale * percentScale * amountScale;
  const result = Number((numerator + denominator / BigInt(2)) / denominator);
  return Number.isSafeInteger(result) ? result / 100 : null;
}
export function updateUnitCostRules(settings: TotalUnitCostSettings, target: "default" | "selected" | "reset", ids: string[], rule: UnitCostRule): TotalUnitCostSettings {
  if (!validUnitCostRule(rule)) throw new Error("Enter a valid non-negative percentage and amount.");
  if (target === "default") return { ...settings, defaultRule: { ...rule } };
  const overrides = { ...settings.overrides };
  for (const id of ids) overrides[id] = target === "reset" ? null : { ...rule };
  return { ...settings, overrides };
}
