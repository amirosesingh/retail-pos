import { IdentifiedSelect } from "@/components/ui/identified-field";
import { useAuth } from "@/lib/pos-auth";
import { homeReadings, type HomeReportOptions } from "@/lib/home-explorer";
import { HomeTradingPanel } from "./HomeTradingPanel";
import { pageDataScope } from "@/lib/page-data-cache";
import { useChartTransition } from "@/lib/use-chart-transition";
import type { MonthlyChartHistory } from "@/lib/use-home-monthly-graph";
import { Children, useMemo, useState, type ReactNode } from "react";
import { ChartLine, ChartColumn } from "lucide-react";
import { ShopBreakdown } from "./ShopBreakdown";
import { ShopBars } from "./ShopBars";
import { Bar, Cell, BarChart, CartesianGrid, ComposedChart, Line, LineChart, ResponsiveContainer, XAxis, YAxis } from "recharts";
import { money } from "@/lib/pos-store";
import type { StoreDayRow } from "@/lib/analytics-board";
import {collectionDays,type CollectedBill} from "@/lib/home-trading";
import { comparisonGrain, comparisonHourPoints, comparisonPoints, comparisonShopSeries, type ComparisonPoint, type ComparisonShop, type FinancialShopRow, type StoreHourRow } from "@/lib/shop-comparison";
import { canonicalBranchId } from "@/lib/branch-id";
import { ANALYTICS_COLORS, compactChartNumber } from "@/lib/analytics-design";
import { ChartPlotScope, TradingTooltip, ChartPlotStage, TradingChartCard, TradingChartGrid } from "./TradingChartLayout";

const hasValue = (data: readonly ComparisonPoint[], keys: readonly string[]) =>
  data.some(point => keys.some(key => typeof point[key] === "number" && Math.abs(point[key] as number) >= 0.005));

type GraphControls = { grouping: "daily" | "monthly"; kind: "line" | "bar";
  onGroupingChange: (value: "daily" | "monthly") => void; onKindChange: (value: "line" | "bar") => void };

export function TradingGraphControls({ grouping, kind, onGroupingChange, onKindChange }: GraphControls) {
  return <>
    <IdentifiedSelect aria-label="Shop chart grouping" value={grouping} onChange={event => onGroupingChange(event.target.value as "daily" | "monthly")} className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"><option value="daily">Daily</option><option value="monthly">Monthly</option></IdentifiedSelect>
    <div role="group" aria-label="Shop comparison chart" className="inline-flex items-center rounded-full border bg-card p-0.5">
      {(["line","bar"] as const).map(mode=>{
        const Icon=mode==="line"?ChartLine:ChartColumn;
        return <button key={mode} type="button" aria-label={mode==="line"?"Line chart":"Bar chart"} aria-pressed={kind===mode}
          className="grid size-8 place-items-center rounded-full text-muted-foreground aria-pressed:bg-primary/10 aria-pressed:text-primary"
          onClick={()=>onKindChange(mode)}><Icon className="size-4" /></button>
      })}
    </div>
  </>;
}

