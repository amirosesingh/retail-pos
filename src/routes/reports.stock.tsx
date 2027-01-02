import { useReportDownload } from "@/platforms/web/components/pos/use-report-download";
import { useReportSheet } from "@/lib/use-report-sheet";
import { ConfirmedMetricCards } from "@/platforms/web/components/pos/ConfirmedMetricCards";
import { ReportTable as Table } from "@/platforms/web/components/pos/report-kit";
import { PAGE_DATA_CACHE, pageDataScope } from "@/lib/page-data-cache";
import { useAuth } from "@/lib/pos-auth";
import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { AppShell } from "@/platforms/web/components/pos/AppShell";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { ThemedSelect } from "@/platforms/web/components/pos/ThemedSelect";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TablePagination, usePagination } from "@/platforms/web/components/pos/TablePagination";
import { money, usePos } from "@/lib/pos-store";
import { useQuery } from "@tanstack/react-query";
import { loadStockAdjustmentReport } from "@/lib/stock-adjustment-report";
import { sameBranchId } from "@/lib/branch-id";
import { effectiveTimeZone } from "@/lib/time-zone";
import { STOCK_ADJUSTMENT_REASONS } from "@/core/types/pos-types";
import { ReportHeader, StatCard } from "@/platforms/web/components/pos/report-kit";
import { defaultRange, stamp } from "@/lib/report-date-range";

