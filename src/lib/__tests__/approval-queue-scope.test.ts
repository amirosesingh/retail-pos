import { beforeEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({
  scope: {
    storeId: null as string | null,
    role: "manager",
    roleSlug: "supervisor",
    isSupervisor: true,
    staffUserId: "approver",
    label: "Approver",
    permissions: {} as Record<string, boolean>,
    branchRestricted: false,
  },
  rows: [] as Record<string, unknown>[],
  audit: vi.fn(),
  rules: vi.fn(),
  history: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => ({
    validator: (parse: (v: unknown) => unknown) => ({
      handler: (fn: (v: { data: unknown }) => unknown) => (v: { data: unknown }) =>
        fn({ data: parse(v.data) }),
    }),
  }),
}));
vi.mock("@/core/api/pos-relay.server", () => ({
  verifyRelayCaller: async () => ({ kind: "staff" }),
  serviceRest: vi.fn(),
}));
vi.mock("@/core/api/relay-policy.server", () => ({ resolveRelayScope: async () => state.scope }));
vi.mock("../authorization.server", () => ({
  readApprovalLog: state.history,
  expirePendingRequests: async () => [],
  listRequests: async () => state.rows,
  loadRuleRows: state.rules,
  loadQueueRuleRows: async (stores: string[]) =>
    new Map(await Promise.all(stores.map(async key => [key, await state.rules(key)] as const))),
  writeLog: vi.fn(),
  decideRequest: vi.fn(),
  getRequest: async () => state.rows[0],
  hasRequestAudit: state.audit,
}));
import { listApprovalHistory, listAuthorizationRequests, decideAuthorizationRequest } from "../authorization.functions";
import { defaultRule } from "../authorization";
import { withApprovalScope } from "../approval-branch-scope";
const request = (id: string, storeId: string, person = "approver") => ({
  id,
  storeId,
  status: "pending",
  actionKey: "refund",
  createdAt: new Date().toISOString(),
  requestedBy: "cashier",
  requestedAmount: 10,
  requesterDirectLimit: 0,
  approvalRoute: {
    primaryApprovers: [{ id: person }],
    escalationApprovers: [],
    escalationAfterMinutes: null,
  },
});
beforeEach(() => {
  state.scope.role = "manager"; state.scope.roleSlug = "supervisor"; state.history.mockReset();
  state.scope.storeId = null;
  state.scope.permissions = {};
  state.scope.branchRestricted = false;
  state.rows = [
    request("11111111-1111-4111-8111-111111111111", "branch-a"),
    request("22222222-2222-4222-8222-222222222222", "branch-b"),
    request("33333333-3333-4333-8333-333333333333", "branch-a", "someone-else"),
  ];
  state.audit.mockClear();
  state.rules.mockReset().mockResolvedValue([]);
});
describe("approval queue branch enforcement", () => {
  const load = (allBranches = false) =>
    listAuthorizationRequests({
      data: {
        sessionToken: "verified-person-session",
        storeId: "branch-a",
        allBranches,
        status: "pending",
        page: 1,
        pageSize: 25,
      },
    });
  it("lets an account without a home branch read its routed requests without treating the supplied branch as a grant", async () => {
    const result = await load();
    expect(result.ok).toBe(true);
    expect(result.requests.map((row) => row.id)).toEqual(
      state.rows.slice(0, 2).map((row) => row.id),
    );
    expect(await load(true)).toMatchObject({ ok: false });
  });
  it("applies a saved particular branch before returning routed requests", async () => {
    state.scope.permissions = withApprovalScope({}, "selected", "branch-b");
    const result = await load();
    expect(result.ok).toBe(true);
    expect(result.requests.map((row) => row.id)).toEqual([state.rows[1].id]);
  });
  it("does not return the first branch when a later rule read fails", async () => {
    state.scope.permissions = withApprovalScope({}, "all");
    state.rules.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error("Approval rules unavailable."));
    expect(await load(true)).toMatchObject({ ok: false, requests: [], rules: [] });
  });
  it("requires an explicit all-branch grant and still excludes another person's route", async () => {
    state.scope.permissions = withApprovalScope({}, "all");
    const result = await load(true);
    expect(result.ok).toBe(true);
    expect(result.requests).toHaveLength(2);
  });
  it("keeps a registered till pinned even when all-branch approval scope is saved", async () => {
    state.scope.permissions = withApprovalScope({}, "all");
    state.scope.storeId = "branch-a";
    state.scope.branchRestricted = true;
    const result = await load();
    expect(result.ok).toBe(true);
    expect(result.requests).toHaveLength(1);
    expect(await load(true)).toMatchObject({ ok: false });
  });
  it("rejects a decision outside the saved scope before checking or writing any decision audit", async () => {
    state.scope.permissions = withApprovalScope({}, "selected", "branch-b");
    expect(
      await decideAuthorizationRequest({
        data: {
          sessionToken: "verified-person-session",
          id: String(state.rows[0].id),
          approve: true,
        },
      }),
    ).toMatchObject({ ok: false, error: "Cross-branch access is not allowed" });
    expect(state.audit).not.toHaveBeenCalled();
  });
  const history = () => listApprovalHistory({
    data: { sessionToken: "verified-person-session", storeId: "branch-a", allBranches: false },
  });
  it("returns just the verified reviewer's bill and display fields", async () => {
    state.scope.storeId = "branch-a";
    state.history.mockResolvedValue([{ id: "ticket", authorized_by: "approver", store_id: "branch-a", outcome: "approved",
      action_key: "refund", created_at: "2026-12-12T08:00:00Z", detail: { approved_by_name: "Maya", bill_no: "0001", unrelated: true } }]);
    const result = await history();
    expect(state.history).toHaveBeenCalledWith("branch-a", "approver", undefined);
    expect(result.rows[0]).toMatchObject({ name: "Maya", reference: "0001", store_id: "branch-a" });
    expect(result.rows[0]).not.toHaveProperty("detail");
    state.history.mockResolvedValue([{ outcome: "approved", authorized_by: "another", store_id: "branch-a" }]);
    await expect(history()).rejects.toThrow("scope changed");
  });
  it("keeps other reviewers out of paged history but preserves requester follow-up", async () => {
    state.scope.storeId = "branch-a";
    state.rows = [
      { ...state.rows[0], status: "approved", decidedBy: "peer" },
      { ...state.rows[2], status: "approved", decidedBy: "approver" },
      { ...state.rows[0], status: "approved", requestedBy: "approver", decidedBy: "peer" },
    ];
    const data = { sessionToken: "verified-person-session", storeId: "branch-a", allBranches: false, status: "all" as const };
    const own = await listAuthorizationRequests({ data: { ...data, page: 1 } });
    expect(own.requests).toEqual([state.rows[1]]);
    const requester = await listAuthorizationRequests({ data });
    expect(requester.requests).toEqual(state.rows.slice(1));
  });
  it.each(["pending","approved","rejected","cancelled","expired","all"] as const)(
    "scopes My requests to the requester before paging (%s)", async status => {
      state.scope.storeId = "branch-a";
      const rows = Array.from({length:12}, (_,i) => ({
        ...request(String(i),"branch-a"), requestedBy:"approver",
        status: status === "all" ? "cancelled" : status, decidedBy:"peer",
      }));
      state.rows = [
        ...rows.map(row=>({...row, requestedBy:"peer", decidedBy:"approver"})),
        {...rows[0], storeId:"branch-b"},
        ...rows,
      ];
      const data = { sessionToken:"verified-person-session", storeId:"branch-a", allBranches:false,
        mineOnly:true, page:2, pageSize:10 as const, status };
      const mine = await listAuthorizationRequests({data});
      expect(mine.ok).toBe(true);
      expect(mine.requests).toEqual(rows.slice(10));
      state.scope.permissions = { "page:approvals":false };
      expect((await listAuthorizationRequests({data})).requests).toEqual([]);
    });
  it("returns only current, actionable badge IDs and clears a withdrawn request", async () => {
    state.scope.role = state.scope.roleSlug = "admin";
    const rule = { ...defaultRule("stock_transfer"), mode: "request" };
    state.rules.mockResolvedValue([rule]);
    const live = { ...request("pending", "branch-b"), actionKey: "stock_transfer",
      expiresAt: new Date(Date.now() + 600000).toISOString() };
    state.rows = [live, { ...live, id: "self", requestedBy: "approver" },
      { ...live, id: "someone-else", approvalRoute: state.rows[2].approvalRoute },
      { ...live, id: "old", expiresAt: new Date(0).toISOString() },
      { ...live, id: "done", status: "approved" }];
    const data = { sessionToken: "verified-person-session", storeId: "branch-a",
      allBranches: false, status: "pending" as const, badgeOnly: true };
    const read = () => listAuthorizationRequests({ data });
    expect(await read()).toMatchObject({ ok: true, requests: [], rules: [], badgeIds: [live.id] });
    expect(await listAuthorizationRequests({ data: { ...data, mineOnly: true } })).toMatchObject({ ok: false });
    state.scope.permissions = withApprovalScope({}, "selected", "branch-a");
    state.rules.mockClear();
    expect(await read()).toMatchObject({ badgeIds: [] });
    expect(state.rules).not.toHaveBeenCalled();
    state.scope.permissions = {};
    state.rules.mockResolvedValueOnce([{ ...rule, isEnabled: false }]);
    expect(await read()).toMatchObject({ badgeIds: [] });
    live.status = "cancelled";
    expect(await read()).toMatchObject({ badgeIds: [] });
    state.scope.permissions = { "page:approvals": false };
    expect(await read()).toMatchObject({ ok: false });
  });
  it("allows all permitted shops only for an administrator and applies a saved scope", async () => {
    state.scope.role = state.scope.roleSlug = "admin";
    state.history.mockResolvedValue([{ outcome: "approved", store_id: "branch-b", authorized_by: "someone" }]);
    const data = { sessionToken: "verified-person-session", storeId: "branch-a", allBranches: true };
    expect((await listApprovalHistory({ data })).rows).toHaveLength(1);
    expect(state.history).toHaveBeenCalledWith(null, null, undefined);
    state.scope.permissions = withApprovalScope({}, "selected", "branch-b");
    await expect(listApprovalHistory({ data })).rejects.toThrow("permitted shop");
    await expect(history()).rejects.toThrow("permitted shop");
  });
});
