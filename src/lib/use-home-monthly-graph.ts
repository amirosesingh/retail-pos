import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Product, Sale, Store } from "@/core/types/pos-types";
import { effectiveDatabaseMode } from "@/core/local-db/db-mode";
import { useAuth } from "./pos-auth";
import { PAGE_DATA_CACHE, pageDataScope } from "./page-data-cache";
import { useReportSales } from "./use-report-sales";
import { monthlyGraphWindow, monthlyGraphDisplayWindow, withinPeriod, type TradingWindow, type CollectedBill } from "./home-trading";
import { chartShowsProfit, firstCosts, profitReport, type ProfitBasis } from "./profit-report";
import { comparisonFinancials, comparisonHeaderHours, comparisonSalesDays, comparisonSalesHours, type FinancialShopRow, type StoreHourRow } from "./shop-comparison";
import { fetchBoard, shopSlices, type StoreDayRow } from "./analytics-board";
import { effectiveTimeZone, posDayKey } from "./time-zone";
import type { TotalUnitCostSettings } from "./total-unit-cost";

export type MonthlyChartDataset = {
  period: TradingWindow; rows: StoreDayRow[]; collections: readonly CollectedBill[];
  hours: readonly StoreHourRow[]; profitHours: readonly StoreHourRow[] | null;
  financial: FinancialShopRow[]; showProfit: boolean; receipts?: Sale[]; hourlyError?: string;
};
export type MonthlyChartHistory = { requested: boolean; data: MonthlyChartDataset | null; error: string; loading: boolean };

/** Uses existing scoped report readers only when the monthly plot needs a
 * different date window. Graph payload stays separate from cards and summary. */
export function useHomeMonthlyGraph(input: {
  grouping: "daily" | "monthly"; period: TradingWindow; expandDefault: boolean;
  enabled: boolean; storeIds: string[]; stores: Store[]; seed: Sale[]; products: Product[];
  ready: boolean; showCost: boolean; details: boolean; basis: ProfitBasis; rules?: TotalUnitCostSettings;
  source?: "auto" | "cloud";
}): MonthlyChartHistory {
  const { user, ready: authReady } = useAuth();
  const {period, expandDefault, grouping, storeIds, enabled, details, showCost, source="auto", stores, seed, products, ready, basis, rules}=input;
  const window=useMemo(()=>monthlyGraphWindow(period,expandDefault),[period,expandDefault]);
  const requested=grouping==="monthly" && (window.from!==period.from || window.to!==period.to || window.start!==period.start || window.end!==period.end);
  const active=requested&&enabled&&authReady&&!!user&&storeIds.length>0;
  const history=useReportSales(seed,storeIds,window.from,window.to,active&&details,source);
  const local = effectiveDatabaseMode() === "local";
  const aggregate=useQuery({
    queryKey:["home-monthly-graph",pageDataScope(user),storeIds.slice().sort().join("|"),effectiveTimeZone(),window.from,window.to,showCost],
    queryFn:()=>fetchBoard(window.from,window.to,storeIds,{includeHourlyProfit:showCost}),
    enabled:active&&!details, networkMode:local?"always":"online",
    meta:{liveRefresh:{storeIds,salesHints:true,...(local && {allowOffline:true})},tables:["sales","sale_items","payment_transactions","products","stores"]},
    ...PAGE_DATA_CACHE,refetchOnWindowFocus:false,refetchOnReconnect:false,
  });
  const evidence=useMemo(()=>showCost?firstCosts(products):undefined,[products,showCost]);
  const data=useMemo<MonthlyChartDataset|null>(()=>{
    if(!active)return null;
    if(details){
      if(history.loading||history.error||!ready)return null;
      const receipts=withinPeriod(history.sales,window).filter(s=>!s.refunded);
      const display=monthlyGraphDisplayWindow(window,receipts.map(s=>posDayKey(s.createdAt)),expandDefault);
      const report=profitReport(receipts,basis,rules,evidence);
      const showProfit=chartShowsProfit(showCost,report);
      const rows=comparisonSalesDays(receipts,[],report.costed), hours=comparisonSalesHours(receipts,[],report.costed);
      return {period:display,rows,collections:receipts,hours,profitHours:showProfit?hours:null,financial:comparisonFinancials(stores,showProfit?report.eligible:receipts,[]),showProfit,receipts};
    }
    if(!aggregate.data||aggregate.isError)return null;
    const board=aggregate.data;
    const display=monthlyGraphDisplayWindow(window,board.storeDays.filter(r=>r.bills>0).map(r=>r.sale_day),expandDefault);
    const selected=new Set(storeIds); const financial=shopSlices(board,id=>stores.find(s=>s.id===id)?.name??id,selected)
      .map(shop=>({...shop,id:shop.storeId,revenue:showCost?shop.cost+shop.profit:shop.revenue}));
    return {period:display,rows:board.storeDays,collections:board.bills,hours:comparisonHeaderHours(board.bills),profitHours:board.hourlyRows??null,
      financial,showProfit:showCost,hourlyError:board.hourlyIssue};
  },[active,details,history.loading,history.error,history.sales,ready,window,expandDefault,basis,rules,evidence,showCost,stores,aggregate.data,aggregate.isError,storeIds]);
  return {requested,data,error:active?(details?history.error:aggregate.isError?"Monthly graph data could not be refreshed.":""):"",
    loading:active&&!data&&!(details?history.error:aggregate.isError)};
}
