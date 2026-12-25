import { afterEach, expect, it, vi } from "vitest";
import type { Sale } from "@/core/types/pos-types";
import {
  readRules,
  saveRules,
  saveSizeCount,
  reviewVisibilityPrices,
} from "@/core/api/report-visibility";
import { visibilityBatches } from "../report-visibility";
import { quantityRetry } from "../quantity-retry";
import type { VisibilityBatch } from "../report-visibility";

const fixture = vi.hoisted(() => ({
  getState: vi.fn(),
  rpc: vi.fn(),
  signedIn: true,
  windows: false,
  epoch: 1,
  project: "https://first.invalid",
  bridge: true,
}));
vi.mock("@/integrations/supabase/external-client", () => ({
  authenticatedExternalClientSnapshot: async () => (fixture.signedIn ? { rpc: fixture.rpc } : null),
}));
vi.mock("@/core/local-db/local-db", () => ({
  localConfigurationBridge: () => (fixture.bridge ? {} : null),
  localDb: () => ({ database: { getState: fixture.getState } }),
}));
vi.mock("@/platform-config/features", () => ({
  isWindowsShell: () => fixture.windows,
  isWebShell: () => !fixture.windows,
}));
vi.mock("@/lib/session-epoch", () => ({ sessionEpoch: () => fixture.epoch }));
vi.mock("@/lib/external-supabase-config", () => ({
  publicSupabaseConfig: () => ({ url: fixture.project }),
}));

const batch: VisibilityBatch = {
  staff: "operator",
  scope: "branch",
  branch: "A",
  branches: ["A"],
  hidden: true,
  operation: crypto.randomUUID(),
  items: [
    { id: crypto.randomUUID(), line: 2, barcode: "0001", name: "Test", price: "5", before: [] },
  ],
};
const signal = new AbortController().signal;
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  Object.assign(fixture, {
    bridge: true,
    epoch: 1,
    windows: false,
    signedIn: true,
    project: "https://first.invalid",
  });
});

it("resumes only the unconfirmed Excel row after a lost reply and failed rules read", async () => {
  vi.stubGlobal("navigator", { onLine: true });
  const plan = ["Boots", "Bag"].map((name) => ({
    name,
    change: {
      sizeAction: "intake" as const,
      product: crypto.randomUUID(),
      operation: crypto.randomUUID(),
      counts: [{ code: "", qty: 2, units: 5 }],
    },
  }));
  const received = new Set<string>();
  fixture.rpc.mockImplementation((_name, { req }) => ({
    abortSignal: async () => {
      received.add(req.operation);
      return { data: { operation: req.operation } };
    },
  }));
  const open = () => quantityRetry("operator", "A");
  const first = open();
  first.checkpoint(plan, 0);
  await saveSizeCount(plan[0]!.change, "A", "operator", 1, signal);
  const interrupted = first.checkpoint(plan, 1);
  fixture.rpc.mockImplementationOnce((_name, { req }) => ({
    abortSignal: async () => {
      received.add(req.operation);
      vi.stubGlobal("navigator", { onLine: false });
      return { data: { operation: req.operation } };
    },
  }));
  await expect(saveSizeCount(plan[1]!.change, "A", "operator", 1, signal)).rejects.toThrow(
    /Reconnect/,
  );
  await expect(readRules("operator", ["A"], 1, signal, "manage")).rejects.toThrow(/Reconnect/);
  vi.stubGlobal("navigator", { onLine: true });
  const reopened = open();
  const pending = reopened.read()!;
  expect(pending.done).toBe(1);
  expect(() => reopened.checkpoint(plan, 0)).toThrow();
  expect(() => reopened.checkpoint(structuredClone(plan), 1)).toThrow();
  const retry = reopened.checkpoint(pending.plan, pending.done);
  expect(first.finish(interrupted)).toBe(false);
  await saveSizeCount(retry.plan[retry.done]!.change, "A", "operator", 1, signal);
  expect(fixture.rpc).toHaveBeenCalledTimes(3);
  expect(fixture.rpc.mock.calls[2]).toEqual(fixture.rpc.mock.calls[1]);
  expect(received.size).toBe(2);
  expect(reopened.finish(retry)).toBe(true);
  expect(open().read()).toBeUndefined();
});

