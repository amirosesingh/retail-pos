import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useRef, useState } from "react";
import { CalendarDays, ChevronRight, Download, ReceiptText, RotateCcw } from "lucide-react";
import { methodLabel, paymentsLabel, type Sale } from "@/core/types/pos-types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { sameBranchId } from "@/lib/branch-id";
import { dailySales, priorDay } from "@/lib/daily-sales";
import { pageDataScope } from "@/lib/page-data-cache";
import { usePersonalAppearance } from "@/lib/personal-appearance";
import { useAuth } from "@/lib/pos-auth";
import { money, usePos } from "@/lib/pos-store";
import { salesReconciliation } from "@/lib/sales-reconciliation";
import { shiftHistoryStatus } from "@/lib/shift-history-view";
import { TABLE_CATALOG } from "@/lib/table-catalog";
import { tableColumnHidden } from "@/lib/table-column-policy";
import { effectiveTimeZone, formatDate, formatDateTime, posDayKey } from "@/lib/time-zone";
import { useVisibility } from "@/lib/ui-visibility";
import { useReportSales } from "@/lib/use-report-sales";
import { useReportShifts } from "@/lib/use-report-shifts";
import { useSponsorshipTotals } from "@/lib/use-sponsorship-totals";
import { AppShell } from "@/platforms/web/components/pos/AppShell";
import { ReportReceiptLink } from "@/platforms/web/components/pos/ReportReceiptLink";
import { defaultRange, downloadReport, ReportTable as Table } from "@/platforms/web/components/pos/report-kit";
import { TablePagination, usePagination } from "@/platforms/web/components/pos/TablePagination";
import { ReportBack } from "@/platforms/web/components/pos/ReportBack";

export const Route = createFileRoute("/reports/daily")({
  head: () => ({ meta: [{ title: "Daily Sales — Retail" }] }),
  component: DailySales,
});

const summaryId = "routes/reports.daily#1";
const headings = TABLE_CATALOG.find(table => table.id === summaryId)!.columns;
type Day = ReturnType<typeof dailySales>[number];
const amounts = (row: Day) => [row.day, row.totals.bills, row.totals.collected, row.totals.discounts,
  row.totals.tax, row.totals.net, row.sales.length - row.totals.bills];

function DailySales() {
  const { ready, user, can, terminalStoreId, canSwitchStores, isAdmin } = useAuth();
  const { visibleRoute } = useVisibility();
  const { currentStore, ready: loaded } = usePos();
  const branch = currentStore.id;
  const bound = terminalStoreId || user?.storeId;
  const allowed = !!user && can("can_view_sales_reports") && visibleRoute("/reports/daily")
    && !!branch && (!bound || sameBranchId(bound, branch));
  const times = (isAdmin || can("can_shift_closing_history_view")) && visibleRoute("/shifts");
  const zone = effectiveTimeZone();
  const scope = JSON.stringify([pageDataScope(user), branch, zone, times, terminalStoreId, canSwitchStores]);
  return <AppShell>
    <div className="pos-page-container report-workspace">
      {!ready || !loaded ? <p role="status">Preparing Daily Sales…</p> : !allowed
        ? <p role="alert">Daily Sales is unavailable for this account or branch.</p>
        : <DailyWorkspace key={scope} branch={branch} zone={zone} times={times} />}
    </div>
  </AppShell>;
}

