import { useReportDownload } from "@/platforms/web/components/pos/use-report-download";
import { SalesView } from "@/platforms/web/components/pos/SalesView";
import { useSalesView } from "@/platforms/web/components/pos/use-sales-view";
import { HomeSalesView } from "@/platforms/web/components/pos/HomeSalesView";
import { profitRevenue } from "@/core/pricing/profit";
import { chartShowsProfit, firstCosts, hasHomeProfitCard, profitReport } from "@/lib/profit-report";
import { GrossProfitCard, ProfitCoverage } from "@/platforms/web/components/pos/ProfitBasisControl";
import { positiveHomeAmount } from "@/lib/home-trading";
import { HomePeriod } from "@/platforms/web/components/pos/HomePeriod";
import { periodLabel } from "@/lib/home-trading";
import { HomeBills } from "@/platforms/web/components/pos/HomeBills";
import { HomeStockByShop } from "@/platforms/web/components/pos/HomeStockByShop";
import { HomeCardBreakdown } from "@/platforms/web/components/pos/HomeCardBreakdown";
import { HomeCards, HomeLocations } from "@/platforms/web/components/pos/HomeCards";
import { monthToDate, homeStores, storeGroups, withinPeriod } from "@/lib/home-trading";
import { useConfirmedPresentation } from "@/lib/use-confirmed-presentation";
import { pageDataScope } from "@/lib/page-data-cache";
import { ShopComparisonCharts } from "@/platforms/web/components/pos/ShopComparisonCharts";
import { comparisonFinancials, comparisonSalesDays, comparisonSalesHours } from "@/lib/shop-comparison";
import { receiptAdjustmentLabel } from "@/lib/report-display";
import { companyStoreScope } from "@/lib/company-store-scope";
import { allShopsScope } from "@/lib/all-shops-scope";
import { useAllShopsLifetime } from "@/lib/use-all-shops-lifetime";
import { HomePending } from "@/components/shared/HomePending";
import { FinancialBreakdown, FinancialInfoTip, SalesTotalInfo } from "@/platforms/web/components/pos/FinancialInfo";
import { salesReconciliation } from "@/lib/sales-reconciliation";

import { useHomeFilters } from "@/platforms/web/components/pos/use-home-filters";
import { HomeShortcuts } from "@/platforms/web/components/pos/HomeShortcuts";
import { effectiveTimeZone, formatDateTime as posDisplayDateTime } from "@/lib/time-zone";
import { homeShopMetrics, isLowStock, type InventoryMetrics } from "@/lib/inventory-metrics";
import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState, type ReactNode } from "react";
import { Download, Search } from "lucide-react";
import { AppShell } from "@/platforms/web/components/pos/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { TablePagination, usePagination } from "@/platforms/web/components/pos/TablePagination";
import { money, stockAt, usePos } from "@/lib/pos-store";
import { useAuth } from "@/lib/pos-auth";
import { createCatalogueVisibility } from "@/lib/branch-policy";
import { stockDisplayLocations } from "@/lib/all-shops-stock";
import { canonicalBranchId, sameBranchId } from "@/lib/branch-id";
import { useReportSales } from "@/lib/use-report-sales";
import { useHomeMonthlyGraph } from "@/lib/use-home-monthly-graph";
import { ReportFilters } from "@/platforms/web/components/pos/report-kit";
import { isoDay, inRange } from "@/lib/report-date-range";
import { ReportReceiptLink } from "@/platforms/web/components/pos/ReportReceiptLink";

