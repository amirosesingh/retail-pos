import { createHash } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import {
  committedClearanceBill,
  reviewedClearanceBill,
  clearanceMaterial,
} from "../../../electron/shared/clearance-receipt.mjs";
import { assessClearanceSale } from "../../../electron/shared/clearance-sale-policy.mjs";
import { makeClearanceProof } from "../clearance-proof.server";
import { commitReviewedClearanceSale } from "../clearance-checkout.server";
import { normalizeSnapshot } from "../ticket-snapshot";
import type { RelayScope } from "@/core/api/relay-policy.server";
const verify = vi.hoisted(() => vi.fn());
vi.mock("../business-authorization.server", () => ({ checkBusinessAuthorization: verify }));
const campaign = "10000000-0000-4000-8000-000000000003",
  revision = "10000000-0000-4000-8000-000000000004";
const sku = "10000000-0000-4000-8000-000000000002",
  saleId = "10000000-0000-4000-8000-000000000001";
const scope = { staffUserId: "cashier", role: "cashier", terminalId: null } as RelayScope;
const facts = {
  campaigns: [
    {
      key: "clearance_campaigns_up_to_v1",
      value: { [campaign]: { percent: 20, active: true, revision, productIds: [sku] } },
    },
  ],
  products: [{ id: sku, selling_price: 100 }],
  promotions: [],
  prices: [],
  day: "2026-12-10",
  cluster: null,
  settings: {},
};
function bill(price: number, coupon = 0) {
  const _sale = {
    store_id: "a",
    bill_number: "C1",
    id: saleId,
    subtotal_amount: price,
    total_amount: price - coupon,
    discount_amount: coupon,
    tax_amount: 0,
    coupon_code: coupon ? "SAVE" : null,
    payment_type: "cash",
    authorized_by: coupon ? "manager" : null,
  };
  const _items = [
    {
      sale_id: saleId,
      quantity: 1,
      product_id: sku,
      unit_price: price,
      discount_percent: 0,
      discount_amount: 0,
    },
  ];
  return { _sale, _items };
}
function reviewed(price: number, coupon: number) {
  return {
    ticketId: "C1",
    billNo: "C1",
    storeId: "a",
    subtotal: price,
    discount: coupon,
    tax: 0,
    cartDiscount: 0,
    cartDiscountType: "amount",
    promoDiscount: coupon,
    lines: [
      {
        sku,
        qty: 1,
        unitPrice: price,
        discount: 0,
        discountType: "amount",
        couponDiscount: 0,
        lineTotal: price,
      },
    ],
  };
}
const terms = [{ index: 0, sku, limit: 20, base: 100, campaign, revision }];
const payload = {
  discount_scope: "clearance",
  bill_no: "C1",
  coupon_code: "SAVE",
  clearance_terms: JSON.stringify(terms),
};
function service(context: unknown = facts) {
  return vi.fn(async (path: string, options: RequestInit) => {
    const args = JSON.parse(String(options.body));
    if (path.endsWith("context_v1")) return Response.json(context);
    if (args.p_replay_only)
      return Response.json({ message: "No accepted receipt" }, { status: 409 });
    return Response.json({ id: saleId });
  });
}
beforeEach(() => verify.mockReset());

it("retains the exact coupon and variant for a parked clearance request after reconnect", () => {
  const ticket = reviewed(80, 1);
  Object.assign(ticket.lines[0], {
    variantCode: "BLUE",
    couponCode: "ITEM",
    discountType: "percent",
  });
  const parked = normalizeSnapshot(ticket, true);
  const received = normalizeSnapshot(JSON.parse(JSON.stringify(parked)), true);
  expect(received?.lines[0]).toMatchObject({
    variantCode: "BLUE",
    couponCode: "ITEM",
    discountType: "percent",
    couponDiscount: 0,
  });
  const proof = makeClearanceProof(ticket, payload, 21, "cashier", "a");
  expect(makeClearanceProof(received, payload, 21, "cashier", "a")).toEqual(proof);
  expect(() =>
    makeClearanceProof(normalizeSnapshot(ticket), payload, 21, "cashier", "a"),
  ).toThrow();
});

it("requires a refreshed choice when a campaign is paused, including on hosted checkout", async () => {
  const args = bill(80),
    choices = [{ index: 0, campaignId: campaign, revision, percent: 20 }];
  expect(() =>
    assessClearanceSale(args._sale, args._items, { ...facts, campaigns: [] }, choices),
  ).toThrow(/campaign changed/);
  const post = service(null);
  await expect(
    commitReviewedClearanceSale({ ...args, _clearance_choices: choices }, scope, post),
  ).rejects.toThrow(/campaign changed/);
  expect(JSON.parse(String(post.mock.calls[1]![1].body)).p_replay_only).toBe(true);
});

