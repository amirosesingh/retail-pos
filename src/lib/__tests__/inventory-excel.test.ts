import { describe, expect, it } from "vitest";
import { read, utils, write } from "xlsx";
import type { Product, Promotion, Store } from "@/core/types/pos-types";
import { inventoryMatrix, inventoryWorkbook, unitProfit, type InventoryExport } from "../inventory-excel";
import { catalogColumnPositions } from "../table-column-policy";

const p = {
  id: "p1", name: "Shoe", sku: "001", barcode: "00001234567891", category: "Sports", subCategory: "Shoes",
  cost: 60, price: 120, taxRate: 0, reorderLevel: 0, ecomVisible: true,
  stockByStore: { shop: -2, other: 4, missing: 7, foreign: 5, negative: -1 },
} as Product;
const setup: InventoryExport = {
  showMoney: true, canEcom: true, rules: {}, personalHidden: [], role: "admin", staffId: "test",
  currentStore: { id: "shop", code: "HQ" }, visible: (_, id) => id !== "missing", offers: new Map(),
  stores: Object.keys(p.stockByStore).map(id => ({ id, groupId: id === "foreign" ? "b" : "a" })) as Store[],
  settings: { defaultRule: { amount: 6, percent: 0 }, overrides: {} },
};
describe("Inventory view and Excel", () => {
  it("round trips every visible field and all pages through a real workbook", async () => {
    const rows = Array.from({ length: 1501 }, (_, i) => ({ ...p, id: String(i), name: "Item " + i }));
    const { book } = await inventoryWorkbook(rows, setup);
    const sheet = read(write(book, { type: "array", bookType: "xlsx" }), { type: "array" }).Sheets.Products;
    const cells = utils.sheet_to_json(sheet, { header: 1 });
    expect(cells).toHaveLength(1502);
    expect(cells[0]).toEqual(["Product","SKU","Barcode","Category","Sub-category","Purchase Cost","Total Unit Cost","Price","Margin","Profit / unit","On web","Stock · HQ","Other stores"]);
    expect(cells[1501]).toEqual(["Item 1500","001","00001234567891","Sports","Shoes",60,66,120,0.45,54,"Yes",-2,4]);
    expect(sheet.I2.w).toBe("45%");
  });

  it("retains small negative margins when the filtered review is exported", async () => {
    const { book } = await inventoryWorkbook([{ ...p, price: 100, cost: 100.02 }], { ...setup, settings: undefined });
    const sheet = read(write(book, { type: "array", bookType: "xlsx" }), { type: "array" }).Sheets.Products;
    expect(sheet.I2.v).toBeCloseTo(-0.0002, 8);
    expect(sheet.I2.w).toMatch(/^-0\.020?%$/);
  });

  it("honours role, individual and personal choices without shifting saved positions", async () => {
    expect(catalogColumnPositions("routes/inventory#1", ["","Product","SKU","Barcode","Category","Sub-category","Price","Stock ·  HQ","Other stores"]))
      .toEqual([0,1,11,12,2,3,6,9,10]);
    const view = { ...setup, showMoney: false, canEcom: false, personalHidden: [1,2,3,10],
      rules: { "table:routes/inventory#1:11": ["user:test"], "table:routes/inventory#1:9": ["all"] } };
    const { book } = await inventoryWorkbook([p], view);
    expect(utils.sheet_to_json(book.Sheets.Products, { header: 1 })).toEqual([["Barcode", "Price"], [p.barcode,120]]);
    expect(() => inventoryMatrix([p], { ...view, personalHidden: [1,2,3,10,6,12] })).toThrow("Select at least");
  });

  it("uses the fixed price, leaves up-to offers discretionary and preserves losses and unknown costs", () => {
    const offer = { value: 50 } as Promotion;
    expect(inventoryMatrix([p], { ...setup, offers: new Map([[p.id, offer]]) }).data[0].slice(7,10))
      .toEqual([60, -0.1, -6]);
    expect(inventoryMatrix([p], { ...setup, offers: new Map([[p.id, { ...offer, saleCampaign: { mode: "up_to" } } as Promotion]]) }).data[0].slice(7,10))
      .toEqual([120, 0.45, 54]);
    expect(unitProfit({ ...p, cost: 0 }, 12, setup.settings)).toBeNull();
    expect(unitProfit(p, 65.23, setup.settings)).toBe(-0.77);
  });
});