export const Route = createFileRoute("/reports/stock")({
  head: () => ({
    meta: [
      { title: "Stock Adjustments Report — POS" },
      {
        name: "description",
        content:
          "Every stock correction and calibration variance: product, branch, reason, units over or short, cost impact, who did it and when.",
      },
      { property: "og:title", content: "Stock Adjustments Report — POS" },
      {
        property: "og:description",
        content: "Audit trail of stock checks, damages, losses and corrections.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: StockReport,
});

const ALL = "__all__";

const reasonLabel = (v: string) => STOCK_ADJUSTMENT_REASONS.find((r) => r.value === v)?.label ?? v.replace(/_/g, " ").replace(/^./, letter => letter.toUpperCase());

function StockReport() {
  const sheet = useReportSheet();
  const { user, can,ready } = useAuth();
  const showCostMargin = can('can_view_cost_margin');
  const { state, stores } = usePos();
  const reportZone=state.settings.integrations.timeZone || effectiveTimeZone();
  const init = defaultRange();
  const [from, setFrom] = useState(init.from);
  const [to, setTo] = useState(init.to);
  const [query, setQuery] = useState("");
  const [reason, setReason] = useState(ALL);
  const [store, setStore] = useState(ALL);
  const [direction, setDirection] = useState(ALL);

  const storeIds = useMemo(
    () => (store === ALL ? stores.map((item) => item.id) : [store]),
    [stores, store],
  );
  const history = useQuery({
    queryKey: ["stock-adjustment-report", pageDataScope(user), from, to, storeIds,reportZone],
    meta: { tables: ["stock_adjustments"] },
    queryFn: ({ signal }) => loadStockAdjustmentReport(storeIds, from, to, reportZone, signal),
    enabled:ready&&!!user&&storeIds.length>0&&(!from||!to||from<=to),
    ...PAGE_DATA_CACHE,
    refetchOnWindowFocus: false, refetchOnReconnect: false,
  });
  const all = useMemo(() => history.data ?? [], [history.data]);
  const rows = useMemo(
    () =>
      all.filter(
        (r) =>
          (!query || `${r.name} ${r.sku}`.toLowerCase().includes(query.trim().toLowerCase())) &&
          (reason === ALL || r.reason === reason) &&
          (store === ALL || sameBranchId(r.storeId, store)) &&
          (direction === ALL || (direction === "over" ? r.delta > 0 : r.delta < 0)),
      ),
    [all, query, reason, store, direction],
  );

  const pager = usePagination(rows);
  const over = rows.filter((r) => r.delta > 0).reduce((a, r) => a + r.delta, 0);
  const short = rows.filter((r) => r.delta < 0).reduce((a, r) => a + r.delta, 0);
  const impact = rows.reduce((a, r) => a + r.cost, 0);
  const storeName = (id: string) => stores.find((s) => sameBranchId(s.id, id))?.name ?? "—";

  const downloadReport = useReportDownload(
    [from, to, query, reason, store, direction, storeIds, showCostMargin, reportZone, history.isFetching, history.isError],
    rows,
  );
  return (
    <AppShell>
      <div className="pos-page-container">
        <ReportHeader
          search={{ label: "Search adjustments", placeholder: "Product name or SKU", value: query, onChange: setQuery }}
          title="Stock Adjustments"
          toolbar={<div className="rp-tabs" role="group" aria-label="Direction">
            {[[ALL, "All changes"], ["over", "Overage"], ["short", "Shortage"]].map(([value, label]) =>
              <Button key={value} type="button" size="sm" aria-pressed={direction === value} variant={direction === value ? "default" : "ghost"}
                onClick={() => setDirection(value!)}>{label}</Button>)}
          </div>}
          subtitle="Compare stock counts, variances and reasons by branch."
          from={from}
          to={to}
          onFrom={setFrom}
          onTo={setTo}
          exportDisabled={history.isPending || history.isFetching || history.isError}
          onExport={() =>
            downloadReport("stock-adjustments", sheet("routes/reports.stock#1", rows, {
              Time: r => stamp(r.at),
              Product: r => [r.name, r.sku, r.note].filter(Boolean).join(" · "),
              Branch: r => storeName(r.storeId),
              Reason: r => reasonLabel(r.reason),
              Before: r => r.before,
              After: r => r.after,
              Diff: r => r.delta,
              "Cost impact": showCostMargin && (r => r.cost),
              Staff: r => r.staff,
            }))
          }
        >
          <div className="space-y-1">
            <Label className="text-sm">Reason</Label>
            <ThemedSelect
              ariaLabel="Reason"
              className="h-9 w-48"
              value={reason}
              onChange={setReason}
              options={[
                { value: ALL, label: "All reasons" },
                ...STOCK_ADJUSTMENT_REASONS.map((r) => ({ value: r.value, label: r.label })),
              ]}
            />
          </div>
          <div className="space-y-1">
            <Label className="text-sm">Branch</Label>
            <ThemedSelect
              ariaLabel="Branch"
              className="h-9 w-40"
              value={store}
              onChange={setStore}
              options={[
                { value: ALL, label: "All branches" },
                ...stores.map((s) => ({ value: s.id, label: s.name })),
              ]}
            />
          </div>
          <Button
            variant="outline"
            disabled={history.isFetching}
            onClick={() => void history.refetch()}
          >
            Refresh
          </Button>
          <Button
            variant="ghost"
            className="h-9"
            onClick={() => {
              setQuery("");
              setReason(ALL);
              setStore(ALL);
              setDirection(ALL);
            }}
          >
            Clear filters
          </Button>
        </ReportHeader>
        {history.error && (
          <p role="alert" className="text-sm text-destructive">
            {history.error.message}
          </p>
        )}

        <ConfirmedMetricCards label="Stock adjustment totals" scope={JSON.stringify([from,to,store,query,reason,direction,reportZone,storeIds.slice().sort()])} ready={history.isSuccess && !history.error}>
          <StatCard label="Adjustments" metricValue={rows.length} value={String(rows.length)} />
          <StatCard label="Units over" metricValue={over} value={`+${over}`} />
          <StatCard label="Units short" metricValue={short} value={String(short)} />
          <StatCard
            label="Cost impact" metricValue={showCostMargin ? impact : 0} moneyValue
            value={showCostMargin ? money(impact) : "Restricted"}
            hint={`${state.products.length} products in catalog`}
          />
        </ConfirmedMetricCards>

        <div className="rounded-2xl border border-border bg-card">
          <Table tableId="routes/reports.stock#1" aria-label="Adjustments" resultCount={rows.length} loading={history.isPending}>
            <TableHeader>
              <TableRow>
                <TableHead>Time</TableHead>
                <TableHead>Product</TableHead>
                <TableHead>Branch</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead className="text-right">Before</TableHead>
                <TableHead className="text-right">After</TableHead>
                <TableHead className="text-right">Diff</TableHead>
                <TableHead className="text-right">Cost impact</TableHead>
                <TableHead>Staff</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {pager.pageItems.map((r, i) => (
                <TableRow key={`${r.at}-${i}`}>
                  <TableCell className="numeric text-sm">{stamp(r.at)}</TableCell>
                  <TableCell>
                    <div className="font-medium">{r.name}</div>
                    <div className="numeric text-xs text-muted-foreground">{r.sku}</div>
                    {r.note && <div className="text-xs text-muted-foreground">“{r.note}”</div>}
                  </TableCell>
                  <TableCell className="text-muted-foreground">{storeName(r.storeId)}</TableCell>
                  <TableCell>
                    <Badge variant="outline">{reasonLabel(r.reason)}</Badge>
                  </TableCell>
                  <TableCell className="numeric text-right">{r.before}</TableCell>
                  <TableCell className="numeric text-right">{r.after}</TableCell>
                  <TableCell
                    className={`numeric text-right ${
                      r.delta > 0 ? "text-success" : "text-destructive"
                    }`}
                  >
                    {r.delta > 0 ? `+${r.delta}` : r.delta}
                  </TableCell>
                  <TableCell className="numeric text-right">{showCostMargin ? money(r.cost) : "Restricted"}</TableCell>
                  <TableCell>{r.staff}</TableCell>
                </TableRow>
              ))}
              {!rows.length && (
                <TableRow>
                  <TableCell
                    colSpan={9}
                    className="py-10 text-center text-sm text-muted-foreground"
                  >
                    No stock adjustments match these filters.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
          <TablePagination
            page={pager.page}
            pageCount={pager.pageCount}
            pageSize={pager.pageSize}
            total={pager.total}
            from={pager.from}
            to={pager.to}
            label="adjustments"
            onPage={pager.setPage}
            onPageSize={pager.setPageSize}
          />
        </div>
      </div>
    </AppShell>
  );
}
