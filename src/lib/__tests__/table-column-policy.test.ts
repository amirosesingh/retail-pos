import { describe, expect, it } from "vitest";
import { catalogColumnPositions, tableColumnHidden, withTableColumnRule } from "../table-column-policy";

it("keeps inventory rules aligned when cost and web columns are permission-gated", () => {
  expect(catalogColumnPositions("routes/inventory#1", ["", "Product", "Category", "Price", "Margin", "Stock · STR1", "Other stores"]))
    .toEqual([0, 1, 2, 6, 7, 9, 10]);
});

describe("payment table preferences", () => {
  const id = "platforms/web/components/pos/PaymentsReport#2";
  it("preserves old positions after moving payment details to the front", () => {
    expect(catalogColumnPositions(id, ["Payment method", "Amount received", "Bank / machine", "Status",
      "Receipt", "Cashier", "Date & time", "Store"])).toEqual([4, 5, 6, 7, 1, 3, 0, 2]);
  });
  it("respects existing method and receipt restrictions for the separated fields", () => {
    const rules = withTableColumnRule({}, id, 4, "role:cashier", true);
    expect(tableColumnHidden(rules, id, 6, "cashier", null)).toBe(true);
    expect(tableColumnHidden(rules, id, 6, "admin", null)).toBe(false);
    expect(tableColumnHidden(rules, id, 7, "cashier", "sam", { [`display:table:${id}:1`]: false })).toBe(true);
    expect(tableColumnHidden(rules, id, 7, "admin", null)).toBe(false);
  });
});

describe("table column settings", () => {
  it("applies all, role, and individual restrictions independently", () => {
    let rules = withTableColumnRule({}, "inventory/products", 3, "role:cashier", true);
    rules = withTableColumnRule(rules, "inventory/products", 4, "user:alice", true);
    expect(tableColumnHidden(rules, "inventory/products", 3, "cashier", "bob")).toBe(true);
    expect(tableColumnHidden(rules, "inventory/products", 3, "admin", "bob")).toBe(false);
    expect(tableColumnHidden(rules, "inventory/products", 4, "admin", "alice")).toBe(true);
    rules = withTableColumnRule(rules, "inventory/products", 2, "all", true);
    expect(tableColumnHidden(rules, "inventory/products", 2, "admin", "bob")).toBe(true);
    expect(tableColumnHidden(rules, "inventory/products", 2, "cashier", "alice")).toBe(true);
  });
  it("removes just the selected restriction", () => {
    const rules = withTableColumnRule({ "table:a:1": ["all", "role:cashier"] }, "a", 1, "all", false);
    expect(rules["table:a:1"]).toEqual(["role:cashier"]);
  });
});
