import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { handleHostedFunctionRequest } from "../hosted-function-endpoint.server";
import { readMissedBillOptions, addMissedBill } from "../missed-bill.functions";
import { emptyTender, missedPayments } from "../missed-bill-payments";
import { missedBillInput } from "../missed-bill-input";

const mocks = vi.hoisted(() => ({
  rest: vi.fn(),
  verify: vi.fn(),
  resolve: vi.fn(),
  ready: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => ({
    validator: (parse: (v: unknown) => unknown) => ({
      handler: (fn: (v: unknown) => unknown) => (input: { data: unknown }) =>
        fn({ data: parse(input.data) }),
    }),
  }),
}));
vi.mock("@/core/api/pos-relay.server", () => ({
  serviceRest: mocks.rest,
  verifyRelayCaller: mocks.verify,
}));
vi.mock("@/core/api/relay-policy.server", () => ({ resolveRelayScope: mocks.resolve }));
vi.mock("../financial-live-readiness.server", () => ({ financialLiveAdapterReady: mocks.ready }));

const auth = { storeId: "a", sessionToken: "admin-test-proof", deviceBindingProof: "b".repeat(64) };
const admin = { role: "admin", staffUserId: "admin", storeId: "a" };
let db: PGlite;
const key = "13333333-3333-4333-8333-333333333333";
const occurredAt = new Date(Date.now() - 86400000).toISOString();
const draft = {
  ...auth,
  checkoutVersion: 2,
  clientKey: key,
  occurredAt,
  cashierId: "cashier",
  originalShiftId: null,
  originalReference: "paper-1",
  reason: "Missed at checkout",
  stockHandling: "deduct",
  stockReason: "Not yet deducted",
  items: [
    {
      productId: "11111111-1111-4111-8111-111111111111",
      quantity: 2,
      unitPrice: 20,
      unitCost: 10,
      discountAmount: 1,
      taxAmount: 0,
    },
  ],
};
async function hosted(action: string, data: unknown) {
  const response = await handleHostedFunctionRequest(
    new Request("https://fixture.test/api/v1/pos/sync?operation=app_function", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, data }),
    }),
  );
  return response.json();
}

beforeAll(async () => {
  const path = "../../../scripts/missed-bill-fixture.mjs";
  const fixture: { fixture(): Promise<PGlite>; reviewUpgrade(db: PGlite): Promise<void> } = await import(
    path
  );
  db = await fixture.fixture();
  await fixture.reviewUpgrade(db);
  mocks.verify.mockResolvedValue({ kind: "staff" });
  mocks.resolve.mockResolvedValue(admin);
  mocks.rest.mockImplementation(async (endpoint: string, init: RequestInit) => {
    const p = init?.body ? JSON.parse(String(init.body)) : {};
    if (endpoint === "rpc/pos_missed_bill_review_v1") {
      const response = await db.query<{ ctx: unknown }>(
        "select pos_missed_bill_review_v1($1,$2,$3,$4,$5::jsonb) ctx",
        [p.p_store, p.p_start, p.p_end, p.p_amount, JSON.stringify(p.p_items)],
      );
      return Response.json(response.rows[0].ctx);
    }
    if (endpoint === "rpc/pos_missed_bill_options_v2") {
      const response = await db.query<{ ctx: unknown }>(
        "select pos_missed_bill_options_v2($1,$2,$3,$4) ctx",
        [p.p_store, p.p_start ?? null, p.p_end ?? null, p.p_amount ?? null],
      );
      return Response.json(response.rows[0].ctx);
    }
    if (endpoint.startsWith("missed_bill_entries?")) {
      const params = new URL(endpoint, "https://fixture.test/").searchParams;
      return Response.json(
        (
          await db.query("select * from missed_bill_entries where sale_id=$1 and store_id=$2", [
            params.get("sale_id")?.slice(3),
            params.get("store_id")?.slice(3),
          ])
        ).rows,
      );
    }
    if (endpoint !== "rpc/pos_admin_add_missed_bill") throw new Error("Unexpected route");
    const saved = await db.query<{ result: unknown }>(
      "select pos_admin_add_missed_bill($1,$2,$3) result",
      [JSON.stringify(p.p_entry), p.p_actor_id, p.p_terminal],
    );
    return Response.json(saved.rows[0].result);
  });
}, 60000);
afterAll(async () => {
  await db?.close();
});

