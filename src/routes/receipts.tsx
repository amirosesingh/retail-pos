import { useListSearch } from "@/platforms/web/components/pos/ListSearch";
import { useReportSales } from "@/lib/use-report-sales";
import { useViewedBranchShift } from "@/lib/use-viewed-branch-shift";
import { posDayKey as storeDay } from "@/lib/time-zone";
import { formatDateTime as posDisplayDateTime } from "@/lib/time-zone";
import { branchReceiptHistory, inspectedReceipt, latestReceiptShift, receiptMatchesShift } from "@/lib/receipt-history";
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Ban, Printer, ScrollText, Wallet, Wrench } from "lucide-react";
import { toast } from "sonner";
import { notifyError } from "@/lib/notify";
import { AppShell } from "@/platforms/web/components/pos/AppShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ReceiptHistoryList } from "@/platforms/web/components/pos/ReceiptHistoryList";
import { ThemedSelect } from "@/platforms/web/components/pos/ThemedSelect";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { money, usePos } from "@/lib/pos-store";
import { useAuth } from "@/lib/pos-auth";
import { useUserPermissions } from "@/lib/pos-permissions";
import { logger } from "@/lib/audit-log";
import {
  clearPendingCorrectionHold,
  holdCancelledBill,
  loadPendingCorrectionHold,
  rememberPendingCorrectionHold,
  saleCorrectionContext,
  type PendingCorrectionHold,
} from "@/lib/held-orders";
import {
  printSaleReceipt,
  printShiftReport,
  saleReceiptPreview,
  shiftReportPreview,
} from "@/lib/pos-print";
import type { PaymentMethod, Sale } from "@/core/types/pos-types";
import { r2, type CartLine, type DiscountType } from "@/core/types/pos-types";
import { findReceiptExact, loadSalesPage, loadBillForCorrection } from "@/core/api/pos-db";
import type { Cursor } from "@/lib/keyset";
import {
  clearPendingRecordEditHistory,
  loadPendingRecordEditHistory,
  type RecordEditHistoryInput,
  saveRecordEditHistory,
} from "@/lib/record-edit-flow";
import { billCorrectionTotals } from "@/lib/bill-correction";
import { canRequestApproval } from "@/lib/authorization";
import { useManagerGate } from "@/lib/manager-gate";
import { AddMissedBillDialog } from "@/platforms/web/components/pos/AddMissedBillDialog";
import { MissedBillAudit } from "@/platforms/web/components/pos/MissedBillAudit";
import { HistoryDateNavigation } from "@/platforms/web/components/pos/HistoryDateNavigation";
import { rowToSale } from "@/core/api/pos-db";
import { isMissedBillReference } from "@/lib/missed-bill-reference";
import { RefundApprovalRecovery } from "@/platforms/windows/components/RefundApprovalRecovery";

export const Route = createFileRoute("/receipts")({
  head: () => ({
    meta: [
      { title: "Receipt History Log — Retail" },
      {
        name: "description",
        content:
          "Browse every processed receipt and reprint it as a standard customer receipt, a gift receipt or an internal Z-report.",
      },
      { property: "og:title", content: "Receipt History Log — Retail" },
      {
        property: "og:description",
        content: "Three receipt templates, one history log, native printing.",
      },
    ],
  }),
  component: ReceiptVault,
});

type Template = "standard" | "gift" | "zreport";

const METHODS: { value: PaymentMethod; label: string }[] = [
  { value: "cash", label: "Cash" },
  { value: "card", label: "Card" },
  { value: "wallet", label: "Wallet" },
  { value: "points", label: "Points" },
  { value: "bank_transfer", label: "Bank transfer" },
];

const TEMPLATES: { value: Template; label: string }[] = [
  { value: "standard", label: "Standard Customer Receipt" },
  { value: "gift", label: "Gift Receipt" },
  { value: "zreport", label: "Z-Report Receipt" },
];