it("preserves the clearance cap alongside a malformed legacy promotion", () => {
  const args = bill(79),
    promotions = [
      {
        id: "legacy",
        promo_type: "item_sale",
        is_active: true,
        discount_percent: 110,
        foc_product_id: sku,
      },
    ];
  expect(assessClearanceSale(args._sale, args._items, { ...facts, promotions }).required).toBe(21);
});
it.each([100, 90, 80])(
  "commits a sale at %s within a 20 percent limit without approval",
  async (price) => {
    const post = service();
    await expect(commitReviewedClearanceSale(bill(price), scope, post)).resolves.toEqual({
      ok: true,
    });
    expect(verify).not.toHaveBeenCalled();
  },
);
it("refuses an additional coupon before financial writing and accepts the same bill after a manager reviews it", async () => {
  const args = bill(80, 1),
    post = service();
  await expect(commitReviewedClearanceSale(args, scope, post)).rejects.toThrow(/Manager approval/);
  expect(JSON.parse(String(post.mock.calls[1]![1].body)).p_replay_only).toBe(true);
  const proof = makeClearanceProof(reviewed(80, 1), payload, 21, "cashier", "a");
  verify.mockResolvedValue({
    ok: true,
    required: true,
    grant: {
      approvedBy: "manager",
      approvedAmount: 21,
      clearanceProof: proof,
      exp: Date.now() + 60000,
    },
  });
  const permit = { grantToken: "fixture", amount: 21, payload, snapshotHash: "fixture" };
  await expect(
    commitReviewedClearanceSale({ ...args, _clearance: permit }, scope, post),
  ).resolves.toEqual({ ok: true });
  await expect(
    commitReviewedClearanceSale(
      { ...args, _sale: { ...args._sale, bill_number: "C2" }, _clearance: permit },
      scope,
      post,
    ),
  ).rejects.toThrow(/exact clearance bill/);
});
it("uses the same signed receipt representation for the register and both writers", () => {
  const ticket = reviewed(80, 1),
    args = bill(80, 1);
  const material = clearanceMaterial(committedClearanceBill(args._sale, args._items), terms);
  expect(clearanceMaterial(reviewedClearanceBill(ticket, "SAVE"), terms)).toBe(material);
  expect(makeClearanceProof(ticket, payload, 21, "cashier", "a").digest).toBe(
    createHash("sha256").update(material).digest("hex"),
  );
});
it("exempts configured cash round-down to zero and counts a real one-cent coupon separately", () => {
  const ctx = {
    ...facts,
    products: [{ id: sku, selling_price: 0.05 }],
    settings: {
      integration_settings: {
        rounding: { enabled: true, unit: 0.1, direction: "down", appliesTo: "cash" },
      },
    },
  };
  const args = bill(0.04);
  expect(
    assessClearanceSale(
      { ...args._sale, total_amount: 0, rounding_adjustment: -0.04 },
      args._items,
      ctx,
    ).required,
  ).toBe(0);
  expect(
    assessClearanceSale(
      { ...args._sale, discount_amount: 0.01, total_amount: 0, rounding_adjustment: -0.03 },
      args._items,
      ctx,
    ).required,
  ).toBeGreaterThan(20);
  expect(() =>
    assessClearanceSale(
      { ...args._sale, total_amount: 0, rounding_adjustment: -0.04 },
      args._items,
      { ...ctx, settings: {} },
    ),
  ).toThrow(/rounding/);
});
it("uses the variant before scoped price, enforces fixed price and includes the campaign revision in approval", () => {
  const args = bill(40),
    ctx = {
      ...facts,
      prices: [{ key: "product_price:" + sku, scope: "BRANCH", value: { selling_price: 80 } }],
      products: [{ id: sku, selling_price: 100, barcode_variants: [{ code: "S", price: 50 }] }],
      campaigns: [{ ...facts.campaigns[0], key: "clearance_campaigns_v1" }],
    };
  expect(
    assessClearanceSale(args._sale, [{ ...args._items[0], variant_code: "S" }], ctx).required,
  ).toBe(0);
  const high = bill(45);
  expect(() =>
    assessClearanceSale(high._sale, [{ ...high._items[0], variant_code: "S" }], ctx),
  ).toThrow(/fixed clearance price/);
});

it("keeps the chosen over-limit rate even when both rates round to the same price", () => {
  const args = bill(0.04),
    ctx = { ...facts, products: [{ id: sku, selling_price: 0.05 }] };
  expect(
    assessClearanceSale(args._sale, args._items, ctx, [
      { index: 0, campaignId: campaign, revision, percent: 21 },
    ]).required,
  ).toBe(21);
  expect(
    assessClearanceSale(args._sale, args._items, ctx, [
      { index: 0, campaignId: campaign, revision, percent: 20 },
    ]).required,
  ).toBe(0);
});

it("looks up an uncertain receipt without pricing or a fresh charge", async () => {
  const args = {...bill(80, 1), _clearance_replay_only:true};
  const post = vi.fn(async (_path: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body));
    expect(body).toMatchObject({p_replay_only:true, p_context:null, p_expires:null, p_actor:scope.staffUserId});
    return Response.json({id:args._sale.id});
  });
  await expect(commitReviewedClearanceSale(args, scope, post)).resolves.toEqual({ok:true, data:{id:args._sale.id}});
  expect(post).toHaveBeenCalledOnce();
  expect(post.mock.calls[0][0]).toBe("rpc/pos_clearance_checkout_v1");
  const missing = vi.fn(async () => Response.json({code:"PCL01",message:"No matching clearance receipt."},{status:409}));
  await expect(commitReviewedClearanceSale(args, scope, missing)).resolves.toMatchObject({ok:false, code:"CLEARANCE_NO_RECEIPT"});
  expect(missing).toHaveBeenCalledOnce();
  expect(verify).not.toHaveBeenCalled();
});
