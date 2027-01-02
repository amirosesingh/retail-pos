import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

// The export boundary is independent of database/session state. Keep the
// component's runtime imports isolated and never mount a register here.
vi.mock("@/lib/pos-store", () => ({ usePos: vi.fn() }));
vi.mock("@/core/types/payment-types", () => ({ activePaymentTypes: vi.fn(), usePaymentTypes: vi.fn() }));
vi.mock("@/lib/notify", () => ({ notifyError: vi.fn() }));
vi.mock("@/components/ui/button", () => ({ Button: vi.fn() }));
vi.mock("@/components/ui/input", () => ({ Input: vi.fn() }));
vi.mock("@/platforms/web/components/pos/ThemedSelect", () => ({ ThemedSelect: vi.fn() }));
vi.mock("@/platforms/web/components/pos/CardMachineSelect", () => ({ CardMachineSelect: vi.fn() }));

import * as tenderSplitModule from "@/platforms/web/components/pos/TenderSplit";
import { readRecentBanks, rememberBanks } from "@/lib/recent-banks";

describe("TenderSplit Fast Refresh boundary", () => {
  it("exports only its component, so a component edit does not invalidate changing helper exports", () => {
    expect(Object.keys(tenderSplitModule)).toEqual(["TenderSplit"]);
    expect(typeof tenderSplitModule.TenderSplit).toBe("function");
  });
  it("accepts two real reevaluations in the installed React Refresh validator", async () => {
    vi.stubGlobal("window", {});
    vi.useFakeTimers();
    try {
      const require = createRequire(import.meta.url);
      const runtime = pathToFileURL(join(dirname(require.resolve("@vitejs/plugin-react")), "refresh-runtime.js")).href;
      const { validateRefreshBoundaryAndEnqueueUpdate } = await import(/* @vite-ignore */ runtime);
      vi.resetModules();
      const updated = await import("@/platforms/web/components/pos/TenderSplit");
      expect(updated.TenderSplit).not.toBe(tenderSplitModule.TenderSplit);
      expect(validateRefreshBoundaryAndEnqueueUpdate("TenderSplit.tsx", tenderSplitModule, updated)).toBeUndefined();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});

const STORAGE_KEY = "pos.recent-banks";

function storedBanks(raw: string | null) {
  const getItem = vi.fn(() => raw);
  const setItem = vi.fn();
  vi.stubGlobal("window", { localStorage: { getItem, setItem } });
  return { getItem, setItem };
}

describe("recent bank suggestions", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reads and writes only the existing key and preserves prior string entries", () => {
    const storage = storedBanks('["Bank B",7,"Bank A",null]');
    expect(readRecentBanks()).toEqual(["Bank B", "Bank A"]);
    expect(storage.getItem).toHaveBeenCalledWith(STORAGE_KEY);
    rememberBanks([" Bank A ", "", "Bank C", "Bank C"]);
    expect(storage.setItem).toHaveBeenCalledExactlyOnceWith(STORAGE_KEY, '["Bank A","Bank C","Bank B"]');
  });

  it("places new unique names first and retains at most eight suggestions", () => {
    const storage = storedBanks('["1","2","3","4","5","6","7","8"]');
    rememberBanks(["3", "9", "10"]);
    expect(storage.setItem).toHaveBeenCalledExactlyOnceWith(STORAGE_KEY, '["3","9","10","1","2","4","5","6"]');
  });

  it.each([null, "broken json", '{"bank":"A"}', "42"])("treats absent or invalid data (%s) as no suggestions", raw => {
    storedBanks(raw);
    expect(readRecentBanks()).toEqual([]);
  });

  it("does not read or change storage for blank new names", () => {
    const storage = storedBanks('["Bank A"]');
    rememberBanks(["", "   "]);
    expect(storage.getItem).not.toHaveBeenCalled();
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it("treats read and write failures as optional hints, never as payment failures", () => {
    const storage = storedBanks(null);
    storage.getItem.mockImplementation(() => { throw new Error("denied"); });
    storage.setItem.mockImplementation(() => { throw new Error("quota"); });
    expect(readRecentBanks()).toEqual([]);
    expect(() => rememberBanks(["Bank A"])).not.toThrow();
    expect(storage.setItem).toHaveBeenCalledExactlyOnceWith(STORAGE_KEY, '["Bank A"]');
  });

  it("has no browser storage dependency during server-side rendering", () => {
    vi.stubGlobal("window", undefined);
    expect(readRecentBanks()).toEqual([]);
    expect(() => rememberBanks(["Bank A"])).not.toThrow();
  });
});
