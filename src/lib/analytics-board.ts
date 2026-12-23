import { homeShopGroups, readShopPages } from "./home-shop-pages";
import { localDb } from "@/core/local-db/local-db";
import { effectiveDatabaseMode } from "@/core/local-db/db-mode";
/**
 * Group-wide analytics feed. Every figure is aggregated in the database by the
 * reporting views so one page load never pulls every sale line into the till.
 */
import { supabaseExternal as supabase } from "@/integrations/supabase/external-client";
import { reportScanStart, reportScanEnd, inPosDayRange, effectiveTimeZone } from "./time-zone";
import { canonicalBranchId } from "./branch-id";

export type StoreDayRow = {
  coveredRevenue?: number;
  sale_day: string;
  sale_month: string;
  store_id: string | null;
  bills: number;
  revenue: number;
  cost: number;
  profit: number;
  discount: number;
  foc_value: number;
  unpricedGifts?: number;
  units: number;
};

export type ItemDayRow = {
  sale_day: string;
  store_id: string | null;
  product_id: string | null;
  product_name: string | null;
  product_category: string;
  units: number;
  revenue: number;
  cost: number;
  profit: number;
};

export type BillRow = {
  store_id: string | null;
  store_name: string | null;
  created_at: string;
  total: number;
  discount_amount: number;
  coupon_discount: number;
};

export type BoardData = {
  storeDays: StoreDayRow[];
  itemDays: ItemDayRow[];
  bills: BillRow[];
  storeNames: Record<string, string>;
  /** Current directory rows; excludes names retained only as historical snapshots. */
  liveStoreIds: string[];
  /** Local SQL contains this terminal branch, not the full group. */
  localOnly?: boolean;
  /** Actual authorized hourly cost facts; absence must not be inferred from daily totals. */
  hourlyRows?: import("./shop-comparison").StoreHourRow[];
  hourlyIssue?: string;
};

/** Current branch names win; sale snapshots only retain names for deleted branches. */
export function resolveStoreNames(
  directory: { id: unknown; name: unknown; code?: unknown }[],
  bills: { store_id: unknown; store_name_snapshot: unknown }[],
): Record<string, string> {
  const live = directory.map((row) => ({
    id: canonicalBranchId(row.id),
    name: String(row.name || "Unnamed shop").trim() || "Unnamed shop",
    code: String(row.code ?? "").trim(),
  }));
  const liveIds = new Set(live.map((row) => row.id));
  const snapshots = new Map<string, string>();
  for (const row of bills) {
    if (!row.store_id || !row.store_name_snapshot) continue;
    const id = canonicalBranchId(row.store_id);
    if (!liveIds.has(id) && !snapshots.has(id)) {
      snapshots.set(id, String(row.store_name_snapshot).trim() || "Unnamed shop");
    }
  }
  const duplicateNames = new Map<string, number>();
  for (const name of [...live.map((row) => row.name), ...snapshots.values()]) {
    const key = name.toLowerCase();
    duplicateNames.set(key, (duplicateNames.get(key) ?? 0) + 1);
  }
  return Object.fromEntries([
    ...[...snapshots].map(([id, name]) => [
      id,
      (duplicateNames.get(name.toLowerCase()) ?? 0) > 1 ? `${name} · ${id}` : name,
    ]),
    ...live.map((row) => {
      const duplicated = (duplicateNames.get(row.name.toLowerCase()) ?? 0) > 1;
      const identity =
        row.code && row.code.toLowerCase() !== row.name.toLowerCase() ? row.code : row.id;
      return [row.id, duplicated ? `${row.name} · ${identity}` : row.name];
    }),
  ]);
}

const n = (v: unknown) => (typeof v === "number" ? v : Number(v ?? 0) || 0);


export type BoardIssue = {
  /** Table or view that was refused. */
  source: string;
  kind: "permission" | "missing" | "other";
  /** The SQL file that creates (and grants) this source. */
  sqlFile: string;
  detail: string;
  advice: string;
};

