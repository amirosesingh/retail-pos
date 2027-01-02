import { useReportDownload } from "@/platforms/web/components/pos/use-report-download";
import { useProfitBasis } from "@/lib/use-profit-basis";
import { GrossProfitCard, ProfitCoverage } from "@/platforms/web/components/pos/ProfitBasisControl";
import { firstCosts, profitReport } from "@/lib/profit-report";
import { reportBillCoverage } from "@/lib/report-bill-coverage";
import { ReportItemNotice } from "@/platforms/web/components/pos/ReportItemNotice";
import { useReportSheet } from "@/lib/use-report-sheet";
import { ConfirmedMetricCards } from "@/platforms/web/components/pos/ConfirmedMetricCards";
import { posDayKey, formatDate as posDisplayDate } from "@/lib/time-zone";
import { PAGE_DATA_CACHE, pageDataScope } from "@/lib/page-data-cache";
import { useAuth } from "@/lib/pos-auth";
import { slowMovers, SLOW_PERIODS } from "@/lib/slow-movers";
import { useVisibility } from "@/lib/ui-visibility";
import { recordId } from "@/lib/sale-identity";
import { sameBranchId } from "@/lib/branch-id";
import { ReportTable as Table } from "@/platforms/web/components/pos/report-kit";
import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AppShell } from "@/platforms/web/components/pos/AppShell";
import { Label } from "@/components/ui/label";
import { ThemedSelect } from "@/platforms/web/components/pos/ThemedSelect";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TablePagination, usePagination } from "@/platforms/web/components/pos/TablePagination";
import { money, stockAt, usePos } from "@/lib/pos-store";
import { useReportSales } from "@/lib/use-report-sales";
import { lineCost, profitLineRevenues, profitRevenue } from "@/core/pricing/profit";
import { ReportHeader, StatCard } from "@/platforms/web/components/pos/report-kit";
import { defaultRange, inRange } from "@/lib/report-date-range";
import { loadCompleteReceivingHistory } from "@/core/api/pos-db";

