import { useReportDownload } from "@/platforms/web/components/pos/use-report-download";
import { useMemo, useState } from "react";
import { Download } from "lucide-react";
import { paymentsLabel } from "@/core/types/pos-types";
import { Button } from "@/components/ui/button";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { usePersonalAppearance } from "@/lib/personal-appearance";
import { useAuth } from "@/lib/pos-auth";
import { usePos, money } from "@/lib/pos-store";
import { breakdownId, breakdowns, salesBreakdown, type Breakdown } from "@/lib/sales-breakdown";
import { useSalesReportContext } from "@/lib/sales-report-context";
import { saleMatchesSearch } from "@/lib/sales-report-search";
import { PAYMENTS_BY_BILL, tableColumnHidden } from "@/lib/table-column-policy";
import { effectiveTimeZone } from "@/lib/time-zone";
import { ReportTable as Table } from "./report-kit";
import { TablePagination, usePagination } from "./TablePagination";
import { ThemedSelect } from "./ThemedSelect";

export function SalesBreakdownReport() {
  const { history, from, to, reportStoreIds, q, cashier } = useSalesReportContext()!;
  const { state } = usePos();
  const { user, isAdmin, can } = useAuth();
  const { profile } = usePersonalAppearance();
  const [chosen, setChosen] = useState<Breakdown>("hour");
  const role = isAdmin ? "admin" : user?.metaRole ?? user?.role ?? null;
  const hidden = (id: string, index: number) => tableColumnHidden(state.settings.visibility?.hidden ?? {},
    id, index, role, user?.staffId ?? null, user?.permissions);
  const options = (Object.keys(breakdowns) as Breakdown[]).filter(key => {
    if (key === "method") return ![4, 5, 6].some(index => hidden(PAYMENTS_BY_BILL, index));
    if (key === "discounts") return !hidden(PAYMENTS_BY_BILL, 3);
    return true;
  }).map(value => ({ value, label: breakdowns[value].title }));
  const kind = options.some(option => option.value === chosen) ? chosen : "hour";
  const spec = breakdowns[kind];
  const id = breakdownId(kind);
  const zone = effectiveTimeZone();
  const branchKey = JSON.stringify(reportStoreIds);
  const data = useMemo(() => {
    const products = new Map(state.products.map(p => [p.id, p]));
    const needle = q.trim().toLowerCase();
    const sales = history.sales.filter(s => (cashier === "all" || s.cashier === cashier) &&
      (!needle || saleMatchesSearch(s, needle, products) || paymentsLabel(s.payments).toLowerCase().includes(needle)));
    return salesBreakdown(kind, sales, state.products, { branches: JSON.parse(branchKey), from, to, zone });
  }, [history.sales, from, to, branchKey, zone, kind, state.products, q, cashier]);
  const pager = usePagination(data.rows);
  const exportable = !!data.rows.length && !data.incomplete && !history.loading && !history.refreshing && !history.error;
  const downloadReport = useReportDownload(
    [from, to, branchKey, cashier, q, kind, zone, exportable],
    data,
  );
  const exportRows = () => {
    if (!exportable || !can("can_export_reports")) return;
    const indices = spec.columns.map((_, index) => index).filter(index => index === 0 ||
      (!hidden(id, index) && !profile.tableViews[id]?.includes(index)));
    downloadReport("sales-" + kind + "-" + from + "-" + to,
      [indices.map(i => spec.columns[i]!), ...data.rows.map(row => indices.map(i => row[i]!))]);
  };
  return <div className="pos-page-container">
    <div className="rp-tools">
      <div className="rp-criteria">
        <div className="space-y-1">
          <label htmlFor="sales-breakdown">Group sales by</label>
          <ThemedSelect id="sales-breakdown" ariaLabel="Group sales by" options={options} value={kind}
            onChange={value => { setChosen(value as Breakdown); pager.setPage(1); }} />
        </div>
        {can("can_export_reports") && <Button onClick={exportRows} disabled={!exportable}><Download />Export Excel</Button>}
      </div>
      <p className="text-sm text-muted-foreground">{spec.note} {zone} · Refunds excluded.</p>
    </div>
    {data.incomplete > 0 ? <p role="alert" className="rounded-xl border bg-card p-4 text-sm">
      The recorded details for {data.incomplete} bills do not match their totals. This breakdown is unavailable.
      Open Bills to review the original receipts.
    </p> : <div className="rounded-2xl border bg-card">
      <Table key={kind} tableId={id} aria-label={spec.title} resultCount={data.rows.length}>
        <TableHeader><TableRow>
          {spec.columns.map((label, i) => <TableHead key={label} className={i === 0 || label === "Bank / machine" ? "" : "text-right"}>{label}</TableHead>)}
        </TableRow></TableHeader>
        <TableBody>
          {pager.pageItems.map(row => <TableRow key={JSON.stringify(row.slice(0,2))}>
            {row.map((cell, i) => <TableCell key={i} data-sort-value={cell}
              className={typeof cell === "number" ? "numeric text-right" : i === 0 ? "font-medium" : ""}>
              {typeof cell === "number" && spec.money.includes(i) ? money(cell) : cell}
            </TableCell>)}
          </TableRow>)}
          {!data.rows.length && <TableRow><TableCell colSpan={spec.columns.length} className="text-center text-muted-foreground">No completed bills match these filters.</TableCell></TableRow>}
        </TableBody>
      </Table>
      <TablePagination page={pager.page} pageCount={pager.pageCount} pageSize={pager.pageSize} total={pager.total}
        from={pager.from} to={pager.to} label="groups" onPage={pager.setPage} onPageSize={pager.setPageSize} />
    </div>}
    {!!data.bills && <p className="text-sm text-muted-foreground">
      {data.bills.toLocaleString()} completed bills · Total collected <strong className="text-foreground">{money(data.total)}</strong>
    </p>}
  </div>;
}
