import type { MissedBillInput, MissedBillOptions } from "./missed-bill-input";
import { cardMachineLabel } from "./card-machines";

export type Method = MissedBillInput["payments"][number]["method"];
export type LateTender = {
  method: Method | "split" | "";
  paid: Partial<Record<Method, string>>;
  references: Partial<Record<Method, string>>;
  accountId: string;
  cardType: string;
};

export const emptyTender = (method: LateTender["method"] = ""): LateTender => ({
  method,
  paid: {},
  references: {},
  accountId: "",
  cardType: "",
});

export function billCents(raw: string): number | null {
  const value = raw.trim();
  if (!/^(?:\d+|\d*\.\d{1,2})$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return cents <= 10_000_000_000 ? cents : null;
}

export function missedPayments(total: number, tender: LateTender, settings?: MissedBillOptions) {
  const payments: MissedBillInput["payments"] = [];
  const fail = (error: string, remaining = 0) => ({
    error,
    remaining,
    change: 0,
    kept: 0,
    payments: [] as typeof payments,
  });
  if (!settings) return fail("Load verified payment settings before continuing.");
  if (!tender.method || !total) return fail("Choose the original payment method.");
  let nonCash = 0,
    cash = 0,
    error = "";
  for (const [code, raw] of Object.entries(tender.paid)) {
    if (!raw?.trim()) continue;
    const cents = billCents(raw);
    if (cents === null) return fail("Enter a non-negative amount with up to two decimal places.");
    if (!cents) continue;
    const type = settings.methods.find((t) => t.code === code);
    if (!type || (tender.method !== "split" && tender.method !== code))
      return fail("Payment settings changed. Select the payment method again.");
    const method = type.code;
    const reference = tender.references[method]?.trim();
    if (type.requiresReference && !reference)
      error ||= "Enter the original reference for " + type.name + ".";
    const payment: (typeof payments)[number] = {
      method,
      amount: cents / 100,
      ...(reference ? { reference } : {}),
    };
    if (method === "cash") {
      cash = cents;
      payment.cashTendered = cents / 100;
    } else {
      nonCash += cents;
      if (method === "card") {
        const machine = settings.machines.find((m) => m.id === tender.accountId);
        if (!machine) error ||= "Select an active card machine for this branch.";
        else {
          payment.accountId = machine.id;
          payment.bankName = cardMachineLabel({ ...machine, active: true, type: "card_machine" });
          if (machine.acceptedCards.length) {
            if (!machine.acceptedCards.includes(tender.cardType))
              error ||= "Select a configured card type.";
            else payment.cardType = tender.cardType;
          }
        }
      }
    }
    payments.push(payment);
  }
  if (nonCash > total || (nonCash === total && cash))
    return fail("Non-cash payments already cover or exceed the bill. Check the amounts.");
  if (total > nonCash + cash) return fail("Payment is short.", total - nonCash - cash);
  if (tender.method === "split" && payments.length < 2)
    return fail("Choose two or more payments for a split bill.");
  const change = nonCash + cash - total;
  const cashRow = payments.find((p) => p.method === "cash");
  if (cashRow) cashRow.amount = (cash - change) / 100;
  return { error, change, remaining: 0, kept: cash - change, payments };
}

export type HistoricalLine = {
  productId: string;
  name: string;
  sku: string;
  quantity: string;
  unitPrice: string;
  unitCost: string;
  discountAmount: string;
  taxAmount: string;
};
export function lineCents(line: HistoricalLine) {
  const [price, cost, discount, tax] = [
    line.unitPrice,
    line.unitCost,
    line.discountAmount,
    line.taxAmount,
  ].map(billCents);
  if (
    !/^[1-9]\d{0,5}$/.test(line.quantity) ||
    +line.quantity > 100000 ||
    price == null ||
    cost == null ||
    discount == null ||
    tax == null
  )
    return null;
  const base = price * Number(line.quantity) - discount;
  return base < 0 || (!base && tax) ? null : base + tax;
}
