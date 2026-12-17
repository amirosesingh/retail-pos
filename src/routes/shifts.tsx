import { ShiftReconciliation } from "@/platforms/web/components/pos/ShiftReconciliation";
import { mayReconcile } from "@/lib/shift-reconciliation";
import { effectiveTimeZone, formatDateTime as posDisplayDateTime, posDayKey } from "@/lib/time-zone";
import { canOpenDrawer } from "@/lib/receipt-printer";
import { tenderSales } from "@/lib/shift-close";
import { sameRecordId } from "@/lib/sale-identity";
import { companyStoreScope } from "@/lib/company-store-scope";
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { FinancialBreakdown, FinancialInfoTip, SalesTotalInfo } from "@/platforms/web/components/pos/FinancialInfo";
import { salesReconciliation } from "@/lib/sales-reconciliation";
import { SummaryCardRail } from "@/platforms/web/components/pos/SummaryCardRail";
import { Pencil, Printer, Vault } from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/platforms/web/components/pos/AppShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { money, usePos } from "@/lib/pos-store";
import { readTerminalConfig } from "@/core/activation/terminal-tokens";
import { isShiftOverdue, localTerminalId, shiftDuration } from "@/lib/shift-hours";
import { defaultTradingHours } from "@/lib/pos-seed";
import { useAuth } from "@/lib/pos-auth";
import { useUserPermissions } from "@/lib/pos-permissions";
import { openCashDrawer, printShiftReport } from "@/lib/pos-print";
import { commitLabel } from "@/core/api/pos-db";
import { notifyError } from "@/lib/notify";
import { parsePositiveAmount } from "@/core/pricing/amount";
import { usePosRules } from "@/lib/pos-rules.tsx";
import { useManagerGate } from "@/lib/manager-gate";
import { ShiftCloseDialog } from "@/platforms/web/components/pos/ShiftCloseDialog";
import { logSystemAction } from "@/lib/system-audit";
import { correctClosedShift } from "@/lib/shift-corrections-client";
import { getPosCallerAuth } from "@/lib/pos-caller-auth";
import type { Shift } from "@/core/types/pos-types";
import { useReportSales } from "@/lib/use-report-sales";
import { useReportShifts } from "@/lib/use-report-shifts";
import { useShiftSales } from "@/lib/use-shift-sales";
import { ReportFilters } from "@/platforms/web/components/pos/report-kit";
import { HistoryDateNavigation } from "@/platforms/web/components/pos/HistoryDateNavigation";
import { filterShiftHistory, shiftHistoryStatus, type ShiftHistoryStatus } from "@/lib/shift-history-view";
import { formatMoney } from "@/lib/currency";
import { catalogColumnPositions, tableColumnHidden } from "@/lib/table-column-policy";

export const Route = createFileRoute("/shifts")({
  head: () => ({
    meta: [
      { title: "Shifts & Sales — Retail" },
      {
        name: "description",
        content:
          "Open and close cashier shifts, count the drawer, print X and Z reports and reprint or refund any receipt.",
      },
      { property: "og:title", content: "Shifts & Sales — Retail" },
      { property: "og:description", content: "Shift control, drawer counts and X/Z reports." },
    ],
  }),
  component: Shifts,
});

