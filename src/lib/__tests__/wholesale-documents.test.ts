import { describe, expect, it } from "vitest";
import type { Transfer } from "@/core/types/pos-types";
import {
  applyPricing, draftUnits, checkShipment, crossClusterShipment, dispatchDraft, hundredths, pairMode,
  priceEntries, quoteDocument, unitPrice, type ClusterRule, type InvoiceDraft, type InvoiceEntry,
} from "../wholesale-documents";

const from = { id: "A", name: "Central warehouse", cluster: "north" };
const to = { id: "B", name: "Town", cluster: "west" };
const stores = new Map([[from.id, from], [to.id, to]]);
const transfer: Transfer = {
  id: "move", ref: "TR-1", kind: "transfer", fromStoreId: "A", toStoreId: "B",
  createdBy: "demo", createdAt: "2026-09-01T14:00:00Z", updatedAt: "2026-09-01T15:00:00Z",
  status: "dispatched", dispatchedAt: "2026-09-01T15:00:00Z", note: "Route 5",
  items: [{ productId: "a", qty: 5, dispatchedQty: 3 }, { productId: "b", qty: 1, dispatchedQty: 0 }],
};
const product = { id: "a", retail: 1099, name: "Bag", sku: "XX", barcode: "00011", available: 2 };
const rules: ClusterRule[] = [{ from: "north", to: "west", mode: "internal" }];
const shipment = crossClusterShipment(transfer, stores)!;
const draft = dispatchDraft(shipment, rules)!;
const data = { products: () => [product], rules, sources: [from, to], shipments: [shipment] };
const stamp = { reference: "IT-1", delivery: "DO-1", issuedAt: transfer.updatedAt, operator: "Demo" };

describe("wholesale pricing", () => {
  it.each([6, 8] as const)("keeps cleared quantities unsavable and limits input to %i digits", limit => {
    const quantity = draftUnits("", limit);
    expect(quantity).toBe(0);
    expect(() => priceEntries([{productId:"a", quantity:quantity!, method:"price", value:"10"}],new Map([["a",product]]))).toThrow(/positive whole/);
    expect(draftUnits("000012",limit)).toBe(12);
    expect(draftUnits("9".repeat(limit),limit)).toBe(10 ** limit - 1);
    for(const invalid of ["2.5","1e2"," 1","-1","2\n","9".repeat(limit+1)]) expect(draftUnits(invalid,limit)).toBeNull();
  });
  it("rejects malformed amounts and discounts outside 0–100%", () => {
    for (const value of ["", "1.123", "-5", "10x", "1e3", "1,00", "123456789012345678"])
      expect(hundredths(value)).toBeNull();
    expect(unitPrice(200, { method: "discount", value: "100.01" })).toBeNull();
    expect(unitPrice(200, { method: "discount", value: "100" })).toBe(0);
  });
  it("applies a group discount to retail then overrides just one unit price", () => {
    const products = new Map([["a", product], ["b", { ...product, id: "b" }]]);
    const entries: InvoiceEntry[] = ["a","b"].map(productId => ({
      productId, quantity: 3, method: "price", value: "1.20",
    }));
    const all = applyPricing(entries, { method: "discount", value: "50" });
    const mixed = applyPricing(all, { method: "price", value: "4.10" }, new Set(["b"]));
    const quote = priceEntries(mixed, products);
    expect(quote.lines.map(line => line.unit)).toEqual([550, 410]);
    expect(quote.total).toBe(2880);
    expect(product.retail).toBe(1099);
    expect(entries[1].value).toBe("1.20");
    expect(() => applyPricing(entries, all[0], new Set())).toThrow(/Select/);
  });
  it("rejects unknown, duplicate, invalid quantities and excessive totals", () => {
    const line = draft.entries[0];
    const products = new Map([["a", product]]);
    expect(() => priceEntries([line, line], products)).toThrow(/duplicate/);
    expect(() => priceEntries([line], new Map())).toThrow(/missing/);
    for (const quantity of [0, 1.3, -2, Number.MAX_SAFE_INTEGER])
      expect(() => priceEntries([{ ...line, quantity }], products)).toThrow();
  });
});

describe("inter-cluster documents", () => {
  it("requires a directional rule and a known, dispatched inter-cluster transfer", () => {
    expect(pairMode(rules, "west", "north")).toBeUndefined();
    expect(dispatchDraft(shipment, [])).toBeUndefined();
    expect(dispatchDraft(shipment, [{ ...rules[0], mode: "wholesale" }])?.mode).toBe("wholesale");
    for (const patch of [{ kind: "request" }, { status: "approved" }, { dispatchedAt: undefined },
      { items: [{ productId: "a", qty: 1 }] }, { toStoreId: "missing" }, { toStoreId: "A" }])
      expect(crossClusterShipment({ ...transfer, ...patch } as Transfer, stores)).toBeNull();
  });
  it("locks the origin, customer, rule, products and exact dispatched units", () => {
    expect(shipment.lines).toEqual([{ productId: "a", quantity: 3 }]);
    for (const patch of [{ originId: "X" }, { customer: "X" }, { defaultMode: "wholesale" },
      { entries: [{ ...draft.entries[0], quantity: 5 }] }, { entries: [] }])
      expect(() => checkShipment({ ...draft, ...patch } as InvoiceDraft, shipment, rules)).toThrow();
    expect(() => checkShipment(draft, shipment, [])).toThrow();
    expect(() => checkShipment({ ...draft, mode: "wholesale" }, shipment, rules)).not.toThrow();
  });
  it("retains the dispatch link without requiring new stock or modifying the source", () => {
    const doc = quoteDocument(data, draft, stamp);
    expect(doc).toMatchObject({ shipmentId: "move", shipmentRef: "TR-1", total: 3297, mode: "internal" });
    expect(doc.lines[0].product).not.toBe(product);
    expect(product.available).toBe(2);
    expect(dispatchDraft(shipment, rules)?.operationId).toBe(draft.operationId);
  });
  it("checks direct customer orders against the dispatch source", () => {
    const sale: InvoiceDraft = { ...draft, shipmentId: undefined, mode: "wholesale" };
    expect(() => quoteDocument(data, sale, stamp)).toThrow(/available/);
    expect(() => quoteDocument(data, { ...sale, customer: " " }, stamp)).toThrow(/customer/);
    expect(() => quoteDocument(data, { ...sale, originId: "X" }, stamp)).toThrow(/source/);
    expect(quoteDocument(data, { ...sale, entries: [{ ...sale.entries[0], quantity: 2 }] }, stamp).total).toBe(2198);
  });
});
