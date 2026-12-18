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
export type InvoiceEntry = PriceEntry & { productId: string; quantity: number };
export type QuotedLine = InvoiceEntry & { product: QuotedProduct; unit: number; amount: number };
export type Shipment = {
  id: string; reference: string; origin: WholesaleSource; destination: WholesaleSource;
  at: string; lines: { productId: string; quantity: number }[];
};
export type InvoiceDraft = {
  operationId: string; originId: string; customer: string; address: string;
  shipmentId?: string; mode: ClusterMode; entries: InvoiceEntry[]; description?: string;
};
export type WholesaleDocument = {
  id: string; reference: string; delivery: string; origin: WholesaleSource; customer: string;
  address: string; shipmentRef?: string; mode: ClusterMode; issuedAt: string; operator: string;
  lines: QuotedLine[]; total: number; shipmentId?: string; description?: string;
};

// All currency is in integer cents. A percentage is stored in hundredths of a percent.
export function hundredths(text: string): number | null {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!match) return null;
  const result = Number(match[1] + (match[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(result) ? result : null;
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
      pairMode(rules, shipment.origin.cluster, shipment.destination.cluster) !== draft.mode)
    throw new Error("Check the dispatch and the current cluster rule.");
  const quantities = new Map(shipment.lines.map(line => [line.productId, line.quantity]));
  if (quantities.size !== shipment.lines.length || draft.entries.length !== quantities.size ||
      new Set(draft.entries.map(line => line.productId)).size !== quantities.size ||
      draft.entries.some(line => line.quantity !== quantities.get(line.productId)))
    throw new Error("Invoice quantities must match the dispatched products.");
}

export type WholesaleWorkspaceData = {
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
    operationId: "dispatch-" + shipment.id, shipmentId: shipment.id, mode,
    originId: shipment.origin.id, customer: shipment.destination.name,
    address: shipment.destination.address ?? "",
    entries: shipment.lines.map(line => ({ ...line, method: "discount", value: "0" })),
  };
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
    customer: draft.customer.trim(), address: draft.address.trim(), description: draft.description?.trim(),
  };
}