function Shifts() {
  const { state, activeShift, openShift, currentStore, stores } = usePos();
  const { user, isAdmin, can, terminalStoreId, canSwitchStores } = useAuth();
  const { requirePermission } = useUserPermissions();
  const { rules } = usePosRules();
  const { authorize, rules: authorizationRules } = useManagerGate();
  const [cashier] = useState(user?.name ?? "Cashier");
  // Never carry a suggested or previous drawer count into a new shift.
  const [float, setFloat] = useState("");
  const [closeOpen, setCloseOpen] = useState(false);
  const mayViewShiftHistory = isAdmin || can("can_shift_closing_history_view");
  const [shiftHistoryOpen, setShiftHistoryOpen] = useState(false);
  const [historySearch, setHistorySearch] = useState("");
  const [historyFrom, setHistoryFrom] = useState("");
  const [historyTo, setHistoryTo] = useState("");
  const [historyStatus, setHistoryStatus] = useState<ShiftHistoryStatus>("all");
  const [historyColumnFilters, setHistoryColumnFilters] = useState<Record<string, string>>({});
  const [historyFilterVersion, setHistoryFilterVersion] = useState(0);
  const [summaryFrom, setSummaryFrom] = useState(() => `${posDayKey().slice(0, 7)}-01`);
  const [summaryTo, setSummaryTo] = useState(() => posDayKey());
  const [historyPage, setHistoryPage] = useState(0);
  const changeHistoryColumnFilters = useCallback((filters: Record<string, string>) => {
    setHistoryColumnFilters(filters);
    setHistoryPage(0);
  }, []);
  const clearHistoryFilters = () => {
    setHistoryFrom(""); setHistoryTo(""); setHistorySearch(""); setHistoryStatus("all");
    setHistoryColumnFilters({}); setHistoryPage(0);
    setHistoryFilterVersion(version => version + 1);
  };
  const [correcting, setCorrecting] = useState<Shift | null>(null);
  const [correctCash, setCorrectCash] = useState("");
  const [correctCard, setCorrectCard] = useState("");
  const [correctDigital, setCorrectDigital] = useState("");
  const [correctReason, setCorrectReason] = useState("");
  const [correctBusy, setCorrectBusy] = useState(false);
  const correctionClientKey = useRef<string | null>(null);

  const summaryStores = useMemo(() => companyStoreScope(stores, terminalStoreId || user?.storeId || currentStore.id,
    !canSwitchStores || !!terminalStoreId || !!user?.storeId),
  [stores, terminalStoreId, user?.storeId, currentStore.id, canSwitchStores]);
  const summaryStoreIds = useMemo(() => summaryStores.map(store => store.id), [summaryStores]);
  const validSummaryRange = !!summaryFrom && !!summaryTo && summaryFrom <= summaryTo;
  const summaryHistory = useReportSales(state.sales, summaryStoreIds, summaryFrom, summaryTo,
    isAdmin && summaryStores.length > 0 && validSummaryRange);
  const summarySales = summaryHistory.sales.filter(sale => !sale.refunded);
  const shiftHistory = useReportShifts(state.shifts, currentStore.id, historyFrom, historyTo,
    mayViewShiftHistory && shiftHistoryOpen);
  const storeShifts = shiftHistory.shifts;
  const validHistoryRange = !historyFrom || !historyTo || historyFrom <= historyTo;
  const countedCashVisible = isAdmin || can("can_shift_counted_cash_view");
  const varianceVisible = isAdmin || can("can_shift_variance_view");
  const reportVisible = can("can_shift_report_reprint");
  const historyHiddenColumns = useMemo(() => {
    const labels = ["Cashier", "Status", "Opened", "Closed", "Closed by", "Terminal", "Duration", "Float",
      ...(countedCashVisible ? ["Closing float"] : []), ...(varianceVisible ? ["Over / short"] : []),
      ...(reportVisible ? ["Z report"] : []), ...(isAdmin ? ["Correction"] : [])];
    const positions = catalogColumnPositions("routes/shifts#3", labels);
    const hidden = (state.settings.visibility?.hidden ?? {}) as Record<string, string[]>;
    const role = isAdmin ? "admin" : (user?.metaRole ?? user?.role ?? null);
    // Match Table's column policy; its first identity column is fixed visible.
    return labels.filter((_, index) => index > 0 && tableColumnHidden(hidden, "routes/shifts#3",
      positions[index], role, user?.staffId ?? null, user?.permissions));
  }, [countedCashVisible, varianceVisible, reportVisible, isAdmin, state.settings.visibility?.hidden,
    user?.metaRole, user?.role, user?.staffId, user?.permissions]);
  const historyTimeZone = effectiveTimeZone();
  const historyMinute = Math.floor(Date.now() / 60_000);
  const historyNow = useMemo(() => new Date(historyMinute * 60_000), [historyMinute]);
  const visibleShifts = useMemo(() => filterShiftHistory(storeShifts, {
    branchId: currentStore.id, from: historyFrom, to: historyTo,
    search: historySearch, status: historyStatus, columnFilters: historyColumnFilters,
    countedCashVisible, varianceVisible, hiddenColumns: historyHiddenColumns, correctionVisible: isAdmin, reportVisible,
    dayKey: value => posDayKey(value, historyTimeZone),
    formatDateTime: value => posDisplayDateTime(value, { timeZone: historyTimeZone }),
    formatMoney: value => formatMoney(value, state.settings.integrations.currency),
    now: historyNow,
  }), [storeShifts, currentStore.id, historyFrom, historyTo, historySearch, historyStatus,
    historyColumnFilters, countedCashVisible, varianceVisible, historyHiddenColumns, isAdmin, reportVisible,
    state.settings, historyTimeZone, historyNow]);
  const historyPageCount = Math.max(1, Math.ceil(visibleShifts.length / 25));
  const currentHistoryPage = Math.min(historyPage, historyPageCount - 1);
  const hasHistoryFilters = !!(historyFrom || historyTo || historySearch.trim() || historyStatus !== "all" ||
    Object.values(historyColumnFilters).some(value => value.trim()));
  const activeSales = useShiftSales(currentStore.id,activeShift?.id,
    !!activeShift && sameRecordId(activeShift.storeId,currentStore.id));
  const shiftSales = (activeSales.sales ?? []).filter(sale=>!sale.refunded);
  const [printingShift,setPrintingShift]=useState("");
  const cashTaken = tenderSales(activeShift, shiftSales, "cash");
  const expected = (activeShift?.openingFloat ?? 0) + cashTaken;

  // Terminal-bound close: the PC that opened it, or any manager / admin.
  const hereId = readTerminalConfig()?.tokenId ?? localTerminalId();
  const canCloseHere =
    !activeShift ||
    !activeShift.terminalId ||
    activeShift.terminalId === hereId ||
    isAdmin ||
    can("can_manage_other_shifts") ||
    (state.settings.integrations.allowAnyStaffCloseShift === true && can("can_close_shift"));
  const overdueNow = activeShift ? isShiftOverdue(activeShift, defaultTradingHours) : false;

  /* Viewing financial data and printing reports are independently assigned. */
  const mayPrintXReport =
    (isAdmin || can("can_shift_financial_summary_view")) &&
    (isAdmin || can("can_shift_report_reprint"));
  const printCompleteShiftReport=async(shift:Shift,kind:"xreport"|"zreport")=>{
    if(printingShift || (kind==="xreport" ? !mayPrintXReport : !can("can_shift_report_reprint"))) return;
    setPrintingShift(shift.id);
    try{
      const complete=await activeSales.readForPrint(shift);
      await printShiftReport(shift,complete,kind,{
        financialSummary:isAdmin || can("can_shift_financial_summary_view"),
        paymentBreakdown:isAdmin || can("can_shift_payment_breakdown_view"),
        expected:isAdmin || can("can_shift_expected_cash_view"),
        counted:isAdmin || can("can_shift_counted_cash_view"),
        variance:isAdmin || can("can_shift_variance_view"),
      });
      if(kind==="xreport") logSystemAction({actorName:user?.name ?? shift.cashier,actorRole:user?.role ?? null,
        actionType:"X_REPORT_PRINTED",entityAffected:"shifts",entityId:shift.id,storeId:currentStore.id,terminalId:hereId});
    }catch(error){notifyError(error,"Could not load the complete shift report. Nothing was printed.");}
    finally{setPrintingShift("");}
  };
  const storeIndex = stores.findIndex((s) => s.id === currentStore.id);
  const storeLabel = `Store ${storeIndex + 1}`;

  const openShiftCorrection = (shift: Shift) => {
    correctionClientKey.current = crypto.randomUUID();
    setCorrecting(shift);
    setCorrectCash(String(shift.countedCash ?? shift.closingFloat ?? ""));
    setCorrectCard(shift.countedCard == null ? "" : String(shift.countedCard));
    setCorrectDigital(shift.countedDigital == null ? "" : String(shift.countedDigital));
    setCorrectReason("");
  };

  const submitShiftCorrection = async () => {
    if (!correcting || !isAdmin) return;
    const cash = parsePositiveAmount(correctCash);
    const card = correctCard.trim() ? parsePositiveAmount(correctCard) : null;
    const digital = correctDigital.trim() ? parsePositiveAmount(correctDigital) : null;
    if (
      cash === null ||
      (correctCard.trim() && card === null) ||
      (correctDigital.trim() && digital === null)
    ) {
      toast.error("Enter valid non-negative tender counts.");
      return;
    }
    if (correctReason.trim().length < 3) {
      toast.error("Type why this closed shift is being corrected.");
      return;
    }
    setCorrectBusy(true);
    try {
      const auth = await getPosCallerAuth();
      const result = await correctClosedShift({
        data: {
          ...auth,
          shiftId: correcting.id,
          storeId: correcting.storeId,
          cash,
          card,
          digital,
          reason: correctReason.trim(),
          terminalId: correcting.terminalId ?? null,
          clientKey:
            correctionClientKey.current ?? (correctionClientKey.current = crypto.randomUUID()),
        },
      });
      if (!result.ok) throw new Error(result.error);
      correctionClientKey.current = null;
      setCorrecting(null);
      toast.success("Shift correction saved with its original and corrected values.");
    } catch (error) {
      notifyError(error, "Correcting the closed shift");
    } finally {
      setCorrectBusy(false);
    }
  };

  return (
    <AppShell>
      <div className="pos-page-container">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold">Shifts · {currentStore.name}</h1>
            <p className="text-sm text-muted-foreground page-description">
              Current shift, drawer control and X / Z reports
            </p>
          </div>
          {can("can_open_drawer") && (
            <Button
              variant="outline"
              onClick={async () => {
                if (!(await requirePermission("can_open_drawer"))) return;
                const reason = window.prompt("Reason for opening the cash drawer")?.trim();
                if (!reason) return;
                const result = await openCashDrawer(reason, activeShift?.id);
                if (!result.ok) toast.error(result.error ?? "The cash drawer did not open.");
              }}
            >
              <Vault className="size-4" /> Open drawer
            </Button>
          )}
        </header>
        {!isAdmin && (
          <div className="rounded-md border border-primary/40 bg-primary/10 px-4 py-3 text-sm font-medium text-primary">
            Viewing data for {storeLabel} Only
          </div>
        )}
        {isAdmin && (
          <section className="rounded-lg border border-border bg-card p-5">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">{summaryStores.length > 1 ? "Current cluster" : "Current branch"} · sales by sale date</h2>
              <ReportFilters title="Shift page sales period">
                <div><Label htmlFor="shift-sales-from">From</Label><Input id="shift-sales-from" type="date" value={summaryFrom} max={summaryTo || undefined} onChange={event => setSummaryFrom(event.target.value)} /></div>
                <div><Label htmlFor="shift-sales-to">Through</Label><Input id="shift-sales-to" type="date" value={summaryTo} min={summaryFrom || undefined} onChange={event => setSummaryTo(event.target.value)} /></div>
              </ReportFilters>
            </div>
            <p className="mb-3 text-xs text-muted-foreground">{summaryFrom} to {summaryTo}, using the store time zone. Collected is after discounts, tax and rounding. Refunded bills are excluded. Shift history below is filtered by shift opening date.</p>
            {!validSummaryRange ? <p role="alert" className="text-sm text-destructive">Choose a valid sales date range.</p> : summaryHistory.error ? <p role="alert" className="text-sm text-destructive">Report incomplete: {summaryHistory.error}</p> : summaryHistory.loading ? <p role="status" className="text-sm text-muted-foreground">Loading the complete sales period…</p> : <>
            {summaryHistory.refreshing && <p role="status" className="mb-2 text-xs text-muted-foreground">Updating sales…</p>}
            <SummaryCardRail label="Shift page shop totals">
              {summaryStores.map((st) => {
                const sales = summarySales.filter(
                  (s) => sameRecordId(s.storeId, st.id),
                );
                return (
                  <Metric
                    key={st.id}
                    label={`${st.code} · ${st.name} (${sales.length} sales)`}
                    value={money(sales.reduce((a, s) => a + s.total, 0))}
                    info={<SalesTotalInfo totals={salesReconciliation(sales)} />}
                  />
                );
              })}
            </SummaryCardRail>
            </>}
          </section>
        )}
        <section className="rounded-lg border border-border bg-card p-5">
          {activeShift ? (
            <div className="space-y-4">
              <div>
                <h2 className="text-sm font-semibold">Current operating shift</h2>
                <p className="break-all text-xs text-muted-foreground">Ref {activeShift.id}</p>
              </div>
              <SummaryCardRail label="Active shift overview">
              <Metric label="Opened by" value={activeShift.cashier} />
              <Metric label="Serving now" value={user?.name || activeShift.cashier} />
              <Metric label="Opened" value={posDisplayDateTime(activeShift.openedAt)} />
              <Metric label="Transactions" value={activeSales.sales ? String(shiftSales.length) : "—"} />
              <Metric label="Terminal" value={activeShift.terminalName ?? "This PC"} />
              <Metric label="Running for" value={shiftDuration(activeShift)} />
              {(isAdmin || can("can_shift_expected_cash_view")) && (
                <Metric label="Expected drawer" value={activeSales.sales ? money(expected) : "—"} highlight info={activeSales.sales && <FinancialBreakdown rows={[["Opening float", money(activeShift.openingFloat)], ["Net cash sales", money(cashTaken)], ["Expected drawer", money(expected)]]}><p>Opening float plus net cash received in this shift. Card and digital payments are excluded; cash change is deducted.</p></FinancialBreakdown>} />
              )}
              </SummaryCardRail>
              {activeSales.loading && <p role="status" className="text-xs text-muted-foreground">Loading all transactions for this shift…</p>}
              {activeSales.error && <p role="alert" className="text-xs text-destructive">Shift totals could not be refreshed: {activeSales.error}</p>}
              {overdueNow && (
                <p className="md:col-span-4 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                  This shift is past the trading-day window and is flagged as overdue.
                </p>
              )}
              {!canCloseHere && (
                <p className="md:col-span-4 rounded-md border border-border px-3 py-2 text-xs text-muted-foreground">
                  This shift was opened on {activeShift.terminalName ?? "another terminal"}. Close
                  it from that PC, or ask a manager or admin to close it.
                </p>
              )}
              <p className="md:col-span-4 text-xs text-muted-foreground">
                Another user can lock the till and sign in without closing this shift — each sale is
                recorded under whoever is signed in at the time.
              </p>
              <div className="md:col-span-4 flex flex-wrap gap-2">
                {mayPrintXReport && (
                  <Button
                    variant="outline"
                    disabled={!!printingShift}
                    onClick={() => void printCompleteShiftReport(activeShift,"xreport")}
                  >
                    <Printer className="size-4" /> Print X report
                  </Button>
                )}
                <Button
                  disabled={!canCloseHere}
                  onClick={async () => {
                    if (!(await requirePermission("can_close_shift"))) return;
                    const grant = await authorize({
                      action: "shift_close",
                      title: "Authorise shift close",
                      reason: "Closing the shift produces the final drawer count and Z report.",
                      storeId: currentStore.id,
                      terminalId: hereId,
                      requestedBy: user?.staffId ?? user?.name ?? null,
                    });
                    if (!grant.ok) return;
                    setCloseOpen(true);
                  }}
                >
                  Close shift
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-end gap-3">
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">Cashier</Label>
                {/* Locked to the signed-in user — a shift is always theirs. */}
                <Input value={user?.name ?? cashier} readOnly disabled />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">
                  Opening float <span className="text-destructive">*</span>
                </Label>
                <Input
                  className="numeric w-32"
                  inputMode="decimal"
                  placeholder="0.00"
                  value={float}
                  onChange={(e) => setFloat(e.target.value)}
                />
              </div>
              <Button
                disabled={!cashier.trim() || parsePositiveAmount(float) === null}
                onClick={async () => {
                  if (!(await requirePermission("can_open_drawer"))) return;
                  try {
                    const target = await openShift(
                      (user?.name ?? cashier).trim() || "Cashier",
                      parsePositiveAmount(float) ?? 0,
                    );
                    if (canOpenDrawer()) {
                      const drawer = await openCashDrawer("Opening float for a new shift");
                      if (!drawer.ok)
                        toast.warning(drawer.error ?? "The cash drawer did not open.");
                    }
                    setFloat("");
                    toast.success(`Shift opened — ${commitLabel(target).toLowerCase()}`);
                  } catch (e) {
                    notifyError(e, "Opening the shift");
                  }
                }}
              >
                Open shift
              </Button>
            </div>
          )}
        </section>
        <div className="flex flex-wrap gap-2">
          {mayViewShiftHistory && (
            <Button variant="outline" onClick={() => setShiftHistoryOpen(true)}>
              Shift history
            </Button>
          )}
        </div>{" "}
      </div>

      <Dialog open={mayViewShiftHistory && shiftHistoryOpen} onOpenChange={setShiftHistoryOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-6xl">
          <DialogHeader>
            <DialogTitle>Shift history</DialogTitle>
            <DialogDescription>
              {currentStore.name} · dates use the store time zone. Open includes older unresolved shifts when no date filter is set.
              {" "}Viewing history does not change the current operating shift.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1"><Label htmlFor="shift-history-from">Opened from</Label><Input id="shift-history-from" type="date" value={historyFrom} onChange={event => { setHistoryFrom(event.target.value); setHistoryPage(0); }} /></div>
            <div className="space-y-1"><Label htmlFor="shift-history-to">Opened through</Label><Input id="shift-history-to" type="date" value={historyTo} min={historyFrom || undefined} onChange={event => { setHistoryTo(event.target.value); setHistoryPage(0); }} /></div>
          </div>
          <div className="flex flex-wrap gap-2">
            <HistoryDateNavigation from={historyFrom} to={historyTo} onChange={range => {
              setHistoryFrom(range.from);
              setHistoryTo(range.to);
              setHistoryPage(0);
            }} />
            <Button size="sm" variant="outline" disabled={!hasHistoryFilters} onClick={clearHistoryFilters}>Clear filters</Button>
            {can("can_view_sales_reports") && <Button size="sm" variant="outline" onClick={() => window.location.assign("/reports/sales")}>Sales by date · Reports</Button>}
          </div>
          {!validHistoryRange && <p role="alert" className="text-sm text-destructive">Choose an end date on or after the start date.</p>}
          {shiftHistory.loading && <p role="status" className="text-sm text-muted-foreground">Loading complete shift history…</p>}
          {shiftHistory.refreshing && <p role="status" className="text-sm text-muted-foreground">Updating shift history…</p>}
          {shiftHistory.error && <p role="alert" className="text-sm text-destructive">Complete history could not be loaded. Showing available cached shifts. {shiftHistory.error.includes("shift_page_secure") ? "The database needs the prepared shift-history upgrade." : shiftHistory.error}</p>}
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-0 flex-1 space-y-1">
              <Label htmlFor="shift-history-search">Search</Label>
              <Input id="shift-history-search"
                aria-label="Search shift history"
                placeholder="Search cashier, terminal, reference or date…"
                value={historySearch}
                onChange={(event) => { setHistorySearch(event.target.value); setHistoryPage(0); }}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="shift-history-status" className="block">Status</Label>
              <select id="shift-history-status" className="h-9 rounded-md border border-input bg-background px-3 text-sm"
                value={historyStatus} onChange={event => { setHistoryStatus(event.target.value as ShiftHistoryStatus); setHistoryPage(0); }}>
                <option value="all">All</option><option value="open">Open</option><option value="closed">Closed</option>
              </select>
            </div>
          </div>
          {shiftHistoryOpen && validHistoryRange && !shiftHistory.loading && !shiftHistory.refreshing &&
            !shiftHistory.error && mayReconcile({
              history: mayViewShiftHistory, expected: isAdmin || can("can_shift_expected_cash_view"),
              counted: countedCashVisible, variance: varianceVisible, hidden: historyHiddenColumns,
            }) && <ShiftReconciliation shifts={visibleShifts} branch={currentStore.id} zone={historyTimeZone} />}
          <section className="rounded-lg border border-border bg-card">
            <h2 className="px-5 py-3 text-sm font-semibold">Shift history</h2>
            <Separator />
            <Table key={historyFilterVersion} tableId="routes/shifts#3" loading={shiftHistory.loading} onColumnFiltersChange={changeHistoryColumnFilters}>
              <TableHeader>
                <TableRow>
                  <TableHead>Cashier</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Opened</TableHead>
                  <TableHead>Closed</TableHead>
                  <TableHead>Closed by</TableHead>
                  <TableHead>Terminal</TableHead>
                  <TableHead>Duration</TableHead>
                  <TableHead className="text-right">Float</TableHead>
                  {(isAdmin || can("can_shift_counted_cash_view")) && (
                    <TableHead className="text-right">Closing float</TableHead>
                  )}
                  {(isAdmin || can("can_shift_variance_view")) && (
                    <TableHead className="text-right">Over / short</TableHead>
                  )}
                  {can("can_shift_report_reprint") && (
                    <TableHead className="text-right">Z report</TableHead>
                  )}
                  {isAdmin && <TableHead className="text-right">Correction</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibleShifts.slice(currentHistoryPage * 25, (currentHistoryPage + 1) * 25).map((sh) => (
                  <TableRow key={sh.id}>
                    <TableCell>{sh.cashier}<span className="block max-w-52 break-all text-[11px] text-muted-foreground">Ref {sh.id}</span></TableCell>
                    <TableCell>
                      <Badge
                        variant="outline"
                        className={
                          shiftHistoryStatus(sh) === "CLOSED"
                            ? "text-[10px]"
                            : "border-success/40 bg-success/10 text-[10px] text-success"
                        }
                      >
                        {shiftHistoryStatus(sh)}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {posDisplayDateTime(new Date(sh.openedAt))}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {sh.closedAt ? posDisplayDateTime(new Date(sh.closedAt)) : shiftHistoryStatus(sh) === "OPEN" ? "open" : "—"}
                      {sh.overdue && (
                        <span className="ml-2 rounded bg-destructive/15 px-1.5 py-0.5 text-[10px] text-destructive">
                          OVERDUE
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-muted-foreground">{sh.closedBy ?? "—"}</TableCell>
                    <TableCell className="text-muted-foreground">
                      {sh.terminalName ?? "—"}
                    </TableCell>
                    <TableCell className="numeric text-muted-foreground">
                      {shiftDuration(sh, historyNow)}
                    </TableCell>
                    <TableCell className="numeric text-right">{money(sh.openingFloat)}</TableCell>
                    {(isAdmin || can("can_shift_counted_cash_view")) && (
                      <TableCell className="numeric text-right">
                        {(sh.closingFloat ?? sh.countedCash) == null
                          ? "—"
                          : money((sh.closingFloat ?? sh.countedCash) as number)}
                      </TableCell>
                    )}
                    {(isAdmin || can("can_shift_variance_view")) && (
                      <TableCell className="numeric text-right">
                        {sh.varianceTotal == null ? (
                          "—"
                        ) : (
                          <span
                            className={
                              Math.abs(sh.varianceTotal) <= 0.005
                                ? "text-muted-foreground"
                                : sh.varianceTotal > 0
                                  ? "text-success"
                                  : "text-destructive"
                            }
                          >
                            {money(sh.varianceTotal)}
                          </span>
                        )}
                      </TableCell>
                    )}
                    {can("can_shift_report_reprint") && (
                      <TableCell className="text-right">
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={!!printingShift}
                          onClick={() => void printCompleteShiftReport(sh,"zreport")}
                        >
                          <Printer className="size-4" />
                        </Button>
                      </TableCell>
                    )}
                    {isAdmin && (
                      <TableCell className="text-right">
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={!sh.closedAt}
                          onClick={() => openShiftCorrection(sh)}
                        >
                          <Pencil className="size-4" /> Correct
                        </Button>
                      </TableCell>
                    )}
                  </TableRow>
                ))}
                {!visibleShifts.length && (
                  <TableRow>
                    <TableCell colSpan={8 + Number(countedCashVisible) + Number(varianceVisible) + Number(can("can_shift_report_reprint")) + Number(isAdmin)} className="py-10 text-center text-muted-foreground">
                      {hasHistoryFilters ? "No shifts match these filters." : "No shifts yet."}
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </section>{" "}
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm text-muted-foreground" aria-live="polite">
              {visibleShifts.length} matching shifts · Page {currentHistoryPage + 1} of {historyPageCount}
            </span>
            <div className="flex gap-2">
              <Button
                variant="outline"
                disabled={currentHistoryPage === 0}
                onClick={() => setHistoryPage(currentHistoryPage - 1)}
              >
                Previous
              </Button>
              <Button
                variant="outline"
                disabled={currentHistoryPage + 1 >= historyPageCount}
                onClick={() => setHistoryPage(currentHistoryPage + 1)}
              >
                Next
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
      <ShiftCloseDialog open={closeOpen} onOpenChange={setCloseOpen} />
      <Dialog open={!!correcting} onOpenChange={(open) => !open && setCorrecting(null)}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Correct closed shift count</DialogTitle>
            <DialogDescription>
              Administrator only. The original declaration is retained and this recount is added to
              the audit history.
            </DialogDescription>
          </DialogHeader>
          {correcting && <div className="min-w-0 rounded-md bg-muted/40 p-3 text-sm">
            <p>{stores.find(store => sameRecordId(store.id, correcting.storeId))?.name ?? correcting.storeId} · {correcting.terminalName ?? correcting.terminalId ?? "Unknown terminal"}</p>
            <p>Opened {posDisplayDateTime(correcting.openedAt)} · Closed {correcting.closedAt ? posDisplayDateTime(correcting.closedAt) : "—"}</p>
            <p className="break-all text-xs text-muted-foreground">Ref {correcting.id}</p>
          </div>}
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <Label>Counted cash</Label>
              <Input
                inputMode="decimal"
                value={correctCash}
                onChange={(e) => setCorrectCash(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label>Counted card</Label>
              <Input
                inputMode="decimal"
                value={correctCard}
                onChange={(e) => setCorrectCard(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label>Counted digital</Label>
              <Input
                inputMode="decimal"
                value={correctDigital}
                onChange={(e) => setCorrectDigital(e.target.value)}
              />
            </div>
          </div>
          <div className="space-y-1">
            <Label>Correction reason</Label>
            <Textarea
              value={correctReason}
              onChange={(e) => setCorrectReason(e.target.value)}
              placeholder="Explain the original mistake and why these counts are correct"
            />
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                correctionClientKey.current = null;
                setCorrecting(null);
              }}
            >
              Cancel
            </Button>
            <Button disabled={correctBusy} onClick={() => void submitShiftCorrection()}>
              {correctBusy ? "Saving…" : "Save audited correction"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}

function Metric({
  label,
  value,
  highlight,
  info,
}: {
  label: string;
  value: string;
  highlight?: boolean;
  info?: ReactNode;
}) {
  return (
    <div className="min-w-0 rounded-md bg-surface-2 px-4 py-3">
      <div className="flex items-center justify-between gap-1"><p className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</p>{info && <FinancialInfoTip label={label}>{info}</FinancialInfoTip>}</div>
      <p className={`numeric min-w-0 text-lg font-semibold [overflow-wrap:anywhere] ${highlight ? "text-primary" : ""}`}>{value}</p>
    </div>
  );
}
