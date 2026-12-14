import { lineDiscountTotal, r2 } from "@/core/types/pos-types";
import { ticketDiscountApprovalPercent, type TicketDiscount } from "@/lib/authorization";
import type { TicketSnapshot } from "@/lib/ticket-snapshot";

export function net(entry: TicketDiscount) {
  return r2(
    entry.price * entry.qty -
      lineDiscountTotal({
        price: entry.price,
        qty: entry.qty,
        discount: entry.value,
        discountType: entry.type,
        couponDiscount: r2(Math.max(0, entry.price - entry.base) * entry.qty),
      }),
  );
}

// A changed item grant changes the base of the bill discount. Use the same
// authority calculation as the decision writer. Never guess an old bill's total.
export function previewDecision(
  requested: TicketDiscount[],
  draft: Record<number, string>,
  ticket?: TicketSnapshot | null,
) {
  const grants = requested.map((entry) => ({
    ...entry,
    value:
      draft[entry.index] == null
        ? entry.value
        : draft[entry.index].trim() === ""
          ? NaN
          : Number(draft[entry.index]),
  }));
  if (
    grants.some((g, i) => !Number.isFinite(g.value) || g.value < 0 || g.value > requested[i].value)
  )
    return null;
  const highest = ticketDiscountApprovalPercent(grants, requested);
  const bill = grants.find((g) => g.index < 0);
  const restored = grants.reduce(
    (change, g, i) => (g.index < 0 ? change : change + net(g) - net(requested[i])),
    0,
  );
  const base = bill ? r2(bill.base + restored) : null;
  const billSaving =
    bill && base !== null
      ? lineDiscountTotal({ price: base, qty: 1, discount: bill.value, discountType: bill.type })
      : 0;
  const linesMatch =
    ticket &&
    ticket.lines.length > 0 &&
    ticket.lines.every((line, index) => {
      const item = requested.find((g) => g.index === index);
      return (
        line.qty > 0 &&
        line.unitPrice >= 0 &&
        (!item ||
          (item.qty === line.qty && item.price === line.unitPrice && net(item) === line.lineTotal))
      );
    }) &&
    grants.every((g) => g.index < 0 || !!ticket.lines[g.index]);
  let totals = null;
  if (ticket && linesMatch && !ticket.tax && !ticket.serviceCharge && !ticket.promoDiscount) {
    const beforeBill = r2(ticket.lines.reduce((sum, line) => sum + line.lineTotal, 0));
    const originalBill = requested.find((g) => g.index < 0);
    const originalSaving = originalBill
      ? lineDiscountTotal({
          price: beforeBill,
          qty: 1,
          discount: originalBill.value,
          discountType: originalBill.type,
        })
      : 0;
    const gross = r2(ticket.lines.reduce((sum, line) => sum + line.unitPrice * line.qty, 0));
    if (
      gross === ticket.subtotal &&
      (!bill || bill.base === beforeBill) &&
      r2(beforeBill - originalSaving) === ticket.total
    ) {
      const total = r2(beforeBill + restored - billSaving);
      totals = { gross, saving: r2(gross - total), total };
    }
  }
  return { grants, highest, billSaving, totals };
}