function DailyWorkspace({ branch, zone, times }: { branch: string; zone: string; times: boolean }) {
  const { state, currentStore } = usePos();
  const { user, can, isAdmin } = useAuth();
  const { profile } = usePersonalAppearance();
  const today = posDayKey(new Date(), zone);
  const yesterday = priorDay(today);
  const [range, setRange] = useState(() => defaultRange(1));
  const [dayTools, setDayTools] = useState<HTMLDivElement | null>(null);
  const details = useRef<HTMLDivElement>(null);
  const openDay = (date: string) => {
    select(date);
    requestAnimationFrame(() => {
      details.current?.focus({ preventScroll: true });
      details.current?.scrollIntoView({ block: "nearest", behavior: "instant" });
    });
  };
  const [chosen, select] = useState("");
  const { from, to } = range;
  const valid = !!from && !!to && from <= to;
  const sales = useReportSales(state.sales, [branch], from, to, valid);
  const shifts = useReportShifts(times ? state.shifts : [], branch, from, to, valid && times, "auto", "overlap");
  const sponsored = state.settings.integrations.includeSponsorshipInDailySales === true;
  const gifts = useSponsorshipTotals([branch], from, to, valid && sponsored);
  const ready = valid && !sales.loading && !sales.error;
  const showTimes = times && !shifts.loading && !shifts.error;
  const days = useMemo(() => ready ? dailySales(sales.sales, showTimes ? shifts.shifts : [], branch, from, to, zone) : [],
    [ready, sales.sales, showTimes, shifts.shifts, branch, from, to, zone]);
  const total = useMemo(() => salesReconciliation(days.flatMap(day => day.sales)), [days]);
  const pager = usePagination(days, 25);
  const day = pager.pageItems.find(row => row.day === chosen) ?? pager.pageItems[0];
  const changeRange = (value: typeof range) => { select(""); pager.setPage(1); setRange(value); };
  const presets = [
    { name: "Today", from: today, to: today }, { name: "Yesterday", from: yesterday, to: yesterday },
    { name: "7 days", ...defaultRange(7) }, { name: "30 days", ...defaultRange(30) },
  ];
  const exportDays = () => {
    if (!ready || !days.length || !can("can_export_reports")) return;
    const hidden = profile.tableViews[summaryId] ?? [];
    const rules = (state.settings.visibility?.hidden ?? {}) as Record<string, string[]>;
    const role = isAdmin ? "admin" : user?.metaRole ?? user?.role ?? null;
    const columns = headings.slice(0, -1).map((_, index) => index).filter(index =>
      index === 0 || (!hidden.includes(index) && !tableColumnHidden(rules, summaryId, index, role, user?.staffId ?? null, user?.permissions)));
    downloadReport("daily-sales-" + currentStore.code + "-" + from + "-" + to,
      [columns.map(index => headings[index]!), ...days.map(row => {
        const values = amounts(row);
        return columns.map(index => values[index]!);
      })]);
  };
  return <>
    <header className="report-heading">
      <div className="flex min-w-0 items-start gap-2">
        <ReportBack />
        <div><h1 className="text-2xl font-semibold tracking-tight">Daily Sales</h1>
          <p className="mt-1 text-sm text-muted-foreground">{currentStore.name} · {zone}</p></div>
      </div>
      {can("can_export_reports") && <Button variant="outline" onClick={exportDays} disabled={!ready || !days.length || sales.refreshing}>
        <Download className="size-4" /> Export daily totals
      </Button>}
    </header>
    <div className="day-controls">
      <div className="day-presets">{presets.map(item => <button type="button" key={item.name}
        onClick={() => changeRange({ from: item.from, to: item.to })} aria-pressed={from === item.from && to === item.to}>{item.name}</button>)}</div>
      <div className="day-range">
        <label>From<input type="date" value={from} onChange={e => changeRange({from: e.target.value, to})} /></label>
        <label>To<input type="date" value={to} onChange={e => changeRange({from, to: e.target.value})} /></label>
      </div>
    </div>
    {!valid ? <p role="alert">Choose a start and end date in order.</p> : sales.error ?
      <div role="alert">Sales history is incomplete. <Button variant="outline" onClick={sales.refresh}><RotateCcw /> Retry</Button></div>
      : sales.loading ? <p role="status">Loading sales…</p> : <>
        {sales.refreshing && <p role="status">Refreshing sales…</p>}
        <div className="day-metrics">
          {[
            ["Total sales", money(total.collected)], ["Completed bills", total.bills], ["Discounts", money(total.discounts)],
            ["Tax", money(total.tax)], ["Net sales ex tax", money(total.net)],
          ].map(([label, value]) => <div key={label}><span>{label}</span><strong>{value}</strong></div>)}
        </div>
        <p className="text-xs text-muted-foreground">Sales follow the bill date and exclude refunded bills. Payments received on another day can differ.</p>
        {sponsored && <p className="text-sm">Sponsorship value, separate from customer payments · {gifts.loading ? "Loading…" : gifts.error ? "Unavailable" : money(gifts.total)}</p>}
        {times && shifts.error && <p role="alert">Shift times unavailable. <Button variant="outline" onClick={() => void shifts.refresh()}>Retry shift history</Button></p>}
        {times && shifts.loading && <p role="status">Loading shifts…</p>}
        <section className="report-panel">
          <div className="report-panel-title rp-inline-head">
            <CalendarDays aria-hidden /><h2>Sales by day</h2>
            <div ref={setDayTools} className="rp-view-slot" />
          </div>
          <Table tableId={summaryId} controlsTarget={dayTools} aria-label="Sales by day" clientDataControls={false}>
            <TableHeader><TableRow>{headings.map((label, i) => <TableHead key={label} className={i ? "text-right" : ""}>{label}</TableHead>)}</TableRow></TableHeader>
            <TableBody>
              {pager.pageItems.map(row => <TableRow key={row.day} data-state={row === day ? "selected" : undefined}>
                <TableCell><button className="day-link" aria-pressed={row === day} onClick={() => openDay(row.day)}>{formatDate(row.day)}</button></TableCell>
                {amounts(row).slice(1).map((value, index) =>
                  <TableCell key={index} className={"numeric text-right" + (index === 1 ? " font-semibold" : "")}>{index === 0 || index === 5 ? value : money(Number(value))}</TableCell>)}
                <TableCell className="text-right"><Button size="sm" variant="ghost" onClick={() => openDay(row.day)} aria-pressed={row === day}
                  aria-label={"Show details for " + row.day}>Details <ChevronRight className="size-4" /></Button></TableCell>
              </TableRow>)}
              {!days.length && <TableRow><TableCell colSpan={headings.length}>No recorded activity in this period.</TableCell></TableRow>}
            </TableBody>
          </Table>
          {days.length > 1 && <TablePagination {...pager} onPage={pager.setPage} onPageSize={pager.setPageSize} label="days" />}
        </section>
        {day && <div ref={details} tabIndex={-1} className="rounded-2xl outline-none">
          <DayDetails key={day.day} day={day} times={showTimes} zone={zone} />
        </div>}
      </>}
  </>;
}

