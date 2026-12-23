import { r2, percentDiscount } from "./discount-math.mjs";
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
  const lineCents = snapshot.lines.map((line) => Math.round(line.lineTotal * 100));
  const totalCents = lineCents.reduce((sum, cents) => sum + cents, 0);
  const targetCents = Math.round(r2(snapshot.subtotal - snapshot.discount) * 100);
  if (!Number.isSafeInteger(totalCents) || !Number.isSafeInteger(targetCents)) return null;
  const netCents = Math.max(0, Math.min(targetCents, totalCents));
  // Round cumulative shares so every coupon cent is assigned exactly once.
  // Signed shares preserve the existing proportional treatment of exchange lines.
  let cumulative = 0;
  let assigned = 0;
  const payable = lineCents.map((cents) => {
    if (totalCents <= 0 || netCents === totalCents) return cents / 100;
    cumulative += cents;
    const throughLine = Math.round((cumulative / totalCents) * netCents);
    const share = throughLine - assigned;
    assigned = throughLine;
    return share / 100;
  });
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
    const floor = r2(r2(term.base - percentDiscount(term.base, term.limit)) * line.qty);
    const net = payable[term.index];
    const chosen = term.chosen ?? 0;
    if (!Number.isFinite(chosen) || chosen < 0 || chosen > 100) return null;
    if (chosen > term.limit && line.unitPrice > r2(term.base - percentDiscount(term.base, chosen)))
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
