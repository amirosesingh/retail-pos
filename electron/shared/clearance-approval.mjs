import { r2 } from "./discount-math.mjs";
import { snapshotManualDiscountPercent } from "./approval-ticket.mjs";

// Use the same pre-tax bill discount allocation as cartTotals. The final
// payment-method rounding adjustment is deliberately outside this calculation.
export function clearanceBreaches(snapshot, terms) {
  if (
    !snapshot ||
    !Array.isArray(terms) ||
    !Array.isArray(snapshot.lines) ||
    ![snapshot.subtotal, snapshot.discount].every(Number.isFinite)
  )
    return null;
  const afterLines = r2(snapshot.lines.reduce((sum, line) => sum + line.lineTotal, 0));
  if (!Number.isFinite(afterLines)) return null;
  const ratio =
    afterLines > 0
      ? Math.min(1, Math.max(0, r2(snapshot.subtotal - snapshot.discount) / afterLines))
      : 1;
  const seen = new Set();
  const breaches = [];
  for (const term of terms) {
    if (
      !term ||
      !Number.isInteger(term.index) ||
      seen.has(term.index) ||
      !Number.isFinite(term.base) ||
      term.base <= 0 ||
      !Number.isFinite(term.limit) ||
      term.limit <= 0 ||
      term.limit > 100 ||
      !term.campaign ||
      !term.revision
    )
      return null;
    const line = snapshot.lines[term.index];
    if (!line || line.sku !== term.sku || !(line.qty > 0)) return null;
    seen.add(term.index);
    const gross = r2(term.base * line.qty);
    const floor = r2(r2(term.base - r2((term.base * term.limit) / 100)) * line.qty);
    const net = r2(line.lineTotal * ratio);
    const chosen = term.chosen ?? 0;
    if (!Number.isFinite(chosen) || chosen < 0 || chosen > 100) return null;
    if (chosen > term.limit && line.unitPrice > r2(term.base - r2((term.base * chosen) / 100)))
      return null;
    if ((net < floor || chosen > term.limit) && gross > 0) {
      const percent = Math.min(
        100,
        Math.ceil((Math.round((gross - net) * 100) * 10000) / Math.round(gross * 100)) / 100,
      );
      breaches.push({ index: term.index, limit: term.limit, percent: Math.max(chosen, percent) });
    }
  }
  return breaches;
}

export function clearanceApprovalPercent(snapshot, serializedTerms) {
  if (typeof serializedTerms !== "string") return null;
  let terms;
  try {
    terms = JSON.parse(serializedTerms);
  } catch {
    return null;
  }
  const breaches = clearanceBreaches(snapshot, terms);
  if (!breaches?.length) return null;
  const manual = snapshotManualDiscountPercent(snapshot);
  if (manual === null) return null;
  return Math.max(manual, ...breaches.map((line) => line.percent));
}
