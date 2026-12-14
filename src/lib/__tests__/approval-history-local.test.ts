import { createRequire } from "node:module";
import { it, expect, vi } from "vitest";
const { readLocalApprovalHistory } = createRequire(import.meta.url)("../../../electron/approval-history.cjs");

function fixture() {
  const actor = { source: "pos", canonicalSubject: "maya", level: "supervisor", permissions: {} };
  const bound = new Map();
  const query = vi.fn(async (_sql: string) => ({ recordset: [
    { store_id: "shop", authorized_by: "maya", detail: '{"approved_by_name":"Maya","bill_no":"0001","extra":"private"}' },
  ] }));
  const request = { input(k: string, v: unknown) { bound.set(k, v); return request; }, query };
  const params = {
    trusted: true, manager: { pool: { request: () => request } },
    session: { identity: () => actor, hasPosAuthority: () => true, epoch: () => 1 },
    branch: () => "shop", options: { match: { authorized_by: "other" } },
  };
  return { actor, query, bound, params };
}
it("uses Main's verified operator and shop for every history page", async () => {
  const { actor, bound, query, params } = fixture();
  const { rows } = await readLocalApprovalHistory(params);
  expect(bound.get("reviewer")).toBe("maya");
  expect(bound.get("isAdmin")).toBe(0);
  expect(query.mock.calls[0][0]).toContain("store_id=@shop");
  expect(rows[0].detail.ticket_reference).toBe("0001");
  expect(rows[0].detail.extra).toBeUndefined();
  actor.level = "admin";
  await readLocalApprovalHistory(params);
  expect(bound.get("isAdmin")).toBe(1);
});
it("rejects a changed session, wrong branch, hidden page and untrusted window", async () => {
  const { actor, query, params } = fixture();
  await expect(readLocalApprovalHistory({ ...params, trusted: false })).rejects.toThrow();
  await expect(readLocalApprovalHistory({ ...params, options: { match: { store_id: "elsewhere" } } })).rejects.toThrow();
  actor.permissions = { "page:approvals": false };
  await expect(readLocalApprovalHistory(params)).rejects.toThrow();
  expect(query).not.toHaveBeenCalled();
  actor.permissions = {};
  const reading = readLocalApprovalHistory(params);
  params.session.epoch = () => 2;
  await expect(reading).rejects.toThrow();
});

it("keeps a legacy refund receipt number without exposing the rest of its context", async () => {
  const { query, params } = fixture();
  query.mockResolvedValueOnce({ recordset: [
    { store_id: "shop", authorized_by: "maya", detail: '{"context":{"receipt_no":"0007-A","sale_id":"private"}}' },
  ] });
  const { rows } = await readLocalApprovalHistory(params);
  expect(rows[0].detail.ticket_reference).toBe("0007-A");
  expect(rows[0].detail.context).toBeUndefined();
});

it("passes only recorded request values to the approved bill dialog", async () => {
  const { query, params } = fixture();
  const detail = {
    requested_by_name: "Cashier", requested_amount: 22.5, approved_amount: 0,
    requester_direct_limit: 10, value_unit: "percent", note: "Decision",
    credential: "private", context: { data: "private" }, approval_route: ["private"],
  };
  query.mockResolvedValueOnce({recordset: ["request", "pin"].map(mode_used => ({
    store_id: "shop", authorized_by: "maya", mode_used, detail: JSON.stringify(detail),
  }))});
  const {rows} = await readLocalApprovalHistory(params);
  expect(rows[0].detail).toMatchObject({
    requested_by_name: "Cashier", requested_amount: 22.5, approved_amount: 0,
    requester_direct_limit: 10, value_unit: "percent", note: "Decision",
  });
  expect(JSON.stringify(rows)).not.toContain("private");
  expect(rows[1].detail.approved_amount).toBeUndefined();
  expect(rows[1].detail.note).toBeUndefined();
});

it("does not coerce missing or malformed historical grants into zero", async () => {
  const { query, params } = fixture();
  query.mockResolvedValueOnce({recordset: ["null","{}",'{"approved_amount":"0","value_unit":"invalid","note":42}'].map(detail => ({
    store_id: "shop", authorized_by: "maya", mode_used: "request", detail,
  }))});
  const {rows} = await readLocalApprovalHistory(params);
  for (const row of rows) {
    expect(row.detail.approved_amount).toBeNull();
    expect(row.detail.value_unit).toBe("");
    expect(row.detail.note).toBe("");
  }
});
