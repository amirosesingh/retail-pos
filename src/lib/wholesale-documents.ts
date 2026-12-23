import type { Transfer } from "@/core/types/pos-types";

export type ClusterMode = "internal" | "wholesale";
export type PriceMode = "price" | "discount";
export type ClusterRule = { from: string; to: string; mode: ClusterMode };
export type WholesaleSource = {
  id: string; name: string; cluster: string; address?: string; phone?: string;
};
export type QuotedProduct = {
  id: string; name: string; sku: string; barcode: string; retail: number;
};
export type PriceEntry = { method: PriceMode; value: string };
export type CardMachine = { id: string; name: string; bankName: string; acceptedCards: string[] };
export type Collection = { amount: number; method: "cash" | "bank" | "card"; reference: string;
  accountId?: string; cardType?: string; machine?: string };
export type InvoiceEntry = PriceEntry & { productId: string; quantity: number; retail?: number };
export type QuotedLine = InvoiceEntry & { product: QuotedProduct; unit: number; amount: number };
export type Shipment = {
  issued?: WholesaleDocument; id: string; reference: string; origin: WholesaleSource; destination: WholesaleSource;
  at: string; lines: { productId: string; quantity: number; product?: QuotedProduct }[];
};
export const termLabels = { credit: "On credit", delivery: "Pay on delivery", now: "Pay now" };
export type CustomerTerms = "credit" | "delivery" | "now";
export type CustomerProfile = { name: string; address: string; phone: string };
export type WholesaleCustomer = CustomerProfile & { id: string; source: string; outstanding: number; open: number };
export type WholesaleAccounts = {
  search: (query: string, offset: number) => Promise<WholesaleCustomer[]>;
  create: (id: string, profile: CustomerProfile) => Promise<WholesaleCustomer>;
  statement: (id: string, offset: number) => Promise<{ customer: WholesaleCustomer; documents: WholesaleDocument[] }>;
};
export type InvoiceDraft = {
  customerId?: string; terms?: CustomerTerms;
  operationId: string; originId: string; customer: string; address: string;
  shipmentId?: string; mode: ClusterMode; entries: InvoiceEntry[]; description?: string;
  payment?: Collection; defaultMode?: ClusterMode | null;
};
export type WholesaleDocument = {
  customerId?: string; terms?: CustomerTerms;
  id: string; reference: string; delivery: string; origin: WholesaleSource; customer: string;
  address: string; shipmentRef?: string; mode: ClusterMode; issuedAt: string; operator: string;
  lines: QuotedLine[]; total: number; shipmentId?: string; description?: string;
  collections?: (Collection & { id: string; operator: string; at: string })[];
  destinationId?: string;
};