function DayDetails({ day, times, zone }: { day: Day; times: boolean; zone: string }) {
  const [open, setOpen] = useState(false);
  const [shiftTools, setShiftTools] = useState<HTMLDivElement | null>(null);
  const [billTools, setBillTools] = useState<HTMLDivElement | null>(null);
  return <section className="report-panel" aria-label="Day details" aria-live="polite">
    <div className="report-panel-title rp-inline-head">
      <h2>{times ? "Shifts" : "Bills"} · {formatDate(day.day)}</h2>
      <Button variant="outline" className="rp-show-bills" size="sm" disabled={!day.sales.length} onClick={() => setOpen(true)}
        title="View bills" aria-label={`View bills (${day.sales.length})`}>
        <ReceiptText className="size-4" /><span>View bills ({day.sales.length})</span><span aria-hidden>Bills ({day.sales.length})</span>
      </Button>
      {times && <div ref={setShiftTools} className="rp-view-slot" />}
    </div>
    {times && <>
      <p className="px-4 pb-3 text-xs text-muted-foreground">Amounts cover this day only. An overnight shift may appear on both dates. Unmatched bills remain in daily totals.</p>
      <Table tableId="routes/reports.daily#2" controlsTarget={shiftTools} aria-label="Shift times" clientDataControls={false}>
        <TableHeader><TableRow>{["Cashier","Till","Opened","Closed","Closed by","Bills","Day sales"].map(label =>
          <TableHead key={label}>{label}</TableHead>)}</TableRow></TableHeader>
        <TableBody>{day.shifts.map(({shift, totals}) =>
          <TableRow key={shift?.id ?? "unlinked"}>
            <TableCell>{shift ? shift.cashier : "Shift unavailable"}</TableCell>
            <TableCell>{shift?.terminalName || shift?.terminalId || "—"}</TableCell>
            <TableCell>{shift ? formatDateTime(shift.openedAt, { timeZone: zone }) : "—"}</TableCell>
            <TableCell>{!shift ? "—" : shift.closedAt ? formatDateTime(shift.closedAt, { timeZone: zone }) :
              shiftHistoryStatus(shift) === "OPEN" ? <span className="day-open">Open</span> : "Time unavailable"}</TableCell>
            <TableCell>{shift?.closedBy || "—"}</TableCell>
            <TableCell className="numeric">{totals.bills}</TableCell>
            <TableCell className="numeric font-semibold">{money(totals.collected)}</TableCell>
          </TableRow>)}</TableBody>
      </Table>
    </>}
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto rounded-2xl sm:max-w-5xl">
        <DialogHeader className="pr-8 text-left">
          <div className="rp-inline-head">
            <DialogTitle>Bills · {formatDate(day.day)}</DialogTitle>
            <div ref={setBillTools} className="rp-view-slot" />
          </div>
          <DialogDescription>{day.sales.length} recorded · {money(day.totals.collected)} excluding refunded bills · {zone}</DialogDescription></DialogHeader>
        <DayBills sales={day.sales} controlsTarget={billTools} />
      </DialogContent>
    </Dialog>
  </section>;
}

function DayBills({ sales, controlsTarget }: { sales: Sale[]; controlsTarget: HTMLDivElement | null }) {
  const pager = usePagination(sales, 25);
  return <>
    <Table tableId="routes/reports.daily#3" controlsTarget={controlsTarget} aria-label="Bills" clientDataControls={false}>
      <TableHeader><TableRow>{["Receipt","Sale time","Cashier","Payment","Status","Total"].map(label =>
        <TableHead key={label}>{label}</TableHead>)}</TableRow></TableHeader>
      <TableBody>{pager.pageItems.map(bill => <TableRow key={bill.id}>
        <TableCell><ReportReceiptLink sale={bill} /></TableCell><TableCell>{formatDateTime(bill.createdAt)}</TableCell>
        <TableCell>{bill.cashier}</TableCell><TableCell>{bill.payments?.length ? paymentsLabel(bill.payments) : methodLabel(bill.method)}</TableCell>
        <TableCell>{bill.refunded ? "Refunded" : "Completed"}</TableCell>
        <TableCell className="numeric">{money(bill.total)}</TableCell>
      </TableRow>)}</TableBody>
    </Table>
    {pager.pageCount > 1 && <TablePagination {...pager} onPage={pager.setPage} onPageSize={pager.setPageSize} label="bills" />}
  </>;
}
