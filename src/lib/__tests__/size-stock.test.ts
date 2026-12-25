import { expect, it } from "vitest";
import type { Sale } from "@/core/types/pos-types";
import { readVisibility } from "../report-visibility";
import { acceptAllocations, partCents, salesWithSizes, sizeShare } from "../size-stock";
import { dailySales } from "../daily-sales";
import { dailySelection, soldProducts } from "../daily-sales-visibility";
import { filteredSales, noExclusions, prepareSalesView } from "../filtered-sales";
import { fullDays } from "../home-trading";
import { managementSales } from "../management-sales";

const from = "2026-12-25T08:00:00Z";
const size = { product: "p", run: "op", from, until: null, review: false };
const rules = () =>
  readVisibility(
    [{ branch: "A", products: [], asOf: from, periods: [], sizePeriods: [size] }],
    ["A"],
    true,
  );
const allocation = {
  branch: "A",
  product: "p",
  run: "op",
  sale: "s",
  item: "i",
  qty: 3,
  prior: 2,
  separate: true,
  code: "0038",
};
const sale = {
  storeId: "A",
  id: "s",
  receiptNo: "B",
  createdAt: from,
  lines: [
    {
      productId: "p",
      saleItemId: "i",
      name: "Boots",
      price: 10,
      cost: 4,
      taxRate: 0,
      discount: 0,
      qty: 3,
      variantCode: "0038",
    },
  ],
  subtotal: 30,
  total: 29.99,
  roundingAdjustment: -0.01,
  tax: 0,
  discount: 0,
} as Sale;
const zone = "Asia/Brunei";
const day = "2026-12-25";
const days = (s: Sale) => dailySales([s], [], "A", day, day, zone);

it("keeps the $10 price on a $30 receipt with two existing and one later pair", () => {
  const bill = { ...sale, total: 30, roundingAdjustment: 0 };
  const r = rules();
  acceptAllocations(r, ["s"], [allocation]);
  for (const [mode, units, amount] of [
    ["visible", 2, 20],
    ["hidden", 1, 10],
  ] as const) {
    const result = dailySelection(days(bill), mode, r)!;
    expect(result.total).toMatchObject({ units, amount, before: 30, count: 1 });
    const part = result.days[0]!.bills[0]!;
    expect(part.lines?.[0]?.line).toMatchObject({ qty: units, price: 10 });
    expect(part.sale).toBe(bill);
    expect(soldProducts(result.days)).toMatchObject([{ units, amount }]);
    const report = filteredSales(prepareSalesView([bill]), noExclusions, r, mode === "hidden");
    expect(report.rows).toMatchObject([{ quantity: units, amount }]);
    expect(report.total).toBe(30);
  }
  expect(soldProducts(dailySelection(days(bill), "all")!.days)).toMatchObject([
    { units: 3, amount: 30 },
  ]);
  expect(bill.lines[0]).toMatchObject({ qty: 3, price: 10 });
  expect(bill.total).toBe(30);
});

it("uses the same price for both groups and preserves earlier receipts after a price change", () => {
  const r = rules();
  const old = { ...sale, total: 30, roundingAdjustment: 0 };
  const current = {
    ...old,
    id: "s2",
    receiptNo: "B2",
    subtotal: 12,
    total: 12,
    lines: [{ ...old.lines[0]!, saleItemId: "j", qty: 1, price: 12 }],
  };
  acceptAllocations(
    r,
    ["s", "s2"],
    [allocation, { ...allocation, sale: "s2", item: "j", qty: 1, prior: 0 }],
  );
  const both = prepareSalesView([old, current]);
  expect(filteredSales(both, noExclusions, r).totals).toMatchObject({ included: 20, quantity: 2 });
  const separate = filteredSales(both, noExclusions, r, true);
  expect(separate.rows.map((line) => line.amount)).toEqual([10, 12]);
  expect(separate.total).toBe(42);
  expect(old.lines[0]!.price).toBe(10);
  expect(current.lines[0]!.price).toBe(12);
  const repriced = { ...old, lines: [{ ...old.lines[0]!, price: 12 }], subtotal: 36, total: 36 };
  expect(dailySelection(days(repriced), "visible", r)?.total.amount).toBe(24);
  expect(dailySelection(days(repriced), "hidden", r)?.total.amount).toBe(12);
});

