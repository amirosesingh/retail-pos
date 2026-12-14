import { describe, expect, it } from "vitest";
import {
  allFields,
  changeCondition,
  emptySearch,
  filterList,
  type Condition,
  type ListColumns,
} from "../list-search";
const rows = [
  { id: "POS-123", label: "Jasmine Tea", total: 10.55, items: ["Tea", "Cup"], private: "secret" },
  { id: "POS-1234", label: "Gift", total: 0, items: [], private: "" },
  { id: "POS-002", label: "Tea", total: 100, items: ["Black Tea"], private: "" },
];
const cols: ListColumns<(typeof rows)[number]> = {
  Name: (r) => r.label,
  Total: (r) => r.total,
  Item: (r) => r.items,
  "Sale ID": (r) => r.id,
};
const q = (value: string, op: Condition["op"] = "contains", end = "") => ({ value, op, end });
const find = (terms: Record<string, Condition>, mode: "all" | "any" = "all") =>
  filterList(rows, cols, { mode, terms }, ["Sale ID"]);
describe("Scoped list search", () => {
  it("combines fields and preserves row order", () => {
    const terms = { Name: q("Tea"), Total: q("10.55", "between", "10.55") };
    expect(find(terms)).toEqual([rows[0]]);
    expect(find(terms, "any")).toEqual([rows[0], rows[2]]);
    expect(find({ Name: q("tea", "exact"), Total: q("99.99", "gt") })).toEqual([rows[2]]);
  });
  it("distinguishes empty values, zero, invalid ranges and leading zeros", () => {
    expect(find({ Total: q("", "zero"), Item: q("", "empty") })).toEqual([rows[1]]);
    expect(find({ Total: q("11", "between", "10") })).toEqual([]);
    expect(find({ [allFields]: q("0100") })).toEqual([]);
    expect(find({ Total: q("10.55x", "lt") })).toEqual([]);
  });
  it("keeps global receipt identifiers exact while allowing deliberate direct searches", () => {
    expect(find({ [allFields]: q(" pos-123 ") })).toEqual([rows[0]]);
    expect(find({ "Sale ID": q("pos-123") })).toEqual(rows.slice(0, 2));
  });
  it("searches permitted getters only and clears stale filters", () => {
    expect(find({ [allFields]: q("secret") })).toEqual([]);
    expect(find({ private: q("secret") })).toBe(rows);
    expect(find({ Item: q("cup", "excludes") })).toEqual(rows.slice(1));
    const state = changeCondition(emptySearch(), "Name", q("TEA"));
    expect(filterList(rows, cols, changeCondition(state, "Name", null))).toBe(rows);
  });
});
