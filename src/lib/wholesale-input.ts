import { z } from "zod";

const branch = z.string().trim().min(1).max(128);
const key = z.string().uuid();
const amount = z.number().int().min(1).max(999999999999);
const mode = z.enum(["internal", "wholesale"]);
const payment = z.object({
  amount, method: z.enum(["cash", "bank", "card"]), reference: z.string().trim().max(120),
  accountId: branch.optional(), cardType: branch.optional(),
}).strict().refine(row => row.method === "cash" || row.reference.length > 0, "Enter the payment reference.")
  .refine(row => row.method === "card" ? !!row.accountId : !row.accountId && !row.cardType);
const entry = z.object({
  productId: key, quantity: z.number().int().min(1).max(1000000),
  method: z.enum(["price", "discount"]), value: z.string().trim().regex(/^\d{1,10}(\.\d{1,2})?$/),
  retail: z.number().int().min(0).max(999999999999),
}).strict().refine(row => row.method !== "discount" || Number(row.value) <= 100);
export const wholesaleCommand = z.discriminatedUnion("action", [
  z.object({ action: z.literal("load"), source: branch, offset: z.number().int().min(0).max(1000000),
    query: z.string().trim().max(120) }).strict(),
  z.object({ action: z.literal("products"), source: branch, query: z.string().trim().min(1).max(120) }).strict(),
  z.object({ action: z.literal("rule"), source: branch, from: branch, to: branch, mode,
    previous: mode.nullable(), operationId: key }).strict(),
  z.object({ action: z.literal("collect"), source: branch, invoiceId: key, operationId: key, payment }).strict(),
  z.object({ action: z.literal("issue"), source: branch, operationId: key, shipmentId: key.optional(),
    mode, defaultMode: mode.nullable().optional(), customer: z.string().trim().min(1).max(180),
    address: z.string().trim().max(500), description: z.string().trim().max(500),
    payment: payment.optional(), entries: z.array(entry).min(1).max(500) }).strict(),
]);
// The offline signed protocol stays strict. Customer accounts are online only.
const terms = z.enum(["credit", "delivery", "now"]);
const webCommand = z.union([wholesaleCommand,
  z.object({ action: z.literal("customers"), source: branch, query: z.string().trim().max(120),
    offset: z.number().int().min(0).max(1000000) }).strict(),
  z.object({ action: z.literal("statement"), source: branch, customerId: key,
    offset: z.number().int().min(0).max(1000000) }).strict(),
  z.object({ action: z.literal("customer"), source: branch, operationId: key, name: z.string().trim().min(1).max(180),
    phone: z.string().trim().max(60), address: z.string().trim().max(500) }).strict(),
  z.object({ action: z.literal("accountIssue"), source: branch, operationId: key, customerId: key.optional(), terms,
    mode: z.literal("wholesale"), customer: z.string().trim().min(1).max(180),
    address: z.string().trim().max(500), description: z.string().trim().max(500),
    payment: payment.optional(), entries: z.array(entry).min(1).max(500) }).strict(),
]);
export type WholesaleCommand = z.infer<typeof webCommand>;
export { webCommand };
export const wholesaleRequest = z.object({
  sessionToken: z.string().min(10).max(400).optional(),
  accessToken: z.string().max(4000).optional(),
  terminalToken: z.string().max(200).optional(),
  cashierToken: z.string().max(2000).optional(),
  deviceBindingProof: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
  command: webCommand,
}).strict();
