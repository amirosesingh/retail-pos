import { beforeEach, expect, it, vi } from "vitest";
import { authorizeRetiredOpening } from "../stocktake-retired-client";

const { stocktakeControl, posFetch } = vi.hoisted(() => ({ stocktakeControl: vi.fn(), posFetch: vi.fn() }));
vi.mock("@/core/local-db/local-db", () => ({ localDb: () => ({ stocktakeControl }) }));
vi.mock("@/platform-config/features", () => ({ isWindowsShell: () => true }));
vi.mock("../pos-caller-auth", () => ({ getPosCallerAuth: () => ({
  terminalToken: "till", deviceBindingProof: "verified-device-proof", sessionToken: "authorized-fixture-session",
}) }));
vi.mock("../server-origin", () => ({ posFetch, serverOrigin: () => "https://beta.fixture" }));
vi.mock("../session-epoch", () => ({ sessionEpoch: () => 1 }));
vi.mock("../stock-history.functions", () => ({ readRetiredOpeningScopeDirect: vi.fn() }));

const branchId = "authorized-beta-fixture";
const id = "11111111-1111-4111-8111-111111111111";
const retired = "22222222-2222-4222-8222-222222222222";
const authorize = () => authorizeRetiredOpening(branchId, id, [retired], "Final retired receipt genuinely unavailable.");

beforeEach(() => { stocktakeControl.mockReset(); posFetch.mockReset(); });

it.each([
  { ok: false, code: "ESTOCK_STOCKTAKE_OPENING_EXISTS" },
  { ok: true, result: { branchId, openingAbsent: false } },
])("keeps a preserved local opening and never requests a hosted pause", async reply => {
  stocktakeControl.mockResolvedValue(reply);
  await expect(authorize()).rejects.toThrow("already has a saved opening");
  expect(stocktakeControl).toHaveBeenCalledExactlyOnceWith({ action: "opening-absence" });
  expect(posFetch).not.toHaveBeenCalled();
});

it.each([
  { ok: false, code: "ESTOCK_HISTORY_CAPABILITY_UNAVAILABLE" },
  { ok: true, result: { branchId: "different-branch", openingAbsent: true } },
  { ok: true, result: { branchId, openingAbsent: "true" } },
])("keeps an unverified local opening state from requesting a hosted pause", async reply => {
  stocktakeControl.mockResolvedValue(reply);
  await expect(authorize()).rejects.toThrow();
  expect(posFetch).not.toHaveBeenCalled();
});

it("checks the native opening first and still reuses the server-authoritative accepted anchor", async () => {
  stocktakeControl.mockResolvedValue({ ok: true, result: { branchId, openingAbsent: true } });
  const result = { branchId, state: "already_verified", baselineId: retired, cutoff: "2026-12-06T01:02:03.0000000Z" };
  posFetch.mockResolvedValue(Response.json({ ok: true, version: 1, branchId, terminalId: "till", result }));
  await expect(authorize()).resolves.toEqual(result);
  expect(stocktakeControl).toHaveBeenCalledExactlyOnceWith({ action: "opening-absence" });
  expect(posFetch).toHaveBeenCalledTimes(1);
  expect(stocktakeControl.mock.invocationCallOrder[0]).toBeLessThan(posFetch.mock.invocationCallOrder[0]);
});
