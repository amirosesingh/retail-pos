import { describe, it, expect, vi } from "vitest";
import type { Sale } from "@/core/types/pos-types";
import { saleHintId, recentSalesAfterHint, verifiedReceiptWindow } from "../sale-hints";

const id = "01234567-1234-4321-9876-0123456789ab";
const sale = (key = id, storeId = "A", time = "2026-12-01T09:00:00Z") =>
  ({ id: key, storeId, createdAt: time, receiptNo: "same", lines: [{ name: "test" }] }) as Sale;

describe("canonical sales after notifications", () => {
  it("uses trusted parent IDs for line changes, never the child key or bill number", () => {
    expect(saleHintId("sales", { id: id.toUpperCase() })).toBe(id);
    expect(saleHintId("sale_items", { id: "line", sale_id: id })).toBe(id);
    expect(saleHintId("payment_transactions", { id: "tender", sale_id: id })).toBe(id);
    expect(saleHintId("sale_items", { id })).toBeNull();
    expect(saleHintId("sales", { id: "same" })).toBeNull();
    expect(saleHintId("members", { id })).toBeNull();
  });
  it("fetches a single complete bill for a burst of 50 hints on one receipt", async () => {
    const read = vi.fn(async () => [sale()]);
    const all = vi.fn(async () => [sale("other")]);
    const result = await recentSalesAfterHint(Array(50).fill(id), "A", [], read, all, () => true);
    expect(result).toEqual({ targeted: true, rows: [sale()] });
    expect(read).toHaveBeenCalledExactlyOnceWith(id);
    expect(all).not.toHaveBeenCalled();
  });
  it("retains other sales and pending receipts even when the bill numbers match", () => {
    const before = Array.from({length: 500}, (_, i) => sale(String(i)));
    const next = verifiedReceiptWindow(before, [sale(id, "A", "2026-12-01T10:00:00Z")], true);
    expect(next[0].id).toBe(id);
    expect(next).toHaveLength(500);
    expect(before).toHaveLength(500);
    const changed = { ...sale(), total: 25 };
    expect(verifiedReceiptWindow([sale(),sale("pending")], [changed], true)).toEqual([sale("pending"),changed]);
    expect(verifiedReceiptWindow(before, [changed], false)).toEqual([changed]);
  });
  it("uses the full branch window on missing, mixed or ambiguous hints, deletions or moved dates", async () => {
    const full = vi.fn(async () => [sale("verified")]);
    for (const hints of [[null], [id,null], [id,"other"], []]) {
      const read = vi.fn(async () => [sale()]);
      expect((await recentSalesAfterHint(hints, "A", [], read, full, () => true)).targeted).toBe(false);
      expect(read).not.toHaveBeenCalled();
    }
    for (const rows of [[], [sale(id, "A", "2026-11-01T09:00:00Z")]]) {
      const result = await recentSalesAfterHint([id], "A", [sale()], async () => rows, full, () => true);
      expect(result).toEqual({ targeted: false, rows: [sale("verified")] });
    }
    expect(full).toHaveBeenCalledTimes(6);
  });
  it("never broadens a refused read, accepts a foreign bill or continues in a changed session", async () => {
    const full = vi.fn(async () => []);
    for (const rows of [[sale("wrong")], [sale(id, "B")], [sale(), sale()]]) {
      await expect(recentSalesAfterHint([id],"A",[],async () => rows,full,()=>true)).rejects.toThrow();
    }
    await expect(recentSalesAfterHint([id],"A",[],async () => { throw Error("denied"); },full,()=>true)).rejects.toThrow(/denied/);
    let active = true;
    await expect(recentSalesAfterHint([id],"A",[],async () => { active = false; return []; },full,()=>active)).rejects.toThrow();
    expect(full).not.toHaveBeenCalled();
  });
});
