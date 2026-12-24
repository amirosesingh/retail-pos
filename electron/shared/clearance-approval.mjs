import { r2, percentDiscount } from "./discount-math.mjs";
import { snapshotManualDiscountPercent } from "./approval-ticket.mjs";

// Before decimal half-up, a binary half-cent could round the discount down.
// Only the higher historical unit price can match. Never permit an extra reduction.
export function matchesPreviousFixedPrice(base, limit, unitPrice) {
  const current = r2(base - percentDiscount(base, limit));
  const previous = r2(base - r2((base * limit) / 100));
  return unitPrice === previous && previous > current && previous === r2(current + 0.01);
}

// Use the same pre-tax bill discount allocation as cartTotals. The final
// payment-method rounding adjustment is deliberately outside this calculation.
export function clearanceBreaches(snapshot, terms, previousFixed) {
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
    // A coupon or manual discount must still be checked against the exact
    // price the previous client charged, even for a single additional cent.
    const unit = previousFixed?.has(term.index) ? line.unitPrice : r2(term.base - percentDiscount(term.base, term.limit));
    const floor = r2(unit * line.qty);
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

export function clearanceApprovalPercent(snapshot, serializedTerms, requestedAmount) {
  if (typeof serializedTerms !== "string") return null;
  let terms;
  try {
    terms = JSON.parse(serializedTerms);
  } catch {
    return null;
  }
  const breaches = clearanceBreaches(snapshot, terms);
  if (!breaches) return null;
  const manual = snapshotManualDiscountPercent(snapshot);
  if (manual === null) return null;
  const current = breaches.length ? Math.max(manual, ...breaches.map((line) => line.percent)) : null;
  if (current !== null && !(Number.isFinite(requestedAmount) && requestedAmount > current)) return current;
  // Old requests carry no version. Try only the stricter historical floor,
  // including when a different line already needs approval. The caller checks
  // the exact amount and checkout rechecks the actual offer against the bill.
  const previous = terms.filter((t) =>
    matchesPreviousFixedPrice(t.base, t.limit, snapshot.lines[t.index].unitPrice));
  if (!previous.length) return current;
  const prior = clearanceBreaches(snapshot, terms, new Set(previous.map((t) => t.index)));
  return prior?.length ? Math.max(manual, ...prior.map((line) => line.percent)) : current;
}
