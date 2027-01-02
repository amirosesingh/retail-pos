import { SalesView } from "@/platforms/web/components/pos/SalesView";
import { useSalesView } from "@/platforms/web/components/pos/use-sales-view";
import { HomeSalesView } from "@/platforms/web/components/pos/HomeSalesView";
import { chartShowsProfit, firstCosts, hasHomeProfitCard, profitReport } from "@/lib/profit-report";
import { GrossProfitCard, ProfitCoverage } from "@/platforms/web/components/pos/ProfitBasisControl";
import { TradingTooltip, TradingChartCard } from "@/platforms/web/components/pos/TradingChartLayout";
import { HomePeriod } from "@/platforms/web/components/pos/HomePeriod";
import { periodLabel } from "@/lib/home-trading";
import { HomeBills } from "@/platforms/web/components/pos/HomeBills";
import { HomeStockByShop } from "@/platforms/web/components/pos/HomeStockByShop";
import { HomeCardBreakdown } from "@/platforms/web/components/pos/HomeCardBreakdown";
import { HomeCards, HomeLocations } from "@/platforms/web/components/pos/HomeCards";
import { positiveHomeAmount as hasMoney, monthToDate, homeStores, wholeDays, withinPeriod } from "@/lib/home-trading";
import { useReportSales } from "@/lib/use-report-sales";
import { useHomeMonthlyGraph } from "@/lib/use-home-monthly-graph";
import { useVisibility } from "@/lib/ui-visibility";
import { timedBoard } from "@/lib/home-timed-board";
import { useConfirmedPresentation } from "@/lib/use-confirmed-presentation";
import { HomePending } from "@/components/shared/HomePending";
import { dashboardPageStores } from "@/lib/dashboard-scope";
import { ShopComparisonCharts } from "@/platforms/web/components/pos/ShopComparisonCharts";
import { comparisonShopSeries, comparisonHeaderHours } from "@/lib/shop-comparison";
import { useHomeFilters } from "@/platforms/web/components/pos/use-home-filters";
import { HomeShortcuts } from "@/platforms/web/components/pos/HomeShortcuts";
import { FinancialBreakdown, GrossProfitInfo } from "@/platforms/web/components/pos/FinancialInfo";
import { SummaryCardRail } from "@/platforms/web/components/pos/SummaryCardRail";
import { PAGE_DATA_CACHE, pageDataScope } from "@/lib/page-data-cache";
import { effectiveTimeZone } from "@/lib/time-zone";
import { effectiveDatabaseMode } from "@/core/local-db/db-mode";
import { branchChartColor, ANALYTICS_COLORS } from "@/lib/analytics-design";
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FolderOpen, Package, X } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from "recharts";
import { AppShell } from "@/platforms/web/components/pos/AppShell";
import { Button } from "@/components/ui/button";
import { StatCard } from "@/platforms/web/components/pos/report-kit";
import { isoDay } from "@/lib/report-date-range";
import { money, usePos } from "@/lib/pos-store";
import { useAuth } from "@/lib/pos-auth";
import { AnalyticsErrorPanel } from "@/platforms/web/components/pos/AnalyticsErrorPanel";
import {
  fetchBoard,
  boardTradingPeriods,
  shopSlices,
  topCategories,
  topItems,
  type ItemDayRow,
} from "@/lib/analytics-board";
import { canonicalBranchId } from "@/lib/branch-id";

