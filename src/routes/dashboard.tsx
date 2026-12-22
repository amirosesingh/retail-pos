import { firstCosts, profitReport } from "@/lib/profit-report";
import { GrossProfitCard, ProfitCoverage } from "@/platforms/web/components/pos/ProfitBasisControl";
import { ShopComparisonCharts } from "@/platforms/web/components/pos/ShopComparisonCharts";
import { useChartTransition } from "@/lib/use-chart-transition";
import { TradingTooltip, ChartPlotStage, TradingChartCard } from "@/platforms/web/components/pos/TradingChartLayout";
import { comparisonSalesDays, comparisonSalesHours } from "@/lib/shop-comparison";
import { useConfirmedPresentation } from "@/lib/use-confirmed-presentation";
import { pageDataScope } from "@/lib/page-data-cache";
import { receiptAdjustmentLabel } from "@/lib/report-display";
import {useSponsorshipTotals} from "@/lib/use-sponsorship-totals";
import { CashierBillList } from "@/platforms/web/components/pos/CashierBillList";
import { useHomeFilters } from "@/platforms/web/components/pos/use-home-filters";
import { HomeShortcuts } from "@/platforms/web/components/pos/HomeShortcuts";
import { createCatalogueVisibility } from "@/lib/branch-policy";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useReportSales } from "@/lib/use-report-sales";
import { HomePending } from "@/components/shared/HomePending";
import { dashboardDailyTrading } from "@/lib/dashboard-trading";
import { dashboardPageStores } from "@/lib/dashboard-scope";
import { terminalRuntimePlatform } from "@/core/activation/terminal-platform";
import { FinancialBreakdown, FinancialInfoTip, GrossProfitInfo, SalesTotalInfo } from "@/platforms/web/components/pos/FinancialInfo";
import { salesReconciliation } from "@/lib/sales-reconciliation";
import { InventorySummaryCards } from "@/platforms/web/components/pos/InventorySummaryCards";
import { HomePeriod } from "@/platforms/web/components/pos/HomePeriod";
import { periodLabel } from "@/lib/home-trading";
import { HomeBills } from "@/platforms/web/components/pos/HomeBills";
import { HomeCardBreakdown } from "@/platforms/web/components/pos/HomeCardBreakdown";
import { HomeCards } from "@/platforms/web/components/pos/HomeCards";
import { positiveHomeAmount as hasMoney, monthToDate, wholeDays, withinPeriod } from "@/lib/home-trading";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from "recharts";
import { AlertTriangle } from "lucide-react";
import { AppShell } from "@/platforms/web/components/pos/AppShell";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { money, usePos } from "@/lib/pos-store";
import { useDrawerEvents } from "@/lib/drawer-events";
import { paymentsLabel } from "@/core/types/pos-types";
import { effectiveTimeZone, formatTime, posDayKey } from "@/lib/time-zone";
import { defaultReviewThresholds } from "@/lib/pos-seed";
import { sameBranchId } from "@/lib/branch-id";
import { cashierReviewTotals, hasSplitPayments } from "@/lib/cashier-review";
import { inventoryMetrics, onHandUnitCost } from "@/lib/inventory-metrics";
import { useAuth } from "@/lib/pos-auth";
import { useVisibility } from "@/lib/ui-visibility";
import { DisplayElement } from "@/components/shared/DisplayElement";

