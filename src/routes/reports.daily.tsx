import { IdentifiedInput } from "@/components/ui/identified-field";
import { LoadingSkeleton } from "@/components/shared/LoadingSkeleton";
import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useRef, useState } from "react";
import { CalendarDays, ChevronRight, Package, ReceiptText, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { canonicalBranchId, sameBranchId } from "@/lib/branch-id";
import { dailySales, priorDay } from "@/lib/daily-sales";
import { dailySelection, dailyViews, type SelectedDay } from "@/lib/daily-sales-visibility";
import { pageDataScope } from "@/lib/page-data-cache";
import { useAuth } from "@/lib/pos-auth";
import { money, usePos } from "@/lib/pos-store";
import { salesReconciliation } from "@/lib/sales-reconciliation";
import { shiftHistoryStatus } from "@/lib/shift-history-view";
import { useReportSheet } from "@/lib/use-report-sheet";
import { effectiveTimeZone, formatDate, formatDateTime, posDayKey } from "@/lib/time-zone";
import { useVisibility } from "@/lib/ui-visibility";
import { useReportSales } from "@/lib/use-report-sales";
import { useReportShifts } from "@/lib/use-report-shifts";
import { useSponsorshipTotals } from "@/lib/use-sponsorship-totals";
import { AppShell } from "@/platforms/web/components/pos/AppShell";
import { DailyDialog, DailyExport, type DailyDetail } from "@/platforms/web/components/pos/DailySalesDetails";
import { SalesView } from "@/platforms/web/components/pos/SalesView";
import { useSalesView } from "@/platforms/web/components/pos/use-sales-view";
import { useReportVisibility } from "@/platforms/web/components/pos/use-report-visibility";
import { ReportTable as Table } from "@/platforms/web/components/pos/report-kit";
import { defaultRange } from "@/lib/report-date-range";
import { TablePagination, usePagination } from "@/platforms/web/components/pos/TablePagination";
import { ReportBack } from "@/platforms/web/components/pos/ReportBack";

export const Route = createFileRoute("/reports/daily")({
  head: () => ({ meta: [{ title: "Daily Sales — Retail" }] }),
  component: DailySales,
});

const summaryId = "routes/reports.daily#1";
function dailyFields(filtered: boolean) {
  return {
    Date: (d: SelectedDay) => d.day,
    Bills: (d: SelectedDay) => d.shown.count,
    "Total sales": (d: SelectedDay) => d.shown.amount,
    ...(filtered ? {
      "Before filter": (d: SelectedDay) => d.shown.before,
      "Excluded amount": (d: SelectedDay) => d.shown.excluded,
      "Net units": (d: SelectedDay) => d.shown.units,
    } : {
      Discounts: (d: SelectedDay) => d.totals.discounts,
      Tax: (d: SelectedDay) => d.totals.tax,
      "Net ex tax": (d: SelectedDay) => d.totals.net,
      "Refunded bills": (d: SelectedDay) => d.bills.length - d.shown.count,
    }),
  };
}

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
  const scope = JSON.stringify([pageDataScope(user), branch, zone, times, terminalStoreId, canSwitchStores, isAdmin, can("can_view_filtered_sales")]);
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
  const { can } = useAuth();
  const sheet = useReportSheet();
  const { staff, mode, change: setMode } = useSalesView();
  const [detail, setDetail] = useState<DailyDetail>();
  const filtered = mode !== "all";
  const fields = dailyFields(filtered);
  const headings = [...Object.keys(fields), "Details"];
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
  const {rules, error, retry} = useReportVisibility(filtered ? staff : undefined, [canonicalBranchId(branch)], "view", sales.sales);
  const shifts = useReportShifts(times ? state.shifts : [], branch, from, to, valid && times, "auto", "overlap");
  const sponsored = state.settings.integrations.includeSponsorshipInDailySales === true;
  const gifts = useSponsorshipTotals([branch], from, to, valid && sponsored && !filtered);
  const ready = valid && !sales.loading && !sales.error;
  const showTimes = times && !shifts.loading && !shifts.error;
  const original = useMemo(() => ready ? dailySales(sales.sales, showTimes ? shifts.shifts : [], branch, from, to, zone) : [],
    [ready, sales.sales, showTimes, shifts.shifts, branch, from, to, zone]);
  const total = useMemo(() => salesReconciliation(original.flatMap(day => day.sales)), [original]);
  const selection = useMemo(() => dailySelection(original, mode, rules), [original, mode, rules]);
  const days = selection?.days ?? [];
  const pager = usePagination(days, 25);
  const day = pager.pageItems.find(row => row.day === chosen) ?? pager.pageItems[0];
  const changeRange = (value: typeof range) => { select(""); pager.setPage(1); setRange(value); };
  const presets = [
    { name: "Today", from: today, to: today }, { name: "Yesterday", from: yesterday, to: yesterday },
    { name: "7 days", ...defaultRange(7) }, { name: "30 days", ...defaultRange(30) },
  ];
  const view = filtered ? dailyViews[mode] : "";
  const selector = staff && <SalesView mode={mode} change={value=>{setMode(value);pager.setPage(1);}} />;
  const warning = filtered && !selection && <div className="flex flex-wrap items-center gap-2 p-2 text-sm" role={error || rules ? "alert" : "status"}>
    {error ? <>{error}<Button variant="outline" onClick={retry}>Retry</Button></> : !rules
      ? "Checking saved product rules…"
      : <>Some bills need item amounts or verified size counts. Filtered totals and exports are unavailable.
        <Button variant="outline" onClick={() => setMode("all")}>View all sales</Button></>}
  </div>;
  const exportScope = ready && !sales.refreshing && selection && can("can_export_reports") ? selection : null;
  const exportName = [currentStore.code, from, to, mode === "visible" ? "exclude-hidden" : mode === "hidden" ? "hidden-only" : "all-sales"].join("-");
  return <>
    <header className="report-heading">
      <div className="flex min-w-0 items-start gap-2">
        <ReportBack />
        <div><h1 className="text-2xl font-semibold tracking-tight">Daily Sales</h1>
          <p className="mt-1 text-sm text-muted-foreground">{currentStore.name} · {zone}</p></div>
      </div>
      <div className="flex flex-wrap gap-2">
        {selector}
        {staff && <Button variant="outline" disabled={!days.length} onClick={() => setDetail({ kind: "items" })}>
          <Package className="size-4" /> Items sold
        </Button>}
        {can("can_export_reports") && <DailyExport label="Export daily totals" name={"daily-sales-" + exportName}
          scope={days.length ? exportScope : null} rows={() => sheet(summaryId, days, fields)} />}
      </div>
    </header>
    <div className="day-controls">
      <div className="day-presets">{presets.map(item => <button type="button" key={item.name}
        onClick={() => changeRange({ from: item.from, to: item.to })} aria-pressed={from === item.from && to === item.to}>{item.name}</button>)}</div>
      <div className="day-range">
        <label>From<IdentifiedInput type="date" value={from} onChange={e => changeRange({from: e.target.value, to})} /></label>
        <label>To<IdentifiedInput type="date" value={to} onChange={e => changeRange({from, to: e.target.value})} /></label>
      </div>
    </div>
    {!valid ? <p role="alert">Choose a start and end date in order.</p> : sales.error ?
      <div role="alert">Sales history is incomplete. <Button variant="outline" onClick={sales.refresh}><RotateCcw /> Retry</Button></div>
      : sales.loading ? <LoadingSkeleton label="Loading sales…" /> : <>
        {sales.refreshing && <p role="status">Refreshing sales…</p>}
        {warning}
        {filtered && !selection && <p className="text-sm">Before filter · {money(total.collected)}</p>}
        {selection && <>
        <div className="day-metrics" aria-live="polite">
          {(filtered ? [
            [mode === "hidden" ? "Hidden sales" : "Sales shown", money(selection.total.amount)],
            ["Before filter", money(selection.total.before)], ["Excluded amount", money(selection.total.excluded)],
            ["Matching bills", selection.total.count], ["Net units", selection.total.units],
          ] : [
            ["Total sales", money(total.collected)], ["Completed bills", total.bills], ["Discounts", money(total.discounts)],
            ["Tax", money(total.tax)], ["Net sales ex tax", money(total.net)],
          ]).map(([label, value]) => <div key={label}><span>{label}</span><strong>{value}</strong></div>)}
        </div>
        <p className="text-xs text-muted-foreground">Sales follow the bill date and exclude refunded bills. Payments received on another day can differ.</p>
        {filtered && <p className="text-xs text-muted-foreground">Mixed bills include only matching items after discounts, tax and rounding. Original receipts stay complete.</p>}
        {sponsored && !filtered && <p className="text-sm">Sponsorship value, separate from customer payments · {gifts.loading ? "Loading…" : gifts.error ? "Unavailable" : money(gifts.total)}</p>}
        {times && shifts.error && <p role="alert">Shift times unavailable. <Button variant="outline" onClick={() => void shifts.refresh()}>Retry shift history</Button></p>}
        {times && shifts.loading && <LoadingSkeleton label="Loading shifts…" />}
        <section className="report-panel">
          <div className="report-panel-title rp-inline-head">
            <CalendarDays aria-hidden /><h2>Sales by day{view && " · " + view}</h2>
            <div ref={setDayTools} className="rp-view-slot" />
          </div>
          <Table tableId={summaryId} controlsTarget={dayTools} aria-label="Sales by day" clientDataControls={false}>
            <TableHeader><TableRow>{headings.map((label, i) => <TableHead key={label} className={i ? "text-right" : ""}>{label}</TableHead>)}</TableRow></TableHeader>
            <TableBody>
              {pager.pageItems.map(row => <TableRow key={row.day} data-state={row === day ? "selected" : undefined}>
                <TableCell><button className="day-link" aria-pressed={row === day} onClick={() => openDay(row.day)}>{formatDate(row.day)}</button></TableCell>
                {Object.entries(fields).slice(1).map(([name, read]) =>
                  <TableCell key={name} className={"numeric text-right" + (name === "Total sales" ? " font-semibold" : "")}>
                    {["Bills", "Refunded bills", "Net units"].includes(name) ? read(row) : money(Number(read(row)))}
                  </TableCell>)}
                <TableCell className="text-right"><Button size="sm" variant="ghost" onClick={() => openDay(row.day)} aria-pressed={row === day}
                  aria-label={"Show details for " + row.day}>Details <ChevronRight className="size-4" /></Button></TableCell>
              </TableRow>)}
              {!days.length && <TableRow><TableCell colSpan={headings.length}>No recorded activity in this period.</TableCell></TableRow>}
            </TableBody>
          </Table>
          {days.length > 1 && <TablePagination {...pager} onPage={pager.setPage} onPageSize={pager.setPageSize} label="days" />}
        </section>
        {day && <div ref={details} tabIndex={-1} className="rounded-2xl outline-none">
          <DayDetails key={day.day} day={day} times={showTimes} zone={zone} open={() => setDetail({kind:"bills", day:day.day})} />
        </div>}
        </>}
        {detail && <DailyDialog detail={detail} close={() => setDetail(undefined)} mode={mode} selector={selector} totals={selection?.total}
          warning={warning} days={days} zone={zone} range={from === to ? formatDate(from) : formatDate(from) + " – " + formatDate(to)}
          exportScope={exportScope} exportName={exportName} />}
      </>}
  </>;
}

