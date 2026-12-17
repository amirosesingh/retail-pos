import { useReportSheet } from "@/lib/use-report-sheet";
import { ConfirmedMetricCards } from "@/platforms/web/components/pos/ConfirmedMetricCards";
import { posDayKey, formatDate as posDisplayDate } from "@/lib/time-zone";
import { PAGE_DATA_CACHE, pageDataScope } from "@/lib/page-data-cache";
import { useAuth } from "@/lib/pos-auth";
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
import { profitOf, lineCost, saleLineRevenues, saleNetRevenue } from "@/core/pricing/profit";
import {
  ReportHeader,
  StatCard,
  defaultRange,
  downloadReport,
  inRange,
} from "@/platforms/web/components/pos/report-kit";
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
  revenue: number;
  profit: number;
  discount: number;
  avgBill: number;
};

function BusinessReport() {
  const sheet = useReportSheet();
  const { state, stores } = usePos();
  const { user, can } = useAuth();
  const showCostMargin = can('can_view_cost_margin');
  const init = defaultRange(30);
  const [from, setFrom] = useState(init.from);
  const [to, setTo] = useState(init.to);
  const [storeId, setStoreId] = useState("all");
  const reportStoreIds = stores.filter(store => storeId === "all" || store.id === storeId).map(store => store.id);
  const history = useReportSales(state.sales, reportStoreIds, from, to, !!user && reportStoreIds.length > 0);
  const arrivals = useQuery({
    queryKey: ["business-report-arrivals", pageDataScope(user), storeId, reportStoreIds.slice().sort().join("|")],
    meta: { tables: ["purchase_orders", "purchase_order_items"] },
    queryFn: () =>
      loadCompleteReceivingHistory(storeId === "all" ? null : storeId, storeId === "all"),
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
        const previous = dates.get(line.productId);
        if (!previous || Date.parse(arrived) > Date.parse(previous)) dates.set(line.productId, arrived);
      }
    }
    return dates;
  }, [arrivals.data, storeId, stores]);
  const [view, setView] = useState<"products" | "cashiers">("products");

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

  const products = useMemo(() => {
    const map = new Map<string, ProductRow>();
    for (const s of sales) {
      const revenues = saleLineRevenues(s);
      for (const [index, l] of s.lines.entries()) {
        if (l.qty <= 0) continue;
        const revenue = Math.max(0, revenues[index] ?? 0);
        const cost = lineCost(l, state.products);
        const row = map.get(l.productId) ?? {
          id: l.productId,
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
        row.qty += l.qty;
        row.revenue += revenue;
        row.cost += cost;
        map.set(l.productId, row);
      }
    }
    const catalogue = new Map(state.products.map(product => [product.id, product]));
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
        profit: r.revenue - r.cost,
        margin: r.revenue > 0 ? ((r.revenue - r.cost) / r.revenue) * 100 : 0,
        onHand,
        perDay,
        daysCover: perDay > 0 ? onHand / perDay : 0,
        arrivalDate: arrivedByProduct.get(r.id) ?? null,
      };
    });
    return out.sort((a, b) => showCostMargin ? b.profit - a.profit : b.revenue - a.revenue);
  }, [sales, state.products, stores, storeId, days, arrivedByProduct, showCostMargin]);

  const cashiers = useMemo(() => {
    const map = new Map<string, CashierRow>();
    for (const s of sales) {
      const key = s.cashier || "Unknown";
      const row = map.get(key) ?? {
        name: key,
        bills: 0,
        revenue: 0,
        profit: 0,
        discount: 0,
        avgBill: 0,
      };
      const cost = s.lines.reduce((a, l) => a + lineCost(l, state.products), 0);
      row.bills += 1;
      const revenue = saleNetRevenue(s);
      row.revenue += revenue;
      row.profit += revenue - cost;
      row.discount += s.discount;
      map.set(key, row);
    }
    return [...map.values()]
      .map((r) => ({ ...r, avgBill: r.bills ? r.revenue / r.bills : 0 }))
      .sort((a, b) => b.revenue - a.revenue);
  }, [sales, state.products]);

  const totals = useMemo(() => {
    const { revenue, profit } = profitOf(sales, state.products);
    const slow = products.filter((r) => r.daysCover > 60).length;
    return { revenue, profit, margin: revenue ? (profit / revenue) * 100 : 0, slow };
  }, [products, sales, state.products]);

  const prodPage = usePagination(products);
  const cashPage = usePagination(cashiers);

  const exportCsv = () => {
    if (view === "products") {
      downloadReport("retail-performance-products", sheet("routes/reports.business#1", products, {
        Product: r => r.name,
        "Latest receiving entry": r => r.arrivalDate ? posDisplayDate(new Date(r.arrivalDate)) : "Not recorded",
        Units: r => r.qty,
        Revenue: r => r.revenue,
        Profit: showCostMargin && (r => r.profit),
        Margin: showCostMargin && (r => r.margin.toFixed(1) + "%"),
        "Units/day": r => Number(r.perDay.toFixed(2)),
        "On hand": r => r.onHand,
        "Days cover": r => r.daysCover ? Number(r.daysCover.toFixed(0)) : "—",
      }));
    } else {
      downloadReport("retail-performance-cashiers", sheet("routes/reports.business#2", cashiers, {
        Cashier: r => r.name,
        Bills: r => r.bills,
        Revenue: r => r.revenue,
        Profit: showCostMargin && (r => r.profit),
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
            {(["products", "cashiers"] as const).map(key => <button type="button" key={key} aria-pressed={view === key}
              onClick={() => setView(key)}>{key === "products" ? "Product profitability & velocity" : "Cashier performance"}</button>)}
          </div>}
          subtitle="Where the profit comes from, how fast stock moves, and how each cashier is trading."
          from={from}
          to={to}
          onFrom={setFrom}
          onTo={setTo}
          onExport={history.loading || history.error || (view === "products" && (arrivals.isPending || arrivals.isError)) ? undefined : exportCsv}
        >
          <div className="space-y-1">
            <Label className="text-sm">Branch</Label>
            <div className="w-52">
              <ThemedSelect
                value={storeId}
                onChange={setStoreId}
                options={[
                  { value: "all", label: "All branches" },
                  ...stores.map((s) => ({ value: s.id, label: s.name })),
                ]}
              />
            </div>
          </div>
        </ReportHeader>

        {view === "products" && arrivals.isError && <p role="alert" className="text-sm text-destructive">
          Receiving history is unavailable. <button type="button" className="underline" onClick={() => void arrivals.refetch()}>Retry</button>
        </p>}
        {history.loading ? (
          <p className="text-sm text-muted-foreground">Updating report data…</p>
        ) : null}
        {history.error ? <p className="text-sm text-destructive">{history.error}</p> : null}

        <ConfirmedMetricCards label="Business report totals" scope={JSON.stringify([from,to,storeId,reportStoreIds.slice().sort()])} ready={!history.loading && !history.error}>
          <StatCard label="Revenue" metricValue={totals.revenue} moneyValue value={money(totals.revenue)} />
          <StatCard label="Gross profit" metricValue={showCostMargin ? totals.profit : 0} moneyValue value={showCostMargin ? money(totals.profit) : "Restricted"} />
          <StatCard label="Margin" metricValue={showCostMargin ? totals.margin : 0} value={showCostMargin ? `${totals.margin.toFixed(1)}%` : "Restricted"} />
          <StatCard
            label="Slow movers" metricValue={totals.slow}
            value={String(totals.slow)}
            hint="More than 60 days of stock cover at the current selling rate"
          />
        </ConfirmedMetricCards>

        <div className="rounded-2xl border border-border bg-card">
          {view === "products" ? (
            <Table tableId="routes/reports.business#1" aria-label="Product performance" resultCount={products.length} loading={history.loading}>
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
                {products.length === 0 ? (
                  <TableRow>
                    <TableCell
                      colSpan={9}
                      className="py-8 text-center text-sm text-muted-foreground"
                    >
                      Nothing sold in this period.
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
                      <TableCell className="text-right">{showCostMargin ? money(r.profit) : "Restricted"}</TableCell>
                      <TableCell className="text-right">{showCostMargin ? `${r.margin.toFixed(1)}%` : "Restricted"}</TableCell>
                      <TableCell className="text-right">{r.perDay.toFixed(2)}</TableCell>
                      <TableCell className="text-right">{r.onHand}</TableCell>
                      <TableCell className="text-right">
                        {r.daysCover ? `${r.daysCover.toFixed(0)} d` : "—"}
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
                      <TableCell className="text-right">{showCostMargin ? money(r.profit) : "Restricted"}</TableCell>
                      <TableCell className="text-right">{money(r.discount)}</TableCell>
                      <TableCell className="text-right">{money(r.avgBill)}</TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          )}
          {view === "products" ? (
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
