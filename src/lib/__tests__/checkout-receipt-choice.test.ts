import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  record: vi.fn(),
  rememberBanks: vi.fn(),
  print: vi.fn(),
  drawer: vi.fn(),
  reset: vi.fn(),
  canDrawer: true,
  flush: vi.fn(),
}));
vi.mock("@/lib/pos-store", () => ({
  usePos: () => ({
    state: {
      products: [],
      members: [],
      settings: {
        tax: { enabled: false },
        whatsapp: { enabled: false },
        integrations: {},
        payment: {},
      },
    },
    recordSale: mocks.record,
    createBooking: vi.fn(),
  }),
  money: (v: number) => v.toFixed(2),
  cartTotals: vi.fn(),
}));
vi.mock("@/lib/session-draft", () => ({ flushTicketDrafts: mocks.flush }));
vi.mock("@/lib/receipt-printer", () => ({ canOpenDrawer: () => mocks.canDrawer }));
vi.mock("@/lib/pos-print", () => ({
  printSaleReceipt: mocks.print,
  openCashDrawer: mocks.drawer,
  printBookingSlip: vi.fn(),
  printJobTag: vi.fn(),
}));
vi.mock("@/lib/whatsapp", () => ({
  buildBookingMessage: vi.fn(),
  buildSaleMessage: vi.fn(),
  sendBillOnWhatsApp: vi.fn(),
}));
vi.mock("@/lib/audit-log", () => ({ logger: { log: vi.fn() } }));
vi.mock("@/lib/coupons", () => ({ redeemVoucher: vi.fn() }));
vi.mock("@/lib/customer-display", () => ({ publishDisplay: vi.fn(), displayRounding: () => ({}) }));
vi.mock("@/lib/recent-banks", () => ({ rememberBanks: mocks.rememberBanks }));
vi.mock("@/core/api/pos-db", () => ({ db: { saleAttemptExists: async () => "no" } }));
vi.mock("@/core/local-db/local-db", () => ({ localDb: () => null }));
vi.mock("@/lib/notify", () => ({ notifyError: vi.fn(), describeError: () => "failure" }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
import { toast } from "sonner";
import { notifyError } from "@/lib/notify";
import { useCheckout, type CheckoutDeps } from "../register/use-checkout";
beforeEach(() => {
  vi.clearAllMocks();
  mocks.canDrawer = true;
  mocks.flush.mockReset().mockResolvedValue("BILL-1");
  mocks.record.mockImplementation(async (value) => ({ ...value, id: "sale", receiptNo: "BILL-1" }));
});
function checkout(print: boolean, method = "cash", shiftBranch = "branch", overrides: Partial<CheckoutDeps> = {}) {
  const deps = {
    getActiveShift: () => ({ id: "shift", state: "ACTIVE", storeId: shiftBranch }),
    getCurrentStore: () => ({ id: "branch" }),
    getActiveCashier: () => "Cashier",
    requirePermission: async () => true,
    getLines: () => [
      { productId: "p", name: "Product", qty: 1, price: 10, taxRate: 0, discount: 0 },
    ],
    getTotals: () => ({ subtotal: 10, discount: 0, tax: 0, total: 10 }),
    getMember: () => null,
    getMemberId: () => null,
    getCoupon: () => null,
    getVoucherToken: () => null,
    getExchangeRef: () => null,
    getPointsEarned: () => 0,
    getBillNo: () => "BILL-1",
    getPrintReceipt: () => print,
    resetCart: mocks.reset,
    setLines: vi.fn(),
    setMemberId: vi.fn(),
    setVoucherToken: vi.fn(),
    getMethod: () => method,
    getTendered: () => "10",
    getTransferRef: () => "",
    getTenderRef: () => "",
    getTenderRefNote: () => "",
    getBankName: () => "Bank",
    getTenders: () => [],
    getActiveMethodName: () => method,
    getNeedsTenderRef: () => false,
    resetTender: vi.fn(),
    bookingIntake: {},
    getWaNumber: () => "",
    setWaNumber: vi.fn(),
    setWaSending: vi.fn(),
    cartSnapshot: () => ({}),
    getDisplayBase: () => ({}),
  } as unknown as CheckoutDeps;
  Object.assign(deps, overrides);
  let hook!: ReturnType<typeof useCheckout>;
  function Harness() {
    hook = useCheckout(deps);
    return null;
  }
  renderToStaticMarkup(createElement(Harness));
  return hook;
}
describe("per-bill receipt choice", () => {
  it("finishes the original accepted payment once after a lost response even if its approval has expired", async () => {
    const gate = vi.fn().mockReturnValue(true);
    const hook = checkout(true, "cash", "branch", { validateCouponBeforeCommit: gate });
    const recover = vi.fn();
    mocks.record.mockImplementationOnce(async (input, _member, _verify, retain) => {
      const sale = {...input, id: input.clientTxnId, receiptNo: "BILL-1", createdAt: "2026-12-10T23:59:00Z"};
      recover.mockResolvedValue(sale);
      retain(recover);
      throw new Error("The response was lost after the payment was saved");
    });
    await hook.completeSale();
    gate.mockReturnValue(false);
    await hook.completeSale();
    expect(recover).toHaveBeenCalledOnce();
    expect(mocks.record).toHaveBeenCalledOnce();
    expect(mocks.print).toHaveBeenCalledOnce();
    expect(mocks.reset).toHaveBeenCalledOnce();
  });
  it("keeps a receipt lookup bound to the original cashier for the same reserved bill", async () => {
    let cashier = "Original Cashier";
    const recover = vi.fn().mockResolvedValue(null);
    const hook = checkout(false, "cash", "branch", {getActiveCashier: () => cashier});
    mocks.record.mockImplementationOnce(async (_input, _member, _verify, retain) => {
      retain(recover);
      throw new Error("Response lost");
    });
    await hook.completeSale();
    cashier = "Next Cashier";
    await hook.completeSale();
    expect(recover).not.toHaveBeenCalled();
    expect(mocks.record).toHaveBeenCalledOnce();
    cashier = "Original Cashier";
    await hook.completeSale();
    expect(recover).toHaveBeenCalledOnce();
  });
  it("preserves an edited ticket when the original charge is confirmed", async () => {
    let tendered = "10";
    const hook = checkout(false, "cash", "branch", { getTendered: () => tendered });
    const recover = vi.fn();
    mocks.record.mockImplementationOnce(async (input, _member, _verify, retain) => {
      recover.mockResolvedValue({...input, id: input.clientTxnId, receiptNo: "BILL-1"});
      retain(recover);
      throw new Error("Response lost");
    });
    await hook.completeSale();
    tendered = "20";
    await hook.completeSale();
    await hook.completeSale();
    expect(mocks.record).toHaveBeenCalledOnce();
    expect(recover).toHaveBeenCalledOnce();
    expect(mocks.reset).not.toHaveBeenCalled();
    expect(toast.warning).toHaveBeenCalledWith("Bill BILL-1 was paid. Start a new bill for the changed ticket.");
  });
  it("keeps an edited cart intact while checking an uncertain receipt; a missing receipt requires a fresh Pay", async () => {
    let tendered = "10";
    const hook = checkout(false, "cash", "branch", { getTendered: () => tendered });
    const recover = vi.fn().mockResolvedValue(null);
    mocks.record.mockImplementationOnce(async (_input, _member, _verify, retain) => {
      retain(recover);
      throw new Error("Connection lost");
    });
    await hook.completeSale();
    tendered = "20";
    await hook.completeSale();
    expect(mocks.record).toHaveBeenCalledOnce();
    expect(mocks.reset).not.toHaveBeenCalled();
    expect(recover).toHaveBeenCalledOnce();
    await hook.completeSale();
    expect(mocks.record).toHaveBeenCalledTimes(2);
    expect(mocks.record.mock.calls[1][0].paid).toBe(20);
  });
  it("refuses a branch change during permission approval before payment or draft flush", async () => {
    let branch = "branch";
    const hook = checkout(true, "cash", "branch", {
      getCurrentStore: () => ({ id: branch }) as ReturnType<CheckoutDeps["getCurrentStore"]>,
      requirePermission: async () => { branch = "other"; return true; },
    });
    await hook.completeSale();
    expect(mocks.record).not.toHaveBeenCalled(); expect(mocks.flush).not.toHaveBeenCalled();
  });
  it("refuses a branch change while the draft is being flushed", async () => {
    let branch = "branch";
    mocks.flush.mockImplementationOnce(async () => { branch = "other"; return "OTHER-BILL"; });
    await checkout(true, "cash", "branch", { getCurrentStore: () => ({ id: branch }) as ReturnType<CheckoutDeps["getCurrentStore"]> }).completeSale();
    expect(mocks.record).not.toHaveBeenCalled(); expect(mocks.print).not.toHaveBeenCalled();
  });
  it("keeps a failed ticket's attempt id for retry but does not carry it into another bill", async () => {
    let bill = "BILL-1";
    mocks.flush.mockImplementation(async () => bill);
    mocks.record.mockRejectedValueOnce(new Error("Not saved")).mockRejectedValueOnce(new Error("Not saved"));
    const hook = checkout(false, "cash", "branch", { getBillNo: () => bill });
    await hook.completeSale(); await hook.completeSale(); bill = "BILL-2"; await hook.completeSale();
    expect(mocks.record.mock.calls[0][0].clientTxnId).toBe(mocks.record.mock.calls[1][0].clientTxnId);
    expect(mocks.record.mock.calls[2][0].clientTxnId).not.toBe(mocks.record.mock.calls[1][0].clientTxnId);
  });
  it("refuses another branch's shift before payment, printing or drawer operations", async () => {
    await checkout(true, "cash", "other-branch").completeSale();
    expect(mocks.record).not.toHaveBeenCalled();
    expect(mocks.print).not.toHaveBeenCalled();
    expect(mocks.drawer).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("another branch"));
  });
  it("keeps the sale unpaid if clearance permission becomes invalid during checkout", async () => {
    const validate = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await checkout(false,"cash","branch",{validateCouponBeforeCommit:validate}).completeSale();
    expect(validate).toHaveBeenCalledTimes(2);
    expect(mocks.record).not.toHaveBeenCalled();
    expect(mocks.drawer).not.toHaveBeenCalled();
  });
  it("skips printing while preserving the committed cash sale and drawer pulse", async () => {
    await checkout(false).completeSale();
    expect(mocks.record).toHaveBeenCalledOnce();
    expect(mocks.drawer).toHaveBeenCalledOnce();
    expect(mocks.print).not.toHaveBeenCalled();
    expect(mocks.reset).toHaveBeenCalledOnce();
  });
  it("keeps ordinary printing and cash drawer behaviour for the next printed bill", async () => {
    await checkout(true).completeSale();
    expect(mocks.record).toHaveBeenCalledOnce();
    expect(mocks.print).toHaveBeenCalledOnce();
    expect(mocks.drawer).toHaveBeenCalledOnce();
  });
  it("does not add a drawer pulse for a card-only bill", async () => {
    await checkout(false, "card").completeSale();
    expect(mocks.record).toHaveBeenCalledOnce();
    expect(mocks.rememberBanks).toHaveBeenCalledExactlyOnceWith(["Bank"]);
    expect(mocks.drawer).not.toHaveBeenCalled();
    expect(mocks.print).not.toHaveBeenCalled();
  });
  it.each(["print", "drawer"] as const)("keeps the sale committed when %s fails after payment", async action => {
    mocks[action].mockImplementationOnce(() => { throw new Error("Printer access denied"); });
    await checkout(true).completeSale();
    expect(mocks.record).toHaveBeenCalledOnce();
    expect(mocks.reset).toHaveBeenCalledOnce();
    expect(mocks.record.mock.invocationCallOrder[0]).toBeLessThan(mocks[action].mock.invocationCallOrder[0]);
    expect(toast.success).toHaveBeenCalledWith("Sale BILL-1 completed");
    expect(toast.error).not.toHaveBeenCalled();
    expect(notifyError).toHaveBeenCalledWith(expect.any(Error), action === "print"
      ? "Sale saved, but printing failed" : "Sale saved, but the drawer did not open");
  });
  it("does not undo or duplicate payment when the native drawer returns a permission refusal", async () => {
    mocks.drawer.mockResolvedValueOnce({ok:false,error:"Permission denied"});
    await checkout(true).completeSale();
    expect(mocks.record).toHaveBeenCalledOnce();
    expect(mocks.reset).toHaveBeenCalledOnce();
    expect(mocks.print).toHaveBeenCalledOnce();
    expect(toast.error).not.toHaveBeenCalled();
  });
  it("does not print or pulse the drawer when the payment failed", async () => {
    mocks.record.mockRejectedValue(new Error("Not saved"));
    await checkout(false).completeSale();
    expect(mocks.drawer).not.toHaveBeenCalled();
    expect(mocks.print).not.toHaveBeenCalled();
    expect(mocks.reset).not.toHaveBeenCalled();
  });
});
