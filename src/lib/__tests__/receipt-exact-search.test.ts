import { expect, it, vi } from "vitest";
const client = vi.hoisted(() => ({ snapshot: vi.fn(), local: vi.fn((): object | null => null), mode: vi.fn(() => "online"), query: vi.fn() }));
vi.mock("@/integrations/supabase/external-client", () => ({ supabaseExternal: {}, authenticatedExternalClientSnapshot: client.snapshot }));
vi.mock("@/core/local-db/local-db", async original => ({ ...await original<typeof import("@/core/local-db/local-db")>(), localDb: client.local }));
vi.mock("@/core/local-db/db-mode", async original => ({ ...await original<typeof import("@/core/local-db/db-mode")>(), effectiveDatabaseMode: client.mode }));
vi.mock("@/core/api/db-query", () => ({ routedQuery: client.query }));
vi.mock("@/lib/management-device", async original => ({ ...await original<typeof import("@/lib/management-device")>(), isManagementDevice: () => false }));
import { findReceiptExact } from "@/core/api/pos-db";

it("uses the signed-in reader and exact branch and receipt filters", async () => {
  const read = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), limit: vi.fn().mockResolvedValue({ data: [{ id: "s1", store_id: "branch-a", bill_number: "INV-10", sale_items: [], payments: [] }] }) };
  const from = vi.fn(() => read);
  client.snapshot.mockResolvedValue({ from });
  const result = await findReceiptExact(" INV-10 ", "branch-a");
  expect(from).toHaveBeenCalledWith("sales");
  expect(read.eq.mock.calls).toEqual([["store_id", "branch-a"], ["bill_number", "INV-10"]]);
  expect(read.limit).toHaveBeenCalledWith(2);
  expect(result?.sale).toMatchObject({ receiptNo: "INV-10", storeId: "branch-a" });
  client.snapshot.mockResolvedValue(null);
  await expect(findReceiptExact("INV-10", "branch-a")).rejects.toThrow("Sign in");
});

it("shows retained and archived Windows receipts to a history reader without a financial import", async () => {
  const financialLookup = vi.fn();
  client.local.mockReturnValue({ query: vi.fn(), findReceipt: financialLookup });
  client.mode.mockReturnValue("local");
  const row = { id: "s1", store_id: "branch-a", bill_number: "INV-10", created_at: "2026-12-08T00:00:00Z", payments: [] };
  const permissions = { historyOnly: true };
  try {
    client.query.mockResolvedValueOnce([row]).mockResolvedValueOnce([]);
    const retained = await findReceiptExact("INV-10", "branch-a", permissions);
    expect(retained).toMatchObject({ source: "local", sale: { receiptNo: "INV-10", storeId: "branch-a" } });
    expect(client.query.mock.calls[0]).toMatchObject(["sales", { match: { store_id: "branch-a", bill_number: "INV-10" }, limit: 2 }]);

    client.query.mockResolvedValue([]);
    const read = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), limit: vi.fn().mockResolvedValue({ data: [row] }) };
    client.snapshot.mockResolvedValue({ from: () => read });
    expect(await findReceiptExact("INV-10", "branch-a", permissions)).toMatchObject({ source: "cloud", sale: { receiptNo: "INV-10" } });
    expect(read.eq.mock.calls).toEqual([["store_id", "branch-a"], ["bill_number", "INV-10"]]);

    client.snapshot.mockResolvedValue(null);
    await expect(findReceiptExact("INV-10", "branch-a", permissions)).rejects.toThrow("outside local history");
    client.query.mockRejectedValueOnce(new Error("Permission denied"));
    await expect(findReceiptExact("INV-10", "branch-a", permissions)).rejects.toThrow("Permission denied");
    expect(financialLookup).not.toHaveBeenCalled();
  } finally {
    client.local.mockReturnValue(null);
    client.mode.mockReturnValue("online");
  }
});
