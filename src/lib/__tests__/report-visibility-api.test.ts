import { afterEach, expect, it, vi } from "vitest";
import { readRules, saveRules } from "@/core/api/report-visibility";
import type { VisibilityBatch } from "../report-visibility";

const fixture = vi.hoisted(() => ({
  getState: vi.fn(),
  rpc: vi.fn(),
  signedIn: true,
  windows: false,
  epoch: 1,
  bridge: true,
}));
vi.mock("@/integrations/supabase/external-client", () => ({
  authenticatedExternalClientSnapshot: async () => (fixture.signedIn ? { rpc: fixture.rpc } : null),
}));
vi.mock("@/core/local-db/local-db", () => ({
  localConfigurationBridge: () => (fixture.bridge ? {} : null),
  localDb: () => ({ database: { getState: fixture.getState } }),
}));
vi.mock("@/platform-config/features", () => ({ isWindowsShell: () => fixture.windows }));
vi.mock("@/lib/session-epoch", () => ({ sessionEpoch: () => fixture.epoch }));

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
  Object.assign(fixture, { bridge: true, epoch: 1, windows: false, signedIn: true });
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
  expect(fixture.rpc).toHaveBeenCalledWith("sales_report_visibility", { req: { ...batch, version: 2 } });
  const existing = { ...batch, items: batch.items.map((i) => ({ ...i, price: undefined })) };
  await saveRules(existing, 1, signal);
  expect(fixture.rpc).toHaveBeenCalledTimes(2);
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