export const Route = createFileRoute("/all-shops")({
  head: () => ({
    meta: [
      { title: "All Shops — Retail" },
      {
        name: "description",
        content:
          "Live takings and shift status for every branch, with group sales performance and stock export.",
      },
      { property: "og:title", content: "All Shops — Retail" },
      {
        property: "og:description",
        content: "Group-wide sales and inventory in a single panel.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: AllShops,
});

function AllShops() {
  const { state, stores: directoryStores, currentStore, ready: inventoryReady, loadPhase } = usePos();
  const { can, isAdmin, user, terminalStoreId, canSwitchStores } = useAuth();
  const unrestrictedManagement = canSwitchStores && !terminalStoreId && !user?.storeId;
  const stores = useMemo(() => allShopsScope(directoryStores, terminalStoreId || user?.storeId || currentStore.id,
    unrestrictedManagement),
  [directoryStores, terminalStoreId, user?.storeId, currentStore.id, unrestrictedManagement]);
  const salesView = useSalesView();
  const view = isAdmin ? salesView : {...salesView,staff:undefined};
  const {picked,setPicked,selectedPeriod,setPeriod,controls,switchTab,pricing}=useHomeFilters("/all-shops",currentStore.id);
  const totalStores=useMemo(()=>homeStores(stores,picked),[stores,picked]);
  const scopeLabel=!picked.length?"All authorized clusters":totalStores.length===1?totalStores[0]!.name:totalStores.length+" selected shops";
  const catalogueVisibleAt = useMemo(() => createCatalogueVisibility(state.settings, state.stores, state.transfers),
    [state.settings, state.stores, state.transfers]);
  const stockStores = useMemo(
    () => stockDisplayLocations(companyStoreScope(stores, terminalStoreId || user?.storeId || currentStore.id,
      !unrestrictedManagement), { currentStoreId: currentStore.id, terminalStoreId, userStoreId: user?.storeId, canSwitchStores }),
    [stores, currentStore.id, terminalStoreId, user?.storeId, unrestrictedManagement, canSwitchStores],
  );
  const stockStoreIds = useMemo(
    () => new Set(stockDisplayLocations(stores, { currentStoreId: currentStore.id, terminalStoreId,
      userStoreId: user?.storeId, canSwitchStores }).map(store => canonicalBranchId(store.id))),
    [stores, currentStore.id, terminalStoreId, user?.storeId, canSwitchStores],
  );
  const allowed = isAdmin || can("can_view_inventory");
  const showMoney = isAdmin || can("can_view_sales_reports");
  const showCostMargin = isAdmin || can("can_view_cost_margin");
  const canExport = can("can_export_reports");
  const storeIds = useMemo(() => totalStores.map((store) => store.id), [totalStores]);
  const periodStoreIds = storeIds;
  const today = isoDay(new Date());
  const period=useMemo(()=>selectedPeriod??monthToDate(today),[today,selectedPeriod]);
  const {from,to}=period;
  const history = useReportSales(state.sales, periodStoreIds, from, to, isAdmin && periodStoreIds.length > 0);
  const lifetime = useAllShopsLifetime(storeIds,today,showMoney,showCostMargin);
  const [query, setQuery] = useState("");
  const [lowOnly, setLowOnly] = useState(false);
  const [category, setCategory] = useState("all");

  const exportProducts = useMemo(
    () => allowed ? state.products.filter(product => stockStores.some(store => catalogueVisibleAt(product,store.id))) : [],
    [allowed, state.products, stockStores, catalogueVisibleAt]);
  const categories = useMemo(() => ["all", ...Array.from(new Set(exportProducts.map(p => p.category))).sort()], [exportProducts]);

  const shopMetrics = useMemo(() => {
    if (!allowed || !inventoryReady) return new Map<string, InventoryMetrics>();
    return homeShopMetrics(state.products, totalStores, stockStoreIds, catalogueVisibleAt);
  }, [allowed, inventoryReady, totalStores, stockStoreIds, state.products, catalogueVisibleAt]);

  const shifts = state.shifts;
  const openShifts = useMemo(() => {
    const first = new Map<string, (typeof shifts)[number]>();
    for (const shift of shifts) {
      if (shift.status === "CLOSED" || shift.closedAt) continue;
      const key = canonicalBranchId(shift.storeId);
      if (!first.has(key)) first.set(key, shift);
    }
    return first;
  }, [shifts]);
  const perStore = totalStores.map((store) => {
    const totals = lifetime.totals?.[canonicalBranchId(store.id)];
    const shift = openShifts.get(canonicalBranchId(store.id));
    const metrics = shopMetrics.get(canonicalBranchId(store.id));
    const stockValue = metrics?.costValue ?? 0;
    const low = metrics?.lowStock ?? 0;
    return {
      store,
      totals,
      shift,
      stockValue,
      low,
      stockVisible: stockStoreIds.has(canonicalBranchId(store.id)),
    };
  });

  /** Group-wide live performance — administrators only. */
  const evidence = useMemo(() => showCostMargin ? firstCosts(state.products) : undefined, [state.products, showCostMargin]);
  const rules = state.settings?.integrations?.totalUnitCost;
  const monthlyGraph = useHomeMonthlyGraph({grouping:controls.grouping,period,expandDefault:!selectedPeriod,enabled:isAdmin,storeIds:periodStoreIds,stores:totalStores,seed:state.sales,products:state.products,ready:inventoryReady,showCost:showCostMargin,details:true,basis:pricing.basis,rules});
  const live = useMemo(() => {
    const visibleStoreIds = new Set(totalStores.map((store) => canonicalBranchId(store.id)));
    const todays = withinPeriod(history.sales,period).filter(
      (sale) =>
        visibleStoreIds.has(canonicalBranchId(sale.storeId)) &&
        inRange(sale.createdAt, from, to) &&
        !sale.refunded,
    );
    const report = profitReport(todays, pricing.basis, rules, evidence);
    const financial = report.totals;
    return {
      collected: todays.reduce((sum,sale)=>sum+sale.total,0),
      report,
      revenue: report.revenue,
      cost: financial.cogs,
      profit: financial.profit,
      totals: salesReconciliation(todays),
      bills: todays.length,
      basket: todays.length ? report.revenue / todays.length : 0,
      feed: [...todays].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    };
  }, [history.sales, pricing.basis, rules, evidence, totalStores, from, to,period]);
  const confirmedLive = useConfirmedPresentation(isAdmin && periodStoreIds.length > 0 ? JSON.stringify([pageDataScope(user), periodStoreIds, period, effectiveTimeZone(), pricing.basis, showCostMargin]) : null,
    live, inventoryReady && !history.loading && !history.error);
  const billPager = usePagination(confirmedLive?.feed??[], 25);
  const locationSales=useMemo(()=>{
    const summary=new Map<string,{collected:number;bills:number;included:number;net:number}>();
    for(const sale of confirmedLive?.feed??[]){
      const id=canonicalBranchId(sale.storeId);
      const row=summary.get(id)??{collected:0,bills:0,included:0,net:0};
      row.collected+=sale.total;row.bills++;
      row.net+=profitRevenue(sale);
      if(confirmedLive?.report.costed.has(sale)) row.included++;
      summary.set(id,row);
    }
    return summary;
  },[confirmedLive]);
  const cardScope = isAdmin&&periodStoreIds.length>0?JSON.stringify([pageDataScope(user),periodStoreIds,effectiveTimeZone(),showCostMargin,period.start,period.end]):null;
  const graphAuthority = cardScope ? JSON.stringify([cardScope, pricing.basis]) : null;
  const graphPayload=useMemo(()=>confirmedLive?{live:confirmedLive,range:{from,to}}:null,[confirmedLive,from,to]);
  const graphFrame=useConfirmedPresentation(graphAuthority,graphPayload,!!confirmedLive);
  const comparisonFeed = graphFrame?.live.feed;
  const comparisonDays = useMemo(() => comparisonSalesDays(comparisonFeed ?? [], [], graphFrame?.live.report.costed), [comparisonFeed, graphFrame]);

  const comparisonHours = useMemo(() => comparisonSalesHours(comparisonFeed ?? [], [], graphFrame?.live.report.costed), [comparisonFeed, graphFrame]);
  const showChartProfit = chartShowsProfit(showCostMargin, graphFrame?.live.report);
  const comparisonFinancial = useMemo(() => comparisonFinancials(totalStores, (showChartProfit ? graphFrame?.live.report.eligible : comparisonFeed) ?? [], []),
    [totalStores, graphFrame, showChartProfit, comparisonFeed]);
  const profitsByShop=useMemo(()=>new Map(comparisonFinancial.map(s=>[canonicalBranchId(s.id),s.profit])),[comparisonFinancial]);
  const confirmedShops = useConfirmedPresentation(stores.length > 0 ? JSON.stringify([pageDataScope(user), storeIds, today, showMoney, showCostMargin]) : null,
    perStore, inventoryReady && (!showMoney || (!lifetime.loading && !lifetime.error && !!lifetime.totals)));

  const downloadReport = useReportDownload(
    [period, query, lowOnly, category, periodStoreIds, [...stockStoreIds], currentStore.id, canExport, allowed, inventoryReady],
    exportProducts,
  );
  function exportCsv() {
    const needle = query.toLowerCase();
    const rows = exportProducts.filter((p) => {
      if (category !== "all" && p.category !== category) return false;
      if (needle && !`${p.name} ${p.sku} ${p.barcode} ${p.category}`.toLowerCase().includes(needle)) return false;
      return !lowOnly || stockStores.some(s => catalogueVisibleAt(p, s.id) && isLowStock(stockAt(p, s.id), p.reorderLevel));
    });
    downloadReport("all-shops-stock", [
      ["Product", "SKU", "Category", ...stockStores.map((store) => store.name), "Total"],
      ...rows.map((product) => {
        const quantities = stockStores.map((store) => stockAt(product, store.id));
        return [
          product.name,
          product.sku,
          product.category,
          ...quantities,
          quantities.reduce((sum, quantity) => sum + quantity, 0),
        ];
      }),
    ]);
  }
  if (!allowed)
    return (
      <AppShell>
        <div className="p-6 text-sm text-muted-foreground">
          You do not have permission to view group inventory.
        </div>
      </AppShell>
    );

  return (
    <AppShell>
      <div className="pos-page-container home-overview">
        <HomeShortcuts page="/all-shops" onSwitch={switchTab} />
        <div className="home-frame">
        <div className="home-panel">
        <h1 className="home-page-name">All shops</h1>
        <header className="home-tools min-w-0">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {view.staff && <SalesView {...view}/>}
            {isAdmin && <HomePeriod today={today} value={selectedPeriod} onChange={setPeriod}/>}
            <HomeLocations stores={stores} picked={picked} onChange={setPicked}/>
            <HomeStockByShop selected={totalStores} metrics={shopMetrics} />
            <ReportFilters title="All Shops filters">
              <p className="text-xs text-muted-foreground">
                The period applies to sales. Stock and shifts are current. Stock exports cover the operating branch’s cluster.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search products"
                    className="w-56 pl-9"
                  />
                </div>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="h-9 rounded-md border border-border bg-background px-2 text-sm"
                  aria-label="Category"
                >
                  {categories.map((c) => (
                    <option key={c} value={c}>
                      {c === "all" ? "All categories" : c}
                    </option>
                  ))}
                </select>
                <Button
                  variant={lowOnly ? "default" : "outline"}
                  size="sm"
                  onClick={() => setLowOnly((v) => !v)}
                >
                  Below reorder level
                </Button>
              </div>
              {canExport && (
                <Button variant="outline" size="sm" onClick={exportCsv}>
                  <Download className="size-4" /> Download stock report
                </Button>
              )}
            </ReportFilters>
          </div>
        </header>
        <HomeSalesView view={view} period={period} locations={totalStores} history={history} pricing={pricing}>

        {history.error && (
          <p role="alert" className="rounded-xl border border-warning/30 bg-warning/5 p-3 text-sm">
            Could not refresh trading data: {history.error}
          </p>
        )}
        {showMoney && (history.loading || history.refreshing || lifetime.loading) &&
          <HomePending label="Updating sales and shop totals" refreshing={!!confirmedLive || !!confirmedShops} />}
        {history.error && confirmedLive && <p role="status" className="text-xs text-muted-foreground">Showing last confirmed period summary; the refresh did not complete.</p>}
        {lifetime.error && <p role="alert" className="rounded-lg border border-destructive/40 p-3 text-sm text-destructive">Could not refresh shop totals: {lifetime.error}</p>}
        {!stores.length && (
          <p className="rounded-xl border border-dashed border-border p-4 text-sm text-muted-foreground">
            No active branches are available to this account.
          </p>
        )}

            {isAdmin && showCostMargin && confirmedLive && <ProfitCoverage report={confirmedLive.report} />}
            {isAdmin && confirmedLive && <HomeCards label="Selected-period shop totals" key={cardScope}
              detail={title=>title==="Sales collected" || title==="Bills" ?
                <HomeCardBreakdown sales={confirmedLive.feed} period={periodLabel(period)} net={confirmedLive.revenue}/> : null}>
              {positiveHomeAmount(confirmedLive.collected) && <Kpi key="collected" label="Sales collected" value={money(confirmedLive.collected)} hint={confirmedLive.bills+(confirmedLive.bills===1?" bill":" bills")}/>}
              {showCostMargin && hasHomeProfitCard(confirmedLive.report) &&
                <GrossProfitCard label="Gross profit" {...pricing} report={confirmedLive.report} showMargin />}
              {positiveHomeAmount(confirmedLive.revenue) && <Kpi label="Net sales" hint="After rounding · ex tax" value={money(confirmedLive.revenue)} info={<SalesTotalInfo totals={confirmedLive.totals} adjustmentLabel={receiptAdjustmentLabel(confirmedLive.feed)} />} />}
              {confirmedLive.bills > 0 && <Kpi label="Bills" value={<HomeBills key={JSON.stringify(period)} sales={confirmedLive.feed} inline label={periodLabel(period)} trigger={String(confirmedLive.bills)}/>} />}
              {positiveHomeAmount(confirmedLive.basket) && <Kpi label="Average basket · net sales" hint="Net sales per bill" value={money(confirmedLive.basket)} info={<FinancialBreakdown rows={[["Net sales", money(confirmedLive.revenue)], ["Completed bills", String(confirmedLive.bills)], ["Average basket", money(confirmedLive.basket)]]}><p>Net sales ÷ completed bills for the selected dates.</p></FinancialBreakdown>} />}
            </HomeCards>}
        {confirmedLive && storeGroups(totalStores).length>1 && <HomeCards label="Cluster collections" key={"clusters"+cardScope} location
          detail={id=>{
            const group=storeGroups(totalStores).find(g=>g.id===id);
            if(!group)return null;
            const ids=group.stores.map(store=>store.id);
            return <HomeCardBreakdown ids={ids} cluster sales={confirmedLive.feed} period={periodLabel(period)}
              focus={ids.length<totalStores.length ? ()=>setPicked(ids) : undefined}/>;
          }}>
          {storeGroups(totalStores).map(group=>{
            const totals=group.stores.reduce((sum,store)=>{
              const row=locationSales.get(canonicalBranchId(store.id));
              return {bills:sum.bills+(row?.bills??0),collected:sum.collected+(row?.collected??0)};
            },{bills:0,collected:0});
            if(!positiveHomeAmount(totals.collected))return null;
            return <div key={group.id} data-home-id={group.id} aria-label={group.label} className="rounded-xl border bg-card p-4">
              <p className="text-sm text-muted-foreground">{group.label}</p>
              <b className="numeric text-xl">{money(totals.collected)}</b>
              <p className="text-xs text-muted-foreground">{group.stores.length} {group.stores.length===1?"shop":"shops"} · {totals.bills} {totals.bills===1?"bill":"bills"} · {periodLabel(period)}</p>
            </div>
          })}
        </HomeCards>}
        {confirmedShops && <HomeCards label="Shop summaries" location key={"shops"+cardScope}
          detail={!confirmedLive ? undefined : id=>{
            const values=comparisonFinancial.find(v=>sameBranchId(v.id,id));
            return <HomeCardBreakdown period={periodLabel(period)} ids={[id]} sales={confirmedLive.feed}
              net={locationSales.get(canonicalBranchId(id))?.net} profit={showCostMargin && locationSales.get(canonicalBranchId(id))?.included ? values?.profit : undefined}
              focus={totalStores.length>1 ? ()=>setPicked([id]) : undefined}/>;
          }}
          description={storeGroups(totalStores).length===1 && storeGroups(totalStores)[0]?.stores.length===totalStores.length?storeGroups(totalStores)[0]?.label+" · "+totalStores.length+" shops":undefined}>
          {confirmedShops.map((s) => (
            <div key={s.store.id} data-home-id={s.store.id} aria-label={s.store.name} className="min-w-0 rounded-lg border border-border bg-card p-4 [overflow-wrap:anywhere]">
              <p className="truncate text-sm font-medium">{s.store.name}</p>
              {confirmedLive && positiveHomeAmount(locationSales.get(canonicalBranchId(s.store.id))?.collected??0) && <div className="mt-2 home-positive-amount">
                <b className="numeric text-xl">{money(locationSales.get(canonicalBranchId(s.store.id))?.collected??0)}</b>
                <p className="mt-1 text-xs text-muted-foreground">{(locationSales.get(canonicalBranchId(s.store.id))?.bills??0)===1?"1 bill":(locationSales.get(canonicalBranchId(s.store.id))?.bills??0)+" bills"}
                  {showCostMargin && <> · {locationSales.get(canonicalBranchId(s.store.id))?.included
                    ? money(profitsByShop.get(canonicalBranchId(s.store.id))??0)+" profit" : "Profit unavailable"}</>}
                </p>
              </div>}
              <details className="mt-2">
                <summary className="cursor-pointer text-xs text-muted-foreground">Shop details · {s.store.code}</summary>
                {showMoney && (
                  <Badge variant={s.shift ? "secondary" : "destructive"}>
                    {s.shift ? "Current shift open" : "Current shift closed"}
                  </Badge>
                )}
              <p className="numeric mt-3 min-w-0 text-xl font-semibold [overflow-wrap:anywhere]">
                {showMoney && s.totals ? money(s.totals.revenue) : "—"}
              </p>
              {showMoney && <p className="text-xs text-muted-foreground">Net sales before adjustments to date · through {today}{s.totals && <FinancialInfoTip label={`${s.store.name} net sales to date`}><FinancialBreakdown rows={[["Net sales to date", money(s.totals.revenue)]]}><p>Sales after discounts, excluding tax and before saved receipt adjustments, through {today}. Refunded bills are excluded. This summary does not include individual bill deductions.</p></FinancialBreakdown></FinancialInfoTip>}</p>}
              {showCostMargin && showMoney && <p className="mt-1 text-sm">Legacy profit to date · purchase cost before rounding <span className="numeric font-semibold">{s.totals ? money(s.totals.profit) : "—"}</span>{s.totals && <FinancialInfoTip label={`${s.store.name} gross profit to date`}><FinancialBreakdown rows={[["Net sales to date", money(s.totals.revenue)], ["Gross profit to date", money(s.totals.profit)]]}><p>Legacy totals may include missing costs as zero. The period comparison above uses only fully costed bills after rounding.</p></FinancialBreakdown></FinancialInfoTip>}</p>}
              <p className="text-xs text-muted-foreground">
                {showMoney ? (
                  <>
                    {s.totals ? `${s.totals.bills} bills to date` : "Shop totals unavailable"}
                    {!s.stockVisible ? " · Private stock" : !inventoryReady ? (loadPhase === "failed" ? " · Stock unavailable" : " · Stock loading…") : !showCostMargin ? " · Stock value restricted" : Math.abs(s.stockValue) >= 0.005 ? " · active stock cost " + money(s.stockValue) : null}
                  </>
                ) : (
                  "Stock quantities only"
                )}
              </p>
              {s.stockVisible && inventoryReady && s.low > 0 && (
                <p className="mt-1 text-xs text-warning">{s.low} below reorder level</p>
              )}
              </details>
            </div>
          ))}
        </HomeCards>}

        {isAdmin && (
          <section aria-label={"Sales performance · "+scopeLabel} className="min-w-0 space-y-3">
            {graphFrame && <ShopComparisonCharts monthlyHistory={monthlyGraph} controls={controls} rows={comparisonDays} collections={comparisonFeed} directory={stores}
              home={{period,stores,receipts:confirmedLive?.feed}}
              selectedIds={periodStoreIds} showProfit={showChartProfit}
              range={graphFrame.range} requestedRange={{from,to}}
              transactionHours={comparisonHours} profitHours={comparisonHours} financialRows={comparisonFinancial}
              billAction={confirmedLive && <HomeBills sales={confirmedLive.feed} label={periodLabel(period)}/>} scopeLabel={scopeLabel} />}

          {confirmedLive && <details className="hg-more">
            <summary>Receipt history · {confirmedLive.bills} {confirmedLive.bills===1?"bill":"bills"}</summary>
            <p className="text-xs text-muted-foreground">{periodLabel(period)} · Completed bills only</p>


            {confirmedLive && <div className="overflow-auto rounded-md border border-border bg-card">
              <Table tableId="routes/all-shops#1">
                <TableHeader>
                  <TableRow>
                    <TableHead>Time</TableHead>
                    <TableHead>Branch</TableHead>
                    <TableHead>Bill</TableHead>
                    <TableHead>Cashier</TableHead>
                    <TableHead className="text-right">Collected</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {billPager.pageItems.map((s) => (
                    <TableRow key={s.id}>
                      <TableCell className="numeric text-xs">
                        {posDisplayDateTime(new Date(s.createdAt))}
                      </TableCell>
                      <TableCell className="text-xs">
                        {stores.find((x) => x.id === s.storeId)?.name ?? "—"}
                      </TableCell>
                      <TableCell data-sort-value={s.receiptNo}>
                        <ReportReceiptLink sale={s} />
                      </TableCell>
                      <TableCell className="text-xs">{s.cashier}</TableCell>
                      <TableCell className="numeric text-right font-medium">
                        {money(s.total)}
                      </TableCell>
                    </TableRow>
                  ))}
                  {!confirmedLive.feed.length && (
                    <TableRow>
                      <TableCell
                        colSpan={5}
                        className="py-6 text-center text-sm text-muted-foreground"
                      >
                        No bills in the selected dates.
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
              <TablePagination
                {...billPager}
                label="bills"
                onPage={billPager.setPage}
                onPageSize={billPager.setPageSize}
              />
            </div>}
          </details>}
          </section>
        )}
        </HomeSalesView>
        </div>
        </div>
      </div>
    </AppShell>
  );
}

function Kpi({ label, value, info, hint }: { label: string; value: ReactNode; info?: ReactNode; hint?:string }) {
  return (
    <div className="summary-card rounded-lg border border-border bg-card p-4">
      <div className="flex items-center justify-between gap-1"><p className="text-xs text-muted-foreground" title={label}>{label === "Average basket · net sales" ? "Average basket" : label}</p>{info && <FinancialInfoTip label={label}>{info}</FinancialInfoTip>}</div>
      <p className="numeric mt-1 min-w-0 text-xl font-semibold [overflow-wrap:anywhere]">{value}</p>
      {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}
