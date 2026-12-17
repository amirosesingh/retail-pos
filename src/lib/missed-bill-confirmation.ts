import type { MissedBillInput } from "./missed-bill-input";
import { matchesDailyReceipt } from "./missed-bill-reference";

const cents = (value: unknown) => {
  if (typeof value !== "number" && !(typeof value === "string" && /^\d+(\.\d+)?$/.test(value)))
    return NaN;
  const scaled = Number(value) * 100;
  return Math.abs(scaled - Math.round(scaled)) < 0.000001 ? Math.round(scaled) : NaN;
};

/** A transport success is insufficient. Confirm the specific historical receipt returned by SQL. */
export function confirmedMissedBill(input: MissedBillInput, actor: string, response: unknown) {
  if (!response || typeof response !== "object") return false;
  const { saleId, receiptNo, sale, items } = response as Record<string, unknown>;
  const key = input.clientKey.toLowerCase();
  if (
    saleId !== key ||
    (input.checkoutVersion === 3
      ? !matchesDailyReceipt(receiptNo, input.receiptDay)
      : receiptNo !== "MB-" + key) ||
    !sale ||
    typeof sale !== "object" ||
    !Array.isArray(items) ||
    items.length !== input.items.length
  )
    return false;
  const saved = sale as Record<string, unknown>;
  if (
    saved.id !== key ||
    (input.checkoutVersion === 3 && saved.client_transaction_id !== "missed:" + key) ||
    saved.store_id !== input.storeId ||
    saved.cashier_id !== input.cashierId ||
    saved.bill_number !== receiptNo ||
    saved.created_by !== actor ||
    saved.shift_id !== null ||
    Date.parse(String(saved.created_at)) !== Date.parse(input.occurredAt)
  )
    return false;
  const total = input.items.reduce(
    (sum, i) =>
      sum + cents(i.unitPrice) * i.quantity - cents(i.discountAmount) + cents(i.taxAmount),
    0,
  );
  const cash = input.payments.find((p) => p.method === "cash");
  const change = cash ? cents(cash.cashTendered) - cents(cash.amount) : 0;
  if (
    total !== cents(saved.total_amount) ||
    change !== cents(saved.change_amount) ||
    total + change !== cents(saved.paid_amount) ||
    total !== input.payments.reduce((sum, p) => sum + cents(p.amount), 0)
  )
    return false;
  const lines = new Map(items.map((item) => [item?.product_id, item]));
  if (
    !input.items.every((i) => {
      const line = lines.get(i.productId.toLowerCase());
      return (
        line?.sale_id === key &&
        Number(line.quantity) === i.quantity &&
        cents(line.unit_price) === cents(i.unitPrice) &&
        cents(line.unit_cost) === cents(i.unitCost) &&
        Math.round(Number(line.discount_amount) * i.quantity * 100) === cents(i.discountAmount) &&
        Math.round(
          (cents(i.unitPrice) * i.quantity - cents(i.discountAmount)) * Number(line.tax_rate),
        ) === cents(i.taxAmount)
      );
    })
  )
    return false;
  const payments = saved.payments;
  return (
    Array.isArray(payments) &&
    payments.length === input.payments.length &&
    input.payments.every((p, i) => {
      const row = payments[i];
      return (
        row?.method === p.method &&
        cents(row.amount) === cents(p.amount) &&
        row.accountId === p.accountId &&
        row.bankName === p.bankName &&
        row.referenceNote === p.cardType &&
        row.reference === p.reference
      );
    })
  );
}
