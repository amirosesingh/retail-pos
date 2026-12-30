import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const source = (path: string) => readFileSync(path, "utf8").replaceAll("\r\n", "\n");

describe("business UI persistence acknowledgements", () => {
  it("awaits financial mutations before receipt or refund success", () => {
    const store = source("src/lib/pos-store.tsx");
    const receipts = source("src/routes/receipts.tsx");
    const shifts = source("src/routes/shifts.tsx");
    expect(store).toContain("return refundSaveAttempts.current.run({");
    expect(store).toContain("observeRefundDatabaseContext(database, () => { refundDatabaseEpoch.current++; })");
    expect(store).toContain("refundDatabaseEpoch.current, actorStaffIdRef.current");
    expect(store).toContain("save: refundGrant => db.refundSale(saleId, `refund:${saleId}`, undefined, sale.storeId, refundGrant)");
    const refund = store.slice(store.indexOf("const refundSale = useCallback"));
    const reflected = refund.indexOf("sales: existingSale");
    expect(reflected).toBeGreaterThan(0);
    expect(refund.indexOf("save: refundGrant => db.refundSale")).toBeLessThan(reflected);
    expect(refund.indexOf("return verifyRefundAuthorization")).toBeGreaterThan(0);
    expect(refund.indexOf("return verifyRefundAuthorization")).toBeLessThan(refund.indexOf("save: refundGrant => db.refundSale"));
    expect(receipts).toContain("await refundSale(selected.id, grant.grantToken, selected)");
    const correction = receipts.slice(receipts.indexOf('if (cancelMode === "correct") {'), receipts.indexOf('if (pendingCorrectionHold && retryingCorrectionHold)'));
    expect(correction).toContain("await correctSale(selected,corrected,reason,correctionKey.current)");
    expect(correction.indexOf("await correctSale")).toBeLessThan(correction.indexOf("setCancelOpen(false)"));
    expect(correction).not.toContain("refundSale");
    expect(correction).not.toContain("holdCancelledBill");
    expect(receipts).not.toContain("navigate(");
    expect(receipts).toContain("Corrected bill");
    expect(receipts).toContain("Recorded payment stays");
    expect(receipts).toContain("loadPendingRecordEditHistory(selected.id)");
    expect(receipts).toContain("Retry saving correction audit");
    expect(receipts).toContain("await changeSalePayment(selected.id");
    expect(shifts).not.toContain("printSaleReceipt");
    expect(shifts).not.toContain("await refundSale(");
  });

  it("awaits product and member acceptance before changing business state", () => {
    const store = source("src/lib/pos-store.tsx");
    const inventory = source("src/routes/inventory.tsx");
    const quickMember = source("src/platforms/web/components/pos/QuickMemberDialog.tsx");
    expect(store).toContain("const target = await db.commitProduct(stored, options?.catalogOnly === true");
    expect(store).toContain("const target = await db.commitProducts(updated)");
    expect(store).toContain("await db.commitProduct(merged)");
    expect(store).toContain(
      'const target = await db.commitMember(member, can("can_edit_member_points"))',
    );
    expect(store).toContain("await db.deleteMember(id)");
    expect(quickMember).toContain("await upsertMember(member)");
    expect(quickMember).toContain("await upsertMember({ ...verifying, verified: true })");
    expect(inventory).toContain('notifyError(error, "Updating product categories")');
    expect(inventory).toContain('notifyError(error, "Archiving selected products")');
    expect(inventory).toContain("notifyError(error, `Archiving ${p.name}`)");
    expect(inventory).toContain("disabled={bulkSaving}");
  });

  it("commits bulk-import stock as an idempotent audited movement", () => {
    const store = source("src/lib/pos-store.tsx");
    const db = source("src/core/api/pos-db.ts");
    expect(store).toContain('id: stableChildId(importId, "6", entry.row.line)');
    expect(store).toContain("const target = await db.commitProducts(");
    expect(store).toContain('if (target === "offline")');
    expect(db).toContain('table: "item_activity_logs"');
    expect(db).toContain('activity_type: "adjustment"');
    expect(db).toContain('note: "Bulk inventory import"');
  });

  it("makes stock count draft and posting states acknowledgement-driven", () => {
    const dialog = source("src/platforms/web/components/pos/StockCountDialog.tsx");
    const store = source("src/lib/pos-store.tsx");
    expect(dialog).toContain("await db.saveStockCountDraft");
    expect(dialog).toContain("await persistDraft()");
    expect(dialog).toContain("await applyStockCount(");
    expect(dialog).toContain("postingAttemptRef.current ??=");
    expect(dialog).toContain("await saveRecordEditHistory({");
    expect(dialog).toContain("const run = saveTailRef.current");
    expect(dialog).toContain(".catch(() => undefined)");
    expect(dialog).toContain(".then(() => onOpenChange(false))");
    expect(dialog).toContain("if (postingRef.current) return");
    expect(dialog).toContain("postingRef.current = true");
    expect(dialog).toContain("postingRef.current = false");
    expect(store).toContain(".commitStockAdjustments(");
    expect(store).toContain('stableChildId(adjustmentAttemptId, "7", index)');
    expect(store).toContain(
      "draftId\n            ? {\n                id: draftId,\n                by: postedBy,",
    );
    expect(store).toContain("record: record ? { ...record, reason, note } : undefined");
    expect(dialog).toContain('draft?.status === "posted" ? null : await persistDraft()');
  });

  it("removes the detached purchase-order writer and preserves atomic receiving", () => {
    const db = source("src/core/api/pos-db.ts");
    const purchasing = source("src/routes/purchasing.tsx");
    expect(db).not.toContain("recordPurchaseOrder(");
    expect(db).toContain('commitOps("Saving receiving invoice"');
    expect(purchasing).toContain(
      "await db.commitReceivingInvoice(invoice, hubId, mayUpdateCataloguePrices)",
    );
    expect(purchasing).toContain("await saveRecordEditHistory({");
    expect(purchasing).toContain("await db.updateReceivingInvoice(");
  });

  it("waits for each transfer transition before success UI", () => {
    const transfer = source("src/routes/transfers.$id.tsx");
    const request = source("src/routes/requests.$id.tsx");
    const store = source("src/lib/pos-store.tsx");
    expect(transfer).toContain("await approveTransfer(transfer.id, lines)");
    expect(transfer).toContain("await dispatchTransfer(transfer.id, lines)");
    expect(transfer).toContain("await receiveTransfer(transfer.id)");
    expect(transfer).toContain("await rejectTransfer(transfer.id, reason)");
    expect(request).toContain("await approveTransfer(transfer.id, lines)");
    expect(store).toContain("await saveTransfer({");
    expect(store).not.toContain("void dispatchTransferInDb");
    expect(store).not.toContain("void receiveTransferInDb");
    const dialog = source("src/platforms/web/components/pos/TransferStepDialog.tsx");
    expect(dialog).toContain("if (busy || needsReason) return");
    expect(dialog).toContain("await onConfirm(");
    expect(dialog).toContain("disabled={needsReason || busy}");
    expect(store).toContain('type: "stock_request_received"');
    expect(store).toContain('type: "transfer_sent"');
    expect(store).toContain('type: "transfer_received"');
  });

  it("keeps receiving records visible and opens stock entry in one Add New dialog", () => {
    const purchasing = source("src/routes/purchasing.tsx");
    expect(purchasing).toContain("<PackagePlus");
    expect(purchasing).toContain("Add new stock");
    expect(purchasing).toContain("open={entryOpen}");
    expect(purchasing).toContain('type: "po_finalised"');
    expect(purchasing).toContain('<h2 className="text-sm font-semibold">Receiving records</h2>');
  });

  it("retains only explicitly soft or post-commit asynchronous work", () => {
    const db = source("src/core/api/pos-db.ts");
    expect(db).toContain("const queueSoft");
    // Return the settlement so a rapid sign-out waits for its own sign-in.
    // A failed soft write still has to reach the diagnostics handler.
    expect(db).toContain("return commitOps(context, [op]).then(() => undefined, note)");
    expect(db).toContain('recordDiagnostic({ kind: "soft_write_failed", entity: op.table, code: reasonCode(e) })');
    const sessions = source("src/lib/shift-sessions.ts").replace(/\s+/g, " ");
    expect(sessions).toContain([
      "const opening = openingWrites.get(s.id);",
      "if (opening) { await opening.pending; if (opening.refused()) return; }",
      "if (opts.awaitWrites) await db.commitShiftSession(closed);",
      "else await db.upsertShiftSession(closed);",
    ].join(" "));
    expect(db).not.toContain("void commitOps(context, [op]).catch((e) => dbError");
  });

  it("persists a no-sale audit before opening the cash drawer", () => {
    const ledger = source("src/lib/drawer-events.ts");
    const register = source("src/routes/index.tsx");
    expect(ledger).toContain("await db.commitDrawerEvent({");
    expect(register).toContain("await recordNoSale({");
    const noSale = register.slice(register.indexOf("await recordNoSale({"));
    expect(noSale.indexOf("await recordNoSale({")).toBeLessThan(noSale.indexOf("openCashDrawer()"));
  });

  it("verifies a saved shift without querying the protected table directly", () => {
    const db = source("src/core/api/pos-db.ts");
    const lookup = db.slice(db.indexOf("async shiftExists"), db.indexOf("commitDrawerEvent"));
    expect(lookup).toContain('routedQuery("shifts"');
    expect(lookup).toContain('"shift_list_secure"');
    expect(lookup).toContain(': "unknown"');
    expect(lookup).not.toContain('.from("shifts"');
    expect(source("src/lib/pos-store.tsx")).toContain("db.shiftExists(shift.id, shift.storeId)");
  });
});
