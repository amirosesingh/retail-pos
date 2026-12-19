import { beforeEach, expect, it, vi } from "vitest";
import { reportSalesGroups } from "@/lib/report-sales-groups";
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

it("uses 23 bounded first pages for 728 web branches and keeps legacy and native scope unchanged", async () => {
  const groups = reportSalesGroups(ids, true);
  expect(groups).toHaveLength(23);
  expect(groups.flat()).toEqual(ids);
  for (const group of groups) await loadCloudReportSalesPage(group, null, range);
  expect(ctx.calls.filter(c => c[0] === "in")).toEqual(groups.map(g => ["in", "store_id", g]));
  expect(ctx.calls.filter(c => c[0] === "limit")).toEqual(groups.map(() => ["limit", 500]));
  expect(reportSalesGroups(ids, false)).toEqual(ids.map(id => [id]));
  expect(reportSalesGroups(["A", "B"], true)).toEqual([["A"], ["B"]]);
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