export class BoardError extends Error {
  issues: BoardIssue[];
  constructor(issues: BoardIssue[]) {
    super(issues.map((i) => `${i.source}: ${i.detail}`).join(" · "));
    this.name = "BoardError";
    this.issues = issues;
  }
}

function classify(source: string, sqlFile: string, message: string): BoardIssue {
  const m = message.toLowerCase();
  if (m.includes("permission denied") || m.includes("not authorized") || m.includes("42501"))
    return {
      source,
      kind: "permission",
      sqlFile,
      detail: message,
      advice: `Access to "${source}" was refused. Re-run ${sqlFile} in the SQL editor — it re-applies the GRANT and policy statements for this ${source.startsWith("v_") ? "view" : "table"}.`,
    };
  if (m.includes("does not exist") || m.includes("could not find") || m.includes("schema cache"))
    return {
      source,
      kind: "missing",
      sqlFile,
      detail: message,
      advice: `"${source}" does not exist in the database yet. Run ${sqlFile} in the SQL editor to create it.`,
    };
  return {
    source,
    kind: "other",
    sqlFile,
    detail: message,
    advice: `Reading "${source}" failed. Re-running ${sqlFile} usually repairs it.`,
  };
}

export function fetchBoard(from: string, to: string, storeIds?: readonly string[], options: { includeHourlyProfit?: boolean } = {}): Promise<BoardData> {
  return fetchBoardData(from, to, storeIds, options);
}
async function fetchBoardData(from: string, to: string, storeIds?: readonly string[], options: { includeHourlyProfit?: boolean } = {}): Promise<BoardData> {
  const scopeIds = storeIds === undefined ? null : [...new Set(storeIds.filter(Boolean).map(canonicalBranchId))];
  if (scopeIds && !scopeIds.length) return { storeDays: [], itemDays: [], bills: [], storeNames: {}, liveStoreIds: [] };
  const allowedIds = scopeIds && new Set(scopeIds);
  const allowed = (id: unknown) => !allowedIds || allowedIds.has(canonicalBranchId(id));
  // Scope every cloud read before pagination. A display-only filter would still
  // download another company's private financial records.
  const scoped = <T,>(group: string[] | null, query: T, column: string): T => group
    ? (query as T & { in: (column: string, values: string[]) => T }).in(column, group) : query;
  const bridge = localDb();
  if (effectiveDatabaseMode() === "local") {
    if (!bridge?.analytics) throw new Error("Local SQL analytics are unavailable. Check the terminal database connection.");
    const result = await bridge.analytics(from, to, effectiveTimeZone());
    if (!result.ok) throw new Error(result.error ?? "Could not read the local sales report.");
    const directory = (result.directory ?? []).filter(row => allowed(row.id));
    const bills = (result.bills ?? []).filter(row => allowed(row.store_id));
    return {
      storeDays: ((result.storeDays ?? []) as unknown as StoreDayRow[]).filter(row => allowed(row.store_id)).map(row => ({...row, store_id: row.store_id == null ? null : canonicalBranchId(row.store_id)})),
      itemDays: ((result.itemDays ?? []) as unknown as ItemDayRow[]).filter(row => allowed(row.store_id)).map(row => ({...row, store_id: row.store_id == null ? null : canonicalBranchId(row.store_id)})),
      bills: bills.map(row => ({ store_id: canonicalBranchId(row.store_id), store_name: String(row.store_name_snapshot ?? ""),
        created_at: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
        total: n(row.total_amount), discount_amount: n(row.discount_amount), coupon_discount: n(row.coupon_discount) })),
      storeNames: resolveStoreNames(directory.map(row => ({ id: row.id, name: row.name, code: row.code })), bills.map(row => ({ store_id: row.store_id, store_name_snapshot: row.store_name_snapshot }))),
      liveStoreIds: directory.filter(row => row.is_active !== false).map(row => canonicalBranchId(row.id)),
      localOnly: true,
      ...(result.hourlyRows ? { hourlyRows: result.hourlyRows.filter(row => allowed(row.store_id)).map(row => ({ store_id: canonicalBranchId(row.store_id),
        hour: n(row.hour), bills: n(row.bills), revenue: n(row.revenue), cost: n(row.cost), profit: n(row.profit) })) } : {}),
    };
  }
  const [storeRes, itemRes, billRes, directoryRes, hourly] = await Promise.all([
    readShopPages(scopeIds, (group,start,end,count) => scoped(group,supabase.from("v_daily_store_sales")
      .select("sale_day, sale_month, store_id, bills, revenue, cost, profit, discount, foc_value, units",{count:count ? "exact" : undefined}), "store_id")
      .gte("sale_day",from).lte("sale_day",to).order("sale_day").order("store_id").range(start,end)),
    readShopPages(scopeIds, (group,start,end,count) => scoped(group,supabase.from("v_daily_item_sales")
      .select("sale_day, store_id, product_id, product_name, units, revenue, cost, profit, product_category",{count:count ? "exact" : undefined}), "store_id")
      .gte("sale_day",from).lte("sale_day",to).order("sale_day").order("store_id").order("product_id").order("product_name").range(start,end)),
    readShopPages(scopeIds, (group,start,end,count) => scoped(group,supabase.from("sales")
      .select("store_id, store_name_snapshot, created_at, total_amount, discount_amount, coupon_discount",{count:count ? "exact" : undefined}), "store_id")
      .eq("is_refunded",false).gte("created_at",new Date(reportScanStart(from)).toISOString()).lte("created_at",new Date(reportScanEnd(to)).toISOString()).order("created_at").order("id").range(start,end)),
    readShopPages(scopeIds, (group,start,end,count) => scoped(group,supabase.from("stores")
      .select("id,name,code,is_active",{count:count ? "exact" : undefined}), "id").order("id").range(start,end)),
    options.includeHourlyProfit && scopeIds?.length ? readBoardHours(from, to, scopeIds) : {},
  ]);
  if ([storeRes,itemRes,billRes,directoryRes].some(result => result.capped))
    throw new BoardError([{source:"analytics",sqlFile:"supabase/schema.sql",kind:"other",detail:"This report is too large. Select a shorter date range.",advice:"Choose a smaller date range."}]);

  const issues: BoardIssue[] = [];
  if (storeRes.error)
    issues.push(classify("v_daily_store_sales", "supabase/schema.sql", storeRes.error.message));
  if (itemRes.error)
    issues.push(classify("v_daily_item_sales", "supabase/schema.sql", itemRes.error.message));
  if (billRes.error) issues.push(classify("sales", "supabase/schema.sql", billRes.error.message));
  if (directoryRes.error)
    issues.push(classify("stores", "supabase/schema.sql", directoryRes.error.message));
  if (issues.length) throw new BoardError(issues);

  return {
    ...hourly,
    storeDays: (storeRes.data ?? []).map((r) => ({
      sale_day: String(r.sale_day),
      sale_month: String(r.sale_month ?? String(r.sale_day).slice(0, 7)),
      store_id: r.store_id == null ? null : canonicalBranchId(r.store_id),
      bills: n(r.bills),
      revenue: n(r.revenue),
      cost: n(r.cost),
      profit: n(r.profit),
      discount: n(r.discount),
      foc_value: n(r.foc_value),
      units: n(r.units),
    })),
    itemDays: (itemRes.data ?? []).map((r) => ({
      sale_day: String(r.sale_day),
      store_id: r.store_id == null ? null : canonicalBranchId(r.store_id),
      product_id: r.product_id,
      product_name: r.product_name,
      product_category: String(r.product_category || "Default"),
      units: n(r.units),
      revenue: n(r.revenue),
      cost: n(r.cost),
      profit: n(r.profit),
    })),
    bills: (billRes.data ?? []).filter(r => inPosDayRange(String(r.created_at), from, to)).map((r) => ({
      store_id: r.store_id == null ? null : canonicalBranchId(r.store_id),
      store_name: r.store_name_snapshot,
      created_at: String(r.created_at),
      total: n(r.total_amount),
      discount_amount: n(r.discount_amount),
      coupon_discount: n(r.coupon_discount),
    })),
    // Live directory names override historical sale snapshots.
    storeNames: resolveStoreNames(directoryRes.data ?? [], billRes.data ?? []),
    liveStoreIds: (directoryRes.data ?? [])
      .filter((row) => row.is_active !== false)
      .map((row) => canonicalBranchId(row.id))
      .filter(Boolean),
  };
}