function DayDetails({ day, times, zone, open }: { day: SelectedDay; times: boolean; zone: string; open: () => void }) {
  const [shiftTools, setShiftTools] = useState<HTMLDivElement | null>(null);
  return <section className="report-panel" aria-label="Day details" aria-live="polite">
    <div className="report-panel-title rp-inline-head">
      <h2>{times ? "Shifts" : "Bills"} · {formatDate(day.day)}</h2>
      <Button variant="outline" className="rp-show-bills" size="sm" disabled={!day.bills.length && !day.totals.bills} onClick={open}
        title="View bills" aria-label={`View bills (${day.bills.length})`}>
        <ReceiptText className="size-4" /><span>View bills ({day.bills.length})</span><span aria-hidden>Bills ({day.bills.length})</span>
      </Button>
      {times && <div ref={setShiftTools} className="rp-view-slot" />}
    </div>
    {times && <>
      <p className="px-4 pb-3 text-xs text-muted-foreground">Amounts cover this day only. An overnight shift may appear on both dates. Unmatched bills remain in daily totals.</p>
      <Table tableId="routes/reports.daily#2" controlsTarget={shiftTools} aria-label="Shift times" clientDataControls={false}>
        <TableHeader><TableRow>{["Cashier","Till","Opened","Closed","Closed by","Bills","Day sales"].map(label =>
          <TableHead key={label}>{label}</TableHead>)}</TableRow></TableHeader>
        <TableBody>{day.shifts.map(({shift, count, amount}) =>
          <TableRow key={shift?.id ?? "unlinked"}>
            <TableCell>{shift ? shift.cashier : "Shift unavailable"}</TableCell>
            <TableCell>{shift?.terminalName || shift?.terminalId || "—"}</TableCell>
            <TableCell>{shift ? formatDateTime(shift.openedAt, { timeZone: zone }) : "—"}</TableCell>
            <TableCell>{!shift ? "—" : shift.closedAt ? formatDateTime(shift.closedAt, { timeZone: zone }) :
              shiftHistoryStatus(shift) === "OPEN" ? <span className="day-open">Open</span> : "Time unavailable"}</TableCell>
            <TableCell>{shift?.closedBy || "—"}</TableCell>
            <TableCell className="numeric">{count}</TableCell>
            <TableCell className="numeric font-semibold">{money(amount)}</TableCell>
          </TableRow>)}</TableBody>
      </Table>
    </>}
  </section>;
}
