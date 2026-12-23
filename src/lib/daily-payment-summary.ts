import { r2, type Payment, type Sale } from "@/core/types/pos-types";

/** A header-only bill can prove payment through its recorded tender, never its total due. */
export function recordedTenders(sale: Sale): Payment[] {
  if (sale.payments?.length) return sale.payments;
  if (sale.paymentMethodMissing || !sale.method || !Number.isFinite(sale.paid)) return [];
  return [{ id: sale.id, method: sale.method, amount: sale.paid }];
}

export function receivedAmount(payments: Payment[]) {
  return r2(payments.reduce((sum, payment) => sum + payment.amount, 0));
}

/** Keep saved method and machine information. Some till versions already saved net cash. */
export function retainedTenders(sale: Sale, payments: Payment[]) {
  const entered = payments.reduce((sum, payment) => sum + (Number(payment.amount) || 0), 0);
  let change = Math.min(Math.max(0, sale.change || 0), Math.max(0, entered - sale.total));
  return payments.map(payment => {
    const amount = Number(payment.amount) || 0;
    const returned = payment.method === "cash" ? Math.min(Math.max(0, amount), change) : 0;
    change -= returned;
    return { ...payment, amount: amount - returned };
  });
}

/** Retained tender amounts: cash change is not revenue. */
export function dailyPaymentSummary(sales: Sale[]) {
  const totals = new Map<string, number>();
  for (const sale of sales) {
    if (sale.refunded) continue;
    const payments = recordedTenders(sale);
    for (const payment of retainedTenders(sale, payments)) {
      totals.set(payment.method, (totals.get(payment.method) ?? 0) + payment.amount);
    }
  }
  return [...totals]
    .map(([method, amount]) => ({ method, amount: Math.round(amount * 100) / 100 }))
    .filter((payment) => payment.amount > 0);
}