it("splits three units into two existing and one newer across daily totals, bill, export rows and profit", () => {
  const r = rules(),
    before = structuredClone(sale);
  acceptAllocations(r, ["s"], [allocation]);
  for (const [mode, units, amount, profit] of [
    ["visible", 2, 19.99, 11.99],
    ["hidden", 1, 10, 6],
  ] as const) {
    const d = dailySelection(days(sale), mode, r)!;
    expect(d.total).toMatchObject({ units, amount, before: 29.99, count: 1 });
    expect(soldProducts(d.days)).toMatchObject([{ units, amount, name: "Boots · 0038" }]);
    expect(d.days[0]!.bills[0]!.sale).toBe(sale);
    const filtered = filteredSales(prepareSalesView([sale]), noExclusions, r, mode === "hidden");
    expect(filtered.totals).toMatchObject({ quantity: units, included: amount });
    expect(filtered.rows).toMatchObject([{ quantity: units, amount, name: "Boots · 0038" }]);
    const result = managementSales([sale], ["A"], fullDays(day, day), zone, mode, r, ["purchase"])!;
    expect(result.profit?.totals).toMatchObject({ revenue: amount, cogs: 4 * units, profit });
  }
  expect(dailySelection(days(sale), "all")!.total.amount).toBe(29.99);
  expect(sale).toEqual(before);
});

it("retains both size identities and the signed value of a credit in a mixed exchange", () => {
  const r = rules();
  const first = sale.lines[0]!;
  const ex = {
    ...sale,
    subtotal: 10,
    total: 10,
    roundingAdjustment: 0,
    lines: [
      { ...first, credit: true, qty: -1 },
      { ...first, saleItemId: "j", variantCode: "0040", qty: 2 },
    ],
  };
  acceptAllocations(
    r,
    ["s"],
    [
      { ...allocation, qty: -1, prior: 0 },
      { ...allocation, item: "j", qty: 2, code: "0040", prior: 0, separate: false },
    ],
  );
  expect(dailySelection(days(ex), "hidden", r)?.total).toMatchObject({ amount: -10, units: -1 });
  expect(dailySelection(days(ex), "visible", r)?.total).toMatchObject({ amount: 20, units: 2 });
  expect(soldProducts(dailySelection(days(ex), "all")!.days)).toHaveLength(2);
  expect(dailySelection(days({ ...ex, refunded: true }), "visible", r)?.total.amount).toBe(0);
});

it("does not guess missing, duplicate, stale, wrong-size or foreign allocations", () => {
  const r = rules();
  expect(salesWithSizes([sale, sale, { ...sale, id: "foreign", storeId: "B" }], r)).toEqual(["s"]);
  expect(dailySelection(days(sale), "visible", r)).toBeNull();
  expect(
    dailySelection(days({ ...sale, createdAt: "2026-12-25T07:59:59.999Z" }), "visible", r)?.total
      .units,
  ).toBe(3);
  for (const change of [
    { prior: 4 },
    { prior: -1 },
    { sale: "other" },
    { branch: "B" },
    { run: "old" },
  ])
    expect(() => acceptAllocations(r, ["s"], [{ ...allocation, ...change }])).toThrow();
  const branch = r.get("A")!;
  acceptAllocations(r, ["s"], [allocation]);
  expect(
    sizeShare(branch, { ...sale, lines: [{ ...sale.lines[0]!, variantCode: "0040" }] }, 0),
  ).toBeNull();
  const noId = { ...sale.lines[0]!, saleItemId: undefined };
  expect(sizeShare(branch, { ...sale, lines: [noId, noId] }, 0)).toBeNull();
  expect(sizeShare(branch, { ...sale, lines: [noId] }, 0)).toBe(1);
});

it("conserves every cent for both signs across uneven quantities", () => {
  for (let qty = 1; qty <= 30; qty++)
    for (let prior = 0; prior <= qty; prior++)
      for (const cents of [-101, -1, 0, 1, 101, 12345678]) {
        const priorAmount = partCents(cents, prior, qty);
        expect(Math.abs(priorAmount - (cents * prior) / qty)).toBeLessThanOrEqual(0.500001);
        expect(priorAmount + cents - priorAmount).toBe(cents);
      }
});