// Hourly profit is independent of the four daily feeds. Start it alongside
// them, and never display a partial set of shops if any group fails.
async function readBoardHours(from: string, to: string, ids: string[]): Promise<Pick<BoardData, "hourlyRows" | "hourlyIssue">> {
  try {
    const [{ loadHourlyTrading }, { hostedFunction }, { getPosCallerAuth }] = await Promise.all([
      import("./trading-hours.functions"), import("./hosted-function-client"), import("./pos-caller-auth"),
    ]);
    const load = hostedFunction("trading-hours.loadHourlyTrading", loadHourlyTrading);
    const hourlyRows: NonNullable<BoardData["hourlyRows"]> = [];
    for (const storeIds of homeShopGroups(ids)) {
      const result = await load({ data: { ...await getPosCallerAuth(), from, to, storeIds } });
      hourlyRows.push(...result.rows);
    }
    return { hourlyRows };
  } catch (error) {
    return { hourlyIssue: error instanceof Error ? error.message : "Hourly profit could not be verified." };
  }
}

export type ShopSlice = {
  storeId: string;
  name: string;
  revenue: number;
  cost: number;
  profit: number;
  marginPct: number;
  sharePct: number;
  bills: number;
  itemDiscount: number;
  billDiscount: number;
  coupon: number;
  focValue: number;
  unpricedGifts?: number;
  givenAway: number;
};