it("keeps a pending manual save private to its operator, branch, project and sign-in", () => {
  const plan = [
    {
      name: "Bag",
      change: { product: "bag", sizeAction: "intake" as const, operation: crypto.randomUUID() },
    },
  ];
  const original = quantityRetry("operator", "A");
  const attempt = original.checkpoint(plan, 0);
  expect(quantityRetry("operator", "A").read()).toBe(attempt);
  expect(quantityRetry("other", "A").read()).toBeUndefined();
  expect(quantityRetry("operator", "B").read()).toBeUndefined();
  fixture.project = "https://other.invalid";
  expect(original.read()).toBeUndefined();
  expect(quantityRetry("operator", "A").read()).toBeUndefined();
  expect(() => original.checkpoint(plan, 0)).toThrow();
  fixture.project = "https://first.invalid";
  fixture.epoch++;
  expect(quantityRetry("operator", "A").read()).toBeUndefined();
  expect(original.finish(attempt)).toBe(false);
  expect(() => original.checkpoint(plan, 0)).toThrow();
});

it("pages only the receipts that need size evidence and requires the exact count acknowledgement", async () => {
  vi.stubGlobal("navigator", { onLine: true });
  const from = "2026-12-25T00:00:00Z";
  const header = [
    {
      branch: "A",
      products: [],
      asOf: from,
      periods: [],
      sizePeriods: [{ product: "p", run: "op", from, until: null, review: false }],
    },
  ];
  fixture.rpc.mockImplementation((_name, { req }) => ({
    abortSignal: async () => ({ data: req.receipts ? [] : header }),
  }));
  const sales = Array.from(
    { length: 252 },
    (_, i) =>
      ({
        id: crypto.randomUUID(),
        storeId: "A",
        createdAt: from,
        lines: [{ productId: i === 251 ? "other" : "p" }],
      }) as Sale,
  );
  await readRules("operator", ["A"], 1, signal, "view", [...sales, sales[0]!]);
  expect(fixture.rpc.mock.calls.slice(1).map((c) => c[1].req.receipts.length)).toEqual([250, 1]);
  const change = {
    product: "p",
    sizeAction: "close" as const,
    operation: crypto.randomUUID(),
    run: "op",
  };
  const save = () => saveSizeCount(change, "A", "operator", 1, signal);
  await expect(save()).rejects.toThrow(/not confirmed/);
  fixture.rpc.mockReturnValueOnce({
    abortSignal: async () => ({ data: { operation: change.operation } }),
  });
  await save();
  expect(fixture.rpc.mock.calls[3]).toEqual(fixture.rpc.mock.calls[4]);
  vi.stubGlobal("navigator", { onLine: false });
  await expect(save()).rejects.toThrow(/Reconnect/);
});

it("holds physical intake and removals on local tills, offline and after sign-out", async () => {
  vi.stubGlobal("navigator", { onLine: true });
  fixture.windows = true;
  for (const sizeAction of ["intake", "stockOut"] as const) {
    const change = { product: "p", operation: crypto.randomUUID(), sizeAction };
    fixture.getState.mockResolvedValueOnce({ enabled: true, connected: true, state: "ready" });
    await expect(saveSizeCount(change, "A", "operator", 1, signal)).rejects.toThrow(/local stock/);
    await expect(saveSizeCount(change, "A", "operator", 0, signal)).rejects.toThrow(/Reconnect/);
    vi.stubGlobal("navigator", { onLine: false });
    await expect(saveSizeCount(change, "A", "operator", 1, signal)).rejects.toThrow(/Reconnect/);
    vi.stubGlobal("navigator", { onLine: true });
  }
  expect(fixture.rpc).not.toHaveBeenCalled();
});

it("checks the actual Windows product writer on each attempt while online settings stay available", async () => {
  vi.stubGlobal("navigator", { onLine: true });
  fixture.windows = true;
  fixture.rpc.mockReturnValue({
    abortSignal: async () => ({ data: { operation: batch.operation, count: 1 } }),
  });
  fixture.bridge = false;
  await expect(saveRules(batch, 1, signal)).rejects.toThrow(/online Inventory/);
  fixture.bridge = true;
  fixture.getState.mockResolvedValueOnce({ enabled: true, connected: true, state: "ready" });
  await expect(saveRules(batch, 1, signal)).rejects.toThrow(/online Inventory/);
  fixture.getState.mockResolvedValueOnce({ enabled: true, connected: false });
  await expect(saveRules(batch, 1, signal)).rejects.toThrow(/unavailable/);
  fixture.getState.mockResolvedValueOnce(null);
  await expect(saveRules(batch, 1, signal)).rejects.toThrow(/verified/);
  expect(fixture.rpc).not.toHaveBeenCalled();
  fixture.getState.mockResolvedValueOnce({ enabled: false, connected: false });
  await saveRules(batch, 1, signal);
  expect(fixture.rpc).toHaveBeenCalledWith("sales_report_visibility", {
    req: { ...batch, version: 2 },
  });
  const existing = { ...batch, items: batch.items.map((i) => ({ ...i, price: undefined })) };
  await saveRules(existing, 1, signal);
  expect(fixture.rpc).toHaveBeenCalledTimes(2);
});

