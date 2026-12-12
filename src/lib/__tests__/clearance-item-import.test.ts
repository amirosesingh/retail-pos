import { readFileSync } from "node:fs";
import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import { readClearanceList, reviewClearanceList, clearanceProbes } from "../clearance-item-import";
const bytes = (book: XLSX.WorkBook) =>
  XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
function workbook(rows: unknown[][]) {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), "List");
  return book;
}
const tea = { status: "matched" as const, id: "00000000-0000-4000-8000-000000000001", name: "Tea" };
const mug = { ...tea, id: "00000000-0000-4000-8000-000000000002", name: "Mug" };
describe("clearance Excel import", () => {
  it("round trips the single-sheet template, preserving barcode text and real Excel percentages", async () => {
    const book = XLSX.read(readFileSync("src/assets/clearance-items.xlsx"), {
      type: "buffer",
      cellStyles: true,
      cellNF: true,
      sheetStubs: true,
    });
    expect(book.SheetNames).toEqual(["Items"]);
    const s = book.Sheets.Items;
    expect([s.A1.v, s.B1.v, s.C1.v]).toEqual(["Barcode", "Product name", "Discount (%)"]);
    expect(s.A2.z).toBe("@");
    await expect(readClearanceList(bytes(book))).rejects.toThrow(/at least one/);
    XLSX.utils.sheet_add_aoa(
      s,
      [
        ["00025", "Tea", 0.3],
        ["00030", "Mug", "50%"],
      ],
      { origin: "A2" },
    );
    s.C2.z = "0%";
    const list = await readClearanceList(bytes(book));
    expect(list.errors).toEqual([]);
    expect(clearanceProbes(list)).toEqual([
      { barcode: "00025", name: "Tea" },
      { barcode: "00030", name: "Mug" },
    ]);
    expect(reviewClearanceList(list, [tea, mug], []).additions.map((p) => p.discount)).toEqual([
      30, 50,
    ]);
    expect(
      reviewClearanceList(list, [tea, mug], [tea.id, mug.id], { [tea.id]: 30, [mug.id]: 40 })
        .additions,
    ).toEqual([{ id: mug.id, name: "Mug", barcode: "00030", discount: 50 }]);
  });
  it("keeps archive status and exact limit through Excel review without duplicating items", async () => {
    const list = await readClearanceList(
      bytes(
        workbook([
          ["Barcode", "Product name", "Discount"],
          ["0000123456789", "Tea", "30%"],
          ["0000123456789", "Tea", "30%"],
        ]),
      ),
    );
    const archived = { ...tea, archived: true };
    const review = reviewClearanceList(list, [archived, archived], []);
    expect(review.errors).toEqual([]);
    expect(review.additions).toMatchObject([
      { id: tea.id, archived: true, discount: 30, barcode: "0000123456789" },
    ]);
    expect(review.skipped).toBe(1);
  });
  it("preserves legacy SKUs and padded numeric barcodes and reports source rows", async () => {
    const book = workbook([["Barcode", "SKU"], [25, null], [], ["BAD", "SKU"], ["AMB"], ["NONE"]]);
    book.Sheets.List.A2.z = "00000";
    const list = await readClearanceList(bytes(book));
    expect(clearanceProbes(list)[0]).toEqual({ barcode: "00025" });
    const review = reviewClearanceList(
      list,
      [tea, { status: "mismatch" }, { status: "ambiguous" }, { status: "missing" }],
      [],
    );
    expect(review.errors).toEqual([
      expect.stringMatching(/Row 4.*different/),
      expect.stringMatching(/Row 5.*multiple/),
      expect.stringMatching(/Row 6.*not found/),
    ]);
    expect(() => reviewClearanceList(list, [], [])).toThrow(/incomplete/);
  });
  it("reads spaced headers, positive-section percentage formats and reports note-only rows", async () => {
    const book = workbook([
      [],
      ["Bar Code", "Item_Name", "Discount Percent", "Notes"],
      [25, "Tea", 0.325],
      [null, null, null, "internal note"],
      ["00027", "Mug", 50],
    ]);
    const sheet = book.Sheets.List;
    sheet.A3.z = "00000;[Red]-00000";
    sheet.C3.z = "0.0 %;[Red]-0.0 %";
    sheet.C5.z = "#,##0.00";
    const parsed = await readClearanceList(bytes(book));
    expect(parsed.errors).toEqual([expect.stringContaining("D4")]);
    expect(parsed.extraColumns).toEqual(["Notes"]);
    expect(clearanceProbes(parsed)).toEqual([
      { barcode: "00025", name: "Tea" },
      { barcode: "00027", name: "Mug" },
    ]);
    expect(parsed.rows.map((row) => [row.number, row.discount])).toEqual([
      [3, 32.5],
      [5, 50],
    ]);
  });
  it("matches wrapped product names on the same row and preserves adjacent barcode and decimal rate", async () => {
    const book = workbook([
      ["Product\nname", "Bar\nCode", "Discount\n(%)"],
      ["Green\r\n  Tea", "00025", "30.25\n%"],
      [],
      ["陶瓷\n茶杯", "00027", 50],
    ]);
    const list = await readClearanceList(bytes(book));
    expect(list.errors).toEqual([]);
    expect(clearanceProbes(list)).toEqual([
      { name: "Green Tea", barcode: "00025" },
      { name: "陶瓷 茶杯", barcode: "00027" },
    ]);
    expect(list.rows.map((row) => [row.number, row.discount])).toEqual([
      [2, 30.25],
      [4, 50],
    ]);
  });
  it("requires a choice even if Items exists and reads only the chosen worksheet", async () => {
    const book = workbook([["not an item sheet"]]);
    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet([
        ["Barcode", "Discount"],
        ["00022", 10],
      ]),
      "Items",
    );
    const offers = XLSX.utils.aoa_to_sheet([
      [],
      ["Product name", "Barcode", "Discount (%)"],
      ["Tea", "00025", "30,25%"],
      [],
      [],
      ["Mug", "00027", 50],
    ]);
    XLSX.utils.book_append_sheet(book, offers, "Weekend offers");
    const file = bytes(book);
    await expect(readClearanceList(file)).rejects.toThrow(/Choose a worksheet/);
    await expect(readClearanceList(file, async () => null)).rejects.toMatchObject({
      name: "AbortError",
    });
    await expect(readClearanceList(file, async () => "Missing")).rejects.toThrow(
      /from this workbook/,
    );
    const list = await readClearanceList(file, async (names) => {
      expect(names).toEqual(["List", "Items", "Weekend offers"]);
      return "Weekend offers";
    });
    expect(list.errors).toEqual([]);
    expect(list.sheetName).toBe("Weekend offers");
    expect(list.rows.map((r) => [r.number, r.discount])).toEqual([
      [3, 30.25],
      [6, 50],
    ]);
    expect(clearanceProbes(list).map((p) => p.barcode)).toEqual(["00025", "00027"]);
  });
  it("reports data in an unheaded column even when the row also contains a valid item", async () => {
    const parsed = await readClearanceList(
      bytes(
        workbook([
          ["Barcode", null, "Discount"],
          ["00025", "stray value", 30],
        ]),
      ),
    );
    expect(parsed.errors).toEqual([expect.stringMatching(/B2.*no header/)]);
  });
  it("checks capacity, duplicate rates, missing discounts and unsafe cells", async () => {
    const book = workbook([
      ["Barcode", "Discount"],
      ["001", 30],
      ["001", 50],
      ["003", null],
      [123, 101],
      [1e15, 20],
    ]);
    book.Sheets.List.B2.f = "15+15";
    const list = await readClearanceList(bytes(book));
    expect(list.errors.join(" ")).toMatch(/B2.*value/);
    for (const a of ["B4", "B5", "A6"]) expect(list.errors.join(" ")).toContain(a);
    const rows = await readClearanceList(
      bytes(
        workbook([
          ["Product name", "Discount"],
          ["Tea", 30],
          ["Tea", 50],
        ]),
      ),
    );
    const review = reviewClearanceList(
      rows,
      [tea, tea],
      Array.from({ length: 5000 }, (_, i) => String(i)),
    );
    expect(review.errors).toEqual([
      expect.stringMatching(/Row 3.*conflicting/),
      expect.stringMatching(/5,001.*5,000.*Remove 1 item/),
    ]);
  });
  it("rejects malformed, oversized identifiers and duplicate headers", async () => {
    await expect(readClearanceList(new ArrayBuffer(8))).rejects.toThrow(/xlsx/);
    await expect(readClearanceList(bytes(workbook([["SKU", " sku "]])))).rejects.toThrow(/B1/);
    await expect(readClearanceList(bytes(workbook([["Product name"], ["Tea"]])))).rejects.toThrow(
      /Discount/,
    );
  });
});