export const Route = createFileRoute("/dashboard")({
  head: () => ({
    meta: [
      { title: "Live Dashboard — POS" },
      {
        name: "description",
        content:
          "Real-time till dashboard: today's revenue, profit margin, peak transaction hours, drawer opens and cashiers flagged for review.",
      },
      { property: "og:title", content: "Live Dashboard — POS" },
      {
        property: "og:description",
        content: "Daily revenue, margins, peak hours and cashier review flags.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Dashboard,
});

function Dashboard() {
  const { state, currentStore, ready: inventoryReady, loadPhase } = usePos();
  const { ready: authReady, can, canSwitchStores, terminalStoreId, user } = useAuth();
  const { visible } = useVisibility();
  const showCostMargin = can("can_view_cost_margin");
  const showStockValue = showCostMargin && visible("inventory.stockValue");
  const drawer = useDrawerEvents();
  const thresholds = defaultReviewThresholds;

  const [today, setToday] = useState(() => posDayKey());
  const {selectedPeriod,setPeriod,controls,switchTab,pricing}=useHomeFilters("/dashboard",currentStore.id);
  const period=useMemo(()=>selectedPeriod??monthToDate(today),[today,selectedPeriod]);
  const {from:revenueFrom,to:revenueTo}=period;
  const {grouping:chartGrouping,kind:chartKind}=controls;
  const [drawerColumnsTarget, setDrawerColumnsTarget] = useState<HTMLElement | null>(null);
  const [splitColumnsTarget, setSplitColumnsTarget] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const refresh = () => setToday(posDayKey());
    const timer = window.setInterval(refresh, 30_000);
    window.addEventListener("focus", refresh);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, []);
  const reportStores = useMemo(() => dashboardPageStores(state.stores, currentStore.id, terminalStoreId, user?.storeId, canSwitchStores, "branch"), [state.stores, terminalStoreId, user?.storeId, currentStore.id, canSwitchStores]);
  const storeIds = useMemo(() => reportStores.map(store => store.id), [reportStores]);
  const dashboardStore = reportStores[0];
  const scopeLabel = dashboardStore?.name || "Selected branch unavailable";
  const cloudHome = terminalRuntimePlatform() === "web";
  const separateToday = revenueTo < today || revenueFrom > today;
  const periodReport = useReportSales(state.sales,storeIds,revenueFrom,revenueTo,storeIds.length>0,cloudHome?"cloud":"auto");
  const dayReport = useReportSales(state.sales,storeIds,today,today,separateToday && storeIds.length>0,cloudHome?"cloud":"auto");
  const {sales, loading:reportLoading,error:reportError}=separateToday?dayReport:periodReport;
  const includeSponsorship=state.settings.integrations.includeSponsorshipInDailySales===true;
  const chartSponsorship=includeSponsorship && wholeDays(period);
  const chartSponsors=useSponsorshipTotals(storeIds,revenueFrom,revenueTo,chartSponsorship);
  const daySponsors=useSponsorshipTotals(storeIds,today,today,includeSponsorship&&(separateToday||!chartSponsorship));
  const sponsorship=separateToday||!chartSponsorship?daySponsors:chartSponsors;
  const todaySponsorship = useMemo(() => sponsorship.rows.filter(row => row.day === today).reduce((sum, row) => sum + Number(row.value), 0), [sponsorship.rows, today]);
  const todaySales = useMemo(() => sales.filter((s) => posDayKey(s.createdAt) === today), [sales, today]);
  const live = useMemo(() => todaySales.filter((s) => !s.refunded), [todaySales]);
  const todayTotals = useMemo(() => salesReconciliation(live), [live]);

  const revenue = useMemo(() => live.reduce((a, s) => a + s.total, 0), [live]);
  // One shared profit helper, so this never drifts from the business report.
  const evidence = useMemo(() => showCostMargin ? firstCosts(state.products) : undefined, [state.products, showCostMargin]);
  const rules = state.settings.integrations.totalUnitCost;
  const dayProfitReport = useMemo(() => profitReport(live, pricing.basis, rules, evidence), [live, pricing.basis, rules, evidence]);
  const profit = dayProfitReport.totals;
  const showDayProfit = showCostMargin && (profit.revenue > 0 || hasMoney(profit.profit) ||
    (pricing.basis === "total" && dayProfitReport.revenue > 0));
  const margin = profit.marginPct;
  const refunds = useMemo(() => todaySales.filter((s) => s.refunded), [todaySales]);
  const catalogueVisible = useMemo(() => createCatalogueVisibility(state.settings, state.stores, state.transfers), [state.settings, state.stores, state.transfers]);
  const {stock,unitValue} = useMemo(() => {
    const products = dashboardStore ? state.products.filter(product => catalogueVisible(product, dashboardStore.id)) : [];
    const branch=dashboardStore?.id ?? "";
    const stock=inventoryMetrics(products, branch, "home");
    if(!showStockValue || !branch) return {stock,unitValue:undefined};
    return {stock,unitValue:onHandUnitCost(products,branch,state.settings.integrations?.totalUnitCost)};
  },[state.products,state.settings.integrations?.totalUnitCost,catalogueVisible,dashboardStore,showStockValue]);

  const chartSales = useMemo(() => withinPeriod(periodReport.sales,period).filter(sale => {
    const day = posDayKey(sale.createdAt);
    return !sale.refunded && day >= revenueFrom && day <= revenueTo;
  }), [periodReport.sales, period, revenueFrom, revenueTo]);
  const chartReport = useMemo(() => profitReport(chartSales, pricing.basis, rules, evidence), [chartSales, pricing.basis, rules, evidence]);
  const chartProfit = chartReport.totals;
  const chartDays = useMemo(() => comparisonSalesDays(chartSales, [], chartReport.costed), [chartSales, chartReport]);
  const chartHours = useMemo(() => comparisonSalesHours(chartSales, [], chartReport.costed), [chartSales, chartReport]);

  const chartScope = authReady && user && storeIds.length > 0
    ? JSON.stringify([pageDataScope(user), storeIds, period, effectiveTimeZone(), showCostMargin, pricing.basis, includeSponsorship]) : null;
  const chartData = useMemo(()=>({days:chartDays,hours:chartHours,coverage:chartReport,profit:chartProfit,dailySales:chartSales,sponsorshipRows:chartSponsors.rows,range:{from:revenueFrom,to:revenueTo}}),[chartDays,chartHours,chartReport,chartProfit,chartSales,chartSponsors.rows,revenueFrom,revenueTo]);
  const confirmedCharts = useConfirmedPresentation(chartScope,chartData,
    !periodReport.loading && !periodReport.error && inventoryReady && (!chartSponsorship || (!chartSponsors.loading && !chartSponsors.error)));
  const chartAuthority=authReady&&user&&storeIds.length>0?JSON.stringify([pageDataScope(user),storeIds,effectiveTimeZone(),showCostMargin,pricing.basis,chartSponsorship,period.start,period.end]):null;
  const chartFrame=useConfirmedPresentation(chartAuthority,confirmedCharts,!!confirmedCharts);
  const firstPlot=useMemo(()=>chartFrame?({key:JSON.stringify([chartFrame.range,chartGrouping,chartKind]),value:{daily:dashboardDailyTrading(chartFrame.dailySales,chartFrame.sponsorshipRows,chartFrame.range.from,chartFrame.range.to,chartSponsorship,chartGrouping),kind:chartKind,range:chartFrame.range}}):null,[chartFrame,chartGrouping,chartKind,chartSponsorship]);
  const firstPlotSnapshot=useMemo(()=>firstPlot?{...firstPlot,signature:JSON.stringify(firstPlot.value)}:null,[firstPlot]);
  const firstTransition=useChartTransition(chartAuthority,JSON.stringify([{from:revenueFrom,to:revenueTo},chartGrouping,chartKind]),firstPlotSnapshot);
  const graphDaily=firstTransition.data?.daily??firstPlot?.value.daily??[];
  const firstKind=firstTransition.data?.kind??chartKind;
  const graphFinancial=useMemo(()=>chartFrame&&dashboardStore?[{id:dashboardStore.id,name:dashboardStore.name,revenue:chartFrame.profit.revenue,cost:chartFrame.profit.cogs,profit:chartFrame.profit.profit,marginPct:chartFrame.profit.marginPct}]:[],[chartFrame,dashboardStore]);

  const todayDrawer = useMemo(() => drawer.filter(
    (d) => posDayKey(d.at) === today && storeIds.some(id => sameBranchId(d.storeId, id)),
  ), [drawer, today, storeIds]);
  const splitSales = useMemo(() => live.filter(sale => hasSplitPayments(sale.payments)), [live]);

  /** Per-cashier behaviour with fixed thresholds plus relative outliers. */
  const cashiers = useMemo(() => {
    const rows = cashierReviewTotals(todaySales, todayDrawer);
    const originalTotal = rows.reduce((sum, row) => sum + row.original, 0);
    const avgDiscountPct = originalTotal > 0
      ? rows.reduce((sum, row) => sum + row.discount, 0) / originalTotal * 100
      : 0;
    return rows.map((r) => {
      const discountPct = r.discountPct;
      const flags: string[] = [];
      if (r.refunds > thresholds.maxRefunds) flags.push(`${r.refunds} refunds`);
      if (r.refundValue > thresholds.maxRefundValue) flags.push(`${money(r.refundValue)} refunded`);
      if (r.noSale > thresholds.maxNoSaleOpens) flags.push(`${r.noSale} no-sale opens`);
      if (discountPct > thresholds.maxDiscountPct)
        flags.push(`${discountPct.toFixed(1)}% discounting`);
      // Relative outlier: well above the shift average, even under the fixed cap.
      if (avgDiscountPct > 0 && discountPct > avgDiscountPct * 2)
        flags.push("discounting far above peers");
      return { ...r, discountPct, flags };
    });
  }, [todaySales, todayDrawer, thresholds]);

  const activityScope = authReady && user && storeIds.length > 0
    ? JSON.stringify([pageDataScope(user), storeIds, today, effectiveTimeZone()]) : null;
  const confirmedActivity = useConfirmedPresentation(activityScope, { cashiers, todaySales, splitSales },
    inventoryReady && !reportLoading && !reportError);
  // Drawer events are actual locally saved events, not a paged sales read.
  const confirmedDrawer = useConfirmedPresentation(activityScope, todayDrawer, inventoryReady);
  const flagged = confirmedActivity?.cashiers.filter((c) => c.flags.length) ?? [];
  const refundAmount = money(refunds.reduce((sum, sale) => sum + Math.abs(sale.total), 0));
  const summaryCards = [
    includeSponsorship && !sponsorship.loading && !sponsorship.error && hasMoney(todaySponsorship) && hasMoney(revenue + todaySponsorship) && <Kpi key="daily-value" label="Sales value with sponsorship · not collections" value={money(revenue + todaySponsorship)} highlight info={can("can_view_sales_reports") && <SalesTotalInfo totals={todayTotals} adjustmentLabel={receiptAdjustmentLabel(live)} sponsorshipValue={todaySponsorship} />} />,
    includeSponsorship && !sponsorship.loading && !sponsorship.error && hasMoney(todaySponsorship) && <Kpi key="sponsorship" label="Sponsorship value included" value={money(todaySponsorship)} info={<FinancialBreakdown rows={[["Sponsorship value", money(todaySponsorship)]]}><p>Included under the saved daily-sales policy. Stock value is separate from customer payments.</p></FinancialBreakdown>} />,
    hasMoney(revenue) && <Kpi key="collected" label="Sales collected today" value={money(revenue)} hint={"Today · " + new Date(today + "T12:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })} highlight info={can("can_view_sales_reports") && <SalesTotalInfo totals={todayTotals} adjustmentLabel={receiptAdjustmentLabel(live)} />} />,
    showDayProfit && <GrossProfitCard key="profit" label="Gross profit today" {...pricing} report={dayProfitReport} />,
    live.length !== 0 && <Kpi key="bills" label="Bills" hint={"Avg. bill "+money(revenue/live.length)} value={<HomeBills sales={live} label={today} inline trigger={String(live.length)}/>} />,
    hasMoney(todayTotals.net) && <Kpi key="net" label="Net sales before receipt adjustments (ex tax)" hint="Before tax & rounding" value={money(todayTotals.net)} info={can("can_view_sales_reports") && <SalesTotalInfo totals={todayTotals} adjustmentLabel={receiptAdjustmentLabel(live)} />} />,
    showCostMargin && Number.isFinite(margin) && margin >= 0.05 && <Kpi key="margin" label="Gross margin" hint={"Gross profit "+money(profit.profit)} value={`${margin.toFixed(1)}%`} info={<GrossProfitInfo basis={pricing.basis} revenue={profit.revenue} cost={profit.cogs} profit={profit.profit} marginPct={margin} />} />,
    showCostMargin && hasMoney(profit.cogs) && <Kpi key="cogs" label="Total COGS" hint={profit.revenue > 0 ? (profit.cogs / profit.revenue * 100).toFixed(1) + "% of net sales" : undefined} value={money(profit.cogs)} info={<GrossProfitInfo basis={pricing.basis} revenue={profit.revenue} cost={profit.cogs} profit={profit.profit} />} />,
    refunds.length !== 0 && <Kpi key="refunds" label="Refunds" value={`${refunds.length} · ${refundAmount}`}
      info={<FinancialBreakdown rows={[["Sale date", today], ["Refunded bills", String(refunds.length)], ["Bill totals", refundAmount]]}>
        <p>These bills are excluded from sales collected.</p>
      </FinancialBreakdown>} />,
    todayDrawer.length !== 0 && <Kpi key="drawer" label="No-sale drawer opens" value={String(todayDrawer.length)}
      info={<FinancialBreakdown rows={[["Date", today], ["Drawer opens without a sale", String(todayDrawer.length)]]}>
        <p>These events add no sales or receipts.</p>
      </FinancialBreakdown>} />,
  ].filter(Boolean);
  const confirmedCards = useConfirmedPresentation(
    authReady && user && storeIds.length > 0 ? JSON.stringify([pageDataScope(user), storeIds, today, effectiveTimeZone(), showCostMargin, pricing.basis, includeSponsorship]) : null,
    summaryCards, inventoryReady && !reportLoading && !reportError &&
      (!includeSponsorship || (!sponsorship.loading && !sponsorship.error)));

  return (
    <AppShell>
      <div className="pos-page-container home-overview">
        <HomeShortcuts page="/dashboard" onSwitch={switchTab} />
        <div className="home-frame">
        <div className="home-panel">
        <h1 className="home-page-name">Live dashboard · {scopeLabel}</h1>


        {reportError && <p role="alert" className="rounded-lg border border-destructive/40 p-3 text-sm text-destructive">Report incomplete: {reportError}</p>}
        {reportError && confirmedActivity && (confirmedActivity.cashiers.length > 0 || confirmedActivity.splitSales.length > 0) && <p role="status" className="text-xs text-muted-foreground">Showing last confirmed activity; the sales refresh did not complete.</p>}
        {(reportError || (includeSponsorship && sponsorship.error)) && confirmedCards && <p role="status" className="text-xs text-muted-foreground">Showing last confirmed summary; the refresh did not complete.</p>}
        {(reportLoading || (includeSponsorship && sponsorship.loading)) &&
          <HomePending label={reportLoading ? "Loading the complete sales history for these shops…" : "Sponsorship values are loading. The combined summary is incomplete."} refreshing={!!confirmedCards} />}
        {includeSponsorship && sponsorship.error && <p role="alert" className="rounded-lg border border-destructive/40 p-3 text-sm text-destructive">Sponsorship totals could not be loaded. Sales collections remain separate.</p>}
        <DisplayElement name="dashboard.revenueSummary">
          {showCostMargin && inventoryReady && !reportLoading && !reportError &&
            <ProfitCoverage report={dayProfitReport} />}
          {!!confirmedCards?.length && <HomeCards label="Revenue summary" key={JSON.stringify([pageDataScope(user),storeIds,today])}
          detail={title=>!reportLoading&&!reportError&&(title==="Sales collected today"||title==="Bills") ?
            <HomeCardBreakdown sales={live} period={today}/> : null}>
          {confirmedCards}
        </HomeCards>}</DisplayElement>


        <DisplayElement name="dashboard.inventorySummary">
          <InventorySummaryCards key={JSON.stringify([pageDataScope(user),storeIds])} homeLabel={"Stock · "+scopeLabel} metrics={stock} ready={inventoryReady && !!dashboardStore} loadPhase={loadPhase} showStockValue={showStockValue} totalUnitCostValue={unitValue} showPotentialProfit />
        </DisplayElement>

        <DisplayElement name="dashboard.tradingGraphs"><section aria-label="Live dashboard graphs" className="min-w-0">
          <h2 className="sr-only">Trading performance</h2>
          <HomePeriod today={today} value={selectedPeriod} onChange={setPeriod}/>
          {includeSponsorship && !wholeDays(period) && <p className="mb-2 text-xs text-muted-foreground">Sponsorship is reported by full day. These times show collections only.</p>}
          {periodReport.error && periodReport.error !== reportError && <p role="alert" className="text-sm text-destructive">{periodReport.error}</p>}
          {chartSponsorship && chartSponsors.error && <p role="alert">Sponsorship report unavailable.</p>}
          {!confirmedCharts && (periodReport.error || chartSponsors.error
            ? <p role="status" className="mb-3 text-sm text-muted-foreground">Graphs could not be refreshed for these dates.</p>
            : <HomePending label="Updating graphs for the selected dates" refreshing={!!chartFrame} />)}
          {showCostMargin && chartFrame && <div className="mb-2 text-xs text-muted-foreground">
            {(!visible("dashboard.revenueSummary") || !showDayProfit) && chartFrame.coverage.revenue > 0 &&
              <div className="max-w-xs"><GrossProfitCard label="Gross profit for period" {...pricing} report={chartFrame.coverage} /></div>}
            <ProfitCoverage label={pricing.basis === "total" ? "Chart · Total unit cost (est.)" : "Chart · Purchase cost"} report={chartFrame.coverage} />
          </div>}
          {chartFrame && <ShopComparisonCharts rows={chartFrame.days} directory={reportStores} collections={chartFrame.dailySales}
            home={{period,stores:reportStores,receipts:confirmedCharts?.dailySales}}
            selectedIds={storeIds} childrenFirst showToolbar={false} controls={controls} showProfit={showCostMargin && chartFrame.coverage.included > 0} scopeLabel={scopeLabel} range={chartFrame.range} requestedRange={{from:revenueFrom,to:revenueTo}}
            transactionHours={chartFrame.hours} profitHours={chartFrame.hours}
            financialRows={graphFinancial}
            billAction={confirmedCharts && <HomeBills sales={confirmedCharts.dailySales} label={periodLabel(period)}/>}>
            {chartSponsorship && graphDaily.some(row => Math.abs(row.total) >= 0.005) && <TradingChartCard
              title={chartSponsorship ? "Sales value including sponsorship" : "Sales collected"}
              description={chartSponsorship ? "Sponsorship is product value, not money collected." : "Final collected bill totals for the selected dates."}>
              <ChartPlotStage phase={firstTransition.phase} stamp={firstTransition.stamp} previousLabel={firstTransition.data?`${firstTransition.data.range.from} to ${firstTransition.data.range.to}`:undefined}><ResponsiveContainer width="100%" height="100%">{firstKind === "bar" ? <BarChart data={graphDaily}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" /><XAxis dataKey="day" fontSize={11} />
                <YAxis fontSize={11} /><TradingTooltip /><Bar dataKey="total" name={chartSponsorship ? "Sales value" : "Sales collected"} fill="var(--primary)" radius={4} isAnimationActive={false} />
              </BarChart> : <LineChart data={graphDaily}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" /><XAxis dataKey="day" fontSize={11} />
                <YAxis fontSize={11} /><TradingTooltip /><Line strokeLinecap="round" strokeLinejoin="round" type="monotone" dataKey="total"
                  name={chartSponsorship ? "Sales value" : "Sales collected"} stroke="var(--primary)" strokeWidth={2.5} dot={graphDaily.length === 1 ? {r:3} : false} isAnimationActive={false} />
              </LineChart>}</ResponsiveContainer></ChartPlotStage>
            </TradingChartCard>}
          </ShopComparisonCharts>}
        </section></DisplayElement>

        {((visible("dashboard.cashierReview") && !!confirmedActivity?.cashiers.length) ||
          (visible("dashboard.drawerHistory") && !!confirmedDrawer?.length) ||
          (visible("dashboard.splitPayments") && !!confirmedActivity?.splitSales.length)) && (
          <details className="hg-more"><summary>Today’s activity</summary>
        <DisplayElement name="dashboard.cashierReview">{confirmedActivity && confirmedActivity.cashiers.length > 0 && <section className="rounded-lg border border-border bg-card motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2 motion-safe:duration-300">
          <div className="flex items-center gap-2 px-5 py-3">
            <AlertTriangle className="size-4 text-warning" />
            <h2 className="text-sm font-semibold">Cashier review · today</h2>
            {flagged.length > 0 && (
              <Badge variant="outline" className="border-destructive/50 text-destructive">
                {flagged.length} flagged
              </Badge>
            )}
          </div>
          <p className="px-5 pb-3 text-xs text-muted-foreground">
            Completed sales only. Discount % = total discount ÷ original bill value before discounts.
            Final totals include applicable tax and rounding; refunded bills are shown separately.
          </p>
          <Separator />
          <div className="divide-y divide-border" aria-busy={reportLoading}>
            {confirmedActivity.cashiers.map((c) => (
              <article key={c.name} className="space-y-4 p-4 sm:p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold">{c.name}</h3>
                  {c.flags.length > 0 && <span className="text-xs text-destructive">Cashier review flag: {c.flags.join(" · ")}</span>}
                </div>
                <CashierBillList sales={confirmedActivity.todaySales} cashier={c.name} />
                <dl className="grid grid-cols-2 gap-3">
                  <div><dt className="text-xs text-muted-foreground">Cashier total · completed bills</dt><dd className="numeric text-base font-semibold">{money(c.revenue)}</dd></div>
                  <div><dt className="text-xs text-muted-foreground">Cashier discount · completed bills</dt><dd className="numeric text-base font-semibold">{money(c.discount)} <span className="text-xs font-normal">({c.discountPct.toFixed(1)}%)</span></dd></div>
                </dl>
                <details className="rounded-lg border border-border p-3">
                  <summary className="cursor-pointer text-sm font-medium">More totals</summary>
                  <dl className="mt-3 grid grid-cols-2 gap-4 sm:grid-cols-4">
                    <div><dt className="text-xs text-muted-foreground">Completed bills</dt><dd className="numeric text-sm">{c.bills}</dd></div>
                    <div><dt className="text-xs text-muted-foreground">Original bill value</dt><dd className="numeric text-sm">{money(c.original)}</dd></div>
                    <div><dt className="text-xs text-muted-foreground">Refunds</dt><dd className="numeric text-sm">{c.refunds} · {money(c.refundValue)}</dd></div>
                    <div><dt className="text-xs text-muted-foreground">No-sale drawer opens</dt><dd className="numeric text-sm">{c.noSale}</dd></div>
                  </dl>
                </details>
              </article>
            ))}
          </div>
        </section>}</DisplayElement>
        <DisplayElement name="dashboard.drawerHistory">{confirmedDrawer && confirmedDrawer.length > 0 && <section className="rounded-lg border border-border bg-card motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2 motion-safe:duration-300">
          <div className="flex items-center justify-between gap-2 px-5 py-3"><h2 className="min-w-0 flex-1 text-sm font-semibold">Cash drawer opens without a sale</h2><div ref={setDrawerColumnsTarget} className="ml-auto flex shrink-0 items-center justify-end" /></div>
          <Separator />
          <Table tableId="routes/dashboard#1" loading={!inventoryReady} controlsTarget={drawerColumnsTarget}>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>Employee</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead>Note</TableHead>
                <TableHead>Approved by</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {confirmedDrawer.map((d) => (
                <TableRow key={d.id}>
                  <TableCell className="text-muted-foreground">{formatTime(d.at)}</TableCell>
                  <TableCell>
                    {d.staffName}{" "}
                    <span className="text-[11px] text-muted-foreground">({d.role})</span>
                  </TableCell>
                  <TableCell>{d.reason}</TableCell>
                  <TableCell className="text-muted-foreground">{d.note || "—"}</TableCell>
                  <TableCell className="text-muted-foreground">{d.approvedBy ?? "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>}</DisplayElement>

        <DisplayElement name="dashboard.splitPayments">{confirmedActivity && confirmedActivity.splitSales.length > 0 && <section className="rounded-lg border border-border bg-card motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2 motion-safe:duration-300">
          <div className="flex items-center justify-between gap-2 px-5 pt-3"><h2 className="min-w-0 flex-1 text-sm font-semibold">Split payments today</h2><div ref={setSplitColumnsTarget} className="ml-auto flex shrink-0 items-center justify-end" /></div>
          <p className="px-5 pb-3 pt-1 text-xs text-muted-foreground">Bills paid in two or more parts, such as cash and card.</p>
          <Separator />
          <Table tableId="routes/dashboard#2" loading={reportLoading} controlsTarget={splitColumnsTarget}>
            <TableHeader>
              <TableRow>
                <TableHead>Receipt</TableHead>
                <TableHead>When</TableHead>
                <TableHead>Tenders</TableHead>
                <TableHead className="text-right">Total</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {confirmedActivity.splitSales.map((s) => (
                <TableRow key={s.id}>
                  <TableCell className="numeric">{s.receiptNo}</TableCell>
                  <TableCell className="text-muted-foreground">{formatTime(s.createdAt)}</TableCell>
                  <TableCell>{paymentsLabel(s.payments)}</TableCell>
                  <TableCell className="numeric text-right">{money(s.total)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>}</DisplayElement>
          </details>
        )}


        </div>
        </div>
      </div>
    </AppShell>
  );
}

function Kpi({
  label,
  value,
  hint,
  highlight,
  danger,
  info,
}: {
  label: string;
  value: ReactNode;
  hint?:string;
  highlight?: boolean;
  danger?: boolean;
  info?: ReactNode;
}) {
  return (
    <div className="summary-card flex h-full min-h-24 min-w-0 snap-start flex-col rounded-lg border border-border bg-card px-4 py-3">
      <div className="flex min-h-10 items-start justify-between gap-1">
        <p className="text-[11px] uppercase tracking-wide text-muted-foreground" title={label}>{
          label === "Net sales before receipt adjustments (ex tax)" ? "Net sales" :
          label === "Sales collected today" ? "Sales collected" :
          label === "Total COGS" ? "Cost of goods sold" : label
        }</p>
        {info && <FinancialInfoTip label={label}>{info}</FinancialInfoTip>}
      </div>
      <p
        className={`numeric mt-auto min-w-0 pt-1 text-xl font-semibold [overflow-wrap:anywhere] ${highlight ? "text-primary" : ""} ${danger ? "text-destructive" : ""}`}
      >
        {value}
      </p>
      {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}