const r2 = (v: number) => Math.round(v * 100) / 100;

/** Roll the daily rows up into one slice per shop. */
export function shopSlices(
  data: BoardData,
  nameOf: (id: string) => string,
  storeIds?: Set<string>,
): ShopSlice[] {
  const keep = (id: string | null) => !storeIds || storeIds.has(id ?? "");
  const by = new Map<string, ShopSlice>();
  const blank = (id: string): ShopSlice => ({
    storeId: id,
    name: nameOf(id),
    revenue: 0,
    cost: 0,
    profit: 0,
    marginPct: 0,
    sharePct: 0,
    bills: 0,
    itemDiscount: 0,
    billDiscount: 0,
    coupon: 0,
    focValue: 0,
    givenAway: 0,
  });

  // A live shop must remain visible even when it has no sales in the selected
  // window. Otherwise the board misleadingly looks like the group has fewer
  // branches and operators see only the shop that happened to trade.
  for (const id of data.liveStoreIds) {
    if (keep(id)) by.set(id, blank(id));
  }

  for (const row of data.storeDays) {
    if (!keep(row.store_id)) continue;
    const id = row.store_id ?? "";
    const cur = by.get(id) ?? blank(id);
    cur.revenue += row.revenue;
    cur.profit += (row.coveredRevenue ?? row.revenue) - row.cost;
    cur.cost += row.cost;
    cur.bills += row.bills;
    cur.itemDiscount += row.discount;
    cur.focValue += row.foc_value;
    if (row.unpricedGifts) cur.unpricedGifts = (cur.unpricedGifts ?? 0) + row.unpricedGifts;
    by.set(id, cur);
  }
  for (const b of data.bills) {
    if (!keep(b.store_id)) continue;
    const id = b.store_id ?? "";
    const cur = by.get(id) ?? blank(id);
    cur.coupon += b.coupon_discount;
    cur.billDiscount += b.discount_amount;
    by.set(id, cur);
  }

  const rows = [...by.values()].map((s) => {
    // The bill discount column already carries the line discounts, so only the
    // remainder is a true bill-level giveaway.
    const billOnly = Math.max(s.billDiscount - s.itemDiscount - s.coupon, 0);
    const revenue = r2(s.revenue);
    const cost = r2(s.cost);
    const profit = r2(s.profit);
    const coveredRevenue = r2(profit + cost);
    return {
      ...s,
      revenue,
      cost,
      profit,
      marginPct: coveredRevenue > 0 ? r2((profit / coveredRevenue) * 100) : 0,
      itemDiscount: r2(Math.max(0, s.itemDiscount - s.focValue)),
      billDiscount: r2(billOnly),
      coupon: r2(s.coupon),
      focValue: r2(s.focValue),
      givenAway: r2(Math.max(0, s.itemDiscount - s.focValue) + billOnly + s.coupon + s.focValue),
    };
  });
  const total = rows.reduce((a, s) => a + s.revenue, 0);
  return rows
    .map((s) => ({ ...s, sharePct: total ? r2((s.revenue / total) * 100) : 0 }))
    .sort((a, b) => b.revenue - a.revenue);
}