it("previews only selected existing prices, fences retries and verifies both write counts", async () => {
  vi.stubGlobal("navigator", { onLine: true });
  const rows = Array.from({ length: 241 }, (_, i) => ({
    id: String(i),
    line: i + 2,
    name: "Shoe " + i,
    barcode: "00" + i,
  }));
  const diffs = rows.map((row) => ({ ...row, current: 10, excel: 12.5, revision: "7" }));
  const scope = {
    branch: "A",
    branches: ["A"],
    scope: "branch" as const,
    hidden: true,
    staff: "operator",
  };
  const eligible = new Set(rows.map((r) => r.id));
  const groups = visibilityBatches(rows, new Map([["A", new Set(["0", "1"])]]), scope, eligible);
  const review = (selected: Set<string>) =>
    reviewVisibilityPrices(groups, diffs, selected, "branch", 1, signal);
  const kept = await review(new Set());
  expect(kept.flatMap((b) => b.items)).toHaveLength(239);
  expect(fixture.rpc).not.toHaveBeenCalled();
  let price = 10;
  fixture.rpc.mockImplementation((name, params) => ({
    abortSignal: async () => {
      expect(name).toBe("review_catalogue_sheet");
      expect(params.p_operation).toBeNull();
      const items = params.p_request.items as { id: string }[];
      return {
        data: {
          plan: items.map(({ id }) => ({
            id,
            before: { price },
            changes: { price: 12.5 },
            effectivePrice: 12.5,
          })),
        },
      };
    },
  }));
  const selected = new Set(["0", "100", "240"]);
  const plan = await review(selected);
  expect(plan.flatMap((b) => b.items)).toHaveLength(240);
  expect(plan.flatMap((b) => b.pricing?.items.map((i) => i.id))).toEqual([...selected]);
  expect(plan.map((b) => b.items.length)).toEqual([99, 100, 41]);
  price = 11;
  await expect(review(selected)).rejects.toThrow(/Price changed/);
  const first = plan[0]!;
  const receipt = { operation: first.operation, count: first.items.length };
  fixture.rpc.mockReturnValue({ abortSignal: async () => ({ data: receipt }) });
  await expect(saveRules(first, 1, signal)).rejects.toThrow(/not confirmed/);
  fixture.rpc.mockReturnValue({
    abortSignal: async () => ({ data: { ...receipt, priceCount: 1 } }),
  });
  await saveRules(first, 1, signal);
  expect(fixture.rpc.mock.calls.at(-1)).toEqual(fixture.rpc.mock.calls.at(-2));
  expect(fixture.rpc).toHaveBeenLastCalledWith("save_visibility_import", {
    req: { ...first, version: 2 },
  });
  fixture.windows = true;
  await expect(saveRules(first, 1, signal)).rejects.toThrow(/web Inventory/);
  fixture.windows = false;
  fixture.epoch++;
  await expect(saveRules(first, 1, signal)).rejects.toThrow(/Reconnect/);
});

it("never treats stale, offline, denied or incomplete reads as an empty list", async () => {
  const read = () => readRules("operator", ["A"], 1, signal);
  vi.stubGlobal("navigator", { onLine: false });
  await expect(read()).rejects.toThrow(/Reconnect/);
  vi.stubGlobal("navigator", { onLine: true });
  fixture.signedIn = false;
  await expect(read()).rejects.toThrow(/Sign in/);
  fixture.signedIn = true;
  expect(fixture.rpc).not.toHaveBeenCalled();
  fixture.rpc.mockReturnValueOnce({ abortSignal: async () => ({ error: { code: "42501" } }) });
  await expect(read()).rejects.toThrow(/permissions/);
  fixture.rpc.mockReturnValueOnce({ abortSignal: async () => ({ data: [] }) });
  await expect(read()).rejects.toThrow(/verify/);
  fixture.rpc.mockReturnValueOnce({
    abortSignal: async () => {
      fixture.epoch++;
      return { data: [{ branch: "A", products: [] }] };
    },
  });
  await expect(read()).rejects.toThrow(/Reconnect/);
});

it("requires matching operation and count after a write", async () => {
  vi.stubGlobal("navigator", { onLine: true });
  for (const data of [
    null,
    { operation: "other", count: 1 },
    { operation: batch.operation, count: 0 },
  ]) {
    fixture.rpc.mockReturnValueOnce({ abortSignal: async () => ({ data }) });
    await expect(saveRules(batch, 1, signal)).rejects.toThrow(/not confirmed/);
  }
});