function ReceiptVault() {
  const { state, currentStore, refundSale, hasUncertainRefundSale, changeSalePayment, correctSale } = usePos();
  const { user, can, isAdmin } = useAuth();
  const viewedShift = useViewedBranchShift();
  const receiptShift = viewedShift.shift ?? (viewedShift.checked ? latestReceiptShift(state.shifts, currentStore.id) : null);
  const { requirePermission } = useUserPermissions();
  const { authorize, rules: authorizationRules } = useManagerGate();
  /** Cashiers land on their own shift; anything older needs a date range. */
  const [scope, setScope] = useState<"shift" | "range" | "all">("shift");
  const [fromDate, setFromDate] = useState(() => storeDay());
  const [toDate, setToDate] = useState(() => storeDay());
  const [chosenTemplate, setTemplate] = useState<Template>("standard");
  const mayViewShiftReport = can("can_shift_report_reprint");
  const template = chosenTemplate === "zreport" && !mayViewShiftReport ? "standard" : chosenTemplate;
  const mayPrint = template === "zreport" ? mayViewShiftReport : can("can_reprint_bill");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [cancelMode, setCancelMode] = useState<"cancel" | "correct">("cancel");
  const [correctionLines, setCorrectionLines] = useState<CartLine[]>([]);
  const [correctionDiscount, setCorrectionDiscount] = useState(0);
  const [correctionDiscountType, setCorrectionDiscountType] = useState<DiscountType>("amount");
  const [correctionSearch, setCorrectionSearch] = useState("");
  const correctionKey = useRef(crypto.randomUUID());
  const cancelling = useRef(false);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [pendingCorrectionAudit, setPendingCorrectionAudit] = useState<{
    input: RecordEditHistoryInput;
    persisted: boolean;
  } | null>(null);
  const [pendingCorrectionHold, setPendingCorrectionHold] = useState<PendingCorrectionHold | null>(
    null,
  );
  const correctionHoldRetries = useRef(new Set<string>());
  const [payOpen, setPayOpen] = useState(false);
  const [payMethod, setPayMethod] = useState<PaymentMethod>("cash");
  const [payReason, setPayReason] = useState("");
  // Older bills pulled a page at a time, below the ones already in memory.
  const [older, setOlder] = useState<Sale[]>([]);
  const [cursor, setCursor] = useState<Cursor>(null);
  const [exhausted, setExhausted] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [findingExact, setFindingExact] = useState(false);
  const [allPageLoaded, setAllPageLoaded] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [cloudHistory, setCloudHistory] = useState<Set<string>>(() => new Set());
  const lookupEpoch = useRef(0);
  const receiptTitle = useRef<HTMLHeadingElement>(null);
  const historyBranch = useRef(currentStore.id);
  historyBranch.current = currentStore.id;
  useEffect(() => {
    lookupEpoch.current++;
    setOlder([]); setCursor(null); setExhausted(false); setSelectedId(null); setCloudHistory(new Set());
    setAllPageLoaded(false); setHistoryError(""); setCancelOpen(false); setPayOpen(false);
  }, [currentStore.id]);

  // Employees only ever see the log of the store they are on duty at.
  const sales = useMemo(() => {
    return branchReceiptHistory(state.sales, older, currentStore.id);
  }, [state.sales, currentStore.id, older]);

  const rangeValid = !!fromDate && !!toDate && fromDate <= toDate;
  const periodFrom = scope === "shift" && receiptShift ? storeDay(receiptShift.openedAt) : fromDate;
  const periodTo = scope === "shift" && receiptShift ? storeDay(viewedShift.shift ? new Date() : receiptShift.closedAt || receiptShift.openedAt) : toDate;
  const storeIds = useMemo(() => [currentStore.id], [currentStore.id]);
  const rangeHistory = useReportSales(sales, storeIds, periodFrom, periodTo,
    !!currentStore.id && (scope === "range" ? rangeValid : scope === "shift" && !!receiptShift));
  const periodSales = useMemo(
    () => scope === "all" ? sales : branchReceiptHistory(rangeHistory.sales, [], currentStore.id),
    [scope, sales, rangeHistory.sales, currentStore.id],
  );

  // Fetch a real first page even when this branch has no recent in-memory bills.
  // Further history stays explicitly paged rather than downloading the whole company.
  useEffect(() => {
    if (scope !== "all" || allPageLoaded || !currentStore.id) return;
    const branchId = currentStore.id;
    let alive = true;
    setLoadingOlder(true);
    setHistoryError("");
    void loadSalesPage(branchId, null).then(page => {
      if (!alive || historyBranch.current !== branchId) return;
      setOlder(previous => branchReceiptHistory(page.rows, previous, branchId));
      setCursor(page.cursor); setExhausted(!page.hasMore);
    }).catch(error => {
      if (alive && historyBranch.current === branchId) setHistoryError(error instanceof Error ? error.message : "Could not load branch receipts.");
    }).finally(() => {
      if (alive && historyBranch.current === branchId) { setLoadingOlder(false); setAllPageLoaded(true); }
    });
    return () => { alive = false; };
  }, [scope, currentStore.id, allPageLoaded]);

  const loadOlder = async () => {
    if (loadingOlder) return;
    const requestedBranch = currentStore.id;
    setLoadingOlder(true);
    try {
      setHistoryError("");
      const page = await loadSalesPage(requestedBranch, cursor);
      if (historyBranch.current !== requestedBranch) return;
      setOlder((prev) => [...prev, ...page.rows]);
      setCursor(page.cursor);
      if (!page.hasMore) setExhausted(true);
    } catch (e) {
      notifyError(e, "Could not load older receipts.");
    } finally {
      setLoadingOlder(false);
    }
  };

  const searchExact = async () => {
    if (findingExact || !query.trim()) return;
    const requestedBranch = currentStore.id;
    const lookup = ++lookupEpoch.current;
    setFindingExact(true);
    try {
      const found = await findReceiptExact(query, requestedBranch, {
        historyOnly: !isAdmin && !can("can_reprint_bill") && !can("can_process_refund"),
      });
      if (lookup !== lookupEpoch.current || historyBranch.current !== requestedBranch) return;
      if (!found) {
        toast.error("No exact receipt was found for this branch");
        return;
      }
      setOlder((previous) => [found.sale, ...previous.filter((sale) => sale.id !== found.sale.id)]);
      setSelectedId(found.sale.id);
      setScope("all");
      if (found.source === "cloud") {
        setCloudHistory((previous) => new Set(previous).add(found.sale.id));
        toast.success("Receipt retrieved from branch history");
      }
    } catch (error) {
      if (lookup === lookupEpoch.current) notifyError(error, "Finding receipt");
    } finally {
      setFindingExact(false);
    }
  };

  const scoped = useMemo(() => periodSales.filter((s) => {
    if (scope === "shift") return receiptMatchesShift(s, receiptShift?.id ?? null);
    if (scope === "range") {
      if (!rangeValid) return false;
      const day = storeDay(s.createdAt);
      if (fromDate && day < fromDate) return false;
      if (toDate && day > toDate) return false;
      return true;
    }
    return true;
  }), [scope, periodSales, receiptShift?.id, rangeValid, fromDate, toDate]);

  const search = useListSearch(scoped, {
    Receipt: sale => sale.receiptNo,
    "Date and time": sale => posDisplayDateTime(new Date(sale.createdAt)),
    Cashier: sale => sale.cashier,
    Item: sale => sale.lines.map(line=>line.name),
    Items: sale => sale.lines.length,
    Payment: sale => sale.method.replaceAll("_"," "),
    Total: sale => sale.total,
    Status: sale => [sale.refunded?"Refunded":"",sale.correctedAt?"Corrected":"",cloudHistory.has(sale.id)?"Cloud history":""].filter(Boolean),
    "Sale ID": sale => sale.id,
    "Transaction ID": sale => sale.clientTxnId,
  }, {
    name:"Receipts",scope:JSON.stringify([user?.staffId,user?.permissions,currentStore.id]),
    hint:scope==="all"&&!exhausted?"loaded receipts":"receipts",
    exactFields:["Receipt","Sale ID","Transaction ID"],
    exactInGlobal:["Sale ID","Transaction ID"],
    onChange:()=>{lookupEpoch.current++},onEnter:()=>void searchExact()
  });
  const query = search.exact;
  const rows = search.results;
  const selected = inspectedReceipt(scoped, selectedId);
  const inspect = useCallback((id: string) => {
    lookupEpoch.current++;
    setSelectedId(id);
  }, []);
  useEffect(() => {
    if (selectedId && !selected) {
      setSelectedId(null);
      setCancelOpen(false);
      setPayOpen(false);
    }
  }, [selectedId, selected]);
  const refundRule = authorizationRules.refund;
  const refundRole = user?.roles.includes("admin") ? "admin" : user?.roles.includes("manager") ? "manager" : user?.metaRole ?? user?.role;
  const mayStartRefund = can("can_process_refund") || (!!refundRule?.isEnabled && (
    refundRule.mode === "pin" || refundRule.mode === "either" ||
    canRequestApproval(refundRule, { userId: user?.staffId, role: refundRole })
  )) || !!(selected && hasUncertainRefundSale?.(selected.id, selected));
  const retryingCorrectionAudit = pendingCorrectionAudit?.input.recordId === selected?.id;
  const retryingCorrectionHold = pendingCorrectionHold?.saleId === selected?.id;

  useEffect(() => {
    if (!selected?.id) return;
    let active = true;
    void loadPendingRecordEditHistory(selected.id)
      .then((pending) => {
        if (!active) return;
        setPendingCorrectionAudit((current) => {
          if (pending) return { input: pending, persisted: true };
          if (current?.input.recordId === selected.id && current.persisted) return null;
          return current;
        });
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [selected?.id]);

  useEffect(() => {
    if (!selected?.id) return;
    let active = true;
    void loadPendingCorrectionHold(selected.id)
      .then((pending) => {
        if (active) setPendingCorrectionHold(pending);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [selected?.id]);
  const member = selected ? (state.members.find((m) => m.id === selected.memberId) ?? null) : null;
  const shift = selected ? (state.shifts.find((s) => s.id === selected.shiftId) ?? null) : null;

  const previewHtml = useMemo(() => {
    if (!selected) return "";
    if (template === "zreport") return shift ? shiftReportPreview(shift, state.sales) : "";
    return saleReceiptPreview(
      selected,
      template === "gift" ? null : member,
      template === "gift" ? "gift" : "sale",
    );
  }, [selected, template, member, shift, state.sales]);

  function print() {
    if (!selected || !mayPrint) return;
    if (template === "zreport") {
      if (!shift) {
        toast.error("No shift record linked to this receipt");
        return;
      }
      printShiftReport(shift, state.sales, "zreport");
    } else if (template === "gift") {
      printSaleReceipt(selected, null, "gift");
    } else {
      printSaleReceipt(selected, member, "sale");
    }
    logger.log("print", "Receipt printed", "receipts", {
      saleId: selected.id,
      receiptNo: selected.receiptNo,
      template,
    });
    toast.success("Sent to printer");
  }

  async function openCancel() {
    if (!selected || !mayStartRefund) return;
    if (
      (authorizationRules.refund?.mode ?? "none") === "none" &&
      !(await requirePermission("can_process_refund"))
    )
      return;
    setCancelMode("cancel");
    setCancelReason("");
    setCancelOpen(true);
  }

  async function openSaleCorrection() {
    if (!selected || cancelBusy) return;
    if (!isAdmin) {toast.error("Only an administrator can correct a finalized sale.");return;}
    setCancelBusy(true);
    try {
      const fresh=await loadBillForCorrection(selected);
      setOlder(rows=>[fresh,...rows.filter(row=>row.id!==fresh.id)]);
      correctionKey.current=crypto.randomUUID();
      setCancelMode("correct");
      setCorrectionLines(fresh.lines.map(line=>({...line})));
      setCorrectionDiscount(saleCorrectionContext(fresh).cartDiscount);
      setCorrectionDiscountType("amount");setCorrectionSearch("");setCancelReason("");setCancelOpen(true);
    }catch(error){notifyError(error,"Opening bill correction");}
    finally{setCancelBusy(false);}
  }

  async function confirmCancel() {
    if (cancelling.current) return;
    cancelling.current = true;
    setCancelBusy(true);
    try { await performCancel(); }
    finally { cancelling.current = false; setCancelBusy(false); }
  }

  async function performCancel() {
    if (cancelMode === "correct") {
      if (!selected || !isAdmin) return;
      if (!Number.isFinite(correctionDiscount) || correctionDiscount < 0 || (correctionDiscountType === "percent" && correctionDiscount > 100) || !correctionLines.length || correctionLines.some(line => !Number.isInteger(line.qty) || line.qty <= 0 || !Number.isFinite(line.discount) || line.discount < 0 || line.discount > (line.discountType === "percent" ? 100 : line.price))) {
        toast.error("Check the quantities and discounts before saving this correction"); return;
      }
      const reason=cancelReason.trim();
      if(reason.length<3){toast.error("Enter the reason for this correction");return;}
      const totals=billCorrectionTotals(selected,correctionLines,correctionDiscount,correctionDiscountType);
      const corrected:Sale={...selected,lines:correctionLines,subtotal:totals.subtotal,discount:totals.discount,tax:totals.tax,total:totals.total,
        couponDiscount:selected.couponScope==="item"?r2(correctionLines.reduce((sum,line)=>sum+(line.couponDiscount??0),0)):selected.couponDiscount,
        roundingAdjustment:0};
      try {
        const saved=await correctSale(selected,corrected,reason,correctionKey.current);
        setOlder(rows=>[saved,...rows.filter(row=>row.id!==saved.id)]);
        setCancelOpen(false);
        toast.success(`Corrected bill ${saved.receiptNo}`);
      }catch(error){notifyError(error,"Correcting the bill");}
      return;
    }
    if (pendingCorrectionHold && retryingCorrectionHold) {
      if (correctionHoldRetries.current.has(pendingCorrectionHold.saleId)) return;
      correctionHoldRetries.current.add(pendingCorrectionHold.saleId);
      try {
        await holdCancelledBill(pendingCorrectionHold);
        await clearPendingCorrectionHold(pendingCorrectionHold.saleId);
        setPendingCorrectionHold(null);
        if (!retryingCorrectionAudit) setCancelOpen(false);
        toast.success(
          retryingCorrectionAudit
            ? "The correction draft is now in Holds. Retry its audit entry next."
            : "The correction draft is now available in Holds.",
        );
      } catch (error) {
        notifyError(error, "The bill is reversed, but preparing its correction draft still failed");
      } finally {
        correctionHoldRetries.current.delete(pendingCorrectionHold.saleId);
      }
      return;
    }
    if (pendingCorrectionAudit && retryingCorrectionAudit) {
      const saved = await saveRecordEditHistory(pendingCorrectionAudit.input);
      if (!saved) {
        toast.error("The sale is already reversed, but its completed audit entry still needs saving.");
        return;
      }
      await clearPendingRecordEditHistory(pendingCorrectionAudit.input.recordId);
      setPendingCorrectionAudit(null);
      setCancelOpen(false);
      toast.success("The completed correction audit entry is now saved.");
      return;
    }
    if (!selected) return;
    const reason = cancelReason.trim();
    if (reason.length < 3) { toast.error("Type why this bill is being cancelled"); return; }
    const grant = hasUncertainRefundSale?.(selected.id, selected) ? { ok: true as const, grantToken: null } : await authorize({
      action: "refund", title: "Authorise bill void / refund", reason, storeId: currentStore.id,
      requestedBy: user?.staffId ?? user?.name ?? null, requestedAmount: Math.abs(selected.total), valueUnit: "currency",
      payload: {sale_id:selected.id,receipt_no:selected.receiptNo,total:Math.abs(selected.total)}, detail:reason,
    });
    if(!grant.ok){if(grant.pendingRequestId)setCancelOpen(false);return;}
    try {
      const reversed = await refundSale(selected.id, grant.grantToken, selected);
      if (!reversed) {toast.error("The bill could not be reversed. No correction draft was created.");return;}
      setOlder(rows=>rows.map(row=>row.id===selected.id?{...row,refunded:true}:row));
      const correctionHold={...saleCorrectionContext(selected),id:`C-${selected.id}`,saleId:selected.id,receiptNo:selected.receiptNo,total:selected.total,lines:selected.lines,storeId:selected.storeId};
      try{await holdCancelledBill(correctionHold);}
      catch{setPendingCorrectionHold(correctionHold);await rememberPendingCorrectionHold(correctionHold).catch(()=>undefined);toast.error("The bill was reversed, but its correction draft was not prepared. Retry preparing correction.");return;}
      logActivity(selected,reason);
      setCancelOpen(false);
      toast.success(`Bill ${selected.receiptNo} cancelled — the items are waiting on the register's hold list`);
    }catch(error){notifyError(error,"Cancelling the bill");}
  }

  function logActivity(sale: Sale, reason: string) {
    logger.log("sale_event", "Bill cancelled", "receipts", {
      saleId: sale.id,
      receiptNo: sale.receiptNo,
      total: sale.total,
      reason,
      staff: user?.name ?? null,
    });
  }

  async function openPaymentFix() {
    if (!selected) return;
    // Payment corrections are sensitive posted-record edits. The relay
    // independently checks this same permission before changing the sale.
    if (!isAdmin || !can("can_edit_tenders")) {
      toast.error("Administrator permission is required to correct a completed payment.");
      return;
    }
    setPayMethod(selected.method);
    setPayReason("");
    setPayOpen(true);
  }

  async function confirmPaymentFix() {
    if (!selected) return;
    if (payMethod === selected.method) {
      setPayOpen(false);
      return;
    }
    const reason = payReason.trim();
    if (reason.length < 3) {
      toast.error("Type why this payment record is being corrected.");
      return;
    }
    try {
      const before = { paymentMethod: selected.method };
      const after = { paymentMethod: payMethod };
      const changed = await changeSalePayment(selected.id, payMethod, reason, selected);
      if (!changed) return;
      setOlder((rows) =>
        rows.map((row) => (row.id === selected.id ? { ...row, method: payMethod,
          payments: row.payments?.map(payment => ({ ...payment, method: payMethod })) } : row)),
      );
      await saveRecordEditHistory({
        kind: "sale",
        recordId: selected.id,
        reference: selected.receiptNo,
        storeId: selected.storeId,
        actionKey: "PAYMENT_CORRECTED",
        before,
        after,
        note: reason,
      });
      setPayOpen(false);
      toast.success(`Bill ${selected.receiptNo} now recorded as ${payMethod.replace("_", " ")}`);
    } catch (error) {
      notifyError(error, "Correcting the payment method");
    }
  }

  return (
    <AppShell>
      <div className="flex h-full min-w-0 flex-col gap-3 p-3 sm:p-5">
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">Receipt history log</h1>
            <p className="text-sm text-muted-foreground page-description">
              {currentStore.name} · {user?.name}
            </p>
          </div>
          <div className="min-w-0">
            <AddMissedBillDialog onSaved={result => {
              if (historyBranch.current !== result.storeId) return;
              lookupEpoch.current++;
              if (result.receiptJson) {
                const receipt = JSON.parse(result.receiptJson);
                const sale = rowToSale({ ...receipt.sale, sale_items: receipt.items });
                setOlder(previous => [sale, ...previous.filter(existing => existing.id !== sale.id)]);
                setCloudHistory(previous => new Set(previous).add(sale.id));
                search.reset();
                setSelectedId(sale.id);
                setScope("all");
              } else {
                search.reset(result.receiptNo);
                toast.info("Use Find exact to load the saved historical bill from cloud history.");
              }
            }} />
          </div>
        </header>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <div className="flex min-w-0 flex-1 basis-96 flex-wrap gap-2">
            <div className="relative min-w-0 flex-[1_1_18rem]">
              {search.controls}
            </div>
            <Button
              variant="outline"
              title="Enter one receipt number, sale ID or transaction ID to look up the full branch history" disabled={findingExact || !query.trim()}
              onClick={() => void searchExact()}
            >
              {findingExact ? "Finding…" : "Find exact"}
            </Button>
          </div>
          <div role="group" aria-label="Receipt period" className="flex max-w-full flex-wrap gap-1 rounded-xl border bg-card p-1">
            {(
              [
                { id: "shift", label: viewedShift.shift ? "Current shift" : "Latest loaded shift" },
                { id: "range", label: "Date range" },
                { id: "all", label: "Branch history" },
              ] as const
            ).map((s) => (
              <button
                key={s.id}
                aria-pressed={scope === s.id}
                onClick={() => { lookupEpoch.current++; setScope(s.id); }}
                className={`rounded-lg border px-2 py-2 text-xs sm:px-3 font-medium transition-colors ${
                  scope === s.id
                    ? "border-primary bg-primary/15 text-primary"
                    : "border-transparent text-muted-foreground hover:bg-muted hover:text-foreground"
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>

          {scope === "range" && (
            <div className="flex w-full flex-wrap items-end gap-2">
              <div className="min-w-0 max-w-full flex-1 basis-28 sm:max-w-44">
                <Label htmlFor="from-date" className="text-[11px] uppercase text-muted-foreground">
                  From
                </Label>
                <Input
                  id="from-date"
                  type="date"
                  value={fromDate}
                  max={toDate || undefined}
                  onChange={(e) => setFromDate(e.target.value)}
                  className="mt-1 h-9 w-full min-w-0 rounded-lg bg-card px-2"
                />
              </div>
              <div className="min-w-0 max-w-full flex-1 basis-28 sm:max-w-44">
                <Label htmlFor="to-date" className="text-[11px] uppercase text-muted-foreground">
                  To
                </Label>
                <Input
                  id="to-date"
                  type="date"
                  value={toDate}
                  min={fromDate || undefined}
                  onChange={(e) => setToDate(e.target.value)}
                  className="mt-1 h-9 w-full min-w-0 rounded-lg bg-card px-2"
                />
              </div>
              <HistoryDateNavigation from={fromDate} to={toDate} onChange={range => {
                setFromDate(range.from);
                setToDate(range.to);
              }} />
            </div>
          )}

          <p className="w-full text-xs text-muted-foreground" role="status">
            {scope === "shift"
              ? !viewedShift.checked ? "Checking this branch's shift…"
                : receiptShift ? `${viewedShift.shift ? "Open" : "Latest loaded"} shift · ${posDisplayDateTime(receiptShift.openedAt)} · ${rows.length} receipts`
                  : "No shift loaded for this branch. Choose Date range or Branch history."
              : `${rows.length} receipt${rows.length === 1 ? "" : "s"} loaded${scope === "all" && !exhausted ? " · more history available below" : ""}`}
          </p>
        </div>

        {scope === "range" && !rangeValid && <p role="alert" className="text-sm text-destructive">Choose a valid start and end date.</p>}
        {scope !== "all" && (rangeHistory.loading || rangeHistory.refreshing) && <p role="status" className="text-sm text-muted-foreground">Loading receipts from this branch's selected period…</p>}
        {(scope === "all" ? historyError : rangeHistory.error) && <p role="alert" className="text-sm text-destructive">{scope === "all" ? historyError : rangeHistory.error}</p>}

        <ReceiptHistoryList
          key={JSON.stringify([currentStore.id, scope, periodFrom, periodTo, search.key])}
          lens={search.lens}
          rows={rows}
          cloudHistory={cloudHistory}
          onSelect={inspect}
          hasOlder={scope === "all" && !exhausted}
          loading={scope === "all" ? loadingOlder : rangeHistory.loading}
          onLoadOlder={() => void loadOlder()}
          empty={scope === "shift" && !search.active
            ? "No receipts on this branch's selected shift."
            : "No receipts match this filter."}
        />
      </div>

      <Dialog open={!!selected} onOpenChange={open => {
        if (!open && !cancelBusy && !cancelOpen && !payOpen) setSelectedId(null);
      }}>
        <DialogContent className="max-h-[92dvh] min-w-0 overflow-y-auto rounded-xl sm:max-w-3xl"
          onOpenAutoFocus={event => {
            event.preventDefault();
            receiptTitle.current?.focus({ preventScroll: true });
          }}>
          <DialogHeader>
            <DialogTitle ref={receiptTitle} tabIndex={-1} className="outline-none">Receipt {selected?.receiptNo}</DialogTitle>
            {selected && <p className="text-sm text-muted-foreground">
              {currentStore.name} · {posDisplayDateTime(new Date(selected.createdAt))} · {selected.cashier} · {money(selected.total)}
              {selected.refunded && <span className="ml-2 text-destructive">Refunded</span>}
            </p>}
          </DialogHeader>
          {selected && isAdmin && isMissedBillReference(selected.receiptNo) && <MissedBillAudit sale={selected} />}
          {selected && isMissedBillReference(selected.receiptNo) && (
            <p className="rounded-lg border px-3 py-2 text-sm text-muted-foreground">
              Historical sale entered later. Payments were already received. This bill is outside today's drawer.
            </p>
          )}
          <div className="grid min-w-0 gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
            <div className="min-w-0 space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="receipt-template">Receipt template</Label>
                <ThemedSelect id="receipt-template" value={template} className="rounded-lg"
                  onChange={value => setTemplate(value as Template)}
                  options={TEMPLATES.filter(t => t.value !== "zreport" || mayViewShiftReport)} />
              </div>
              {mayPrint && <Button className="w-full" disabled={!selected} onClick={print}>
                <Printer className="size-4" /> Print this template
              </Button>}

              {(isAdmin || mayStartRefund) && <div className="grid gap-2 rounded-lg border border-border bg-card p-3">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Bill corrections
                </p>
                {isAdmin && (
                  <>
                    {retryingCorrectionHold && (
                      <Button
                        variant="outline"
                        className="w-full justify-start border-amber-500/60 text-amber-600"
                        onClick={() => {
                          setCancelMode("correct");
                          setCancelOpen(true);
                        }}
                      >
                        <Wrench className="size-4" /> Retry preparing correction
                      </Button>
                    )}
                    {retryingCorrectionAudit && (
                      <Button
                        variant="outline"
                        className="w-full justify-start border-amber-500/60 text-amber-600"
                        onClick={() => {
                          setCancelMode("correct");
                          setCancelOpen(true);
                        }}
                      >
                        <ScrollText className="size-4" /> Retry saving correction audit
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      className="w-full justify-start"
                      disabled={!selected || selected.refunded}
                      onClick={openSaleCorrection}
                    >
                      <Wrench className="size-4" /> Correct items or amounts
                    </Button>
                    {can("can_edit_tenders") && <Button
                      variant="outline"
                      className="w-full justify-start"
                      disabled={!selected}
                      onClick={() => void openPaymentFix()}
                    >
                      <Wallet className="size-4" /> Change payment method
                    </Button>}
                  </>
                )}
                {mayStartRefund && <Button
                  variant="outline"
                  className="w-full justify-start text-destructive hover:text-destructive"
                  disabled={!selected || (selected.refunded && !hasUncertainRefundSale?.(selected.id, selected))}
                  onClick={() => void openCancel()}
                >
                  <Ban className="size-4" />
                  {selected && hasUncertainRefundSale?.(selected.id, selected) ? "Confirm saved cancellation" : selected?.refunded ? "Bill already cancelled" : "Cancel this bill"}
                </Button>}
              </div>}
              <RefundApprovalRecovery sale={selected} branchId={currentStore.id} />
            </div>
            <div className="overflow-hidden rounded-lg border border-border bg-white">
              {selected && previewHtml ? (
                <iframe
                  key={`${selected.id}-${template}`}
                  title="Receipt preview"
                  srcDoc={previewHtml}
                  className="block h-[clamp(18rem,55dvh,34rem)] w-full"
                />
              ) : (
                <p className="p-10 text-center text-sm text-muted-foreground">
                  {selected
                    ? "No shift record linked to this receipt."
                    : "Select a receipt to preview it."}
                </p>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={cancelOpen && !!selected} onOpenChange={open => { if (!cancelBusy) setCancelOpen(open); }}>
        <DialogContent className={cancelMode === "correct" ? "max-h-[90dvh] overflow-y-auto sm:max-w-3xl" : undefined}>
          <DialogHeader>
            <DialogTitle>
              {cancelMode === "correct" ? "Correct finalized bill" : "Cancel bill"}{" "}
              {selected?.receiptNo}
            </DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            {cancelMode === "correct"
              ? `Add the missing item or adjust quantities and discounts here. The original receipt stays traceable. Save here under the same bill number. Payment records stay unchanged. An online connection is required.`
              : `The items go back into stock at ${currentStore.name} and the receipt is flagged as cancelled. This is recorded against ${user?.name}.`}
          </p>
          {cancelMode === "correct" && !retryingCorrectionHold && !retryingCorrectionAudit && (
            <fieldset disabled={cancelBusy} className="space-y-3">
              <div className="space-y-2">
                <Label htmlFor="correction-product">Add missing item</Label>
                <Input id="correction-product" value={correctionSearch} onChange={event => setCorrectionSearch(event.target.value)} placeholder="Search item name, SKU or barcode" />
                {correctionSearch.trim() && <div className="max-h-36 overflow-y-auto space-y-1">
                  {state.products.filter(product => `${product.name} ${product.sku} ${product.barcode ?? ""}`.toLowerCase().includes(correctionSearch.trim().toLowerCase())).slice(0,15).map(product => (
                    <Button key={product.id} variant="outline" className="w-full justify-between" onClick={() => {
                      setCorrectionLines(lines => [...lines,{productId:product.id,name:product.name,price:product.price,cost:product.cost,qty:1,taxRate:state.settings.tax.rate,discount:0,discountType:"percent"}]);
                      setCorrectionSearch("");
                    }}><span>{product.name}</span><span>{money(product.price)}</span></Button>
                  ))}
                </div>}
              </div>
              {correctionLines.map((line,index) => <div key={index} className="grid gap-2 rounded-md border p-3 md:grid-cols-[minmax(0,1fr)_80px_100px_140px_auto]">
                <div><p className="text-sm font-medium">{line.name}</p><p className="text-xs text-muted-foreground">{money(line.price)} each</p></div>
                <div><Label htmlFor={`correction-qty-${index}`}>Qty</Label><Input id={`correction-qty-${index}`} type="number" min="0.001" step="any" value={line.qty} onChange={event => {
                  const qty = Number(event.target.value);
                  setCorrectionLines(lines => lines.map((item,i) => i === index ? {...item,qty,couponDiscount:item.couponDiscount && item.qty > 0 ? r2(item.couponDiscount / item.qty * qty) : item.couponDiscount} : item));
                }} /></div>
                <div><Label htmlFor={`correction-discount-${index}`}>Discount</Label><Input id={`correction-discount-${index}`} type="number" min="0" step="0.01" value={line.discount} onChange={event => setCorrectionLines(lines => lines.map((item,i) => i === index ? {...item,discount:Number(event.target.value)} : item))} /></div>
                <div>
                  <Label htmlFor={`correction-type-${index}`}>Type</Label>
                  <ThemedSelect id={`correction-type-${index}`} className="rounded-lg" disabled={cancelBusy}
                    value={line.discountType ?? "amount"}
                    onChange={value => setCorrectionLines(lines => lines.map((item, i) =>
                      i === index ? { ...item, discount: 0, discountType: value as DiscountType } : item))}
                    options={[{ value: "percent", label: "Percentage" }, { value: "amount", label: "Amount/unit" }]} />
                </div>
                <Button variant="outline" onClick={() => setCorrectionLines(lines => lines.filter((_,i) => i !== index))}>Remove</Button>
              </div>)}
              <div className="flex flex-wrap items-end gap-2">
                <div><Label htmlFor="correction-bill-discount">Whole-bill discount</Label><Input id="correction-bill-discount" type="number" min="0" step="0.01" value={correctionDiscount} onChange={event => setCorrectionDiscount(Number(event.target.value))} /></div>
                <ThemedSelect ariaLabel="Whole-bill discount type" className="w-36 rounded-lg"
                  value={correctionDiscountType} disabled={cancelBusy}
                  onChange={value => { setCorrectionDiscountType(value as DiscountType); setCorrectionDiscount(0); }}
                  options={[{ value: "amount", label: "Amount" }, { value: "percent", label: "Percentage" }]} />
                <p className="text-sm font-semibold">Corrected total: {money(selected ? billCorrectionTotals(selected,correctionLines,correctionDiscount,correctionDiscountType).total : 0)}</p>
              </div>
              <p className="text-xs text-muted-foreground">Recorded payment stays {money(selected?.paid ?? 0)}. This correction does not collect or refund money.</p>
            </fieldset>
          )}
          <div className="space-y-2">
            <Label htmlFor="cancel-reason">Reason (required)</Label>
            <Textarea
              id="cancel-reason"
              value={cancelReason}
              maxLength={200}
              placeholder={
                cancelMode === "correct"
                  ? "e.g. cashier entered the wrong quantity on the original receipt"
                  : "e.g. customer changed their mind before leaving"
              }
              onChange={(e) => setCancelReason(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={cancelBusy} onClick={() => setCancelOpen(false)}>
              Keep bill
            </Button>
            <Button variant="destructive" disabled={cancelBusy} onClick={() => void confirmCancel()}>
              {cancelBusy ? "Saving…" : retryingCorrectionHold
                ? "Retry preparing correction"
                : retryingCorrectionAudit
                ? "Retry saving completed audit"
                : cancelMode === "correct"
                  ? "Save correction"
                  : "Cancel bill"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={payOpen && !!selected} onOpenChange={setPayOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Correct payment on {selected?.receiptNo}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            Currently recorded as{" "}
            <span className="font-semibold capitalize">{selected?.method.replace("_", " ")}</span>.
            Pick what the customer actually paid with.
          </p>
          <div className="rounded-md border border-border bg-muted/30 px-3 py-2 text-sm">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              Original → Corrected
            </p>
            <p className="mt-1 capitalize">
              {selected?.method.replace("_", " ")} → {payMethod.replace("_", " ")}
            </p>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {METHODS.map((m) => (
              <button
                key={m.value}
                onClick={() => setPayMethod(m.value)}
                className={`rounded-md border px-2 py-3 text-xs transition-colors ${
                  payMethod === m.value
                    ? "border-primary bg-primary/15 text-primary"
                    : "border-border text-muted-foreground hover:text-foreground"
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
          <div className="space-y-2">
            <Label htmlFor="pay-reason">Reason for correction (required)</Label>
            <Textarea
              id="pay-reason"
              value={payReason}
              maxLength={400}
              placeholder="e.g. cashier pressed card by mistake"
              onChange={(e) => setPayReason(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPayOpen(false)}>
              Close
            </Button>
            <Button
              disabled={payMethod === selected?.method || payReason.trim().length < 3}
              onClick={confirmPaymentFix}
            >
              Confirm &amp; save correction
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}
