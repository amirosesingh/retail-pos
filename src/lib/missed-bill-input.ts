import { z } from "zod";

const money = z
  .number()
  .finite()
  .nonnegative()
  .max(100000000)
  .refine(
    (value) => Math.abs(value * 100 - Math.round(value * 100)) < 0.000001,
    "Use at most two decimal places",
  );
export const missedBillCashiersInput = z.object({
  sessionToken: z.string().min(10).max(400).optional(),
  accessToken: z.string().max(4000).optional(),
  terminalToken: z.string().max(200).optional(),
  cashierToken: z.string().max(2000).optional(),
  deviceBindingProof: z
    .string()
    .regex(/^[a-f0-9]{64}$/i)
    .optional(),
  storeId: z.string().trim().min(1).max(128),
});
export type MissedBillCashier = { userId: string; name: string };
export const missedBillAuditInput = missedBillCashiersInput.extend({ saleId: z.string().uuid() });
const historicalMethod = z.enum(["cash", "card", "bank_transfer", "wallet"]);
export const missedBillOptionsInput = missedBillCashiersInput.extend({
  day: z
    .object({
      start: z.string().datetime(),
      end: z.string().datetime(),
      amount: money.refine((value) => value > 0),
      items: z.array(z.object({
        productId: z.string().uuid(),
        quantity: z.number().int().min(1).max(100000),
      })).min(1).max(500),
    })
    .optional(),
});
export const missedBillOptions = z.object({
  version: z.literal(2),
  dailyNumbers: z.boolean().optional(),
  storeId: z.string().min(1),
  machines: z.array(
    z.object({
      id: z.string().min(1),
      name: z.string().min(1),
      bankName: z.string(),
      acceptedCards: z.array(z.string().min(1)),
    }),
  ),
  methods: z.array(
    z.object({ code: historicalMethod, name: z.string().min(1), requiresReference: z.boolean() }),
  ),
  matchCount: z.number().int().nonnegative().optional(),
  reviewKey: z.string().regex(/^[a-f0-9]{64}$/).nullable().optional(),
  matches: z.array(
    z.object({ billNumber: z.string().optional(), time: z.string().datetime({ offset: true }), method: z.string().nullable() }),
  ),
});
export type MissedBillOptions = z.infer<typeof missedBillOptions>;
const receivedPayment = z
  .object({
    method: historicalMethod,
    amount: money.refine((value) => value > 0),
    accountId: z.string().trim().min(1).max(128).optional(),
    bankName: z.string().trim().min(1).max(500).optional(),
    cardType: z.string().min(1).max(256).optional(),
    cashTendered: money.optional(),
    reference: z.string().trim().min(1).max(128).optional(),
  })
  .strict();
export const missedBillInput = z
  .object({
    checkoutVersion: z.union([z.literal(2), z.literal(3)]).optional(),
    receiptZone: z.string().min(1).max(80).optional(),
    receiptDay: z
      .string()
      .regex(/^\d{8}$/)
      .optional(),
    sessionToken: z.string().min(10).optional(),
    accessToken: z.string().optional(),
    terminalToken: z.string().optional(),
    cashierToken: z.string().optional(),
    deviceBindingProof: z
      .string()
      .regex(/^[a-f0-9]{64}$/i)
      .optional(),
    storeId: z.string().trim().min(1).max(128),
    clientKey: z.string().uuid(),
    separateSaleKey: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    originalReference: z.string().trim().max(128),
    occurredAt: z.string().datetime({ offset: true }),
    cashierId: z.string().trim().min(1).max(64),
    originalShiftId: z.string().uuid().nullable(),
    reason: z.string().trim().min(3).max(500),
    stockHandling: z.enum(["deduct", "already_corrected"]),
    stockReason: z.string().trim().min(3).max(500),
    items: z
      .array(
        z
          .object({
            productId: z.string().uuid(),
            quantity: z.number().int().min(1).max(100000),
            unitPrice: money,
            unitCost: money,
            discountAmount: money,
            taxAmount: money,
          })
          .refine(
            (item) => item.discountAmount <= item.unitPrice * item.quantity,
            "Discount exceeds line amount",
          ),
      )
      .min(1)
      .max(500),
    payments: z.array(receivedPayment).min(1).max(20),
  })
  .refine((input) => {
    if (input.checkoutVersion === 3) {
      if (!input.receiptDay || !input.receiptZone) return false;
      try {
        const parts = new Intl.DateTimeFormat("en-CA", {
          timeZone: input.receiptZone,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).formatToParts(new Date(input.occurredAt));
        if (
          ["year", "month", "day"].map((k) => parts.find((p) => p.type === k)?.value).join("") !==
          input.receiptDay
        )
          return false;
      } catch {
        return false;
      }
    } else if (input.receiptDay || input.receiptZone || input.separateSaleKey) return false;
    if (!input.checkoutVersion) return input.payments.every((p) => Object.keys(p).length === 2);
    return (
      new Set(input.payments.map((p) => p.method)).size === input.payments.length &&
      input.payments.every((p) => {
        if (p.method !== "cash" && p.cashTendered != null) return false;
        if (p.method !== "card" && (p.accountId || p.bankName || p.cardType)) return false;
        if (p.method === "cash") return p.cashTendered != null && p.cashTendered >= p.amount;
        if (p.method === "card") return Boolean(p.accountId && p.bankName);
        return p.method !== "bank_transfer" || Boolean(p.reference);
      })
    );
  }, "Check the original payment details")
  .refine(
    (input) =>
      new Set(input.items.map((item) => item.productId.toLowerCase())).size === input.items.length,
    "Combine duplicate products into one line",
  );
export type MissedBillInput = z.infer<typeof missedBillInput>;
