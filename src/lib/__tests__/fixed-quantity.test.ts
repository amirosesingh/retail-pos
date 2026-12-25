import { expect, it } from "vitest";
import * as XLSX from "xlsx";
import type { Product } from "@/core/types/pos-types";
import { readVisibility } from "../report-visibility";
import { formatImportTemplate } from "../import-template-format";
import { importWorksheetRows } from "../import-worksheet-rows";
import {
  fixedProgress,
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
const rules = readVisibility([branch], ["A"], true);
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