/** Presentation of already confirmed, authorized rows; controls issue no database reads. */
export function ShopComparisonCharts({ rows: baseRows, directory, selectedIds, showProfit: baseShowProfit, grain = "daily", scopeLabel,
  home: baseHome, billAction, collections: baseCollections, transactionHours: baseHours, profitHours: baseProfitHours, hourlyError: baseHourlyError, financialRows: baseFinancial, range: baseRange, requestedRange, children, childrenFirst = false, controls, showToolbar = true, monthlyHistory }:
  { rows: readonly StoreDayRow[]; directory: readonly ComparisonShop[]; selectedIds: readonly string[];
    showProfit: boolean; grain?: "daily" | "monthly"; scopeLabel: string;
    collections?: readonly CollectedBill[]; billAction?: ReactNode; transactionHours?: readonly StoreHourRow[]; profitHours?: readonly StoreHourRow[] | null;
    home?: HomeReportOptions; hourlyError?: string; financialRows?: readonly FinancialShopRow[]; range?: { from: string; to: string }; children?: ReactNode; childrenFirst?: boolean; controls?: GraphControls; showToolbar?: boolean; requestedRange?: {from:string;to:string}; monthlyHistory?: MonthlyChartHistory }) {
  const [localGrouping, setGrouping] = useState(grain);
  const requestedGrouping = controls?.grouping ?? localGrouping;
  const monthly=baseHome&&requestedGrouping==="monthly"&&monthlyHistory?.requested?monthlyHistory.data:null;
  const home=baseHome&&monthly?{...baseHome,period:monthly.period,receipts:monthly.receipts,loadReceipts:undefined,receiptError:undefined}:baseHome;
  const incomingRows=monthly?.rows??baseRows, collections=monthly?.collections??baseCollections;
  const incomingHours=monthly?.hours??baseHours, incomingProfitHours=monthly?monthly.profitHours:baseProfitHours;
  const incomingFinancial=monthly?.financial??baseFinancial, incomingRange=monthly?.period??baseRange;
  const showProfit=monthly?.showProfit??baseShowProfit, hourlyError=monthly?.hourlyError??baseHourlyError;
  // The existing confirmed daily plot stays mounted while longer history is fetched.
  const dataGrouping=baseHome&&requestedGrouping==="monthly"&&monthlyHistory?.requested&&!monthly?"daily":requestedGrouping;
  const [localKind, setKind] = useState<"line" | "bar">(home?"bar":"line");
  const requestedKind = controls?.kind ?? localKind;
  const [financialView, setFinancialView] = useState<"compare" | "revenue" | "cost" | "profit" | "marginPct">("compare");
  const requestedFinancialView = showProfit ? financialView : "revenue";
  const {user,ready:authReady}=useAuth();
  const authority=authReady&&user?JSON.stringify([pageDataScope(user),selectedIds.slice().sort(),showProfit]):null;
  // The Home plot can change drawing style in place, keeping the chosen date and shop.
  const plotKind=home?"bar":requestedKind;
  const plotMeasure=home?"revenue":requestedFinancialView;
  const target=JSON.stringify([requestedRange??incomingRange,requestedGrouping,plotKind,plotMeasure]);
  const rangeFrom=incomingRange?.from,rangeTo=incomingRange?.to;
  const stableRange=useMemo(()=>rangeFrom!==undefined&&rangeTo!==undefined?{from:rangeFrom,to:rangeTo}:undefined,[rangeFrom,rangeTo]);
  const directorySeries=useMemo(()=>comparisonShopSeries(directory),[directory]);
  const selectedKey=JSON.stringify(selectedIds.map(canonicalBranchId).sort());
  const standaloneCollections=home?undefined:collections;
  const dailyCollections=useMemo(()=>standaloneCollections?collectionDays(standaloneCollections):null,[standaloneCollections]);
  const prepared=useMemo(()=>{
    const selected=new Set<string>(JSON.parse(selectedKey));
    const shown=directorySeries.filter(shop=>selected.has(shop.id));
    const effectiveGrain=comparisonGrain(incomingRows,dataGrouping,stableRange);
    return {shown,effectiveGrain,grouping:dataGrouping,kind:plotKind,financialView:plotMeasure,range:stableRange,
      collected:dailyCollections?comparisonPoints(dailyCollections,directorySeries,[...selected],"revenue",effectiveGrain,stableRange):[],
      revenue:comparisonPoints(incomingRows,directorySeries,[...selected],"revenue",effectiveGrain,stableRange),
      profit:showProfit?comparisonPoints(incomingRows,directorySeries,[...selected],"profit",effectiveGrain,stableRange):[],
      transactions:comparisonHourPoints(incomingHours??[],directorySeries,[...selected],"bills"),
      hourlyProfit:showProfit?comparisonHourPoints(incomingProfitHours??[],directorySeries,[...selected],"profit"):[],
      hasTransactions:!!incomingHours,hasProfitHours:!!incomingProfitHours,
      financial:(incomingFinancial??[]).filter(row=>selected.has(canonicalBranchId(row.id))).map(({id,name,revenue,cost,profit,marginPct})=>({id,name,revenue,cost,profit,marginPct})),
    };
  },[dailyCollections,selectedKey,directorySeries,incomingRows,incomingHours,incomingProfitHours,incomingFinancial,dataGrouping,plotKind,plotMeasure,stableRange,showProfit]);
  // Exact semantic signature of bounded plot DTOs, never raw sales/history.
  const incoming=useMemo(()=>({key:JSON.stringify([stableRange,requestedGrouping,plotKind,plotMeasure]),value:prepared,signature:JSON.stringify(prepared)}),[prepared,stableRange,requestedGrouping,plotKind,plotMeasure]);
  const transitioned=useChartTransition(home?null:authority,target,incoming);
  // Home uses already confirmed data in place; no exit/enter animation or
  // loading replacement on a same-authority grouping or drawing change.
  const transition=home?{data:authority?prepared:null,phase:"ready" as const,stamp:0}:transitioned;
  const source=transition.data??prepared;
  const {revenue,profit,transactions,hourlyProfit,financial,range,grouping,shown,effectiveGrain}=source;
  const kind=home?requestedKind:source.kind;
  const effectiveFinancialView=home?requestedFinancialView:source.financialView;
  const keys=shown.map(shop=>shop.key);
  const [focus,setFocus]=useState<{key:string|null;shop:string}|null>(null);
  const selectedShop=focus?.key===authority?shown.find(s=>s.id===focus.shop):undefined;
  const series=selectedShop?[selectedShop]:shown;
  const palette=new Map(shown.map(s=>[s.id,s.color]));
  const splitTrends=shown.length>1;
  const stage=(plot:ReactNode)=><ChartPlotStage phase={transition.phase} stamp={transition.stamp} previousLabel={transition.data?.range?`${transition.data.range.from} to ${transition.data.range.to}`:undefined}>{plot}</ChartPlotStage>;
  const financialTrend=useMemo(()=>{const profits=new Map(profit.map(point=>[point.label,point]));return revenue.map(point=>({...point,...(showProfit?Object.fromEntries(shown.map(shop=>[`${shop.key}_profit`,profits.get(point.label)?.[shop.key]??0])):{})}));},[profit,revenue,showProfit,shown]);
  const financialVisible = financial.some(row => Math.abs(row.revenue) >= 0.005 ||
    (showProfit && (Math.abs(row.cost) >= 0.005 || Math.abs(row.profit) >= 0.005)));
  const legend = (points: ComparisonPoint[], measure: string, counts = false) => <div className="space-y-1">
    <div className="flex items-center gap-1">
      <ShopBreakdown key={JSON.stringify([authority,measure,range,effectiveGrain])} points={points} shops={shown} measure={measure} counts={counts} period={range} onFocus={shop=>setFocus({key:authority,shop})} />
      {selectedShop && <button type="button" className="min-w-0 truncate rounded-full bg-primary/10 px-2 py-1 text-primary" aria-label="Show all" onClick={()=>setFocus(null)}>Show all · {selectedShop.name} ×</button>}
    </div>
    <ul aria-label="Shop colors" className="shop-series-key flex flex-wrap gap-x-2 gap-y-1">
    {shown.map(shop=><li key={shop.id} className="min-w-0">
      <button type="button" disabled={shown.length===1} aria-pressed={selectedShop?.id===shop.id}
        title={"Focus chart on "+shop.name} className="flex max-w-full min-w-0 items-center gap-1.5 rounded-full px-2 py-1 aria-pressed:bg-muted hover:bg-accent"
        onClick={()=>setFocus(selectedShop?.id===shop.id?null:{key:authority,shop:shop.id})}>
        <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full" style={{backgroundColor:shop.color}}/><span className="truncate">{shop.name}</span>
      </button>
    </li>)}
  </ul></div>;
  const axes = (hourly = false, counts = false) => <><CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
    <XAxis dataKey="label" fontSize={11} minTickGap={24} interval={hourly ? 3 : "preserveStartEnd"} />
    <YAxis fontSize={11} width={58} allowDecimals={!counts} tickFormatter={compactChartNumber} />
    <TradingTooltip formatter={value => counts ? Number(value ?? 0).toLocaleString() : money(Number(value ?? 0))} /></>;
  const plot = (data: ComparisonPoint[], hourly = false, counts = false) =>
    stage(kind === "bar" ?
      <ShopBars data={data} series={series} counts={counts} hourly={hourly} /> :
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data}>{axes(hourly,counts)}{series.map(shop =>
          <Line key={shop.id} type="monotone" dataKey={shop.key} name={shop.name} stroke={shop.color} strokeDasharray={shop.revenueDash} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" dot={data.length===1 || (data.length<=16 && series.length<=3)?{r:2.5}:false} isAnimationActive={false} />)}</LineChart>
    </ResponsiveContainer>);
  const revenueVisible = hasValue(revenue, keys), profitVisible = showProfit && hasValue(profit, keys);
  const transactionsVisible = source.hasTransactions && hasValue(transactions, keys);
  const hourlyProfitVisible = showProfit && source.hasProfitHours && (transactionsVisible || hasValue(hourlyProfit, keys));
  const description = `${scopeLabel} · ${effectiveGrain === "daily" ? "Daily" : "Monthly"}${effectiveGrain !== grouping ? " (long range)" : ""} · net sales exclude tax and rounding`;
  const [more,setMore]=useState(false);
  const homePeriod=home?.period;
  const homeStores=home?.stores;
  const shops=useMemo(()=>{
    const groups = new Map(homeStores?.map(store=>[canonicalBranchId(store.id),store.groupId]));
    return shown.map(shop=>({...shop,groupId:groups.get(shop.id)}));
  },[shown,homeStores]);
  const report=useMemo(()=>homePeriod&&collections&&transition.data&&
      transition.data.range?.from===homePeriod.from&&transition.data.range.to===homePeriod.to&&transition.phase!=="exit"
    ?homeReadings({shown,period:homePeriod,grain:effectiveGrain,collections,revenue,profit,hours:incomingProfitHours,showProfit}):null,
    [homePeriod,collections,transition.data,transition.phase,shown,effectiveGrain,revenue,profit,incomingProfitHours,showProfit]);
  const toolbar=<TradingGraphControls grouping={requestedGrouping} kind={requestedKind}
      onGroupingChange={controls?.onGroupingChange ?? setGrouping} onKindChange={controls?.onKindChange ?? setKind}/>;
  const reports=(
    <TradingChartGrid label={`${scopeLabel} trading graphs`}>
      {childrenFirst && children}
      {!home && hasValue(source.collected,keys) && <TradingChartCard title={effectiveGrain==="daily"?"Daily sales collected":"Monthly sales collected"} description="Final bill totals, including tax and receipt adjustments. Refunded bills are excluded." footer={legend(source.collected,"Sales collected")}>{plot(source.collected)}</TradingChartCard>}
      {!home && splitTrends && revenueVisible && <TradingChartCard title={effectiveGrain==="daily"?"Daily net revenue":"Monthly net revenue"} description="Sales after discounts, before tax and receipt adjustments. Choose a shop below to focus." footer={legend(revenue,"Net revenue")}>{plot(revenue)}</TradingChartCard>}
      {!home && splitTrends && profitVisible && <TradingChartCard title={effectiveGrain==="daily"?"Daily gross profit":"Monthly gross profit"} description="Net revenue less the cost of items sold." footer={legend(profit,"Gross profit")}>{plot(profit)}</TradingChartCard>}
      {!home && !splitTrends && (revenueVisible || profitVisible) && <TradingChartCard title={showProfit ? "Revenue and gross profit" : "Revenue trend"} description={description}
        footer={<ul aria-label="Revenue and profit series" className="flex flex-wrap gap-x-4 gap-y-2">{shown.flatMap(shop => [
          <li key={`${shop.id}:revenue`} className="flex min-w-0 items-center gap-1.5"><span aria-hidden="true" className="size-2.5 shrink-0 rounded-full" style={{backgroundColor:shop.color}} />{shop.name} · Revenue</li>,
          ...(showProfit ? [<li key={`${shop.id}:profit`} className="flex min-w-0 items-center gap-1.5"><span aria-hidden="true" className="size-2.5 shrink-0 rounded-sm" style={{backgroundColor:shop.profitColor}} />{shop.name} · Gross profit</li>] : []),
        ])}</ul>}>
        {stage(<ResponsiveContainer width="100%" height="100%">
          {kind === "bar" ? <BarChart data={financialTrend}>{axes()}{shown.flatMap(shop => [
            <Bar key={`${shop.id}:revenue`} dataKey={shop.key} name={`${shop.name} · Revenue`} fill={shop.color} radius={4} maxBarSize={28} isAnimationActive={false} />,
            ...(showProfit ? [<Bar key={`${shop.id}:profit`} dataKey={`${shop.key}_profit`} name={`${shop.name} · Gross profit`} fill={shop.profitColor} radius={4} maxBarSize={28} isAnimationActive={false} />] : []),
          ])}</BarChart> : <LineChart data={financialTrend}>{axes()}{shown.flatMap(shop => [
            <Line key={`${shop.id}:revenue`} type="monotone" dataKey={shop.key} name={`${shop.name} · Revenue`} stroke={shop.color} strokeDasharray={shop.revenueDash} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" dot={financialTrend.length === 1 ? {r:3} : false} isAnimationActive={false} />,
            ...(showProfit ? [<Line key={`${shop.id}:profit`} type="monotone" dataKey={`${shop.key}_profit`} name={`${shop.name} · Gross profit`} stroke={shop.profitColor} strokeDasharray={shop.profitDash ?? "6 3"} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" dot={financialTrend.length === 1 ? {r:3} : false} isAnimationActive={false} />] : []),
          ])}</LineChart>}
        </ResponsiveContainer>)}
      </TradingChartCard>}
      {financialVisible && <TradingChartCard title="Financial performance by shop" description={showProfit ? "Fully costed bills only. Margin % uses the right axis." : "Net revenue for the selected shops and dates."}
        controls={<IdentifiedSelect aria-label="Financial chart measure" value={requestedFinancialView} onChange={event => setFinancialView(event.target.value as typeof financialView)} className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground">
          {([['compare', 'Compare'], ['revenue', 'Revenue'], ['cost', 'Cost'], ['profit', 'Gross profit'], ['marginPct', 'Margin %']] as const)
            .filter(([value]) => showProfit || value === "revenue").map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </IdentifiedSelect>}
        footer={transition.phase !== "waiting" && showProfit && (effectiveFinancialView === "compare" || effectiveFinancialView === "marginPct") &&
          <ul aria-label="Gross margin by shop" className="flex flex-wrap gap-x-4 gap-y-1">{financial.filter(row => Number.isFinite(row.marginPct)).map(row =>
            <li key={row.id} className="min-w-0 break-words">{row.name} · <span className="numeric whitespace-nowrap">{row.marginPct.toFixed(1)}% margin</span></li>)}</ul>}>
        {stage(<ResponsiveContainer width="100%" height="100%"><ComposedChart data={financial}>
          <CartesianGrid strokeDasharray="3 3" vertical={false} /><XAxis dataKey="name" fontSize={11} minTickGap={20} />
          <YAxis yAxisId="money" width={58} fontSize={11} tickFormatter={compactChartNumber} />
          {showProfit && (effectiveFinancialView === "compare" || effectiveFinancialView === "marginPct") && <YAxis yAxisId="margin" orientation="right" unit="%" width={44} fontSize={11} />}
          <TradingTooltip formatter={(value, name) => name === "Margin %" ? `${Number(value ?? 0).toFixed(1)}%` : money(Number(value ?? 0))} />
          {effectiveFinancialView === "compare" ? <><Bar yAxisId="money" dataKey="cost" stackId="net-revenue" name="Cost" fill={ANALYTICS_COLORS.cost} radius={4} maxBarSize={40} isAnimationActive={false} />
            <Bar yAxisId="money" dataKey="profit" stackId="net-revenue" name="Gross profit" fill={ANALYTICS_COLORS.profit} radius={4} maxBarSize={40} isAnimationActive={false} />
            <Line yAxisId="margin" type="monotone" dataKey="marginPct" name="Margin %" stroke={ANALYTICS_COLORS.margin} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" dot={{ r: 3 }} isAnimationActive={false} /></>
            : effectiveFinancialView === "marginPct" ? <Line yAxisId="margin" type="monotone" dataKey="marginPct" name="Margin %" stroke={ANALYTICS_COLORS.margin} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" dot={{ r: 3 }} isAnimationActive={false} />
              : <Bar yAxisId="money" dataKey={effectiveFinancialView} name={effectiveFinancialView === "profit" ? "Gross profit" : effectiveFinancialView === "cost" ? "Cost" : "Net revenue"}
                fill={effectiveFinancialView === "profit" ? ANALYTICS_COLORS.profit : effectiveFinancialView === "cost" ? ANALYTICS_COLORS.cost : ANALYTICS_COLORS.revenue} radius={4} maxBarSize={40} isAnimationActive={false}>{financial.map(shop=><Cell key={shop.id} fill={palette.get(canonicalBranchId(shop.id))} />)}</Bar>}
        </ComposedChart></ResponsiveContainer>)}
      </TradingChartCard>}
      {!home && transactionsVisible && <TradingChartCard title="Transactions by hour" controls={billAction} description={`${scopeLabel} · completed bills by actual trading hour across the selected dates`} footer={legend(transactions,"Transactions by hour",true)}>{plot(transactions, true, true)}</TradingChartCard>}
      {!home && hourlyProfitVisible && <TradingChartCard title="Gross profit by hour" description={`${scopeLabel} · net revenue less reported item cost, by recorded trading hour`} footer={legend(hourlyProfit,"Gross profit by hour")}>{plot(hourlyProfit, true)}</TradingChartCard>}
      {!childrenFirst && <ChartPlotScope phase={transition.phase} stamp={transition.stamp} previousLabel={transition.data?.range?`${transition.data.range.from} to ${transition.data.range.to}`:undefined}>{children}</ChartPlotScope>}
    </TradingChartGrid>
  );
  if(home){
    if(!authority)return null;
    return <section aria-label="Shop comparison charts" className="min-w-0 space-y-3">
      {requestedGrouping==="monthly"&&monthlyHistory?.requested&&!monthly&&<p role="status" className="text-xs text-muted-foreground">{monthlyHistory.error?"Monthly history unavailable; showing the last confirmed period.":"Updating monthly history… Showing the current confirmed period."}</p>}
      {report ? stage(<HomeTradingPanel
        key={authority}
        report={report} shops={shops} options={home} showProfit={showProfit} grain={effectiveGrain}
        kind={kind} toolbar={toolbar} hourlyError={hourlyError} />) :
        <div className="home-graph space-y-3"><div className="hg-tools justify-end">{toolbar}</div>
          <p data-chart-phase="waiting" role="status">Waiting for confirmed graph data…</p>
        </div>}
      {report && (financialVisible || Children.toArray(children).length>0) && <details className="hg-more" open={more}
        onToggle={event=>setMore(event.currentTarget.open)}>
        <summary>More financial charts</summary>
        {more && reports}
      </details>}
    </section>
  }
  return <section className="min-w-0 space-y-3" aria-label="Shop comparison charts">
    {showToolbar && <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
      <p className="text-muted-foreground">{scopeLabel} · Swipe or scroll horizontally for more graphs.</p>
      <div className="flex flex-wrap gap-2">{toolbar}</div>
    </div>}
    {showProfit && hourlyError && <p role="status" className="text-xs text-muted-foreground">Hourly gross profit unavailable: {hourlyError} Daily figures remain separate.</p>}
    {reports}
    {!revenueVisible && !profitVisible && !financialVisible && !transactionsVisible && !hourlyProfitVisible && !children &&
      <p role="status" className="text-sm text-muted-foreground">No trading values to graph in this scope and date range.</p>}
  </section>;
}