// All currency is in integer cents. A percentage is stored in hundredths of a percent.
export function hundredths(text: string): number | null {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!match) return null;
  const result = Number(match[1] + (match[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(result) ? result : null;
}

/** Empty is an unfinished quantity. Keep invalid input out of the draft. */
export function draftUnits(text: string, maxDigits: 6 | 8): number | null {
  if (text === "") return 0;
  if (text.length > maxDigits || /[^0-9]/.test(text)) return null;
  return Number(text);
}

export function unitPrice(retail: number, entry: PriceEntry): number | null {
  const value = hundredths(entry.value);
  if (value === null || !Number.isSafeInteger(retail) || retail < 0) return null;
  if (entry.method === "price") return value;
  if (entry.method !== "discount" || value > 10000 || !Number.isSafeInteger(retail * 10000 + 5000)) return null;
  // Round once at the unit, so the printed unit price times quantity always reconciles.
  return Math.floor((retail * (10000 - value) + 5000) / 10000);
}

export function priceEntries(entries: InvoiceEntry[], products: ReadonlyMap<string, QuotedProduct>) {
  let total = 0;
  const seen = new Set<string>();
  if (!entries.length) throw new Error("Add at least one product.");
  const lines: QuotedLine[] = entries.map(entry => {
    const product = products.get(entry.productId);
    if (!product || seen.has(entry.productId)) throw new Error("Check missing or duplicate products.");
    seen.add(entry.productId);
    const unit = unitPrice(product.retail, entry);
    if (unit === null) throw new Error("Enter a valid price or a discount between 0 and 100% for " + product.name + ".");
    if (!Number.isSafeInteger(entry.quantity) || entry.quantity <= 0)
      throw new Error("Enter a positive whole quantity for " + product.name + ".");
    const amount = unit * entry.quantity;
    total += amount;
    if (!Number.isSafeInteger(total)) throw new Error("The invoice amount is too large.");
    return { ...entry, product: { ...product }, unit, amount };
  });
  return { lines, total };
}

export function pairMode(rules: readonly ClusterRule[], from: string, to: string) {
  if (!from || !to || from === to) return undefined;
  return rules.find(rule => rule.from === from && rule.to === to)?.mode;
}

/** A planned movement, request or arrival alone is never a second dispatch. */
export function crossClusterShipment(t: Transfer, stores: ReadonlyMap<string, WholesaleSource>): Shipment | null {
  const origin = stores.get(t.fromStoreId);
  const destination = stores.get(t.toStoreId);
  if (!origin?.cluster || !destination?.cluster || origin.cluster === destination.cluster ||
      t.kind !== "transfer" || !t.dispatchedAt ||
      !["dispatched", "received", "completed", "completed_with_discrepancy"].includes(t.status)) return null;
  const lines: Shipment["lines"] = [];
  for (const item of t.items) {
    const quantity = item.dispatchedQty;
    if (quantity === undefined || !Number.isSafeInteger(quantity) || quantity < 0) return null;
    if (quantity > 0) lines.push({ productId: item.productId, quantity });
  }
  return lines.length ? { id: t.id, reference: t.ref, origin, destination, at: t.dispatchedAt, lines } : null;
}

export function checkShipment(draft: InvoiceDraft, shipment: Shipment | undefined, rules: ClusterRule[]) {
  if (!draft.shipmentId) {
    if (draft.mode !== "wholesale") throw new Error("Internal invoices need a dispatch.");
    return;
  }
  if (!shipment || draft.shipmentId !== shipment.id || draft.originId !== shipment.origin.id ||
      draft.customer !== shipment.destination.name ||
      (pairMode(rules, shipment.origin.cluster, shipment.destination.cluster) ?? null) !==
        (draft.defaultMode === undefined ? draft.mode : draft.defaultMode))
    throw new Error("Check the dispatch and the current cluster rule.");
  const quantities = new Map(shipment.lines.map(line => [line.productId, line.quantity]));
  if (quantities.size !== shipment.lines.length || draft.entries.length !== quantities.size ||
      new Set(draft.entries.map(line => line.productId)).size !== quantities.size ||
      draft.entries.some(line => line.quantity !== quantities.get(line.productId)))
    throw new Error("Invoice quantities must match the dispatched products.");
}

export type WholesaleWorkspaceData = {
  accounts?: WholesaleAccounts;
  demo?: boolean;
  machines?: CardMachine[];
  report?: { sales: number; collected: number; outstanding: number; payable: number };
  page?: { index: number; more: boolean; search: string; change: (index: number, query: string) => void };
  mayEditRules?: boolean;
  searchProducts?: (query: string) => Promise<(QuotedProduct & { available: number })[]>;
  collect?: (id: string, operationId: string, payment: Collection) => Promise<WholesaleDocument>;
  sources: WholesaleSource[];
  clusters: { id: string; name: string }[];
  products: (originId: string) => (QuotedProduct & { available: number })[];
  shipments: Shipment[];
  rules: ClusterRule[];
  documents: WholesaleDocument[];
  saveRule: (rule: ClusterRule) => Promise<void>;
  issue: (draft: InvoiceDraft) => Promise<WholesaleDocument>;
};

export function applyPricing(entries: InvoiceEntry[], price: PriceEntry, selected?: ReadonlySet<string>) {
  if (unitPrice(0, price) === null) throw new Error("Check the price or discount.");
  if (selected && !entries.some(line => selected.has(line.productId))) throw new Error("Select one or more items.");
  return entries.map(line => !selected || selected.has(line.productId)
    ? { ...line, method: price.method, value: price.value.trim() } : line);
}

export function dispatchDraft(shipment: Shipment, rules: ClusterRule[]): InvoiceDraft | undefined {
  const mode = pairMode(rules, shipment.origin.cluster, shipment.destination.cluster);
  if (!mode) return;
  return {
    operationId: "dispatch-" + shipment.id, shipmentId: shipment.id, mode, defaultMode: mode,
    originId: shipment.origin.id, customer: shipment.destination.name,
    address: shipment.destination.address ?? "",
    entries: shipment.lines.map(({ productId, quantity }) => ({ productId, quantity, method: "discount", value: "0" })),
  };
}

export function outstanding(doc: WholesaleDocument) {
  if (doc.mode === "internal") return 0;
  return doc.total - (doc.collections ?? []).reduce((sum, row) => sum + row.amount, 0);
}

export function validateCollection(payment: Collection, balance: number) {
  if (!Number.isSafeInteger(payment.amount) || payment.amount <= 0 || payment.amount > balance)
    throw new Error("Enter an amount within the outstanding balance.");
  if (payment.method !== "cash" && payment.method !== "bank" && payment.method !== "card")
    throw new Error("Choose a valid payment method.");
  if (payment.method !== "cash" && !payment.reference.trim())
    throw new Error("Enter the payment reference.");
  if (payment.method === "card" && !payment.accountId) throw new Error("Choose a card machine.");
}

/** Build a document snapshot without posting a sale, payment or stock adjustment. */
export function quoteDocument(data: Pick<WholesaleWorkspaceData, "sources" | "shipments" | "rules" | "products">,
  draft: InvoiceDraft, stamp: Pick<WholesaleDocument, "reference" | "delivery" | "issuedAt" | "operator">): WholesaleDocument {
  const origin = data.sources.find(item => item.id === draft.originId);
  if (!origin || !draft.customer.trim()) throw new Error("Choose a source and enter the customer.");
  const shipment = data.shipments.find(item => item.id === draft.shipmentId);
  checkShipment(draft, shipment, data.rules);
  const products = new Map(data.products(origin.id).map(product => [product.id, product]));
  const quote = priceEntries(draft.entries, products);
  if (draft.payment) validateCollection(draft.payment, draft.mode === "internal" ? 0 : quote.total);
  if (!shipment) {
    for (const line of quote.lines) {
      const available = products.get(line.productId)?.available;
      if (available === undefined || !Number.isFinite(available) || line.quantity > available)
        throw new Error("Check available stock for " + line.product.name + ".");
    }
  }
  return {
    ...stamp, ...quote, id: draft.operationId, origin: { ...origin }, mode: draft.mode,
    shipmentId: shipment?.id, shipmentRef: shipment?.reference,
    destinationId: shipment?.destination.id,
    collections: draft.payment ? [{ ...draft.payment, id: draft.operationId, operator: stamp.operator, at: stamp.issuedAt }] : [],
    customer: draft.customer.trim(), address: draft.address.trim(), description: draft.description?.trim(),
  };
}