describe("missed bill service and disposable PostgreSQL", () => {
  it("rejects non-admin, stale or cross-branch requests before any database call", async () => {
    const body = missedBillInput.parse({
      ...draft,
      payments: [{ method: "cash", amount: 39, cashTendered: 50 }],
    });
    for (const scope of [
      { ...admin, role: "staff" },
      { ...admin, storeId: "b" },
      { ...admin, stale: true },
    ]) {
      mocks.resolve.mockResolvedValueOnce(scope).mockResolvedValueOnce(scope);
      expect((await readMissedBillOptions({ data: auth })).ok).toBe(false);
      expect((await addMissedBill({ data: body })).ok).toBe(false);
    }
    expect(mocks.rest).not.toHaveBeenCalled();
  });
  it("refuses to save if payment settings or a financial guard is unavailable", async () => {
    const body = missedBillInput.parse({
      ...draft,
      payments: [{ method: "cash", amount: 39, cashTendered: 50 }],
    });
    mocks.rest.mockResolvedValueOnce(Response.json({}, { status: 404 }));
    expect((await addMissedBill({ data: body })).ok).toBe(false);
    mocks.resolve.mockResolvedValueOnce({ ...admin, appUserId: key });
    mocks.ready.mockRejectedValueOnce(new Error("Financial checks unavailable"));
    expect((await addMissedBill({ data: body })).ok).toBe(false);
    expect(mocks.rest.mock.calls.every((c) => c[0] === "rpc/pos_missed_bill_options_v2")).toBe(
      true,
    );
  });
  it("uses configured choices through native transport, then confirms a lost reply through the web handler", async () => {
    const loaded = await hosted("missed-bill.optionsV2", auth);
    expect(loaded.ok).toBe(true);
    const settings = loaded.options;
    expect(settings.machines).toHaveLength(1);
    const tender = {
      ...emptyTender("split"),
      accountId: "counter-a",
      cardType: "Configured B",
      paid: { card: "25", cash: "20" },
    };
    expect(missedPayments(3900, { ...tender, cardType: "other" }, settings).error).toMatch(
      /configured/,
    );
    const result = missedPayments(3900, tender, settings);
    expect(result).toMatchObject({ kept: 1400, change: 600, error: "" });
    const receiptDay = occurredAt.slice(0, 10).replaceAll("-", "");
    const data = missedBillInput.parse({
      ...draft,
      checkoutVersion: 3,
      receiptDay,
      receiptZone: "UTC",
      payments: result.payments,
    });
    expect(settings.dailyNumbers).toBe(true);
    expect(missedBillInput.safeParse({ ...data, receiptDay: "19201203" }).success).toBe(false);
    mocks.rest.mockResolvedValueOnce(Response.json({ ...settings, dailyNumbers: false }));
    expect((await addMissedBill({ data })).ok).toBe(false);
    const transport = mocks.rest.getMockImplementation()!;
    mocks.rest.mockImplementationOnce(transport).mockImplementationOnce(async (...args) => {
      await transport(...args);
      throw new Error("Reply lost after commit");
    });
    const lost = await hosted("missed-bill.checkoutV3", data);
    expect(lost.ok).toBe(false);
    expect(lost.canEdit).not.toBe(true);
    const recovered = await addMissedBill({ data });
    expect(recovered).toMatchObject({
      ok: true,
      saleId: key,
      receiptNo: "A-MB01-" + receiptDay + "-0001",
    });
    if (!recovered.ok) throw new Error("The receipt was not recovered");
    const committed = JSON.parse(recovered.receiptJson);
    expect(committed.sale.payments[0]).toMatchObject({
      amount: 25,
      accountId: "counter-a",
      referenceNote: "Configured B",
    });
    expect(committed.sale.payments[1].amount).toBe(14);
    expect((await db.query("select count(*)::int n from stock_delta_applied")).rows).toEqual([
      { n: 1 },
    ]);
    expect((await db.query("select count(*)::int n from payment_transactions")).rows).toEqual([
      { n: 2 },
    ]);
    const entry = (await db.query("select * from missed_bill_entries")).rows[0];
    expect(entry).toMatchObject({ actor_id: "admin", original_cashier_id: "cashier" });
    expect(JSON.stringify(entry)).not.toContain(auth.sessionToken);
    expect(JSON.stringify(entry)).not.toContain(auth.deviceBindingProof);
    const audit = await hosted("missed-bill.audit", { ...auth, saleId: key });
    expect(audit).toEqual({
      ok: true,
      actor: "admin",
      cashier: "cashier",
      enteredAt: expect.any(String),
    });
    mocks.resolve.mockResolvedValueOnce({ ...admin, role: "staff" });
    expect((await hosted("missed-bill.audit", { ...auth, saleId: key })).ok).toBe(false);
    const review = await readMissedBillOptions({
      data: {
        ...auth,
        day: {
          start: occurredAt,
          end: new Date(Date.parse(occurredAt) + 86400000).toISOString(),
          amount: 39,
          items: draft.items,
        },
      },
    });
    expect(review.ok && review.options.matches).toHaveLength(1);
    expect(review.ok && review.options.matches[0].billNumber).toBe(recovered.receiptNo);
    expect(review.ok && review.options.reviewKey).toMatch(/^[a-f0-9]{64}$/);
    const changed = await readMissedBillOptions({
      data: {
        ...auth,
        day: {
          start: occurredAt,
          end: new Date(Date.parse(occurredAt) + 86400000).toISOString(),
          amount: 39,
          items: [{ productId: draft.items[0].productId, quantity: 1 }],
        },
      },
    });
    expect(changed.ok && changed.options).toMatchObject({ matchCount: 0, matches: [], reviewKey: null });
    mocks.rest.mockImplementationOnce(transport).mockResolvedValueOnce(
      Response.json({
        ...committed,
        saleId: key,
        receiptNo: recovered.receiptNo,
        sale: { ...committed.sale, store_id: "b" },
      }),
    );
    expect((await addMissedBill({ data })).ok).toBe(false);
  });
});