export const Route = createFileRoute("/reports/business")({
  head: () => ({
    meta: [
      { title: "Retail Performance Report — Retail" },
      {
        name: "description",
        content:
          "Profitability by product, stock movement speed and cashier performance across every branch and date range.",
      },
      { property: "og:title", content: "Retail Performance Report — Retail" },
      {
        property: "og:description",
        content: "Margin, sell-through speed and takings per cashier in one report.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: BusinessReport,
});

type ProductRow = {
  id: string;
  name: string;
  qty: number;
  revenue: number;
  cost: number;
  coveredRevenue?: number;
  profit: number;
  margin: number;
  perDay: number;
  onHand: number;
  daysCover: number;
  arrivalDate: string | null;
};

type CashierRow = {
  name: string;
  bills: number;
  costedBills: number;
  revenue: number;
  profit: number;
  discount: number;
  avgBill: number;
};

function BusinessReport() {
  const sheet = useReportSheet();
  const { state, stores: directory, currentStore, ready: loaded } = usePos();
  const { ready, user, can, terminalStoreId, canSwitchStores } = useAuth();
  const { visibleRoute } = useVisibility();
  const bound = terminalStoreId || user?.storeId || (!canSwitchStores ? currentStore.id : null);
  const allowed = loaded && ready && !!user && can("can_view_sales_reports") && visibleRoute("/reports/business");
  const stores = useMemo(() => allowed
    ? directory.filter(store => bound ? sameBranchId(store.id, bound) : canSwitchStores)
    : [], [allowed, directory, bound, canSwitchStores]);
  const showUntraded = allowed && can("can_view_inventory") && visibleRoute("/reports/inventory");
  const showCostMargin = can('can_view_cost_margin');
  const init = defaultRange(30);
  const [from, setFrom] = useState(init.from);
  const [to, setTo] = useState(init.to);
  const [storeId, setStoreId] = useState("all");
  const reportStoreIds = useMemo(() => stores.filter(store => storeId === "all" || sameBranchId(store.id, storeId)).map(store => store.id), [stores, storeId]);
  const validPeriod = !!from && !!to && from <= to && Number.isFinite(Date.parse(from)) && Number.isFinite(Date.parse(to));
  const history = useReportSales(state.sales, reportStoreIds, from, to, validPeriod && reportStoreIds.length > 0);
  const arrivals = useQuery({
    queryKey: ["business-report-arrivals", pageDataScope(user), storeId, reportStoreIds.slice().sort().join("|")],
    meta: { tables: ["purchase_orders", "purchase_order_items"] },
    queryFn: () =>
      loadCompleteReceivingHistory(reportStoreIds.length === 1 ? reportStoreIds[0] : null, reportStoreIds.length > 1),
    ...PAGE_DATA_CACHE,
    enabled: !!user && reportStoreIds.length > 0,
    refetchOnWindowFocus: false, refetchOnReconnect: false,
  });
  const arrivedByProduct = useMemo(() => {
    const dates = new Map<string, string>();
    for (const invoice of arrivals.data ?? []) {
      if (!invoice.storeId || !stores.some(store => sameBranchId(store.id, invoice.storeId))) continue;
      if (storeId !== "all" && !sameBranchId(invoice.storeId, storeId)) continue;
      const arrived = invoice.entryDate;
      if (!arrived || !Number.isFinite(Date.parse(arrived))) continue;
      for (const line of invoice.lines) {
        if (!line.productId || !arrived) continue;
        const previous = dates.get(recordId(line.productId));
        if (!previous || Date.parse(arrived) > Date.parse(previous)) dates.set(recordId(line.productId), arrived);
      }
    }
    return dates;
  }, [arrivals.data, storeId, stores]);
  const [view, setView] = useState<"products" | "slow" | "cashiers">("products");

  const sales = useMemo(
    () =>
      history.sales.filter(
        (s) =>
          inRange(s.createdAt, from, to) &&
          (storeId === "all" || sameBranchId(s.storeId, storeId)) &&
          !s.refunded,
      ),
    [history.sales, from, to, storeId],
  );

  const days = Math.max(
    1,
    Math.round((new Date(to).getTime() - new Date(from).getTime()) / 86_400_000) + 1,
  );

  const pricing = useProfitBasis();
  const evidence = useMemo(() => showCostMargin ? firstCosts(state.products) : undefined, [state.products, showCostMargin]);
  const rules = state.settings?.integrations?.totalUnitCost;
  const report = useMemo(() => profitReport(sales, pricing.basis, rules, evidence), [sales, pricing.basis, rules, evidence]);
  const products = useMemo(() => {
    const map = new Map<string, ProductRow>();
    for (const s of sales) {
      const revenues = profitLineRevenues(s);
      const priced = report.costed.get(s);
      for (const [index, l] of s.lines.entries()) {
        const revenue = revenues[index] ?? 0;
        const row = map.get(recordId(l.productId)) ?? {
          id: recordId(l.productId),
          name: l.name,
          qty: 0,
          revenue: 0,
          cost: 0,
          profit: 0,
          margin: 0,
          perDay: 0,
          onHand: 0,
          daysCover: 0,
          arrivalDate: null,
        };
        row.qty += Math.max(0, l.qty);
        row.revenue += revenue;
        if (priced) {
          row.coveredRevenue = (row.coveredRevenue ?? 0) + revenue;
          row.cost += lineCost(priced.lines[index]!);
        }
        map.set(recordId(l.productId), row);
      }
    }
    const catalogue = new Map(state.products.map(product => [recordId(product.id), product]));
    const out = [...map.values()].map((r) => {
      const product = catalogue.get(r.id);
      const onHand = product
        ? storeId === "all"
          ? stores.reduce((sum, store) => sum + stockAt(product, store.id), 0)
          : stockAt(product, storeId)
        : 0;
      const perDay = r.qty / days;
      return {
        ...r,
        profit: (r.coveredRevenue ?? 0) - r.cost,
        margin: r.coveredRevenue && r.coveredRevenue > 0 ? ((r.coveredRevenue - r.cost) / r.coveredRevenue) * 100 : 0,
        onHand,
        perDay,
        daysCover: perDay > 0 ? onHand / perDay : 0,
        arrivalDate: arrivedByProduct.get(r.id) ?? null,
      };
    });
    return out.sort((a, b) => showCostMargin ? b.profit - a.profit : b.revenue - a.revenue);
  }, [sales, report, state.products, stores, storeId, days, arrivedByProduct, showCostMargin]);

  const coverage = useMemo(() => reportBillCoverage(sales), [sales]);
  const noSalesLabel = coverage.missing ? "No recorded sales" : "No sales";
  const cashierProfit = (row: CashierRow) => row.costedBills ? row.profit : null;
  const displayProfit = (row: CashierRow) => {
    const amount = cashierProfit(row);
    return amount === null ? "Unavailable" : money(amount);
  };
  const cashiers = useMemo(() => {
    const map = new Map<string, CashierRow>();
    for (const s of sales) {
      const key = s.cashier || "Unknown";
      const row = map.get(key) ?? {
        name: key,
        bills: 0, costedBills: 0,
        revenue: 0,
        profit: 0,
        discount: 0,
        avgBill: 0,
      };
      const priced = report.costed.get(s);
      row.bills += 1;
      const revenue = profitRevenue(s);
      row.revenue += revenue;
      if (priced) {
        row.costedBills++;
        row.profit += revenue - priced.lines.reduce((a, l) => a + lineCost(l), 0);
      }
      row.discount += s.discount;
      map.set(key, row);
    }
    return [...map.values()]
      .map((r) => ({ ...r, avgBill: r.bills ? r.revenue / r.bills : 0 }))
      .sort((a, b) => b.revenue - a.revenue);
  }, [sales, report]);

  const reportReady = validPeriod && reportStoreIds.length > 0 && !history.loading && !history.refreshing && !history.error;
  const slow = useMemo(() => reportReady
    ? slowMovers<ProductRow>(products, showUntraded ? state.products : [], reportStoreIds, (product, onHand) => ({
        id: recordId(product.id), name: product.name, onHand,
        qty: 0, revenue: 0, profit: 0, margin: 0, cost: 0, perDay: 0, daysCover: 0,
        arrivalDate: arrivedByProduct.get(recordId(product.id)) ?? null,
      }))
    : [], [reportReady, products, showUntraded, state.products, reportStoreIds, arrivedByProduct]);
  const productRows = view === "slow" ? slow : products;
  const totals = { revenue: report.revenue, profit: report.totals.profit,
    margin: report.totals.marginPct, slow: slow.length };
  const profitVisible = showCostMargin && report.included > 0;
  const productProfit = (row: ProductRow) => row.coveredRevenue === undefined ? null : row.profit;
  const productMargin = (row: ProductRow) => (row.coveredRevenue ?? 0) > 0 ? row.margin.toFixed(1) + "%" : "—";
  const hiddenResult = showCostMargin ? "Unavailable" : "Restricted";
  const prodPage = usePagination(productRows);
  const cashPage = usePagination(cashiers);

  const downloadReport = useReportDownload(
    [from, to, storeId, view, reportStoreIds, currentStore.id, pricing.basis, showCostMargin, reportReady],
    view === "cashiers" ? cashiers : productRows,
  );
  const exportCsv = () => {
    const suffix = showCostMargin && pricing.basis === "total" ? "-estimated-total-cost" : "";
    if (view !== "cashiers") {
      downloadReport((view === "slow" ? "slow-movers" : "retail-performance-products") + suffix, sheet("routes/reports.business#1", productRows, {
        Product: r => r.name,
        "Latest receiving entry": r => r.arrivalDate ? posDisplayDate(new Date(r.arrivalDate)) : "Not recorded",
        Units: r => r.qty,
        Revenue: r => r.revenue,
        Profit: showCostMargin && (r => productProfit(r) ?? "Unavailable"),
        Margin: showCostMargin && productMargin,
        "Units/day": r => Number(r.perDay.toFixed(2)),
        "On hand": r => r.onHand,
        "Days cover": r => !r.qty ? noSalesLabel : r.daysCover ? Number(r.daysCover.toFixed(0)) : "—",
      }));
    } else {
      downloadReport("retail-performance-cashiers" + suffix, sheet("routes/reports.business#2", cashiers, {
        Cashier: r => r.name,
        Bills: r => r.bills,
        Revenue: r => r.revenue,
        Profit: showCostMargin && (r => cashierProfit(r) ?? "Unavailable"),
        "Discount given": r => r.discount,
        "Average bill": r => Number(r.avgBill.toFixed(2)),
      }));
    }
  };

  return (
    <AppShell>
      <div className="pos-page-container">
        <ReportHeader
          title="Retail Performance"
          toolbar={<div className="rp-tabs" role="group" aria-label="Performance view">
            {(["products", "slow", "cashiers"] as const).map(key => <button type="button" key={key} aria-pressed={view === key}
              onClick={() => { setView(key); prodPage.setPage(1); cashPage.setPage(1); }}>{key === "slow" ? "Slow movers" : key === "products" ? "Product profitability & velocity" : "Cashier performance"}</button>)}
          </div>}
          subtitle="Where the profit comes from, how fast stock moves, and how each cashier is trading."
          from={from}
          to={to}
          onFrom={value => { setFrom(value); prodPage.setPage(1); }}
          onTo={value => { setTo(value); prodPage.setPage(1); }}
          onExport={!reportReady || (view !== "cashiers" && (arrivals.isPending || arrivals.isError)) ? undefined : exportCsv}
        >
          <div className="space-y-1">
            <Label className="text-sm">Branch</Label>
            <div className="w-52">
              <ThemedSelect
                value={storeId}
                onChange={value => { setStoreId(value); prodPage.setPage(1); }}
                options={[
                  { value: "all", label: "All branches" },
                  ...stores.map((s) => ({ value: s.id, label: s.name })),
                ]}
              />
            </div>
          </div>
        </ReportHeader>

        {view === "slow" && <div className="space-y-2 text-sm">
          <p className="text-muted-foreground">
            Current stock with more than 60 days of cover at this period’s sales rate.
            {showUntraded && " No sales means no units recorded as sold in this period, regardless of when stock arrived."}
            {" "}Revenue and margin cover all products.
          </p>
          <div className="rp-tabs" role="group" aria-label="Sales period ending today">
            {SLOW_PERIODS.map(period => {
              const range = defaultRange(period);
              return <button key={period} type="button" aria-pressed={range.from === from && range.to === to}
                onClick={() => { setFrom(range.from); setTo(range.to); prodPage.setPage(1); }}>
                {period} days
              </button>;
            })}
          </div>
        </div>}
        {view !== "cashiers" && arrivals.isError && <p role="alert" className="text-sm text-destructive">
          Receiving history is unavailable. <button type="button" className="underline" onClick={() => void arrivals.refetch()}>Retry</button>
        </p>}
        {history.loading ? (
          <p className="text-sm text-muted-foreground">Updating report data…</p>
        ) : null}
        {history.error ? <p className="text-sm text-destructive">{history.error}</p> : null}

        {reportReady && <ReportItemNotice coverage={coverage} />}
        {reportReady && showCostMargin && <ProfitCoverage report={report} />}
        <ConfirmedMetricCards label="Business report totals" scope={JSON.stringify([from,to,pricing.basis,showCostMargin,storeId,reportStoreIds.slice().sort()])} ready={reportReady}>
          <StatCard label="Revenue" metricValue={totals.revenue} moneyValue value={money(totals.revenue)} />
          {showCostMargin && report.count > 0 && <GrossProfitCard label="Gross profit" {...pricing} report={report} />}
          <StatCard label="Margin" metricValue={profitVisible && report.totals.revenue > 0 ? totals.margin : showCostMargin ? undefined : 0}
            value={profitVisible && report.totals.revenue > 0 ? `${totals.margin.toFixed(1)}%` : hiddenResult} />
          <StatCard
            label="Slow movers" metricValue={totals.slow}
            value={String(totals.slow)}
            hint={showUntraded ? "Stocked with no sales or over 60 days of cover" : "Over 60 days of stock cover"}
          />
        </ConfirmedMetricCards>

        <div className="rounded-2xl border border-border bg-card">
          {view !== "cashiers" ? (
            <Table tableId="routes/reports.business#1" aria-label={view === "slow" ? "Slow movers" : "Product performance"} resultCount={productRows.length} loading={history.loading}>
              <TableHeader>
                <TableRow>
                  <TableHead>Product</TableHead>
                  <TableHead>Latest receiving entry</TableHead>
                  <TableHead className="text-right">Units</TableHead>
                  <TableHead className="text-right">Revenue</TableHead>
                  <TableHead className="text-right">Profit</TableHead>
                  <TableHead className="text-right">Margin</TableHead>
                  <TableHead className="text-right">Units/day</TableHead>
                  <TableHead className="text-right">On hand</TableHead>
                  <TableHead className="text-right">Days cover</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {productRows.length === 0 ? (
                  <TableRow>
                    <TableCell
                      colSpan={9}
                      className="py-8 text-center text-sm text-muted-foreground"
                    >
                      {view !== "slow" && coverage.missing ? "No recorded product lines in this period."
                        : view !== "slow" ? "Nothing sold in this period." : !validPeriod ? "Choose a valid sales period."
                        : !reportStoreIds.length ? "Select an available branch." : history.error ? "Sales history unavailable."
                        : !reportReady ? "Checking sales history…" : "No slow movers in this selection."}
                    </TableCell>
                  </TableRow>
                ) : (
                  prodPage.pageItems.map((r) => (
                    <TableRow key={r.id}>
                      <TableCell className="font-medium">{r.name}</TableCell>
                      <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                        {arrivals.isError ? "Unavailable" : arrivals.isPending ? "Loading…" : r.arrivalDate
                          ? posDisplayDate(new Date(r.arrivalDate))
                          : "Not recorded"}
                      </TableCell>
                      <TableCell className="text-right">{r.qty}</TableCell>
                      <TableCell className="text-right">{money(r.revenue)}</TableCell>
                      <TableCell className="text-right">{showCostMargin ? productProfit(r) === null ? "Unavailable" : money(r.profit) : "Restricted"}</TableCell>
                      <TableCell className="text-right">{showCostMargin ? productMargin(r) : "Restricted"}</TableCell>
                      <TableCell className="text-right">{r.perDay.toFixed(2)}</TableCell>
                      <TableCell className="text-right">{r.onHand}</TableCell>
                      <TableCell className="text-right">
                        {!r.qty ? noSalesLabel : r.daysCover ? `${r.daysCover.toFixed(0)} d` : "—"}
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          ) : (
            <Table tableId="routes/reports.business#2" aria-label="Cashier performance" resultCount={cashiers.length} loading={history.loading}>
              <TableHeader>
                <TableRow>
                  <TableHead>Cashier</TableHead>
                  <TableHead className="text-right">Bills</TableHead>
                  <TableHead className="text-right">Revenue</TableHead>
                  <TableHead className="text-right">Profit</TableHead>
                  <TableHead className="text-right">Discount given</TableHead>
                  <TableHead className="text-right">Average bill</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {cashiers.length === 0 ? (
                  <TableRow>
                    <TableCell
                      colSpan={6}
                      className="py-8 text-center text-sm text-muted-foreground"
                    >
                      No bills in this period.
                    </TableCell>
                  </TableRow>
                ) : (
                  cashPage.pageItems.map((r) => (
                    <TableRow key={r.name}>
                      <TableCell className="font-medium">{r.name}</TableCell>
                      <TableCell className="text-right">{r.bills}</TableCell>
                      <TableCell className="text-right">{money(r.revenue)}</TableCell>
                      <TableCell className="text-right">{showCostMargin ? displayProfit(r) : "Restricted"}</TableCell>
                      <TableCell className="text-right">{money(r.discount)}</TableCell>
                      <TableCell className="text-right">{money(r.avgBill)}</TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          )}
          {view !== "cashiers" ? (
            <TablePagination
              page={prodPage.page}
              pageCount={prodPage.pageCount}
              pageSize={prodPage.pageSize}
              total={prodPage.total}
              from={prodPage.from}
              to={prodPage.to}
              label="products"
              onPage={prodPage.setPage}
              onPageSize={prodPage.setPageSize}
            />
          ) : (
            <TablePagination
              page={cashPage.page}
              pageCount={cashPage.pageCount}
              pageSize={cashPage.pageSize}
              total={cashPage.total}
              from={cashPage.from}
              to={cashPage.to}
              label="cashiers"
              onPage={cashPage.setPage}
              onPageSize={cashPage.setPageSize}
            />
          )}
        </div>
      </div>
    </AppShell>
  );
}
