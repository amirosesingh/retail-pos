import { expect, it } from "vitest";
import * as XLSX from "xlsx";
import type { Product } from "@/core/types/pos-types";
import { readVisibility } from "../report-visibility";
import { formatImportTemplate } from "../import-template-format";
import { importWorksheetRows } from "../import-worksheet-rows";
import {
  fixedProgress,
  stageQuantity,
  verifyQuantityList,
  scanQuantityBarcode,
  quantityHeaders,
  quantitySheet,
  reviewQuantities,
} from "../fixed-report-quantity";

const product: Product = {
  id: "shoe",
  name: "Boots",
  sku: "BOOT",
  barcode: "0021",
  category: "Shoes",
  cost: 10,
  reorderLevel: 1,
  taxRate: 0,
  price: 20,
  stockByStore: { A: 2, B: 15 },
};
const branch = {
  branch: "A",
  products: [],
  asOf: "2026-12-25T08:00:00Z",
  periods: [],
  sizePeriods: [],
  stockIntake: true,
};
const rules = readVisibility([{ ...branch, restoreIntake: true }], ["A"], true);
function file(data: unknown[][], products = [product], create = true) {
  const wb = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([quantityHeaders, ...data]);
  formatImportTemplate(sheet);
  XLSX.utils.book_append_sheet(wb, sheet, "Intake");
  const rows = importWorksheetRows(
    XLSX.read(XLSX.write(wb, { type: "buffer", bookType: "xlsx" }), {
      type: "buffer",
      cellNF: true,
    }).Sheets.Intake!,
  );
  expect(quantitySheet(rows)).toBe(true);
  return reviewQuantities(rows, products, "A", rules, create);
}

it("previews additional units and zero-start creation without changing prices or inventory", () => {
  const before = structuredClone(product);
  const plan = file([["0021", 5], [], ["0022", 3, "Jacket", 39.99]]);
  expect(plan[0]!.change).toMatchObject({
    sizeAction: "intake",
    product: "shoe",
    barcode: "0021",
    counts: [{ code: "", qty: 2, units: 5 }],
  });
  expect(plan[0]!.change).not.toHaveProperty("price");
  expect(plan[1]!.change).toMatchObject({
    barcode: "0022",
    name: "Jacket",
    price: "39.99",
    counts: [{ qty: 0, units: 3 }],
  });
  expect(product).toEqual(before);
  expect(quantitySheet([{ Barcode: "0021" }])).toBe(false);
  expect(() => file([["0021", 2], [], ["0021", 4]])).toThrow(/Row 4.*Duplicate/);
  expect(() => file([["0021", 5, "", 21]])).toThrow(/price/);
  expect(() => file([["21", 5, "Boots", 20]])).toThrow(/leading zeros/);
  expect(() => file([["0023", 5, "Boots", 20]], [product], false)).toThrow(/authorized/);
  for (const invalid of [0, 1.1, -1, "4x", "4%", "2e4", undefined])
    expect(() => file([["0021", invalid]])).toThrow(/quantity|unit/);
});
it("requires a verified first split when sizes share stock, then tracks returned units", () => {
  const products = [{ ...product, variants: [{ code: "038" }] }];
  expect(() => file([["038", 4]], products)).toThrow(/every size/);
  expect(() =>
    file(
      [
        ["0021", 0, "", "", 2],
        ["038", 4, "", "", 1],
      ],
      products,
    ),
  ).toThrow(/add up/);
  expect(
    file(
      [
        ["0021", 0, "", "", 0],
        ["038", 4, "", "", 2],
      ],
      products,
    )[0]!.change.counts,
  ).toEqual([
    { code: "", qty: 0, units: 0 },
    { code: "038", qty: 2, units: 4 },
  ]);
  const balance = {
    code: "038",
    separate: true,
    onHand: 6,
    opening: 2,
    remaining: 2,
    fixed: 5,
    left: 4,
    sold: 2,
    entries: [{ at: branch.asOf, units: 5 }],
  };
  expect(fixedProgress(balance)).toEqual({ selected: 5, left: 4, sold: 2, returned: 1 });
  const period = {
    run: "op",
    product: "shoe",
    from: branch.asOf,
    until: null,
    review: false,
    balances: [balance],
  };
  expect(() =>
    readVisibility(
      [{ ...branch, sizePeriods: [{ ...period, balances: [{ ...balance, left: 6 }] }] }],
      ["A"],
      true,
    ),
  ).toThrow(/verify/);
});

