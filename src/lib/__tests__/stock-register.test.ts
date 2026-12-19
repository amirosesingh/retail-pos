import { describe, expect, it } from "vitest";
import type { Transfer } from "@/core/types/pos-types";
import { completePhysicalCount, physicalQuantity, requestedItems, stockMovementRow } from "../stock-register";
import { catalogColumnPositions } from "../table-column-policy";

const transfer: Transfer = {
  id: "t", ref: "TR-1", kind: "transfer", fromStoreId: "A", toStoreId: "B",
  createdAt: "2026-12-01T08:00:00Z", updatedAt: "2026-12-05T08:00:00Z",
  dispatchedAt: "2026-12-03T08:00:00Z", createdBy: "staff", note: "",
  status: "dispatched", items: [{ productId: "p", qty: 9, approvedQty: 7, dispatchedQty: 6 }],
};
describe("stock registers", () => {
  it("distinguishes product count from requested units", () => {
    expect(requestedItems([{productId:"a", qty:2}, {productId:"a", qty:1}, {productId:"b", qty:4}]))
      .toEqual({items:2, units:7});
  });
  it("uses the movement time and quantity, independent of later edits", () => {
    expect(stockMovementRow(transfer, "A")).toMatchObject({
      time: transfer.dispatchedAt, units: 6, summary: {inbound: 0, sent: 6, approved: 7},
    });
    expect(stockMovementRow(transfer, "A").summary.inbound).toBe(0);
    const posted = {...transfer, status: "completed_with_discrepancy" as const,
      postedAt: "2026-12-04T08:00:00Z", items: [{...transfer.items[0], verifiedQty: 0}]};
    expect(stockMovementRow(posted, "B")).toMatchObject({
      time: posted.postedAt, units: 0, summary: {counted: 0, sent: 6},
    });
  });
  it("hides incoming totals through arrival, with no limit hint on the count", () => {
    for (const status of ["awaiting_approval","approved","dispatched","received"] as const) {
      const row = stockMovementRow({...transfer,status}, "B");
      expect(row.units).toBeNull();
      expect(row.summary).not.toHaveProperty("sent");
      expect(row.summary).not.toHaveProperty("approved");
    }
    expect(physicalQuantity("0")).toBe(0);
    for (const raw of ["", " ", "-1", "1e2", "0.4", "2147483648"]) expect(physicalQuantity(raw)).toBeNull();
    expect(completePhysicalCount(transfer, [])).toBe(false);
    expect(completePhysicalCount(transfer, [{productId:"p",qty:0}])).toBe(true);
    expect(completePhysicalCount(transfer, [{productId:"p",qty:8}])).toBe(true);
    expect(completePhysicalCount(transfer, [{productId:"p",qty:1.5}])).toBe(false);
  });
  it("does not count the linked request as another dispatch", () => {
    const request = stockMovementRow({...transfer, kind: "request"}, "A");
    expect(request.summary.requested).toBe(9);
    expect(request.summary).not.toHaveProperty("sent");
    expect(stockMovementRow(transfer, "A").summary.requested).toBe(0);
  });
  it("never fills unknown sent quantities with requested units", () => {
    expect(stockMovementRow({...transfer,items:[{productId:"a",qty:5}]}, "A"))
      .toMatchObject({units:null, summary:{missingSent:1}});
  });
  it("preserves saved display rules when columns move or are retired", () => {
    expect(catalogColumnPositions("routes/requests.index#1",
      ["Reference","From","To","Items","Requested units","Status"])).toEqual([0,1,2,3,4,7]);
    expect(catalogColumnPositions("routes/transfers.index#1",
      ["Reference","Qty","Route","Status","Actions"])).toEqual([0,2,3,4,7]);
  });
});
