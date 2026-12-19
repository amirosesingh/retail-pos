import { describe, expect, it } from "vitest";
import type { Store } from "@/core/types/pos-types";
import { assignedWebLocation, hasAssignedLocation, selectedLocation, stateForLocation } from "@/core/api/location-directory";
import { dataReadIdentity, dataSnapshotReady } from "../data-read-attempt";

const store = (id: string, options: Partial<Store> = {}) => ({ id, active: true, ...options } as Store);
const first = store("demo");
const assigned = store("sender");
const location = assignedWebLocation("web", false, " sender ");

describe("warehouse account on first sign-in", () => {
  it.each(["", "demo", "stale"])("uses its own branch before discovery and after refresh (saved %s)", saved => {
    const initial = { currentStoreId: saved, stores: [] as Store[], sales: ["retained"] };
    const current = stateForLocation(initial, location);
    expect(current.currentStoreId).toBe("sender");
    expect(current.sales).toBe(initial.sales);
    expect(selectedLocation([], current.currentStoreId)).toBeUndefined();
    const stores = [first, assigned];
    const snapshot = stateForLocation({ ...initial, currentStoreId: stores[0].id, stores }, location);
    expect(selectedLocation(stores, snapshot.currentStoreId)).toBe(assigned);
    expect(hasAssignedLocation(stores, location)).toBe(true);
    expect(stateForLocation(snapshot, location)).toBe(snapshot);
    expect(initial.currentStoreId).toBe(saved);
    const key = dataReadIdentity("staff", "online", current.currentStoreId);
    expect(dataSnapshotReady(true, true, key, dataReadIdentity("staff", "online", "demo"))).toBe(false);
    expect(dataSnapshotReady(true, true, key, dataReadIdentity("staff", "online", snapshot.currentStoreId))).toBe(true);
  });

  it("does not substitute another store for a missing, inactive or archived branch on retry", () => {
    for (const stores of [[], [first], [first, store("sender", { active: false })],
      [first, store("sender", { archivedAt: "2026-12-19T00:00:00Z" })]]) {
      expect(hasAssignedLocation(stores, location)).toBe(false);
    }
    expect(hasAssignedLocation([assigned], location)).toBe(true);
  });

  it("honours a changed assignment and preserves native bindings and admin selection", () => {
    const held = { currentStoreId: "sender" };
    expect(stateForLocation(held, assignedWebLocation("web", false, "next")).currentStoreId).toBe("next");
    for (const assignment of [assignedWebLocation("web", true, null), assignedWebLocation("web", true, "next"),
      ...["android", "ios", "electron"].map(platform => assignedWebLocation(platform, false, "next"))]) {
      expect(assignment).toBeNull();
      expect(stateForLocation(held, assignment)).toBe(held);
      expect(hasAssignedLocation([], assignment)).toBe(true);
    }
  });
});