it("reviews an exact archived zero-stock barcode on the original row without creating another item", () => {
  const empty = { ...product, archived: true, stockByStore: { A: 0, B: 0 } };
  const plan = file([[], ["0021", 1]], [empty], false);
  expect(plan).toHaveLength(1);
  expect(plan[0]!.change).toMatchObject({
    sizeAction: "intake",
    product: "shoe",
    barcode: "0021",
    restoreArchived: true,
    counts: [{ code: "", qty: 0, units: 1 }],
  });
  expect(plan[0]!.change).not.toHaveProperty("price");
  expect(empty.archived).toBe(true);
  expect(() => file([[], ["0021", 1]], [{ ...product, archived: true }])).toThrow(
    /Row 3.*zero stock/,
  );
  expect(() => file([["0021", 1]], [{ ...empty, stockByStore: { A: 0, B: 1 } }])).toThrow(
    /zero stock/,
  );
  expect(() =>
    reviewQuantities(
      [{ Barcode: "0021", "Hidden quantity": "1" }],
      [empty],
      "A",
      readVisibility([branch], ["A"], true),
      true,
    ),
  ).toThrow(/restore/i);
  expect(() => file([["0021", 1, "", "", 2]], [empty])).toThrow(/add up/);
  const active = file([["0021", 1]], [product]);
  expect(active[0]!.change).not.toHaveProperty("restoreArchived");
  expect(active[0]!.change.counts).toEqual([{ code: "", qty: 2, units: 1 }]);
  const sized = { ...empty, variants: [{ code: "0038", label: "38" }] };
  expect(file([["0038", 1]], [sized])[0]!.change.counts).toEqual([
    { code: "", qty: 0, units: 0 },
    { code: "0038", qty: 0, units: 1 },
  ]);
});

it("targets only an exact and unique stock barcode, including a scanned size", () => {
  const one = { ...product, variants: [{ code: "0038", label: "38" }] };
  expect(scanQuantityBarcode([one], " 0038 ")).toEqual({ product: one, index: 1 });
  expect(scanQuantityBarcode([one], "0021").index).toBe(0);
  expect(() => scanQuantityBarcode([one], "38")).toThrow(/exact/);
  expect(() =>
    scanQuantityBarcode([one, { ...product, id: "other", barcode: "0038" }], "0038"),
  ).toThrow(/Ambiguous/);
  expect(() =>
    scanQuantityBarcode(
      [one, { ...product, id: "other", barcode: "404", barcodes: ["0038"] }],
      "0038",
    ),
  ).toThrow(/Ambiguous/);
});

it("keeps ten products in scan order and replaces a rescan without duplicating stock", () => {
  const items = Array.from({ length: 10 }, (_, i) => ({
    ...product,
    id: "p" + i,
    barcode: "00" + i,
    name: "Shoe " + i,
  }));
  let list = file(
    items.map((p, i) => [p.barcode, i + 1]),
    items,
  );
  const replacement = file([["003", 8]], items)[0]!;
  list = stageQuantity(list, replacement);
  expect(list).toHaveLength(10);
  expect(list[3]).toBe(replacement);
  expect(verifyQuantityList(list, items, "A", rules, false)).toBe(list);
  const changed = items.map((p) => (p.id === "p8" ? { ...p, stockByStore: { A: 1, B: 15 } } : p));
  expect(() => verifyQuantityList(list, changed, "A", rules, false)).toThrow(/Shoe 8/);
  expect(() => verifyQuantityList(list, items.slice(1), "A", rules, false)).toThrow(/Shoe 0/);
  expect(() =>
    stageQuantity(list, { ...replacement, change: { ...replacement.change, product: "other" } }),
  ).toThrow(/barcode/i);
});

it("keeps both sizes on the same intake and checks new products again before confirmation", () => {
  const products = [
    { ...product, stockByStore: { A: 0, B: 0 }, variants: [{ code: "0038", label: "38" }] },
  ];
  const initial = file(
    [
      ["0021", 2],
      ["0039", 1, "New shoe", 18],
    ],
    products,
  );
  const edited = file(
    [
      ["0021", 2],
      ["0038", 3],
    ],
    products,
  )[0]!;
  const combined = stageQuantity(initial, edited);
  expect(combined).toHaveLength(2);
  expect(combined[0]!.change.counts?.map((c) => c.units)).toEqual([2, 3]);
  expect(verifyQuantityList(combined, products, "A", rules, true)).toBe(combined);
  expect(() => verifyQuantityList(combined, products, "A", rules, false)).toThrow(/New shoe/);
  expect(() =>
    verifyQuantityList(
      combined,
      [...products, { ...product, id: "late", barcode: "0039" }],
      "A",
      rules,
      true,
    ),
  ).toThrow(/New shoe/);
});
