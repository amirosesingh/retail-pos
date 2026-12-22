import { describe, expect, it, vi } from "vitest";
import type { Product } from "@/core/types/pos-types";
import { applyCostChanges, percentageCost, previewCost, purchaseCostOp } from "../inventory-purchase-cost";
import { withRelativeStock } from "../sync-stock";

const p: Product = {
  id: "p", name: "Runner", sku: "SKU", barcode: "001", category: "Sports", taxRate: 0, reorderLevel: 2,
  price: 100, cost: 0, archived: true, stockByStore: { branch: -1 },
};
const change = { id: p.id, price: p.price, cost: 0, next: 70 };

describe("bulk purchase costs", () => {
  it("supports both interpretations and rounds half cents once", () => {
    expect(percentageCost(100, "30", "below")).toBe(70);
    expect(percentageCost(100, "30", "of")).toBe(30);
    expect(percentageCost(2.01, "50", "of")).toBe(1.01);
    expect(percentageCost(8.25, "12,50", "below")).toBe(7.22);
    expect(percentageCost(12.999, "100", "of")).toBe(13);
    expect(percentageCost(25, "0", "below")).toBe(25);
  });
  it("rejects invalid input and amounts that round to zero", () => {
    for (const value of ["", "-2", "1.234", "20%", "20 3", "101", "100.01", "1e2", "."]) {
      expect(percentageCost(100, value, "of")).toBeNull();
      expect(percentageCost(100, value, "below")).toBeNull();
    }
    for (const price of [0, -1, NaN, Infinity, 0.01]) expect(percentageCost(price, "20", "of")).toBeNull();
    expect(percentageCost(100, "100", "below")).toBeNull();
    expect(percentageCost(100, "0", "of")).toBeNull();
  });
  it("protects known costs until chosen and does not rewrite equal values", () => {
    const known = { ...p, cost: 40 };
    expect(previewCost(known, "of", "30", false).status).toBe("Protected");
    expect(previewCost(known, "of", "40", true).status).toBe("Unchanged");
    expect(previewCost(known, "of", "30", true)).toMatchObject({ change: { cost: 40, next: 30 } });
    expect(previewCost(p, "below", "30", false)).toMatchObject({ change });
  });
  it("checks identity and current values and only updates cost in both write paths", () => {
    for (const product of [undefined, { ...p, id: "other" }, { ...p, price: 111 }, { ...p, cost: 1 }])
      expect(() => purchaseCostOp(change, product)).toThrow();
    const op = purchaseCostOp(change, p);
    expect(op).toEqual({ kind: "update", table: "products", match: { id: p.id, cost_price: 0 },
      values: { cost_price: 70 }, requireMatch: true });
    expect(withRelativeStock([op])).toEqual({ ops: [op], deltas: [] });
    expect(p.cost).toBe(0);
  });
  it("stops on refusal and distinguishes a queued operation from a confirmed save", async () => {
    const changes = ["a", "b", "c"].map(id => ({ ...change, id }));
    const save = vi.fn().mockResolvedValueOnce("local").mockResolvedValueOnce("offline");
    const progress = vi.fn();
    await expect(applyCostChanges([change, change], save, progress)).rejects.toThrow("distinct");
    await expect(applyCostChanges(changes, save, progress)).resolves.toEqual({ local: 1, cloud: 0, offline: 1 });
    expect(save).toHaveBeenCalledTimes(2);
    save.mockReset().mockResolvedValueOnce("cloud").mockRejectedValueOnce(new Error("changed"));
    await expect(applyCostChanges(changes, save, progress)).rejects.toThrow("changed");
    expect(save).toHaveBeenCalledTimes(2);
    expect(progress).toHaveBeenLastCalledWith({ local: 0, cloud: 1, offline: 0 });
  });
});
