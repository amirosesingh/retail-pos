import { expect, it } from "vitest";
import * as XLSX from "xlsx";
import type { Product } from "@/core/types/pos-types";
import { formatImportTemplate } from "../import-template-format";
import { importWorksheetRows } from "../import-worksheet-rows";
import {
  filterPriceDifferences,
  readVisibility,
  reviewHiddenRows,
  visibilityBatches,
  visibilityHeaders,
} from "../report-visibility";

const item: Product = {
  id: "id",
  name: "Boots",
  category: "Sports",
  cost: 15,
  reorderLevel: 1,
  taxRate: 0,
  barcode: "0021",
  sku: "SN-1",
  barcodes: ["alternative"],
  variants: [{ code: "red" }],
  price: 30,
  stockByStore: { A: -1 },
  archived: true,
};
function parse(input: unknown[][], create = true, pricing = false) {
  const workbook = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([visibilityHeaders, ...input]);
  formatImportTemplate(sheet);
  XLSX.utils.book_append_sheet(workbook, sheet, "Products");
  const buffer = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });
  const rows = importWorksheetRows(
    XLSX.read(buffer, { type: "buffer", cellNF: true }).Sheets.Products!,
  );
  return reviewHiddenRows(rows, [item], create, pricing);
}

it("reads real Excel rows with leading zeros, gaps, labels and decimal prices without editing existing products", () => {
  const before = structuredClone(item);
  const result = parse([["0021"], [], ["0030", "Training\ntowel", 12.35]]);
  expect(result.errors).toEqual([]);
  expect(result.rows).toEqual([
    { id: "id", name: "Boots", barcode: "0021", line: 2 },
    { id: expect.any(String), name: "Training towel", barcode: "0030", price: "12.35", line: 4 },
  ]);
  expect(item).toEqual(before);
  expect(parse([["red"]], false).rows[0]?.id).toBe("id");
});

it("rejects mismatches without the catalogue price gate and never uses a creation price for an existing barcode", () => {
  expect(parse([["red", "Boots", 12]]).errors[0]).toMatch(/selling price differs/);
  const { rows, errors } = parse([
    ["red", "", 30],
    ["0040", "New shoes", 12],
  ]);
  expect(errors).toEqual([]);
  expect(rows[0]).not.toHaveProperty("price");
  expect(rows[1]).toMatchObject({ barcode: "0040", name: "New shoes", price: "12" });
  expect(item.price).toBe(30);
});

it("offers one price per changed product with the uploaded alias, without changing its primary barcode", () => {
  const before = structuredClone(item);
  const result = parse([[], ["red", "Boots", 12.35], ["0038", "New", 15]], true, true);
  expect(result.errors).toEqual([]);
  expect(result.differences).toEqual([
    { id: "id", line: 3, barcode: "red", name: "Boots", excel: 12.35, current: 30 },
  ]);
  expect(result.rows[0]).toEqual({ id: "id", barcode: "0021", name: "Boots", line: 3 });
  expect(result.rows[1]?.price).toBe("15");
  expect(item).toEqual(before);
  expect(parse([["0021", "Boots", "30.00"]], true, true).differences).toEqual([]);
  expect(parse([["0021"]], true, true).differences).toEqual([]);
  expect(parse([["0021", "", 12]], false, true).differences).toHaveLength(1);
  expect(parse([["0021", "", 0]], true, true).errors[0]).toMatch(/positive/);
  expect(
    parse(
      [
        ["0021", "", 12],
        ["red", "", 13],
      ],
      true,
      true,
    ).differences,
  ).toEqual([]);
  expect(parse([["0021", "Other", 12]], true, true).errors[0]).toMatch(/name differs/);
  const codes = ["0038", "000038", "0090"].map((barcode) => ({
    ...result.differences[0]!,
    barcode,
  }));
  expect(filterPriceDifferences(codes, " 0038 ")).toEqual([codes[0]]);
  expect(filterPriceDifferences(codes, "38")).toHaveLength(2);
  expect(filterPriceDifferences(codes, "BOO")).toHaveLength(3);
});

it("blocks the whole review on duplicate aliases, invalid values, wrong codes and missing creation rights", () => {
  const result = parse([
    ["0021"],
    [],
    ["alternative"],
    ["21", "A", 3],
    ["SN-1", "A", 2],
    ["0099", "", 1],
    ["0098", "B", 1.987],
    ["0097", "C", "B$8"],
  ]);
  expect(result.rows).toEqual([]);
  expect(result.errors).toHaveLength(6);
  expect(result.errors[0]).toMatch(/Row 4.*row 2/);
  expect(parse([["004", "A", 20]], false).errors[0]).toMatch(/Unknown barcode/);
  expect(parse([["0021", "X", 2]]).errors[0]).toMatch(/differs/);
  expect(parse([]).errors).toHaveLength(1);
});

it("requires a complete response, skips unchanged products and binds each preview to the current branches", () => {
  const branches = ["A", "B"];
  const scope = {
    scope: "cluster" as const,
    staff: "admin",
    branch: "A",
    cluster: "X",
    branches,
    hidden: true,
  };
  const response = [
    { branch: "A", products: ["0", "1"] },
    { branch: "B", products: ["0"] },
  ];
  expect(() => readVisibility(response.slice(0, 1), branches)).toThrow(/verify/);
  expect(() => readVisibility([response[0], response[0]], branches)).toThrow(/verify/);
  const rules = readVisibility(response, branches);
  const rows = Array.from({ length: 203 }, (_, i) => ({
    id: String(i),
    barcode: "B" + i,
    name: "P" + i,
    line: i + 2,
  }));
  const parts = visibilityBatches(rows, rules, scope);
  expect(parts.map((p) => p.items.length)).toEqual([100, 100, 2]);
  expect(new Set(parts.map((p) => p.operation)).size).toBe(3);
  expect(parts[0]?.items[0]).toMatchObject({ id: "1", before: ["A"] });
  expect(
    visibilityBatches(rows, rules, { ...scope, hidden: false })[0]?.items.map((i) => i.before),
  ).toEqual([["A", "B"], ["A"]]);
  expect(() => visibilityBatches(rows, rules, { ...scope, branches: ["A", "Z"] })).toThrow(
    /every location/,
  );
});
