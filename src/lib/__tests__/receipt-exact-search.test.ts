import { expect, it, vi } from "vitest";
const client = vi.hoisted(() => ({ snapshot: vi.fn() }));
vi.mock("@/integrations/supabase/external-client", () => ({ supabaseExternal: {}, authenticatedExternalClientSnapshot: client.snapshot }));
vi.mock("@/core/local-db/local-db", async original => ({ ...await original<typeof import("@/core/local-db/local-db")>(), localDb: () => null }));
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
