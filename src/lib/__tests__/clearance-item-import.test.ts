import { readFileSync } from "node:fs";
import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import type { Product } from "@/core/types/pos-types";
import { readClearanceList, reviewClearanceList } from "../clearance-item-import";

const tea: Product = {
  id: "tea",
  name: "Tea",
  sku: "T01",
  barcode: "00025",
  barcodes: ["00026"],
  variants: [{ code: "00027" }],
  price: 4,
  cost: 2,
  stockByStore: {},
  category: "Tea",
  reorderLevel: 0,
  taxRate: 0,
};
const mug = {
  ...tea,
  id: "mug",
  name: "Mug",
  sku: "M01",
  barcode: "030",
  barcodes: [],
  variants: [],
};
const bytes = (book: XLSX.WorkBook) =>
  XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
function workbook(rows: unknown[][]) {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), "List");
  return book;
}
async function review(rows: unknown[][], products = [tea, mug], selected: string[] = []) {
  return reviewClearanceList(await readClearanceList(bytes(workbook(rows))), products, selected);
}

describe("clearance Excel item list", () => {
  it("round trips the shipped template with leading zeros, alias and variant barcodes, and existing selections", async () => {
    const book = XLSX.read(readFileSync("src/assets/clearance-items.xlsx"), {
      type: "buffer",
      cellStyles: true,
      cellNF: true,
      sheetStubs: true,
    });
    const sheet = book.Sheets.Items;
    expect(sheet.A1.v).toBe("SKU");
    expect(sheet.B1.v).toBe("Barcode");
    expect(sheet.A2.z).toBe("@");
    expect(sheet.B1001.z).toBe("@");
    await expect(readClearanceList(bytes(book))).rejects.toThrow(/at least one/);
    XLSX.utils.sheet_add_aoa(
      sheet,
      [
        ["", "00026"],
        [" t01 ", "00025"],
        ["", "00027"],
        ["m01", "030"],
      ],
      { origin: "A2" },
    );
    const result = reviewClearanceList(await readClearanceList(bytes(book)), [tea, mug], ["mug"]);
    expect(result).toEqual({ additions: [tea], skipped: 3, errors: [] });
  });
  it("uses only the current location and rejects a mismatch, duplicate barcode and unknown SKU at original cells", async () => {
    const dup = { ...mug, barcode: tea.barcode };
    const result = await review(
      [["Barcode", "SKU"], ["", tea.sku], [], ["00026", "M01"], ["00025"], ["", "PRIVATE"]],
      [tea, dup],
    );
    expect(result.errors).toEqual([
      expect.stringMatching(/Row 4.*different/),
      expect.stringMatching(/A5.*multiple/),
      expect.stringMatching(/B6.*not found/),
    ]);
  });
  it("preserves a zero mask and rejects unsafe numeric or calculated values and rows without codes", async () => {
    const book = workbook([
      ["Barcode", "Notes"],
      [25],
      [123],
      [4],
      [1],
      [1_000_000_000_000_000],
      [" ", "Missing SKU"],
    ]);
    const sheet = book.Sheets.List;
    sheet.A2.z = "00000";
    sheet.A3.f = "1+122";
    sheet.A4.z = "m/d/yy";
    sheet.A5.z = "0.00";
    const result = reviewClearanceList(await readClearanceList(bytes(book)), [tea], []);
    expect(result.additions).toEqual([tea]);
    expect(result.errors).toEqual([
      expect.stringMatching(/A3.*formula/),
      expect.stringMatching(/A4.*text/),
      expect.stringMatching(/A5.*text/),
      expect.stringMatching(/A6.*text/),
      expect.stringMatching(/Row 7.*SKU/),
    ]);
  });
  it("checks the combined capacity and permits a re-import without adding duplicate items", async () => {
    const selected = Array.from({ length: 1000 }, (_, i) => String(i));
    expect((await review([["SKU"], ["T01"]], [tea], selected)).errors).toEqual([
      expect.stringMatching(/1000/),
    ]);
    expect(await review([["Barcode"], [30]], [{ ...mug, barcode: "30" }], ["mug"])).toEqual({
      additions: [],
      skipped: 1,
      errors: [],
    });
  });
  it("requires an Excel workbook with unambiguous headers", async () => {
    await expect(readClearanceList(new ArrayBuffer(8))).rejects.toThrow(/xlsx/);
    await expect(readClearanceList(bytes(workbook([["SKU", " sku "]])))).rejects.toThrow(/B1/);
    await expect(readClearanceList(bytes(workbook([["Name"], ["Tea"]])))).rejects.toThrow(/header/);
  });
});
