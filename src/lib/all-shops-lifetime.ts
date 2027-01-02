import { supabaseExternal } from "@/integrations/supabase/external-client";
import { readShopPages } from "./home-shop-pages";
import { canonicalBranchId } from "./branch-id";
import { r2 } from "@/core/types/pos-types";
import { readManagementReport } from "./management-report-client";
import { effectiveTimeZone } from "./time-zone";
import { isCurrentEpoch, sessionEpoch } from "./session-epoch";
import type { PageResult } from "./paged-read";

export type ShopLifetimeTotals = { revenue: number; profit: number; bills: number };
type DailyRow = {store_id:string|null;revenue:number|null;profit?:number|null;bills:number|null};

/** A complete management replica or cloud daily aggregates; never lifetime bills/items. */
export async function loadAllShopsLifetime(storeIds: readonly string[], through: string, includeProfit = false, signal?: AbortSignal): Promise<Record<string,ShopLifetimeTotals>> {
  const epoch = sessionEpoch();
  const check = () => {
    if (signal?.aborted || !isCurrentEpoch(epoch)) throw new DOMException("Lifetime report superseded.", "AbortError");
  };
  check();
  const ids=[...new Set(storeIds.filter(Boolean).map(canonicalBranchId))].sort();
  if (!ids.length) return {};
  const totals:Record<string,ShopLifetimeTotals>=Object.fromEntries(ids.map(id=>[id,{revenue:0,profit:0,bills:0}]));
  const replica=await readManagementReport({kind:"totals",storeIds:ids,from:"1900-01-01",to:through,zone:effectiveTimeZone(),includeProfit});
  check();
  let rows:DailyRow[];
  if(replica) rows=(replica.storeTotals ?? []) as unknown as DailyRow[];
  else {
    const read = async(group: string[] | null, start: number, end: number, count: boolean): Promise<PageResult<DailyRow>> => {
      check();
      if (!group?.length) throw new Error("The lifetime report requires a shop.");
      const options={count:count ? "exact" as const : undefined};
      const query=includeProfit
        ? supabaseExternal.from("v_daily_store_sales").select("store_id,sale_day,revenue,bills,profit",options)
        : supabaseExternal.from("v_daily_store_sales").select("store_id,sale_day,revenue,bills",options);
      const page = query.in("store_id",group).lte("sale_day",through).order("sale_day").order("store_id").range(start,end);
      const result = await (signal ? page.abortSignal(signal) : page);
      check();
      return result;
    };
    // A count over a nested aggregate duplicates expensive work. A short page
    // (including an empty end probe for exact multiples) confirms completeness.
    let cloud = await readShopPages<DailyRow>(ids, read, { exactCount: false });
    // Only a database statement deadline warrants a smaller scoped retry.
    // Do not replay authentication/permission/schema errors or loop on failure.
    if (ids.length > 1 && cloud.error && /statement timeout/i.test(cloud.error.message)) {
      check();
      cloud = await readShopPages<DailyRow>(ids, read, { exactCount: false, groupSize: Math.max(1, Math.ceil(Math.min(ids.length, 80) / 3)) });
    }
    if(cloud.error || cloud.capped) throw new Error(cloud.error?.message ?? "Lifetime shop totals are incomplete.");
    rows=cloud.data ?? [];
  }
  check();
  const number=(value:unknown)=>Number.isFinite(Number(value)) ? Number(value) : 0;
  for(const row of rows) {
    const total=totals[canonicalBranchId(row.store_id)];
    if(!total) continue;
    total.revenue+=number(row.revenue);total.profit+=includeProfit ? number(row.profit) : 0;total.bills+=number(row.bills);
  }
  for(const total of Object.values(totals)){total.revenue=r2(total.revenue);total.profit=r2(total.profit);}
  return totals;
}
