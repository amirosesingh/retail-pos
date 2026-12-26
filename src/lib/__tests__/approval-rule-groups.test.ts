import { beforeEach, expect, it, vi } from "vitest";
import { normalizeRule, resolveRules } from "../authorization";
import { loadQueueRuleRows } from "../authorization.server";

const rest = vi.hoisted(() => vi.fn());
vi.mock("@/core/api/pos-relay.server", () => ({ serviceRest: rest }));
const globalRule = { action_key: "refund", scope_id: "", scope_type: "global", is_enabled: true };
const branchRule = { ...globalRule, scope_id: "b", scope_type: "branch", is_enabled: false };
const page = (rows: unknown[], count = rows.length) => Response.json(rows, {
  headers: { "content-range": (rows.length ? "0-" + (rows.length - 1) : "*") + "/" + count },
});

beforeEach(() => rest.mockReset());

it("reads global and pending branch rules once and keeps every rule in its own scope", async () => {
  rest.mockResolvedValueOnce(page([globalRule,branchRule]));
  const results = await loadQueueRuleRows(["a","b","a"]);
  expect(rest).toHaveBeenCalledExactlyOnceWith(
    "authorization_actions?select=*&or=(scope_id.eq.,scope_id.eq.a,scope_id.eq.b)", { prefer: "count=exact" });
  for (const store of ["a","b"]) {
    const expected = [globalRule,branchRule].filter(r => !r.scope_id || r.scope_id === store).map(normalizeRule);
    expect(results.get(store)).toEqual(expected);
    expect(resolveRules(results.get(store)!,store).refund?.isEnabled).toBe(store === "a");
  }
});

it("bounds groups and never reuses decisions on the next request", async () => {
  rest.mockImplementation(async () => page([]));
  const stores = Array.from({ length: 728 }, (_, i) => "branch_" + i);
  expect((await loadQueueRuleRows(stores)).size).toBe(728);
  expect(rest).toHaveBeenCalledTimes(46);
  await loadQueueRuleRows(stores.slice(0,2));
  expect(rest).toHaveBeenCalledTimes(47);
  expect((await loadQueueRuleRows([])).size).toBe(0);
  expect(rest).toHaveBeenCalledTimes(47);
});

it("splits a provider-capped result and refuses partial single-scope responses", async () => {
  rest.mockResolvedValueOnce(page([globalRule], 2)).mockResolvedValueOnce(page([globalRule]))
      .mockResolvedValueOnce(page([globalRule,branchRule]));
  const result = await loadQueueRuleRows(["a","b"]);
  expect(resolveRules(result.get("b")!, "b").refund?.isEnabled).toBe(false);
  rest.mockResolvedValue(page([globalRule], 2));
  await expect(loadQueueRuleRows(["a","b"])).rejects.toThrow();
});

it.each([
  () => new Response(null, { status: 403 }),
  () => Response.json([]),
  () => page([{ ...branchRule, scope_id: "foreign" }]),
  () => page([{}]),
  () => page([null]),
  () => Response.json([globalRule], { headers: { "content-range": "1-1/1" } }),
])("rejects incomplete, unauthorized and mismatched rule sets before any defaults are used", async response => {
  rest.mockResolvedValueOnce(response());
  await expect(loadQueueRuleRows(["a","b"])).rejects.toThrow();
  expect(rest).toHaveBeenCalledTimes(1);
});

it("keeps legacy scope values out of the grouped filter", async () => {
  rest.mockResolvedValueOnce(page([globalRule])).mockResolvedValueOnce(page([]));
  const result = await loadQueueRuleRows(["a", "b", "old branch"]);
  expect(result.size).toBe(3);
  expect(rest.mock.calls[0][0]).toContain("scope_id.eq.a,scope_id.eq.b)");
  expect(rest.mock.calls[1][0]).toContain("scope_id.eq.old%20branch)");
});
