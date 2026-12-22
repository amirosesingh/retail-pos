import { describe, expect, it } from "vitest";
import { emptyUnitCostSettings, totalUnitCost, updateUnitCostRules } from "@/lib/total-unit-cost";

describe("Total Unit Cost planning estimate", () => {
  it("rounds once at the final cent, including decimal charges and imported prices", () => {
    const estimate = (cost: number, percent: number, amount = 0) =>
      totalUnitCost(cost, "a", { defaultRule: { percent, amount }, overrides: {} });
    expect(estimate(1.9, 15)).toBe(2.19);
    expect(estimate(1.74, 25)).toBe(2.18);
    expect(estimate(17.15, 10)).toBe(18.87);
    expect(estimate(1.005, 0)).toBe(1.01);
    expect(estimate(1.004, 0, 0.001)).toBe(1.01);
    expect(estimate(1.004, 0, 0.000999)).toBe(1);
    expect(estimate(0.29, 50)).toBe(0.44);
    expect(estimate(1, 0, 1e-7)).toBe(1);
    for (const rate of [0, 10, 15, 25, 35, 99]) {
      for (let cents = 1; cents <= 5000; cents++) {
        const expected = Math.floor((cents * (100 + rate) + 50) / 100) / 100;
        if (estimate(cents / 100, rate) !== expected) throw new Error(`Rounding mismatch at ${cents} cents + ${rate}%`);
      }
    }
  });

  it("uses the bulk default without changing the purchase cost", () => {
    const settings = updateUnitCostRules(emptyUnitCostSettings, "default", [], { percent: 20, amount: 3 });
    const purchaseCost = 10;
    expect(totalUnitCost(purchaseCost, "item-a", settings)).toBe(15);
    expect(purchaseCost).toBe(10);
  });

  it("preserves a custom item when the bulk default changes and resets only selected items", () => {
    const initial = updateUnitCostRules(emptyUnitCostSettings, "selected", ["item-a"], { percent: 35, amount: 2 });
    const changed = updateUnitCostRules(initial, "default", [], { percent: 20, amount: 1 });
    expect(totalUnitCost(100, "item-a", changed)).toBe(137);
    expect(totalUnitCost(100, "item-b", changed)).toBe(121);
    const reset = updateUnitCostRules(changed, "reset", ["item-a"], { percent: 0, amount: 0 });
    expect(totalUnitCost(100, "item-a", reset)).toBe(121);
  });

  it("rejects invalid rules and missing purchase costs", () => {
    expect(() => updateUnitCostRules(emptyUnitCostSettings, "default", [], { percent: -1, amount: 0 })).toThrow();
    expect(totalUnitCost(Number.NaN, "item-a")).toBeNull();
    expect(totalUnitCost(-1, "item-a")).toBeNull();
  });

  it("rehydrates the rules from the existing backend settings JSON", async () => {
    const { rowToSettings } = await import("@/core/api/pos-db");
    const saved = updateUnitCostRules(emptyUnitCostSettings, "selected", ["item-a"], { percent: 35, amount: 2 });
    const loaded = rowToSettings({ integration_settings: { totalUnitCost: saved } });
    expect(loaded.integrations.totalUnitCost).toEqual(saved);
    expect(totalUnitCost(100, "item-a", loaded.integrations.totalUnitCost)).toBe(137);
  });
});
