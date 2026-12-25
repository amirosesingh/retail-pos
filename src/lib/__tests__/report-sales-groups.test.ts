import { beforeEach, expect, it, vi } from "vitest";
import { reportSalesGroups, readReportGroups } from "@/lib/report-sales-groups";
import { loadCloudReportSalesPage } from "@/core/api/pos-db";

const ctx = vi.hoisted(() => ({
  native: false, calls: [] as unknown[][], data: [] as null | { id: string; store_id: string; created_at: string }[],
}));
vi.mock("@/core/local-db/local-db", () => ({ localDb: () => ctx.native ? { query: vi.fn() } : null }));
vi.mock("@/integrations/supabase/external-client", () => ({ supabaseExternal: { from: () => {
  const log = (op: string) => (...args: unknown[]) => { ctx.calls.push([op, ...args]); return query; };
  const query = {
    select: () => query, in: log("in"), gte: log("gte"), lte: log("lte"), or: log("or"), order: log("order"),
    limit: async (n: number) => { ctx.calls.push(["limit", n]); return { data: ctx.data, error: null }; },
  };
  return query;
} } }));
const ids = Array.from({ length: 728 }, (_, i) => "00000000-aaaa-4000-bbbb-" + String(i).padStart(12, "0"));
const range = { from: "2026-12-01T00:00:00.000Z", to: "2026-12-20T23:59:59.999Z" };
beforeEach(() => { ctx.native = false; ctx.calls = []; ctx.data = []; });

it("uses 23 bounded first pages for 728 web branches and preserves native single-location reads", async () => {
  const groups = reportSalesGroups(ids, true);
  expect(groups).toHaveLength(23);
  expect(groups.flat()).toEqual(ids);
  for (const group of groups) await loadCloudReportSalesPage(group, null, range);
  expect(ctx.calls.filter(c => c[0] === "in")).toEqual(groups.map(g => ["in", "store_id", g]));
  expect(ctx.calls.filter(c => c[0] === "limit")).toEqual(groups.map(() => ["limit", 500]));
  expect(reportSalesGroups(ids, false)).toEqual(ids.map(id => [id]));
  expect(reportSalesGroups(["A", "B"], true)).toEqual([["A", "B"]]);
  expect(reportSalesGroups([""], true)).toEqual([[""]]);
});
it("retains exact dates, branch filters and timestamp/id continuation on a full page", async () => {
  ctx.data = ids.slice(0, 500).map((id, i) => ({ id, store_id: ids[i % 2]!, created_at: range.to }));
  const shops = ids.slice(0, 2);
  const page = await loadCloudReportSalesPage(shops, null, range);
  expect(page.rows).toHaveLength(500);
  expect(page.cursor).toEqual({ts: range.to, id: ids[499]});
  ctx.data = [];
  await loadCloudReportSalesPage(shops, page.cursor, range);
  expect(ctx.calls).toContainEqual(["in", "store_id", shops]);
  expect(ctx.calls).toContainEqual(["gte", "created_at", range.from]);
  expect(ctx.calls).toContainEqual(["lte", "created_at", range.to]);
  expect(ctx.calls).toContainEqual(["or", expect.stringContaining("id.lt." + ids[499])]);
});
it("fails closed for missing pages, a foreign branch, invalid scope and a local SQL route", async () => {
  const shops = ids.slice(0, 2);
  for (const scope of [[], ["", "a"], ids]) await expect(loadCloudReportSalesPage(scope, null, range)).rejects.toThrow();
  ctx.native = true;
  await expect(loadCloudReportSalesPage(shops, null, range)).rejects.toThrow();
  expect(ctx.calls).toEqual([]);
  ctx.native = false;
  ctx.data = null;
  await expect(loadCloudReportSalesPage(shops, null, range)).rejects.toThrow();
  ctx.data = [{ id: "other", store_id: ids[2]!, created_at: range.to }];
  await expect(loadCloudReportSalesPage(shops, null, range)).rejects.toThrow();
});

it("groups the mixed 15-shop catalogue and isolates unusual IDs without dropping the store filter", async () => {
  const shops = [...ids.slice(0,2), ...Array.from({length:13}, (_,i) => "demo_A-" + i)];
  expect(reportSalesGroups(shops,true)).toEqual([shops]);
  await loadCloudReportSalesPage(shops,null,range);
  expect(ctx.calls.filter(c=>c[0]==="in")).toEqual([["in","store_id",shops]]);
  for(const unusual of ["ab.cd", "A|B", "a,b", "a b", "()", "x".repeat(37), ""]) {
    expect(reportSalesGroups(["A","B",unusual,"C","D"],true)).toEqual([["A","B"],[unusual],["C","D"]]);
    await expect(loadCloudReportSalesPage(["A",unusual],null,range)).rejects.toThrow();
  }
  ctx.data = [{ id:"receipt", store_id:"demo_a-1", created_at:range.to }];
  await expect(loadCloudReportSalesPage(shops,null,range)).rejects.toThrow();
});

it("bounds parallel work for 728 shops, keeps ordering and stops on cancellation or failure",async()=>{
  const stores = ids.map((id,i)=>i%2?id:"b_"+i);
  let running=0, peak=0;
  const result = await readReportGroups(stores,true,new AbortController().signal,async group=>{
    peak=Math.max(peak,++running);
    await Promise.resolve();
    running--;
    return group;
  });
  expect(peak).toBe(2);
  expect(result).toEqual(stores);
  const ctl = new AbortController();
  const cancelled = vi.fn(async (group:string[])=>{ctl.abort();return group;});
  await expect(readReportGroups(stores,true,ctl.signal,cancelled)).rejects.toThrow("cancelled");
  expect(cancelled).toHaveBeenCalledTimes(1);
  const denied = vi.fn(async ()=>{throw new Error("denied");});
  await expect(readReportGroups(stores,true,new AbortController().signal,denied)).rejects.toThrow("denied");
  expect(denied.mock.calls.length).toBeLessThanOrEqual(2);
});
