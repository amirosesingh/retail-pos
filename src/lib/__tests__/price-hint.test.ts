import { describe, expect, it } from "vitest";
import { needsPriceReconciliation, preferPriceSignal } from "../price-hint";

const hint = (reason: string) => ({ table: "settings_scoped", reason });
const db = hint("database-trigger:settings_scoped");
const broadcast = hint("broadcast:settings_scoped");

describe("price-only notifications", () => {
  it("reconciles private database and committed changes without relying on a product ID", () => {
    for (const event of [db, hint("desktop:committed"), hint("pull:settings_scoped")])
      expect(needsPriceReconciliation(event)).toBe(true);
  });
  it("never starts a broad refresh from a public broadcast or unrelated setting", () => {
    expect(needsPriceReconciliation(broadcast)).toBe(false);
    expect(needsPriceReconciliation({ ...db, table: "app_users" })).toBe(false);
    expect(needsPriceReconciliation(hint("realtime:subscribed"))).toBe(false);
  });
  it("does not let public broadcasts replace verified signals in the same burst", () => {
    expect(preferPriceSignal(db, broadcast)).toBe(db);
    expect(preferPriceSignal(broadcast, db)).toBe(db);
    expect(preferPriceSignal(undefined, db)).toBe(db);
    const unrelated = { table: "staff_roles", reason: "broadcast:staff_roles" };
    expect(preferPriceSignal({ ...unrelated, reason: "pull:staff_roles" }, unrelated)).toBe(unrelated);
  });
});