export type ItemSlice = { name: string; revenue: number; units: number };
export type CategorySlice = ItemSlice & { itemCount: number };

/** Category-first summary. Products are intentionally exposed only after a category opens. */
export function topCategories(
  rows: ItemDayRow[],
  by: "revenue" | "units",
  limit = 10,
): CategorySlice[] {
  const map = new Map<
    string,
    { name: string; revenue: number; units: number; productIds: Set<string> }
  >();
  for (const row of rows) {
    const name = row.product_category.trim() || "Default";
    const current = map.get(name) ?? { name, revenue: 0, units: 0, productIds: new Set<string>() };
    current.revenue += row.revenue;
    current.units += row.units;
    current.productIds.add(row.product_id ?? row.product_name ?? "?");
    map.set(name, current);
  }
  return [...map.values()]
    .map((category) => ({
      name: category.name,
      revenue: r2(category.revenue),
      units: r2(category.units),
      itemCount: category.productIds.size,
    }))
    .sort((a, b) => b[by] - a[by])
    .slice(0, limit);
}

/** Top sellers, with everything past the cut folded into one slice. */
export function topItems(
  rows: ItemDayRow[],
  by: "revenue" | "units",
  limit: number,
  withRest = true,
): ItemSlice[] {
  const map = new Map<string, ItemSlice>();
  for (const r of rows) {
    const key = r.product_id ?? r.product_name ?? "?";
    const cur = map.get(key) ?? { name: r.product_name ?? "Unnamed", revenue: 0, units: 0 };
    cur.revenue += r.revenue;
    cur.units += r.units;
    map.set(key, cur);
  }
  const all = [...map.values()]
    .map((x) => ({ ...x, revenue: r2(x.revenue), units: r2(x.units) }))
    .sort((a, b) => b[by] - a[by]);
  const head = all.slice(0, limit);
  const rest = all.slice(limit);
  if (withRest && rest.length) {
    head.push({
      name: `Everything else (${rest.length})`,
      revenue: r2(rest.reduce((a, x) => a + x.revenue, 0)),
      units: r2(rest.reduce((a, x) => a + x.units, 0)),
    });
  }
  return head;
}

export type TrendPoint = { label: string; revenue: number; profit: number };

export function trendSeries(rows: StoreDayRow[], grain: "daily" | "monthly"): TrendPoint[] {
  const by = new Map<string, TrendPoint>();
  for (const r of rows) {
    const label = grain === "daily" ? r.sale_day : r.sale_month;
    const cur = by.get(label) ?? { label, revenue: 0, profit: 0 };
    cur.revenue += r.revenue;
    cur.profit += r.revenue - r.cost;
    by.set(label, cur);
  }
  return [...by.values()]
    .map((p) => ({ ...p, revenue: r2(p.revenue), profit: r2(p.profit) }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** A chart grouping never changes the number of trading days or months. */
export function boardTradingPeriods(rows: StoreDayRow[], storeIds?: Set<string>) {
  const selected = rows.filter(row => !storeIds || storeIds.has(canonicalBranchId(row.store_id)));
  return {
    days: new Set(selected.map(row => row.sale_day)).size || 1,
    months: new Set(selected.map(row => row.sale_month)).size || 1,
  };
}