export const Route = createFileRoute("/analytics")({
  head: () => ({
    meta: [
      { title: "Live Business Board — every shop combined" },
      {
        name: "description",
        content:
          "One live board for the whole group: category performance with item drilldown, revenue share, margin, and every ringgit given away in discounts, coupons and free items.",
      },
      { property: "og:title", content: "Live Business Board — every shop combined" },
      {
        property: "og:description",
        content:
          "Category performance, item drilldown, revenue share, margin and giveaways for every shop.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: LiveBoard,
});

function LiveBoard() {
  const { allStores: directoryStores, currentStore, state, ready: inventoryReady } = usePos();
  const {visibleRoute}=useVisibility();
  const { can, isAdmin, user, terminalStoreId, canSwitchStores } = useAuth();
  const stores = useMemo(() => dashboardPageStores(directoryStores, currentStore.id, terminalStoreId, user?.storeId, canSwitchStores, "company"),
  [directoryStores, terminalStoreId, user?.storeId, currentStore.id, canSwitchStores]);
  const allStores = stores;
  const shopColors = useMemo(() => new Map(comparisonShopSeries(allStores).map(shop => [shop.id, shop.color])), [allStores]);
  const salesView = useSalesView();
  const {picked,setPicked,selectedPeriod,setPeriod,controls,switchTab,pricing}=useHomeFilters("/analytics",currentStore.id);
  const selectedStores=useMemo(()=>homeStores(stores,picked),[stores,picked]);
  const storeIds=useMemo(()=>selectedStores.map(store=>store.id),[selectedStores]);
  const allowed = isAdmin || can("can_view_sales_reports");
  const showCostMargin = isAdmin || can("can_view_cost_margin");

  const today=isoDay(new Date());
  const period=useMemo(()=>selectedPeriod??monthToDate(today),[selectedPeriod,today]);
  const {from,to}=period;
  // A daily aggregate cannot establish which bills have complete costs.
  // Both views reuse the same authorized receipt window with no read on toggle.
  const allowDetails = allowed && !!visibleRoute?.("/receipts");
  const view = allowDetails ? salesView : {...salesView,staff:undefined,mode:"all" as const};
  const localBoard = effectiveDatabaseMode() === "local";
  const timed = (!!user && allowDetails && showCostMargin) || !wholeDays(period);
  const [inspect,setInspect]=useState(false);
  const loadDetails=allowed && (timed || (allowDetails && (inspect || view.mode!=="all"))) && storeIds.length>0;
  const detail=useReportSales(state.sales,storeIds,from,to,loadDetails);
  const selectedBills=useMemo(()=>withinPeriod(detail.sales,period).filter(s=>!s.refunded),[detail.sales,period]);
  const complete=loadDetails && inventoryReady && !detail.loading && !detail.error;
  const [topBy, setTopBy] = useState<"revenue" | "units">("revenue");
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ["analytics-board", pageDataScope(user), currentStore.id, storeIds.slice().sort().join("|"), effectiveTimeZone(), from, to, showCostMargin],
    queryFn: () => fetchBoard(from, to, storeIds, { includeHourlyProfit: showCostMargin }),
    enabled: allowed && view.mode==="all" && !timed && storeIds.length > 0,
    networkMode: localBoard ? "always" : "online",
    meta: {
      liveRefresh: { storeIds, salesHints: true, ...(localBoard && { allowOffline: true }) },
      tables: [
        "sales",
        "sale_items",
        "payment_transactions",
        "products",
        "product_categories",
        "stores",
      ],
    },
    ...PAGE_DATA_CACHE,
    refetchOnWindowFocus: false, refetchOnReconnect: false,
  });

  const filter = useMemo(
    () => {
      const eligible = new Set(storeIds.map(canonicalBranchId));
      const selected = picked.map(canonicalBranchId).filter(id => eligible.has(id));
      return selected.length ? new Set(selected) : undefined;
    },
    [picked, storeIds],
  );
  const evidence = useMemo(() => showCostMargin ? firstCosts(state.products) : undefined, [state.products, showCostMargin]);
  const rules = state.settings?.integrations?.totalUnitCost;
  const monthlyGraph = useHomeMonthlyGraph({grouping:controls.grouping,period,expandDefault:!selectedPeriod,enabled:allowed,storeIds,stores:selectedStores,seed:state.sales,products:state.products,ready:inventoryReady,showCost:showCostMargin,details:allowDetails||timed,basis:pricing.basis,rules});
  const report = useMemo(() => profitReport(selectedBills, pricing.basis, rules, evidence),
    [selectedBills, pricing.basis, rules, evidence]);
  const data=useMemo(()=>timed?(complete?timedBoard(selectedBills,state.products,selectedStores,showCostMargin,report.costed):undefined):query.data,
    [timed,complete,selectedBills,state.products,selectedStores,showCostMargin,report,query.data]);
  const loading=timed?detail.loading||!inventoryReady:query.isLoading;
  const failed=timed?!!detail.error:query.isError;
  const collected=useMemo(()=>data?.bills.reduce((sum,b)=>sum+b.total,0)??0,[data]);
  const nameOf = useCallback(
    (id: string) => {
      const canonicalId = canonicalBranchId(id);
      return (
        data?.storeNames[canonicalId] ??
        allStores.find((s) => canonicalBranchId(s.id) === canonicalId || s.code === id)?.name ??
        (id ? "Archived or unavailable shop" : "Unassigned shop")
      );
    },
    [allStores, data?.storeNames],
  );

  const shops = useMemo(
    () => (data ? shopSlices(data, nameOf, filter) : []),
    [data, nameOf, filter],
  );

  const itemRows: ItemDayRow[] = useMemo(
    () => (data ? data.itemDays.filter((r) => !filter || filter.has(r.store_id ?? "")) : []),
    [data, filter],
  );

  const combinedCategories = useMemo(() => topCategories(itemRows, topBy, 10), [itemRows, topBy]);
  const categoryShops = useMemo(() => {
    const ids = new Set(itemRows.map(row => row.store_id ?? ""));
    return shops.filter(shop => ids.has(shop.storeId));
  }, [shops, itemRows]);
  const categoryItems = useMemo(
    () =>
      selectedCategory
        ? topItems(
            itemRows.filter((row) => row.product_category === selectedCategory),
            topBy,
            12,
            false,
          )
        : [],
    [itemRows, selectedCategory, topBy],
  );
  const totals = useMemo(() => {
    const revenue = shops.reduce((a, s) => a + s.revenue, 0);
    const cost = shops.reduce((a, s) => a + s.cost, 0);
    const profit = shops.reduce((a, s) => a + s.profit, 0);
    const covered = profit + cost;
    const bills = shops.reduce((a, s) => a + s.bills, 0);
    const given = shops.reduce((a, s) => a + s.givenAway, 0);
    const { days, months } = boardTradingPeriods(data?.storeDays ?? [], filter);
    return {
      revenue,
      cost,
      profit, covered,
      marginPct: covered > 0 ? profit / covered * 100 : 0,
      bills,
      basket: bills ? revenue / bills : 0,
      given,
      itemDiscount: shops.reduce((sum, shop) => sum + shop.itemDiscount, 0),
      billDiscount: shops.reduce((sum, shop) => sum + shop.billDiscount, 0),
      coupon: shops.reduce((sum, shop) => sum + shop.coupon, 0),
      unpricedGifts: shops.reduce((sum, shop) => sum + (shop.unpricedGifts ?? 0), 0),
      focValue: shops.reduce((sum, shop) => sum + shop.focValue, 0),
      perDay: revenue / days,
      perMonth: revenue / months,
      days,
      months,
    };
  }, [shops, filter, data]);

  const empty = !!data && shops.length === 0;
  const giveawayInfo = <FinancialBreakdown rows={[
    ["Item discounts", money(totals.itemDiscount)],
    ["Bill discounts", money(totals.billDiscount)],
    ["Coupons", money(totals.coupon)],
    ["Recorded free-item value", money(totals.focValue)],
    ["Total given away", money(totals.given)],
  ]}><p>Already reflected in revenue. Do not deduct these values again; free-item value is not cash received.</p></FinancialBreakdown>;
  const summaryCards = [
    hasMoney(collected) && <StatCard key="collected" label="Sales collected" value={money(collected)} hint="Final bill totals" />,
    showCostMargin && (timed
      ? hasHomeProfitCard(report) &&
        <GrossProfitCard key="profit" label="Gross profit" {...pricing} report={report} showMargin />
      : hasMoney(totals.profit) && <StatCard key="profit" label="Gross profit" value={money(totals.profit)}
        hint={`${totals.marginPct.toFixed(1)}% margin`}
        info={<GrossProfitInfo revenue={totals.covered} cost={totals.cost} profit={totals.profit} marginPct={totals.marginPct} />} />),
    hasMoney(totals.revenue) && <StatCard key="revenue" label="Net sales" value={money(totals.revenue)} hint={totals.bills + (totals.bills === 1 ? " bill" : " bills")} info={<FinancialBreakdown rows={[["Net revenue", money(totals.revenue)]]}>
      <p>Completed sales after discounts, excluding tax {timed ? "and including receipt rounding" : "and before saved receipt adjustments"}. Refunded bills are excluded.</p>
      {giveawayInfo}
      <p>This summary does not contain original bill subtotals or separate tax and rounding amounts.</p>
    </FinancialBreakdown>} />,
    totals.unpricedGifts > 0 && <StatCard key="gift-units" label="Free units without a saved value" value={String(totals.unpricedGifts)} hint="Excluded from giveaway value" />,
    hasMoney(totals.given) && <StatCard key="given" label="Given away" value={money(totals.given)} hint="Discounts, coupons, free items" info={giveawayInfo} />,
    hasMoney(totals.basket) && <StatCard key="basket" label="Avg basket" value={money(totals.basket)} hint="Per bill" info={<FinancialBreakdown rows={[["Net revenue", money(totals.revenue)], ["Completed bills", String(totals.bills)], ["Average basket", money(totals.basket)]]}><p>Net revenue ÷ completed bills for these shops and dates.</p></FinancialBreakdown>} />,
    hasMoney(totals.perDay) && <StatCard key="day" label="Avg / day" value={money(totals.perDay)} hint={`${totals.days} trading ${totals.days === 1 ? "day" : "days"}`} info={<FinancialBreakdown rows={[["Net revenue", money(totals.revenue)], ["Trading days", String(totals.days)], ["Average per day", money(totals.perDay)]]}><p>Net revenue ÷ trading days represented in this report.</p></FinancialBreakdown>} />,
    hasMoney(totals.perMonth) && <StatCard key="month" label="Avg / month" value={money(totals.perMonth)} hint="Across the range" info={<FinancialBreakdown rows={[["Net revenue", money(totals.revenue)], ["Trading months", String(totals.months)], ["Average per month", money(totals.perMonth)]]}><p>Net revenue ÷ trading months represented in this report.</p></FinancialBreakdown>} />,
    !hasMoney(totals.revenue) && totals.bills > 0 && <StatCard key="bills" label="Bills" value={String(totals.bills)} hint="Completed bills" />,
  ].filter(Boolean);
  const confirmedCards = useConfirmedPresentation(allowed ? JSON.stringify([pageDataScope(user), storeIds, period, effectiveTimeZone(), filter ? [...filter].sort() : null, showCostMargin, timed, pricing.basis]) : null,
    summaryCards, !!data && !loading && !failed);

  const confirmedBoard = useConfirmedPresentation(allowed && storeIds.length > 0
    ? JSON.stringify([pageDataScope(user), storeIds, period, effectiveTimeZone(), filter ? [...filter].sort() : null, showCostMargin, timed, pricing.basis]) : null,
    data, !!data && !loading && !failed);
  const cardScope = allowed&&storeIds.length>0?JSON.stringify([pageDataScope(user),storeIds,effectiveTimeZone(),period.start,period.end,filter?[...filter].sort():null,showCostMargin,timed]):null;
  const graphAuthority = cardScope ? JSON.stringify([cardScope, pricing.basis]) : null;
  const graphPayload=useMemo(()=>confirmedBoard?{board:confirmedBoard,coverage:report,shops:shopSlices(confirmedBoard,nameOf,filter),range:{from,to}}:null,[confirmedBoard,report,nameOf,filter,from,to]);
  const graphFrame=useConfirmedPresentation(graphAuthority,graphPayload,!!confirmedBoard);
  const transactionHours = useMemo(() => comparisonHeaderHours(graphFrame?.board.bills ?? []), [graphFrame]);
  const showChartProfit = timed ? chartShowsProfit(showCostMargin, graphFrame?.coverage) : showCostMargin;
  const graphFinancial = useMemo(() => graphFrame?.shops.map(shop => ({
    ...shop, id: shop.storeId, revenue: showChartProfit ? shop.cost + shop.profit : shop.revenue,
  })) ?? [], [graphFrame, showChartProfit]);
  const shareByShop=useMemo(()=>new Map(graphFrame?.shops.map(s=>[canonicalBranchId(s.storeId),s])??[]),[graphFrame]);

  if (!allowed) {
    return (
      <AppShell>
        <div className="p-6">
          <p className="text-sm text-muted-foreground">
            You do not have permission to view sales reporting.
          </p>
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell>
      <div className="pos-page-container home-overview">
        <HomeShortcuts page="/analytics" onSwitch={switchTab} />
        <div className="home-frame">
        <div className="home-panel">
        <h1 className="home-page-name">Live Business Board</h1>
        <header className="home-tools min-w-0">
          {data?.localOnly && <p className="text-xs text-muted-foreground">This terminal shows its own branch. Open the web app for all shops.</p>}
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {view.staff && <SalesView {...view}/>}
            <HomePeriod today={today} value={selectedPeriod} onChange={p=>{setPeriod(p);setInspect(false);setSelectedCategory(null)}}/>
            <HomeLocations stores={stores} picked={picked} onChange={ids=>{setPicked(ids);setInspect(false);setSelectedCategory(null)}}/>
            <HomeStockByShop selected={selectedStores} />
          </div>
        </header>
        <HomeSalesView view={view} period={period} locations={selectedStores} history={detail} pricing={pricing}>

        {loadDetails && detail.error && (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
            {detail.error}
            <Button size="sm" variant="outline" disabled={detail.refreshing} onClick={detail.refresh}>Retry</Button>
          </div>
        )}
        {!timed && query.isError && (
          <AnalyticsErrorPanel error={query.error} onRetry={() => void query.refetch()} />
        )}

        {failed && confirmedCards && <p role="status" className="text-xs text-muted-foreground">Showing last confirmed summary; the refresh did not complete.</p>}
        {showCostMargin && timed && complete && <ProfitCoverage report={report} />}
        {showCostMargin && !timed && totals.bills > 0 && <p className="text-xs text-muted-foreground">
          Legacy purchase-cost summary before rounding. Receipt access is required to verify costs.
        </p>}
        {!!confirmedCards?.length && <HomeCards label="Business totals" key={cardScope}
          onDetail={()=>{if(allowDetails)setInspect(true)}}
          detail={title=>title==="Sales collected" || title==="Bills" ?
            <HomeCardBreakdown period={periodLabel(period)} net={graphFrame?.shops.reduce((sum,shop)=>sum+shop.revenue,0)}
              sales={allowDetails && complete ? selectedBills : undefined} pending={allowDetails && detail.loading}/> : null}>
          {confirmedCards}
        </HomeCards>}
        {confirmedBoard && graphFrame && !empty && !!graphFrame.shops.length && <HomeCards label="Revenue share" location key={"share"+cardScope}
          onDetail={()=>{if(allowDetails)setInspect(true)}}
          detail={id=>{
            const shop=shareByShop.get(canonicalBranchId(id));
            return <HomeCardBreakdown period={periodLabel(period)} ids={[id]}
              net={shop?.revenue ?? 0} profit={showCostMargin && shop && (!timed || shop.cost > 0 || shop.profit + shop.cost !== 0) ? shop.profit : undefined}
              sales={allowDetails && complete ? selectedBills : undefined} pending={allowDetails && detail.loading}
              focus={selectedStores.length>1 ? ()=>{setInspect(false);setPicked([id]);setSelectedCategory(null)} : undefined}/>;
          }}>
          {selectedStores.map(store=>{
            const id=canonicalBranchId(store.id);
            const shop=shareByShop.get(id);
            if(!shop || !hasMoney(shop.revenue) || shop.sharePct < 0.05)return null;
            return <div key={id} aria-label={store.name} data-home-id={store.id} className="p-4">
              <p className="truncate text-sm font-medium">{store.name}</p>
              <b className="mt-2 block text-xl tabular-nums">{(shop?.sharePct??0).toFixed(1)}%</b>
              <p className="mt-1 text-xs text-muted-foreground">{money(shop?.revenue??0)} net sales</p>
            </div>;
          })}
        </HomeCards>}


        {loading && <HomePending label="Loading live figures…" refreshing={!!confirmedBoard} />}

            {graphFrame && <ShopComparisonCharts monthlyHistory={monthlyGraph} controls={controls} rows={graphFrame.board.storeDays} collections={graphFrame.board.bills} directory={allStores}
              home={{period,stores:allStores,receipts:allowDetails&&complete?selectedBills:undefined,
                loadReceipts:allowDetails?()=>setInspect(true):undefined,receiptError:detail.error||undefined}}
              selectedIds={filter ? [...filter] : storeIds} showProfit={showChartProfit}
              range={graphFrame.range} requestedRange={{from,to}}
              billAction={allowDetails && complete?<HomeBills sales={selectedBills} label={periodLabel(period)}/>:undefined}
              transactionHours={transactionHours} profitHours={graphFrame.board.hourlyRows ?? null}
              hourlyError={showCostMargin && !graphFrame.board.hourlyRows ? (graphFrame.board.hourlyIssue ?? "A verified hourly cost report has not loaded.") : undefined}
              financialRows={graphFinancial}
              scopeLabel={filter ? "Selected authorized shops" : "All authorized company shops"}>
              {graphFrame.shops.length > 1 && graphFrame.shops.some(shop => Math.abs(shop.revenue) >= 0.005) && <TradingChartCard title="Revenue share by shop" description="Net revenue share for the selected authorized shops and dates.">
                <ResponsiveContainer width="100%" height="100%"><PieChart><Pie data={graphFrame.shops} dataKey="revenue" nameKey="name" innerRadius="48%" outerRadius="78%" paddingAngle={2} cornerRadius={4}>
                  {graphFrame.shops.map(shop => <Cell key={shop.storeId} fill={shopColors.get(canonicalBranchId(shop.storeId)) ?? branchChartColor(shop.storeId)} />)}
                </Pie><TradingTooltip formatter={value => money(Number(value ?? 0))} /><Legend /></PieChart></ResponsiveContainer>
              </TradingChartCard>}
              {graphFrame.shops.some(shop => Math.abs(shop.givenAway) >= 0.005) && <TradingChartCard title="Where the money went" description="Discounts, coupons and free-item value are already reflected in revenue.">
                <ResponsiveContainer width="100%" height="100%"><BarChart data={graphFrame.shops} barCategoryGap="30%">
                  <CartesianGrid strokeDasharray="3 3" vertical={false} /><XAxis dataKey="name" fontSize={11} /><YAxis fontSize={11} width={58} />
                  <TradingTooltip formatter={value => money(Number(value ?? 0))} /><Legend />
                  {showCostMargin && <Bar dataKey="profit" stackId="giveaway" name="Kept as profit" fill="var(--analytics-profit)" isAnimationActive={false} radius={4} />}
                  <Bar dataKey="itemDiscount" stackId="giveaway" name="Item discounts" fill="var(--analytics-revenue)" isAnimationActive={false} radius={4} />
                  <Bar dataKey="billDiscount" stackId="giveaway" name="Bill discounts" fill="var(--analytics-cost)" isAnimationActive={false} radius={4} />
                  <Bar dataKey="coupon" stackId="giveaway" name="Coupons" fill="var(--analytics-discount)" isAnimationActive={false} radius={4} />
                  <Bar dataKey="focValue" stackId="giveaway" name="Free items" fill="var(--analytics-margin)" isAnimationActive={false} radius={4} />
                </BarChart></ResponsiveContainer>
              </TradingChartCard>}
            </ShopComparisonCharts>}

        {confirmedBoard && !empty && (combinedCategories.length>0||categoryShops.length>0) && (
          <details className="hg-more"><summary>Category performance</summary>

            {combinedCategories.length > 0 && <div className="min-w-0">
              <section className="min-w-0 rounded-lg border border-border p-4 xl:col-span-7 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2 motion-safe:duration-300">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold">Top categories — all shops combined</h2>
                  <div className="flex gap-1">
                    <Button
                      size="sm"
                      variant={topBy === "revenue" ? "default" : "outline"}
                      onClick={() => setTopBy("revenue")}
                    >
                      Revenue
                    </Button>
                    <Button
                      size="sm"
                      variant={topBy === "units" ? "default" : "outline"}
                      onClick={() => setTopBy("units")}
                    >
                      Units
                    </Button>
                  </div>
                </div>
                <h2 className="mb-3 text-sm font-semibold">Categories</h2>
                <SummaryCardRail label="Categories" desktopBehavior="finite-carousel">
                  {combinedCategories.map((category) => (
                    <button
                      key={category.name}
                      type="button"
                      onClick={() => setSelectedCategory(category.name)}
                      className={`group flex min-h-24 w-full min-w-0 items-center gap-3 rounded-lg border p-3 text-left transition-[border-color,background-color,transform] hover:-translate-y-0.5 hover:border-primary/60 ${
                        selectedCategory === category.name
                          ? "border-primary bg-primary/10"
                          : "border-border bg-card"
                      }`}
                    >
                      <span
                        className="grid size-9 shrink-0 place-items-center rounded-lg text-white"
                        style={{ background: branchChartColor("category:" + category.name) }}
                      >
                        <FolderOpen className="size-4" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{category.name}</span>
                        <span className="block text-[11px] text-muted-foreground">
                          {category.itemCount} item{category.itemCount === 1 ? "" : "s"} ·{" "}
                          {topBy === "revenue"
                            ? money(category.revenue)
                            : `${category.units} units`}
                        </span>
                      </span>
                    </button>
                  ))}
                </SummaryCardRail>
              </section>


            </div>}

            {selectedCategory && categoryItems.length > 0 && (
              <TradingChartCard title={<span className="flex items-center gap-2"><Package className="size-4 text-primary" />Items in {selectedCategory}</span>}
                description="Category opened · all matching items remain available by scrolling."
                controls={<Button size="sm" variant="ghost" onClick={() => setSelectedCategory(null)}><X className="size-4" /> Close items</Button>}>
                <div className="trading-chart-scroll h-full overflow-y-auto overscroll-contain" tabIndex={0} aria-label={`Items in ${selectedCategory}`}>
                {categoryItems.length ? (
                  <ResponsiveContainer
                    width="100%"
                    height={Math.max(224, categoryItems.length * 30)}
                  >
                    <BarChart
                      data={categoryItems}
                      layout="vertical"
                      margin={{ left: 12, right: 20 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" horizontal={false} />
                      <XAxis type="number" fontSize={11} />
                      <YAxis type="category" dataKey="name" width={130} fontSize={11} />
                      <TradingTooltip
                        formatter={(value) =>
                          topBy === "revenue"
                            ? money(Number(value ?? 0))
                            : `${Number(value ?? 0)} units`
                        }
                      />
                      <Bar dataKey={topBy} fill="var(--pos-pay)" radius={[0, 5, 5, 0]} isAnimationActive={false} />
                    </BarChart>
                  </ResponsiveContainer>
                ) : (
                  <p className="py-8 text-center text-sm text-muted-foreground">
                    No items were sold in this category for the selected range.
                  </p>
                )}
                </div>
              </TradingChartCard>
            )}

            {categoryShops.length > 0 && <section className="rounded-lg border border-border p-4 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2 motion-safe:duration-300">
              <h2 className="mb-3 text-sm font-semibold">Top categories per shop</h2>
              <SummaryCardRail label="Top categories per shop" desktopBehavior="finite-carousel">
                  {categoryShops.map((shop) => {
                    const rows = topCategories(
                      itemRows.filter((r) => (r.store_id ?? "") === shop.storeId),
                      topBy,
                      5,
                    );
                    return (
                      <div
                        key={shop.storeId}
                        className="min-h-72 rounded-md border border-border p-3"
                      >
                        <p className="truncate text-sm font-semibold" title={shop.name}>
                          {shop.name}
                        </p>
                        <p className="mb-1 text-[11px] text-muted-foreground">
                          {money(shop.revenue)} · {shop.sharePct.toFixed(1)}% of group
                        </p>
                        <div className="mt-3 space-y-1.5">
                          {rows.map((category) => (
                            <button
                              key={category.name}
                              type="button"
                              onClick={() => setSelectedCategory(category.name)}
                              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-muted"
                            >
                              <span
                                className="size-2.5 shrink-0 rounded-full"
                                style={{ background: branchChartColor("category:" + category.name) }}
                              />
                              <span className="min-w-0 flex-1 truncate">{category.name}</span>
                              <span className="numeric shrink-0 text-muted-foreground">
                                {topBy === "revenue" ? money(category.revenue) : category.units}
                              </span>
                            </button>
                          ))}
                          {!rows.length && (
                            <p className="py-5 text-center text-xs text-muted-foreground">
                              No category sales
                            </p>
                          )}
                        </div>
                      </div>
                    );
                  })}
              </SummaryCardRail>
            </section>}

          </details>
        )}


        </HomeSalesView>
        </div>
        </div>
      </div>
    </AppShell>
  );
}
