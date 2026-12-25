/**
 * Checkout, end to end at the database boundary.
 *
 * A completed bill must land as one consistent set of rows (bill, lines,
 * tenders, stock movements, member points), and a retried attempt must never
 * bill the customer twice.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

const platform = vi.hoisted(() => ({ offlineFirst: false, localWriter: true, localAggregate: true }));
const live = vi.fn();
const localWrite = vi.fn();
const localAggregate = vi.fn();
const localQuery = vi.fn();
const localState = vi.fn();
const attemptRows = vi.fn(() => ({ data: [] as unknown[] | null, error: null as unknown }));

vi.mock("@/lib/sync-engine", () => ({
  runOpLive: (...a: unknown[]) => live(...a),
  drainOutbox: async () => {},
}));
vi.mock("@/platform-config/features", () => ({
  hasFeature: (name: string) => name === "offlineFirst" && platform.offlineFirst,
}));
vi.mock("@/core/local-db/local-db", () => ({
  localDb: () => ({
    query: (...a: unknown[]) => localQuery(...a),
    write: (...a: unknown[]) => localWrite(...a),
    writeBatch: platform.localWriter ? (...a: unknown[]) => localWrite(...a) : undefined,
    commitAggregate: platform.localAggregate ? (...a: unknown[]) => localAggregate(...a) : undefined,
    database: { getState: () => localState() },
  }),
  electronDb: () => null,
  readBranch: () => ({ branchId: null, branchName: null }),
}));
vi.mock("@/integrations/supabase/external-client", () => ({
  supabaseExternal: {
    from: () => ({
      select: () => ({ eq: () => ({ limit: () => attemptRows() }) }),
    }),
  },
}));

import {
  db,
  commitOps,
  receivingPriceOps,
  receivingCorrectionOps,
  type ReceivingInvoice,
} from "@/core/api/pos-db";
import { setPreferredDatabaseMode, setStartupOnlineMode } from "@/core/local-db/db-mode";
import type { Member, Product, Sale } from "@/core/types/pos-types";
import { itemSaleOffers, priceItemSales } from "../item-sales";
import { filteredSales, noExclusions, prepareSalesView } from "../filtered-sales";
import { reviewHiddenRows, readVisibility } from "../report-visibility";
import { resolveByBarcode } from "../product-lookup";
import { createSellingLookup } from "../register/product-search";
import { cancelBookingAuthoritative, collectBookingPayment, commitBookingHandover } from "../booking-collection";

const sale = (over: Partial<Sale> = {}): Sale =>
  ({
    id: "sale-1",
    clientTxnId: "txn-1",
    receiptNo: "B101-PC01-20260811-0001",
    storeId: "store-1",
    shiftId: "shift-1",
    lines: [
      { productId: "p1", name: "Racket", price: 100, qty: 1, taxRate: 0, discount: 0, cost: 60 },
    ],
    subtotal: 100,
    discount: 0,
    tax: 0,
    total: 100,
    paid: 100,
    change: 0,
    method: "cash",
    memberId: null,
    pointsEarned: 0,
    cashier: "Cashier",
    createdAt: new Date().toISOString(),
    ...over,
  }) as Sale;

const opsSent = () =>
  live.mock.calls.map(
    (c) =>
      c[1] as {
        kind: string;
        table: string;
        rows?: unknown[];
        args?: Record<string, unknown>;
      },
  );
const saleArgs = () => opsSent().find((o) => o.kind === "rpc" && o.table === "sales")?.args;

describe("checkout commit", () => {
  it.each(["Saving payment types", "Deleting payment type"])("routes %s through catalogue settings instead of checkout", async context => {
    platform.offlineFirst = true;
    localAggregate.mockResolvedValue({ ok: true });
    const op = context.startsWith("Deleting") ? { kind: "delete" as const, table: "payment_types", match: { id: "method" } }
      : { kind: "upsert" as const, table: "payment_types", rows: [{ id: "method", name: "Cash", type_code: "cash" }] };
    await expect(commitOps(context, [op])).resolves.toBe("local");
    expect(localAggregate).toHaveBeenCalledWith(expect.objectContaining({ kind: "general", operations: [op] }));
    expect(live).not.toHaveBeenCalled();
  });
  beforeEach(() => {
    platform.offlineFirst = false;
    platform.localWriter = true;
    platform.localAggregate = true;
    live.mockReset();
    localWrite.mockReset();
    localAggregate.mockReset();
    localQuery.mockReset();
    localState.mockReset().mockResolvedValue({ enabled: true, connected: true, state: "ready" });
    attemptRows.mockClear();
    attemptRows.mockReturnValue({ data: [], error: null });
    live.mockResolvedValue(undefined);
    localWrite.mockResolvedValue({ ok: true });
    localAggregate.mockResolvedValue({ ok: true });
    setPreferredDatabaseMode("online");
  });
  afterEach(() => setPreferredDatabaseMode("local"));

  it.each([null, {}, { enabled: true, connected: false }, { enabled: true, connected: true, tradingReady: false }])(
    "does not cloud-save when the configured native state is unavailable: %j", async state => {
      localState.mockResolvedValueOnce(state);
      await expect(commitOps("Saving product", [{ kind: "upsert", table: "products", rows: [{ id: "p1" }] }])).rejects.toMatchObject({
        code: state && "enabled" in state ? "ELOCAL_NOT_READY" : "ELOCAL_STATE_UNVERIFIED",
      });
      expect(localWrite).not.toHaveBeenCalled();
      expect(localAggregate).not.toHaveBeenCalled();
      expect(live).not.toHaveBeenCalled();
    },
  );
  it("does not retry a rejected native status or local commit through the cloud", async () => {
    const ops = [{ kind: "upsert" as const, table: "products", rows: [{ id: "p1" }] }];
    localState.mockRejectedValueOnce(new Error("Status unavailable"));
    await expect(commitOps("Saving product", ops)).rejects.toMatchObject({ code: "ELOCAL_STATE_UNVERIFIED" });
    expect(localAggregate).not.toHaveBeenCalled();
    localAggregate.mockResolvedValueOnce({ ok: false, error: "Local commit refused", code: "ELOCAL_COMMIT" });
    await expect(commitOps("Saving product", ops)).rejects.toMatchObject({ code: "ELOCAL_COMMIT" });
    expect(live).not.toHaveBeenCalled();
  });
  it("refuses a missing native writer rather than bypassing a ready local database", async () => {
    platform.localWriter = false;
    await expect(commitOps("Saving product", [{ kind: "upsert", table: "products", rows: [{ id: "p1" }] }]))
      .rejects.toMatchObject({ code: "ELOCAL_WRITER_UNAVAILABLE" });
    expect(live).not.toHaveBeenCalled();
    expect(localAggregate).not.toHaveBeenCalled();
  });
  it("requires the native aggregate writer for a booking payment", async () => {
    platform.localAggregate = false;
    await expect(commitOps("Saving booking payment", [{ kind: "insert", table: "booking_payments", rows: [{ id: "payment" }] }],
      undefined, { requireLocalAggregate: true })).rejects.toMatchObject({ code: "ELOCAL_WRITER_UNAVAILABLE" });
    expect(live).not.toHaveBeenCalled();
    expect(localWrite).not.toHaveBeenCalled();
  });
  it("retains the explicit SQL-disabled cloud route", async () => {
    localState.mockResolvedValueOnce({ enabled: false, connected: false, state: "disabled" });
    await expect(commitOps("Saving product", [{ kind: "upsert", table: "products", rows: [{ id: "p1" }] }])).resolves.toBe("cloud");
    expect(localAggregate).not.toHaveBeenCalled();
    expect(live).toHaveBeenCalledOnce();
  });

  it.each(["saved", "changed", "disconnected"] as const)(
    "uses one version-checked local booking payment aggregate when %s",
    async outcome => {
      platform.offlineFirst = true;
      setPreferredDatabaseMode("local");
      localQuery.mockResolvedValueOnce({
        ok: true,
        rows: [{ id: "booking-1", store_id: "store-1", total: 20, row_version: 4, status: "active" }],
      }).mockResolvedValueOnce({ ok: true, rows: [{ amount: 5 }] })
        .mockResolvedValueOnce({ ok: true, rows: [] });
      if (outcome === "changed") localAggregate.mockResolvedValueOnce({ ok: false, error: "BOOKING_CHANGED" });
      if (outcome === "disconnected") localState.mockResolvedValueOnce({ enabled: true, connected: false });

      const result = await collectBookingPayment({
        bookingId: "booking-1", amount: 10, method: "cash", clientPaymentId: "booking-payment-1", complete: false,
      });
      if (outcome === "disconnected") {
        expect(result).toMatchObject({ ok: false, error: expect.stringContaining("local SQL Server transaction") });
        expect(localAggregate).not.toHaveBeenCalled();
      } else {
        expect(localAggregate).toHaveBeenCalledExactlyOnceWith({
          kind: "payment", branchId: "store-1",
          operations: [
            expect.objectContaining({ kind: "insert", table: "booking_payments", rows: [
              expect.objectContaining({ booking_id: "booking-1", client_payment_id: "booking-payment-1", amount: 10 }),
            ] }),
            expect.objectContaining({
              kind: "update", table: "bookings", match: { id: "booking-1", row_version: 4 },
              requireMatch: true, values: expect.objectContaining({ paid: 15 }),
            }),
          ],
        });
        if (outcome === "saved") expect(result).toMatchObject({ ok: true, state: { settledPaid: 15 } });
        else expect(result).toMatchObject({ ok: false, error: expect.stringContaining("booking changed") });
      }
      expect(localWrite).not.toHaveBeenCalled();
      expect(live).not.toHaveBeenCalled();
    },
  );

  it("rejects a stale native booking cancellation that would retain an old balance", async () => {
    platform.offlineFirst = true;
    setPreferredDatabaseMode("local");
    localQuery.mockResolvedValueOnce({
      ok: true,
      rows: [{ id: "booking-1", store_id: "store-1", total: 20, row_version: 4, status: "active" }],
    }).mockResolvedValueOnce({ ok: true, rows: [{ amount: 5 }] });
    localAggregate.mockResolvedValueOnce({ ok: false, error: "BOOKING_CHANGED" });

    const result = await cancelBookingAuthoritative({
      bookingId: "booking-1", reason: "Customer request", moneyAction: "retained",
    });

    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("booking changed") });
    expect(localAggregate).toHaveBeenCalledExactlyOnceWith({
      kind: "booking", branchId: "store-1",
      operations: [expect.objectContaining({
        kind: "update", table: "bookings", match: { id: "booking-1", row_version: 4 }, requireMatch: true,
        values: expect.objectContaining({ paid: 5, status: "cancelled", cancel_money_action: "retained" }),
      })],
    });
    expect(localWrite).not.toHaveBeenCalled();
    expect(live).not.toHaveBeenCalled();
  });

  it("commits the booking tender, receipt and collected link in one native sale", async () => {
    platform.offlineFirst = true;
    setPreferredDatabaseMode("local");
    localQuery.mockResolvedValueOnce({
      ok: true,
      rows: [{ id: "booking-1", store_id: "store-1", total: 100, row_version: 4, status: "active" }],
    }).mockResolvedValueOnce({ ok: true, rows: [{ amount: 25 }] })
      .mockResolvedValueOnce({ ok: true, rows: [] });
    const prepared = sale();

    const receipt = await commitBookingHandover("booking-1", 80, prepared, [], null);

    expect(receipt).toMatchObject({ paid: 100, payment: { amount: 75, changeGiven: 5 }, sale: { change: 5 } });
    expect(localAggregate).toHaveBeenCalledExactlyOnceWith({
      kind: "sale", branchId: "store-1", operations: expect.arrayContaining([
        expect.objectContaining({ kind: "upsert", table: "sales", rows: [
          expect.objectContaining({ bill_number: prepared.receiptNo, change_amount: 5 }),
        ] }),
        expect.objectContaining({ kind: "insert", table: "booking_payments", rows: [
          expect.objectContaining({ booking_id: "booking-1", client_payment_id: prepared.clientTxnId, amount: 75 }),
        ] }),
        expect.objectContaining({
          kind: "update", table: "bookings", match: { id: "booking-1", row_version: 4, status: "active" },
          requireMatch: true, values: expect.objectContaining({ paid: 100, status: "collected", sale_receipt_no: prepared.receiptNo }),
        }),
      ]),
    });
    expect(localWrite).not.toHaveBeenCalled();
    expect(live).not.toHaveBeenCalled();
  });

  it("passes optional original arrival only with the receiving aggregate and leaves default business rows unchanged", async () => {
    const op={kind:"upsert" as const,table:"purchase_orders",rows:[{id:"11111111-1111-4111-8111-111111111111",store_id:"store-1",status:"posted"}]};
    const stockArrival={effectiveAt:"2026-11-06T00:00:00.1234567Z",reason:"Goods arrived before invoice entry"};
    await expect(commitOps("Saving receiving invoice", [op], undefined, { stockArrival })).resolves.toBe("local");
    expect(localAggregate).toHaveBeenLastCalledWith({kind:"receiving",branchId:"store-1",operations:[op],stockArrival});
    await expect(commitOps("Saving receiving invoice",[op])).resolves.toBe("local");
    expect(localAggregate).toHaveBeenLastCalledWith({kind:"receiving",branchId:"store-1",operations:[op]});expect(live).not.toHaveBeenCalled();
  });

  it("commits restored stock, its audit movement and posted draft in one Electron transaction", async () => {
    platform.offlineFirst = true;
    const product: Product = { id: "p1", name: "Shirt", sku: "S1", barcode: "10001", category: "Clothes", cost: 25, price: 50, reorderLevel: 1, taxRate: 0, stockByStore: { "store-1": 1 }, archived: false };
    await expect(db.commitStockAdjustments([product], [{ id: "movement-1", productId: product.id, productName: product.name, sku: product.sku, storeId: "store-1", reason: "manual", previousStock: 0, updatedStock: 1, delta: 1, costImpact: 25 }], { id: "draft-1" })).resolves.toBe("local");
    const batch = localAggregate.mock.calls[0][0];
    expect(batch.kind).toBe("stock");
    expect(batch.operations.map((op: { table: string }) => op.table)).toEqual(["products", "stock_adjustments", "stock_count_drafts"]);
    expect(batch.operations[0].rows[0]).toMatchObject({ is_archived: false, stock_by_store: { "store-1": 1 } });
    expect(batch.operations[1].rows[0]).toMatchObject({ id: "movement-1", delta: 1 });
    expect(batch.operations[2]).toMatchObject({ values: { status: "posted" }, requireMatch: true });
    expect(live).not.toHaveBeenCalled();
  });

  it("checks unsynced Electron sales locally, never against cloud absence", async () => {
    platform.offlineFirst = true;
    localQuery.mockResolvedValueOnce({ ok: true, rows: [{ id: "sale-1" }] });
    expect(await db.saleAttemptExists("txn-1")).toBe("yes");
    expect(localQuery).toHaveBeenCalledWith("sales", {
      columns: "id", match: { client_transaction_id: "txn-1" }, limit: 1,
    });
    localQuery.mockResolvedValueOnce({ ok: true, rows: [] });
    expect(await db.saleAttemptExists("txn-1")).toBe("no");
    localQuery.mockResolvedValueOnce({ ok: false, error: "Disconnected" });
    expect(await db.saleAttemptExists("txn-1")).toBe("unknown");
    expect(attemptRows).not.toHaveBeenCalled();
  });

  it("an Electron till in online fallback saves through one central transaction, never its local bridge", async () => {
    platform.offlineFirst = true;
    const values = new Map<string,string>();
    vi.stubGlobal("window", {sessionStorage: {getItem:(key:string)=>values.get(key) ?? null,
      setItem:(key:string,value:string)=>values.set(key,value),removeItem:(key:string)=>values.delete(key)},
      localStorage:{getItem:()=>null,removeItem:()=>{}}});
    try {
      setStartupOnlineMode(true);
      await expect(db.commitSale(sale(), [], null)).resolves.toBe("cloud");
      expect(live).toHaveBeenCalledOnce();
      expect(saleArgs()?._sale).toMatchObject({store_id:"store-1"});
      expect(localAggregate).not.toHaveBeenCalled();
      expect(localWrite).not.toHaveBeenCalled();
      live.mockReset().mockRejectedValueOnce(Object.assign(new Error("Sale permission revoked"),{code:"PERMISSION_DENIED"}));
      await expect(db.commitSale(sale(),[],null)).rejects.toMatchObject({code:"PERMISSION_DENIED"});
      expect(localAggregate).not.toHaveBeenCalled();
      expect(localWrite).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });

  it("marks current fixed clearance even without a manager permit or receipt callback", async () => {
    await db.commitSale(sale(), [], null, undefined, undefined, []);
    expect(saleArgs()).toMatchObject({ _clearance_choices: [], _clearance_rounding: 2 });
  });

  it("receives and sells a product excluded from a filtered report without suppressing payments or stock movements", async () => {
    const [row] = reviewHiddenRows([{ Barcode:"00901","Product name":"Racket","Selling price":"100" }],[],true).rows;
    const product: Product = { id:row!.id, barcode:row!.barcode, name:row!.name, price:Number(row!.price),
      sku:"R1", category:"Sports", cost:60, stockByStore:{"store-1":0}, archived:true, reorderLevel:0, taxRate:0 };
    const saved = readVisibility([{branch:"store-1",products:[product.id]}],["store-1"]);
    expect(resolveByBarcode([product], "00901")).toBe(product);
    const invoice = { id:crypto.randomUUID(), storeId:"store-1", invoiceNo:"PO-1", operator:"Manager",
      status:"posted", lines:[{ id:crypto.randomUUID(), productId:product.id, name:product.name, barcode:product.barcode,
        sku:product.sku, qty:2, cost:product.cost, price:product.price }] } as ReceivingInvoice;
    await expect(db.commitReceivingInvoice(invoice, "store-1")).resolves.toBe("local");
    const purchase = localAggregate.mock.calls[0]![0];
    expect(purchase.operations.find((o:{table:string})=>o.table==="item_activity_logs")?.rows)
      .toMatchObject([{product_id:product.id,quantity_delta:2}]);
    const received = {...product,archived:false,stockByStore:{"store-1":2}};
    expect(createSellingLookup([received]).scan("00901")).toEqual([received]);
    const bill = sale({lines:[{...sale().lines[0]!,productId:product.id}]});
    await expect(db.commitSale(bill,[received],null)).resolves.toBe("cloud");
    expect(saleArgs()?.["_movements"]).toMatchObject([{product_id:product.id,quantity_delta:-1}]);
    expect(saleArgs()?.["_payments"]).toHaveLength(1);
    expect(filteredSales(prepareSalesView([bill]),noExclusions,saved)).toMatchObject({
      total:100,rows:[],totals:{included:0,excluded:100,quantity:0},
    });
    expect(filteredSales(prepareSalesView([bill]),noExclusions).totals?.included).toBe(100);
  });

  it("online checkout does not require catalogue-edit permissions after committing payment", async () => {
    const product: Product = { id: "p1", name: "Racket", sku: "R1", barcode: "10001", category: "Sports", cost: 60, price: 100, reorderLevel: 0, taxRate: 0, stockByStore: { "store-1": 0 }, archived: true };
    await expect(db.commitSale(sale(), [product], null)).resolves.toBe("cloud");
    expect(live).toHaveBeenCalledTimes(1);
    expect(saleArgs()).not.toHaveProperty("_clearance_rounding");
    expect(saleArgs()?.["_movements"]).toHaveLength(1);
    expect(opsSent().some(op => op.table === "products")).toBe(false);
  });

  it("reconciles a lost clearance response using only the exact original graph without retaining credentials", async () => {
    const relay = vi.spyOn(await import("@/core/api/sync-relay"), "relayOp");
    try {
      const original = sale({id: crypto.randomUUID(), createdAt: "2026-12-10T23:59:00Z"});
      let reconcile!: () => Promise<boolean>;
      live.mockRejectedValueOnce(new Error("Receipt response was lost"));
      const permit = {grantToken: "limited-grant", amount: 21, snapshotHash: "h", payload: {discount_scope:"clearance"}};
      await expect(db.commitSale(original, [], null, undefined, permit, [], check => { reconcile = check; })).rejects.toThrow(/lost/);
      const sent = structuredClone(live.mock.calls[0][1].args);
      expect(sent._clearance_rounding).toBe(2);
      delete sent._clearance;
      original.createdAt = new Date().toISOString();
      original.lines[0].price = 99;
      relay.mockResolvedValueOnce({ok:true, data:{id:original.id}});
      await expect(reconcile()).resolves.toBe(true);
      expect(relay).toHaveBeenCalledWith({
        kind:"rpc", table:"sales", fn:"pos_sale_commit", args:{...sent, _clearance_replay_only:true},
      });
      relay.mockResolvedValueOnce({ok:false, code:"CLEARANCE_NO_RECEIPT"});
      await expect(reconcile()).resolves.toBe(false);
      relay.mockResolvedValueOnce({ok:true});
      await expect(reconcile()).rejects.toThrow(/could not be confirmed/);
      expect(live).toHaveBeenCalledOnce();
    } finally { relay.mockRestore(); }
  });

  it.each([1, 0, -1])("local checkout preserves hidden catalogue fields with %i units left and no archive rights", async remaining => {
    platform.offlineFirst = true;
    setPreferredDatabaseMode("local");
    const product: Product = { id: "p1", name: "Racket", sku: "R1", barcode: "10001", category: "Sports",
      cost: 0, price: 100, reorderLevel: 0, taxRate: 0, stockByStore: { "store-1": remaining }, archived: remaining <= 0 };
    await expect(db.commitSale(sale(), [product], null)).resolves.toBe("local");
    const operation = localAggregate.mock.calls[0][0].operations.find((op: {table:string}) => op.table === "products");
    expect(operation).toEqual({ kind: "update", table: "products", match: { id: "p1" },
      values: { stock_quantity: remaining, stock_by_store: { "store-1": remaining } }, requireMatch: true });
    const { OperationsRepository } = await import("../../../electron/db/repositories/operations.cjs");
    const current = { id: "p1", name: "Racket", cost_price: 60, selling_price: 100, stock_quantity: 1,
      stock_by_store: '{"store-1":1}', is_archived: false, archived_at: null };
    class Request { input() { return this; } async query() { return { recordset: [current] }; } }
    const registry = { tables: [{ cloudTable: "products", sqlServerTable: "products", columns:
      Object.keys(current).map(name => ({ cloudColumn: name, sqlServerColumn: name, cloudType: name === "stock_by_store" ? "jsonb" : "text" })) }] };
    const writer = new OperationsRepository({ sql: () => ({ Request }) }, registry);
    const scope = { enforcePermissions: true, productWriteKind: "sale", permissions: { can_process_sale: true } };
    const { aggregatePolicy } = await import("../../../electron/db/write-policy.cjs");
    expect(() => aggregatePolicy("sale", localAggregate.mock.calls[0][0].operations, {
      level: "staff", source: "pos", subject: "cashier", permissions: scope.permissions,
    })).not.toThrow();
    expect(() => aggregatePolicy("sale", localAggregate.mock.calls[0][0].operations, {
      level: "staff", source: "pos", subject: "cashier", permissions: { can_process_sale: false },
    })).toThrow("Sale permission is required");
    // The former full-row rewrite failed on redacted cost/automatic archiving.
    await expect(writer.assertProductPermissions({}, { kind: "upsert", table: "products", rows: [{ ...current,
      cost_price: 0, is_archived: true }] }, scope)).rejects.toMatchObject({code:"PERMISSION_DENIED"});
    await expect(writer.assertProductPermissions({}, operation, scope)).resolves.toBeUndefined();
    expect(live).not.toHaveBeenCalled();
  });

  it("writes bill, lines, tender ledger and stock movement together", async () => {
    await db.commitSale(sale(), [], null);
    expect(opsSent().map((o) => `${o.kind}:${o.table}`)).toContain("rpc:sales");
    expect(saleArgs()?.["_sale"]).toBeTruthy();
    expect(saleArgs()?.["_items"]).toHaveLength(1);
    expect(saleArgs()?.["_payments"]).toHaveLength(1);
    expect(saleArgs()).not.toHaveProperty("_clearance_rounding");
    expect(saleArgs()?.["_movements"]).toHaveLength(1);
  });

  it("posts only the discounted tender, receipt line and ordinary stock movement on both adapters", async () => {
    const ruleId = "33333333-3333-4333-8333-333333333333";
    const offers = itemSaleOffers([{ id: ruleId, type: "item_sale", name: "Clearance",
      active: true, saleProductId: "p1", value: 40, valueType: "percent" }], "2026-12-01");
    const ticket = sale({ lines: priceItemSales(sale().lines, offers), subtotal: 60, total: 60, paid: 60 });
    const chargedItem = { product_id: "p1", unit_price: 60, promo_id: ruleId, discount_amount: 0 };
    const movement = { product_id: "p1", quantity_delta: -1 };
    await expect(db.commitSale(ticket, [], null)).resolves.toBe("cloud");
    const cloud = saleArgs()!;
    expect(cloud._items).toEqual([expect.objectContaining(chargedItem)]);
    expect(cloud._payments).toEqual([expect.objectContaining({ amount: 60 })]);
    expect(cloud._movements).toEqual([expect.objectContaining(movement)]);

    platform.offlineFirst = true;
    setPreferredDatabaseMode("local");
    await expect(db.commitSale(ticket, [], null)).resolves.toBe("local");
    const operations = localAggregate.mock.calls[0][0].operations as Array<{ table: string; rows?: unknown[] }>;
    const rows = (table: string) => operations.filter(op => op.table === table).flatMap(op => op.rows ?? []);
    expect(rows("sale_items")).toEqual([expect.objectContaining(chargedItem)]);
    expect(rows("payment_transactions")).toEqual([expect.objectContaining({ amount: 60 })]);
    expect(rows("item_activity_logs")).toEqual([expect.objectContaining(movement)]);
  });

  it("records only the old-POS exchange difference and both stock movements", async () => {
    const exchange = sale({exchangeOfReceiptNo:"OLDPOS:RECEIPT-7", exchangeCredit:70, subtotal:12, total:12, paid:12,
      lines:[{productId:"returned",name:"Returned",qty:-1,price:70,taxRate:0,discount:0,credit:true},
        {productId:"replacement",name:"Replacement",qty:1,price:82,taxRate:0,discount:0}]});
    await db.commitSale(exchange,[],null);
    const args = saleArgs()!;
    expect(args._exchange_bill).toBeNull();
    expect(args._sale).toMatchObject({total_amount:12,paid_amount:12,original_bill_number:"OLDPOS:RECEIPT-7",is_exchange:true});
    expect(args._movements).toEqual(expect.arrayContaining([
      expect.objectContaining({product_id:"returned",quantity_delta:1}),
      expect.objectContaining({product_id:"replacement",quantity_delta:-1})]));
    platform.offlineFirst = true;
    setPreferredDatabaseMode("local");
    await db.commitSale(exchange,[],null);
    const operations=localAggregate.mock.calls[0][0].operations;
    expect(operations.filter((op: {table:string;kind:string}) => op.table === "sales")).toHaveLength(1);
    expect(operations.find((op: {table:string}) => op.table === "sales").rows[0].total_amount).toBe(12);
  });

  it("records one ledger row per tender on a split payment", async () => {
    await db.commitSale(
      sale({
        payments: [
          { method: "cash", amount: 60 },
          { method: "card", amount: 40 },
        ],
      } as never),
      [],
      null,
    );
    const tenders = saleArgs()?.["_payments"] as { amount: number }[];
    expect(tenders).toHaveLength(2);
    expect(tenders.reduce((a, r) => a + r.amount, 0)).toBe(100);
  });

  it("skips a zero-value tender line", async () => {
    await db.commitSale(
      sale({
        payments: [
          { method: "cash", amount: 100 },
          { method: "card", amount: 0 },
        ],
      } as never),
      [],
      null,
    );
    expect(saleArgs()?.["_payments"]).toHaveLength(1);
  });

  it("does not bill twice when the same attempt is retried", async () => {
    attemptRows.mockReturnValue({ data: [{ id: "sale-1" }], error: null });
    const target = await db.commitSale(sale(), [], null);
    expect(target).toBe("cloud");
    expect(opsSent()).toHaveLength(1);
    expect(opsSent()[0]?.kind).toBe("rpc");
  });

  it("still saves when the duplicate check itself cannot run", async () => {
    attemptRows.mockReturnValue({ data: null, error: { message: "offline" } });
    await db.commitSale(sale(), [], null);
    expect(saleArgs()?.["_sale"]).toBeTruthy();
  });

  it("links an exchange back to the original bill", async () => {
    await db.commitSale(
      sale({ exchangeOfReceiptNo: "B101-PC01-20260810-0007" } as never),
      [],
      null,
    );
    expect(saleArgs()?.["_exchange_bill"]).toBe("B101-PC01-20260810-0007");
  });

  it("atomically claims the original bill in Electron local SQL", async () => {
    platform.offlineFirst = true;
    await db.commitSale(
      sale({
        exchangeOfReceiptNo: "B101-PC01-20260810-0007",
        exchangeOfSaleId: "77777777-7777-4777-8777-777777777777",
      } as never),
      [],
      null,
    );
    const aggregate = localAggregate.mock.calls[0][0] as {
      operations: Array<Record<string, unknown>>;
    };
    expect(aggregate.operations.at(-1)).toMatchObject({
      kind: "update",
      table: "sales",
      match: {
        id: "77777777-7777-4777-8777-777777777777",
        bill_number: "B101-PC01-20260810-0007",
        exchanged_to_bill_number: null,
        is_refunded: false,
      },
      requireMatch: true,
    });
  });

  it("commits cash, card, member and loyalty rows to Electron SQL Server before sync", async () => {
    platform.offlineFirst = true;
    const member: Member = {
      id: "11111111-1111-4111-8111-111111111111",
      code: "MEM-1",
      name: "Member One",
      phone: "1234567",
      email: "member@example.com",
      tier: "Silver",
      points: 25,
      totalSpend: 500,
      joinedAt: "2026-01-01T00:00:00.000Z",
    };
    const product: Product = {
      id: "p1",
      name: "Racket",
      sku: "RACKET-1",
      barcode: "10001",
      category: "Sports",
      price: 100,
      cost: 60,
      stockByStore: { "store-1": 9 },
      reorderLevel: 2,
      taxRate: 0,
    };
    const target = await db.commitSale(
      sale({
        memberId: member.id,
        payments: [
          { method: "cash", amount: 60 },
          { method: "card", amount: 40, reference: "CARD-1" },
        ],
        roundingAdjustment: 0,
        roundingLabel: "No rounding",
      } as never),
      [product],
      member,
    );

    expect(target).toBe("local");
    expect(live).not.toHaveBeenCalled();
    expect(attemptRows).not.toHaveBeenCalled();
    expect(localAggregate).toHaveBeenCalledOnce();
    const aggregate = localAggregate.mock.calls[0][0] as {
      kind: string;
      operations: Array<{ table: string; rows?: Array<Record<string, unknown>> }>;
    };
    const ipcGuard = await import("../../../electron/ipc-guard.cjs");
    expect(() => ipcGuard.aggregate(aggregate)).not.toThrow();
    expect(aggregate.kind).toBe("sale");
    const saleRow = aggregate.operations.find((op) => op.table === "sales")?.rows?.[0];
    const paymentRows =
      aggregate.operations.find((op) => op.table === "payment_transactions")?.rows ?? [];
    const memberRow = aggregate.operations.find((op) => op.table === "members")?.rows?.[0];
    expect(saleRow).toMatchObject({ member_id: member.id, shift_id: "shift-1" });
    expect(paymentRows).toHaveLength(2);
    expect(paymentRows.map((row) => row.member_id)).toEqual([member.id, member.id]);
    expect(paymentRows.map((row) => row.client_transaction_id)).toEqual([
      "txn-1:pay:0",
      "txn-1:pay:1",
    ]);
    expect(memberRow).toMatchObject({ id: member.id, loyalty_points: 25, total_spent: 500 });
    const tableOrder = aggregate.operations.map((operation) => operation.table);
    expect(tableOrder.indexOf("products")).toBeLessThan(tableOrder.indexOf("sale_items"));
    expect(tableOrder.indexOf("members")).toBeLessThan(tableOrder.indexOf("sales"));
    expect(tableOrder.indexOf("sales")).toBeLessThan(tableOrder.indexOf("payment_transactions"));

    const registry = JSON.parse(
      readFileSync("database/sqlserver/schema-registry.json", "utf8"),
    ) as {
      tables: Array<{ cloudTable: string; columns: Array<{ cloudColumn: string }> }>;
    };
    const allowed = new Map(
      registry.tables.map((table) => [
        table.cloudTable,
        new Set(table.columns.map((column) => column.cloudColumn)),
      ]),
    );
    for (const operation of aggregate.operations) {
      for (const row of operation.rows ?? []) {
        expect(
          Object.keys(row).filter((column) => !allowed.get(operation.table)?.has(column)),
          `${operation.table} includes fields rejected by Electron SQL Server`,
        ).toEqual([]);
      }
    }
  });

  it("refuses checkout when the Electron SQL transaction does not commit", async () => {
    platform.offlineFirst = true;
    localAggregate.mockResolvedValueOnce({
      ok: false,
      code: "ESQLSERVER_WRITE",
      error: "Local SQL Server sale commit failed while writing payment_transactions.",
      table: "payment_transactions",
    });

    await expect(db.commitSale(sale(), [], null)).rejects.toMatchObject({
      code: "ESQLSERVER_WRITE",
      table: "payment_transactions",
    });
    expect(localAggregate).toHaveBeenCalledOnce();
    expect(live).not.toHaveBeenCalled();
  });

  it("marks returned lines as returns in the stock ledger", async () => {
    await db.commitSale(
      sale({
        lines: [
          { productId: "p1", name: "Racket", price: 100, qty: 1, taxRate: 0, discount: 0 },
          {
            productId: "p2",
            name: "Grip",
            price: 40,
            qty: -1,
            taxRate: 0,
            discount: 0,
            credit: true,
          },
        ],
      } as never),
      [],
      null,
    );
    const moves = saleArgs()?.["_movements"] as { activity_type: string; quantity_delta: number }[];
    expect(moves.map((m) => m.activity_type)).toEqual(["sale", "return"]);
    expect(moves[1].quantity_delta).toBe(1);
  });
});

describe("receiving stock ownership", () => {
  const previous = {
    id: "aaaaaaaa-bbbb-4ccc-addd-eeeeeeeeeeee",
    status: "posted",
    storeId: "branch-1",
    invoiceNo: "PO-1",
    operator: "Manager",
    lines: [{ productId: "product-1", name: "Item", qty: 4, cost: 2, price: 3 }],
  } as ReceivingInvoice;
  it("changes pricing without writing absolute quantities", () => {
    const ops = receivingPriceOps(previous, true);
    expect(ops).toEqual([
      {
        kind: "update",
        table: "products",
        match: { id: "product-1" },
        values: { cost_price: 2, selling_price: 3 },
      },
    ]);
  });
  it("finalizes a saved desktop draft with its movements in the paired branch", async () => {
    const { receivingLocation } = await import("../receiving-location");
    const paired = { id: "branch-1", name: "Branch", code: "B1", address: "", phone: "" };
    const hub = { ...paired, id: "central", isCentral: true };
    const destination = receivingLocation([hub, paired], hub, true, paired.id);
    const invoice = { ...previous, storeId: destination.id };
    localAggregate.mockReset().mockResolvedValue({ ok: true });
    await db.saveReceivingDraft(invoice);
    await db.updateReceivingInvoice(invoice, [], destination.id);
    const draft = localAggregate.mock.calls[0][0];
    const posted = localAggregate.mock.calls[1][0];
    expect(draft.operations.some((op: { table: string }) => op.table === "item_activity_logs")).toBe(false);
    expect(posted.kind).toBe("receiving");
    expect(posted.branchId).toBe(paired.id);
    const header = posted.operations.find((op: { table: string }) => op.table === "purchase_orders");
    const movement = posted.operations.find((op: { table: string }) => op.table === "item_activity_logs");
    expect(header.rows[0]).toMatchObject({ id: invoice.id, status: "posted", store_id: paired.id });
    expect(movement.rows[0]).toMatchObject({ store_id: paired.id, quantity_delta: 4 });
    // Retrying Finalize reuses the movement id, rather than receiving twice.
    await db.updateReceivingInvoice(invoice, [], destination.id);
    const retry = localAggregate.mock.calls[2][0];
    expect(retry.operations.find((op: { table: string }) => op.table === "item_activity_logs").rows[0].id)
      .toBe(movement.rows[0].id);
  });
  it("posts only the correction delta and reuses IDs on retry", () => {
    const next = { ...previous, lines: [{ ...previous.lines[0], qty: 7 }] };
    const attempt = "bbbbbbbb-cccc-4ddd-aeee-ffffffffffff";
    const first = receivingCorrectionOps(next, previous, attempt)[0];
    const retry = receivingCorrectionOps(next, previous, attempt)[0];
    if (first.kind !== "upsert" || retry.kind !== "upsert")
      throw new Error("Expected movement upsert");
    expect(first.rows[0].quantity_delta).toBe(3);
    expect(first.rows[0].id).toBe(retry.rows[0].id);
    expect(first.rows[0].store_id).toBe("branch-1");
  });
  it("reverses a removed product and leaves drafts without price writes", () => {
    const next = { ...previous, lines: [] };
    const op = receivingCorrectionOps(next, previous, "bbbbbbbb-cccc-4ddd-aeee-ffffffffffff")[0];
    if (op.kind !== "upsert") throw new Error("Expected movement upsert");
    expect(op.rows[0].quantity_delta).toBe(-4);
    expect(receivingPriceOps({ ...previous, status: "draft" })).toEqual([]);
    expect(receivingPriceOps(previous, false)).toEqual([]);
  });
});
