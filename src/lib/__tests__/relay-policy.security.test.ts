import { describe, expect, it, vi, beforeEach } from "vitest";

const restMock = vi.fn();
vi.mock("@/core/api/pos-relay.server", () => ({ serviceRest: (...a: unknown[]) => restMock(...a) }));

import { safeAuthorizeRelayOp, batchInsertIds, resolveRelayScope, type RelayScope } from "@/core/api/relay-policy.server";

const cashier: RelayScope = {
  kind: "cashier",
  label: "till1",
  storeId: "STORE-A",
  role: "staff",
  roleSlug: "cashier",
  permissions: { can_process_sale: true },
  isSupervisor: false,
  staffUserId: "u-1",
  actorName: "Amy",
};

const admin: RelayScope = { ...cashier, role: "admin", roleSlug: "admin", isSupervisor: true };

beforeEach(() => { restMock.mockReset(); });

describe('stable relay account identity',()=>{
 it("checks a second request while the first lookup for the same account is still pending", async () => {
  let endFirstRequest!: (reason: Error) => void;
  restMock.mockImplementationOnce(() => new Promise<Response>((_resolve, reject) => { endFirstRequest = reject; }))
    .mockResolvedValueOnce(Response.json([{ user_id: "cashier-current", store_id: "A", role: "staff", is_active: true,
      permissions: { can_process_sale: false } }]));

  const caller = { kind: "staff" as const, label: "Cashier", storeId: "A", staffUserId: "cashier-current" };
  const first = resolveRelayScope(caller);
  const second = resolveRelayScope(caller);
  try {
    expect(restMock).toHaveBeenCalledTimes(2);
    await expect(second).resolves.toMatchObject({ storeId: "A", permissions: { can_process_sale: false } });
  } finally {
    endFirstRequest(new Error("Request ended"));
    await Promise.allSettled([first, second]);
  }
 });

 it('uses only the fresh database UUID, ignoring a supplied identity alias',async()=>{
  const stable='00000000-0000-4000-8000-000000000011';
  restMock.mockResolvedValue({ok:true,json:async()=>[{id:stable,user_id:'cashier-current',store_id:'A',role:'staff',role_slug:'cashier',is_active:true,permissions:{can_process_sale:true}}]});
  const caller={kind:'staff' as const,label:'Cashier',storeId:'A',staffUserId:'cashier-current',appUserId:'00000000-0000-4000-8000-000000000099'};
  const scope=await resolveRelayScope(caller);
  expect(scope).toMatchObject({appUserId:stable,staffUserId:'cashier-current',permissions:{can_process_sale:true},isSupervisor:false});
 });
 it('does not substitute a mutable username when the stable UUID is unavailable',async()=>{
  restMock.mockResolvedValue({ok:true,json:async()=>[{id:'not-a-uuid',user_id:'alias',role:'staff',is_active:true,permissions:{}}]});
  expect(await resolveRelayScope({kind:'staff',label:'Alias',staffUserId:'alias'})).toMatchObject({appUserId:null,staffUserId:'alias',permissions:{}});
 });
});

describe("relay authorisation", () => {
  it.each(["insert", "upsert", "delete"] as const)("allows only administrators to %s global payment methods", async kind => {
    const op = kind === "delete" ? { kind, table: "payment_types", match: { id: "method" } }
      : { kind, table: "payment_types", rows: [{ id: "method", name: "Cash", type_code: "cash" }] };
    expect((await safeAuthorizeRelayOp(op, admin)).ok).toBe(true);
    expect(await safeAuthorizeRelayOp(op, { ...cashier, permissions: { can_access_pos_settings: true } })).toMatchObject({ ok: false, code: "PERMISSION_DENIED" });
    expect(restMock).not.toHaveBeenCalled();
  });
  it.each(["sales", "sale_items"])("requires the saved sale permission for generic %s writes", async table => {
    for (const kind of ["insert", "upsert"] as const) {
      const out = await safeAuthorizeRelayOp({ kind, table, rows: [{ id: "sale-denied" }] }, { ...cashier, permissions: { can_process_sale: false } });
      expect(out).toMatchObject({ ok: false, code: "PERMISSION_DENIED" });
    }
    expect(restMock).not.toHaveBeenCalled();
  });
  it.each(["insert", "upsert"] as const)("rejects an existing tender change disguised as %s", async kind => {
    restMock.mockResolvedValue({ ok: true, json: async () => [{ id: "sale-1", payment_type: "card", payments: [] }] });
    const out = await safeAuthorizeRelayOp({ kind, table: "sales", rows: [{ id: "sale-1", payment_type: "cash" }] }, cashier);
    expect(out).toMatchObject({ ok: false, code: "PERMISSION_DENIED" });
  });
  it.each(["insert", "upsert"] as const)("preserves an unchanged tender retry using %s", async kind => {
    restMock.mockResolvedValue({ ok: true, json: async () => [{ id: "sale-1", payment_type: "card", payments: [] }] });
    expect((await safeAuthorizeRelayOp({ kind, table: "sales", rows: [{ id: "sale-1", payment_type: "card", payments: [] }] }, cashier)).ok).toBe(true);
  });
  it("stamps the caller's branch onto inserted rows", async () => {
    const out = await safeAuthorizeRelayOp(
      { kind: "insert", table: "sales", rows: [{ id: "1" }] },
      cashier,
    );
    expect(out.ok).toBe(true);
    if (out.ok && out.op.kind === "insert") expect(out.op.rows[0]!["store_id"]).toBe("STORE-A");
  });

  it.each(["payment_transactions", "item_activity_logs"])(
    "pins %s rows to the proven branch",
    async (table) => {
      const out = await safeAuthorizeRelayOp(
        { kind: "upsert", table, rows: [{ id: "row-1" }] },
        cashier,
      );
      expect(out.ok).toBe(true);
      if (out.ok && out.op.kind === "upsert") {
        expect(out.op.rows[0]?.["store_id"]).toBe("STORE-A");
      }
    },
  );

  it("refuses a row that claims another branch", async () => {
    const out = await safeAuthorizeRelayOp(
      { kind: "insert", table: "sales", rows: [{ id: "1", store_id: "STORE-B" }] },
      cashier,
    );
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.code).toBe("STORE_FORBIDDEN");
  });

  it("pins updates to the caller's branch", async () => {
    const out = await safeAuthorizeRelayOp(
      { kind: "update", table: "shifts", values: { note: "x" }, match: { id: "s1" } },
      cashier,
    );
    expect(out.ok).toBe(true);
    if (out.ok && out.op.kind === "update") expect(out.op.match["store_id"]).toBe("STORE-A");
  });

  it("blocks a permission-gated column", async () => {
    restMock.mockResolvedValueOnce({
      ok: true,
      json: async () => [{ id: "p", selling_price: 10 }],
    });
    const out = await safeAuthorizeRelayOp(
      { kind: "update", table: "products", values: { selling_price: 1 }, match: { id: "p" } },
      cashier,
    );
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.code).toBe("PERMISSION_DENIED");
  });

  it("reapplies granular product permissions before service-role writes", async () => {
    restMock.mockResolvedValue({
      ok: true,
      json: async () => [
        {
          id: "p-1",
          name: "Original",
          selling_price: 10,
          barcode_aliases: [],
          is_archived: false,
        },
      ],
    });

    const detail = { kind: "upsert" as const, table: "products", rows: [{ id: "p-1", name: "Changed" }] };
    expect((await safeAuthorizeRelayOp(detail, cashier)).ok).toBe(false);
    expect(
      (
        await safeAuthorizeRelayOp(detail, {
          ...cashier,
          permissions: { can_edit_product_details: true },
        })
      ).ok,
    ).toBe(true);

    const create = { kind: "insert" as const, table: "products", rows: [{ id: "p-new", name: "New" }] };
    restMock.mockResolvedValueOnce({ ok: true, json: async () => [] });
    expect((await safeAuthorizeRelayOp(create, cashier)).ok).toBe(false);
    restMock.mockResolvedValueOnce({ ok: true, json: async () => [] });
    expect(
      (
        await safeAuthorizeRelayOp(create, {
          ...cashier,
          permissions: { can_add_new_product: true },
        })
      ).ok,
    ).toBe(true);
  });

  it("allows only permissioned product-price overrides for the proven branch", async () => {
    const allowed = await safeAuthorizeRelayOp(
      {
        kind: "upsert",
        table: "settings_scoped",
        rows: [{
          scope: "BRANCH",
          scope_id: "STORE-A",
          key: "product_price:p-1",
          value: { selling_price: 12, ecom_price: 14 },
          row_version: 999,
          updated_by: "spoofed",
        }],
      },
      { ...cashier, permissions: { ...cashier.permissions, can_edit_product_price: true } },
    );
    expect(allowed.ok).toBe(true);
    if (allowed.ok && allowed.op.kind === "upsert") {
      expect(allowed.op.onConflict).toBe("scope,scope_id,key");
      expect(allowed.op.rows[0]).not.toHaveProperty("row_version");
      expect(allowed.op.rows[0]?.["updated_by"]).toBe("u-1");
    }

    for (const rows of [
      [{ scope: "BRANCH", scope_id: "STORE-B", key: "product_price:p-1", value: { selling_price: 12 } }],
      [{ scope: "GLOBAL", scope_id: "", key: "product_price:p-1", value: { selling_price: 12 } }],
      [{ scope: "BRANCH", scope_id: "STORE-A", key: "tax.rate", value: { selling_price: 12 } }],
    ]) {
      const denied = await safeAuthorizeRelayOp(
        { kind: "upsert", table: "settings_scoped", rows },
        { ...cashier, permissions: { ...cashier.permissions, can_edit_product_price: true } },
      );
      expect(denied.ok).toBe(false);
    }
  });

  it("enforces tender corrections on the backend", async () => {
    const denied = await safeAuthorizeRelayOp(
      { kind: "update", table: "sales", values: { payment_type: "cash" }, match: { id: "s1" } },
      cashier,
    );
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.code).toBe("PERMISSION_DENIED");

    const permissionAloneIsDenied = await safeAuthorizeRelayOp(
      { kind: "update", table: "sales", values: { payment_type: "cash" }, match: { id: "s1" } },
      { ...cashier, permissions: { ...cashier.permissions, can_edit_tenders: true } },
    );
    expect(permissionAloneIsDenied.ok).toBe(false);

    const allowed = await safeAuthorizeRelayOp(
      { kind: "update", table: "sales", values: { payment_type: "cash" }, match: { id: "s1" } },
      admin,
    );
    expect(allowed.ok).toBe(true);
  });

  it("keeps public availability flags central and POS-settings gated", async () => {
    const denied = await safeAuthorizeRelayOp(
      { kind: "upsert", table: "public_flags", rows: [{ key: "member_domain_enabled", enabled: true }] },
      cashier,
    );
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.code).toBe("PERMISSION_DENIED");

    const allowed = await safeAuthorizeRelayOp(
      { kind: "upsert", table: "public_flags", rows: [{ key: "member_domain_enabled", enabled: true }] },
      { ...cashier, permissions: { ...cashier.permissions, can_access_pos_settings: true } },
    );
    expect(allowed.ok).toBe(false);
    const adminWrite = await safeAuthorizeRelayOp({ kind: "upsert", table: "public_flags", rows: [{ key: "member_domain_enabled", enabled: true }] }, admin);
    expect(adminWrite.ok).toBe(true);
  });

  it("allows new and idempotent sale upserts but blocks tender changes", async () => {
    const sale = {
      id: "s-new",
      store_id: "STORE-A",
      payment_type: "cash",
      payments: [{ method: "cash", amount: 10 }],
    };
    restMock.mockResolvedValueOnce({ ok: true, json: async () => [] });
    expect(
      (await safeAuthorizeRelayOp({ kind: "upsert", table: "sales", rows: [sale] }, cashier)).ok,
    ).toBe(true);

    restMock.mockResolvedValueOnce({
      ok: true,
      json: async () => [
        {
          id: "s-new",
          payment_type: "cash",
          payments: [{ amount: 10, method: "cash" }],
        },
      ],
    });
    expect(
      (await safeAuthorizeRelayOp({ kind: "upsert", table: "sales", rows: [sale] }, cashier)).ok,
    ).toBe(true);

    restMock.mockResolvedValueOnce({
      ok: true,
      json: async () => [
        { id: "s-new", payment_type: "cash", payments: [{ method: "cash", amount: 10 }] },
      ],
    });
    expect(
      (await safeAuthorizeRelayOp({ kind: "upsert", table: "sales", rows: [sale] }, cashier)).ok,
    ).toBe(true);

    restMock.mockResolvedValueOnce({
      ok: true,
      json: async () => [
        { id: "s-new", payment_type: "card", payments: [{ method: "card", amount: 10 }] },
      ],
    });
    const changed = await safeAuthorizeRelayOp(
      { kind: "upsert", table: "sales", rows: [sale] },
      cashier,
    );
    expect(changed.ok).toBe(false);
    if (!changed.ok) expect(changed.code).toBe("PERMISSION_DENIED");
  });

  it("accepts correction history only from an administrator", async () => {
    const op = {
      kind: "insert" as const,
      table: "record_edits",
      rows: [{ record_type: "sale", record_id: "s1", store_id: "STORE-A" }],
    };
    expect((await safeAuthorizeRelayOp(op, cashier)).ok).toBe(false);
    expect((await safeAuthorizeRelayOp(op, admin)).ok).toBe(true);
  });

  it("allows a supervisor across branches", async () => {
    const out = await safeAuthorizeRelayOp(
      { kind: "update", table: "sales", values: { is_refunded: true }, match: { store_id: "STORE-B" } },
      admin,
    );
    expect(out.ok).toBe(true);
  });

  it("never writes tables outside the relay set", async () => {
    const out = await safeAuthorizeRelayOp(
      { kind: "insert", table: "app_users", rows: [{ id: "x" }] },
      cashier,
    );
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.code).toBe("TABLE_FORBIDDEN");
  });

  it("lets an administrator register a branch but not a cashier", async () => {
    const mine = await safeAuthorizeRelayOp(
      { kind: "insert", table: "stores", rows: [{ id: "STORE-A", name: "Main" }] },
      admin,
    );
    expect(mine.ok).toBe(true);

    const theirs = await safeAuthorizeRelayOp(
      { kind: "insert", table: "stores", rows: [{ id: "STORE-B", name: "Other" }] },
      cashier,
    );
    expect(theirs.ok).toBe(false);
    if (!theirs.ok) expect(theirs.code).toBe("STORE_FORBIDDEN");
  });

  it("lets a delegated location manager maintain another branch", async () => {
    const locationManager: RelayScope = {
      ...cashier,
      permissions: { ...cashier.permissions, can_manage_locations: true },
    };
    const out = await safeAuthorizeRelayOp(
      { kind: "upsert", table: "stores", rows: [{ id: "STORE-B", name: "Other" }] },
      locationManager,
    );
    expect(out.ok).toBe(true);
  });

  it("refuses a child row whose parent belongs to another branch", async () => {
    restMock.mockResolvedValue({ ok: true, json: async () => [{ store_id: "STORE-B" }] });
    const out = await safeAuthorizeRelayOp(
      { kind: "insert", table: "sale_items", rows: [{ id: "i", sale_id: "s2" }] },
      cashier,
    );
    expect(out.ok).toBe(false);
  });

  it("writes the cashier from the proven caller, not the payload", async () => {
    const out = await safeAuthorizeRelayOp(
      { kind: "insert", table: "sales", rows: [{ id: "1", cashier_name: "Someone else" }] },
      cashier,
    );
    expect(out.ok).toBe(true);
    if (out.ok && out.op.kind === "insert") {
      expect(out.op.rows[0]!["cashier_name"]).toBe("Amy");
      expect(out.op.rows[0]!["cashier_id"]).toBe("u-1");
    }
  });

  it("refuses a child whose parent the server has never seen", async () => {
    restMock.mockResolvedValue({ ok: true, json: async () => [] });
    const out = await safeAuthorizeRelayOp(
      { kind: "insert", table: "sale_items", rows: [{ id: "i", sale_id: "ghost" }] },
      cashier,
    );
    expect(out.ok).toBe(false);
  });

  it("accepts a child pushed alongside its parent", async () => {
    restMock.mockResolvedValue({ ok: true, json: async () => [] });
    const ops = [
      { kind: "insert" as const, table: "sales", rows: [{ id: "s9" }] },
      { kind: "insert" as const, table: "sale_items", rows: [{ id: "i", sale_id: "s9" }] },
    ];
    const out = await safeAuthorizeRelayOp(ops[1]!, cashier, batchInsertIds(ops));
    expect(out.ok).toBe(true);
    expect(restMock).toHaveBeenCalledWith("sale_items?id=eq.i&select=sale_id&limit=1");
  });

  it("refuses a transfer change by a branch at neither end", async () => {
    restMock.mockResolvedValue({
      ok: true,
      json: async () => [{ from_store_id: "STORE-B", to_store_id: "STORE-C" }],
    });
    const out = await safeAuthorizeRelayOp(
      { kind: "update", table: "stock_transfers", values: { status: "RECEIVED" }, match: { id: "t1" } },
      cashier,
    );
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.code).toBe("STORE_FORBIDDEN");
  });

  it("allows a transfer change by the receiving branch", async () => {
    restMock.mockResolvedValue({
      ok: true,
      json: async () => [{ from_store_id: "STORE-B", to_store_id: "STORE-A" }],
    });
    const out = await safeAuthorizeRelayOp(
      { kind: "update", table: "stock_transfers", values: { status: "RECEIVED" }, match: { id: "t1" } },
      cashier,
    );
    expect(out.ok).toBe(true);
  });

  it("asks a stale account to sign in again instead of failing blankly", async () => {
    const out = await safeAuthorizeRelayOp(
      { kind: "insert", table: "sales", rows: [{ id: "1" }] },
      { ...cashier, stale: true },
    );
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.code).toBe("SCOPE_STALE");
  });

  it("never lets a till write telemetry through the relay", async () => {
    const out = await safeAuthorizeRelayOp(
      { kind: "insert", table: "branch_telemetry", rows: [{ store_id: "STORE-B" }] },
      cashier,
    );
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.code).toBe("TABLE_FORBIDDEN");
  });

  it("keeps PIN tables out of the relay entirely", async () => {
    for (const table of ["cashiers", "pin_attempts", "user_roles", "terminal_tokens"]) {
      const out = await safeAuthorizeRelayOp(
        { kind: "insert", table, rows: [{ id: "x" }] },
        admin,
      );
      expect(out.ok).toBe(false);
      if (!out.ok) expect(out.code).toBe("TABLE_FORBIDDEN");
    }
  });

  it("writes the audit actor from the proven caller, not the payload", async () => {
    const out = await safeAuthorizeRelayOp(
      {
        kind: "insert",
        table: "audit_logs",
        rows: [{ id: "a1", user_name: "Someone else", user_id: "u-9" }],
      },
      cashier,
    );
    expect(out.ok).toBe(true);
    if (out.ok && out.op.kind === "insert") {
      expect(out.op.rows[0]!["user_name"]).toBe("Amy");
      expect(out.op.rows[0]!["user_id"]).toBe("u-1");
    }
  });

  it("refuses a cross-branch operational write from an ordinary cashier", async () => {
    const out = await safeAuthorizeRelayOp(
      { kind: "update", table: "drawer_events", values: { note: "x" }, match: { store_id: "STORE-B" } },
      cashier,
    );
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.code).toBe("STORE_FORBIDDEN");
  });

  it("refuses a caller with no branch at all", async () => {
    const out = await safeAuthorizeRelayOp(
      { kind: "insert", table: "sales", rows: [{ id: "1" }] },
      { ...cashier, storeId: null },
    );
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.code).toBe("SCOPE_MISSING");
  });

  it("lets a supervisor read-write across branches without spoofing", async () => {
    const out = await safeAuthorizeRelayOp(
      { kind: "insert", table: "sales", rows: [{ id: "1", store_id: "STORE-C" }] },
      admin,
    );
    expect(out.ok).toBe(true);
    if (out.ok && out.op.kind === "insert") expect(out.op.rows[0]!["store_id"]).toBe("STORE-C");
  });
});

describe("management and branch-bound devices", () => {
  it("allows explicitly permitted PC staff without settings or supervisor authority", async () => {
    restMock.mockResolvedValue(Response.json([{ user_id: "u", role: "staff", role_slug: "cashier", store_id: "STORE-A", is_active: true, permissions: { can_use_management_pc: true, can_access_pos_settings: false, "page:settings-mobile-terminals": false } }]));
    const scope = await resolveRelayScope({ kind: "staff", label: "User", authUserId: "id", terminalId: "pc", managementDevice: true });
    expect(scope).toMatchObject({ storeId: "STORE-A", isSupervisor: false, branchRestricted: true });
    expect(scope.permissions.can_use_management_pc).toBe(true);
    expect((await safeAuthorizeRelayOp({ kind: "insert", table: "sales", rows: [{ id: "s", store_id: "STORE-B" }] }, scope)).ok).toBe(false);
  });
  it("honors a revoked PC grant for a supervisor", async () => {
    restMock.mockResolvedValue(Response.json([{ user_id: "u", role: "manager", role_slug: "supervisor", is_active: true, permissions: { can_use_management_pc: false, can_access_pos_settings: true } }]));
    await expect(resolveRelayScope({ kind: "staff", label: "User", authUserId: "id", managementDevice: true })).rejects.toThrow("not permitted");
  });
  it("allows explicitly permitted mobile staff without granting cross-branch authority", async () => {
    restMock.mockImplementation(async () => Response.json([{ user_id: "u", role: "staff", role_slug: "staff", store_id: "STORE-A", is_active: true, permissions: { can_use_management_mobile: true } }]));
    const scope = await resolveRelayScope({ kind: "staff", label: "User", authUserId: "id", terminalId: "phone", managementDevice: true, managementMobileDevice: true });
    expect(scope).toMatchObject({ storeId: "STORE-A", isSupervisor: false, branchRestricted: true });
    expect((await safeAuthorizeRelayOp({ kind: "insert", table: "sales", rows: [{ id: "s", store_id: "STORE-B" }] }, scope)).ok).toBe(false);
    await expect(resolveRelayScope({ kind: "staff", label: "User", authUserId: "id", managementDevice: true })).rejects.toThrow("administrator or supervisor");
  });
  it("honors an explicit mobile permission denial for supervisors", async () => {
    restMock.mockResolvedValue(Response.json([{ user_id: "u", role: "manager", role_slug: "supervisor", store_id: null, is_active: true, permissions: { can_use_management_mobile: false } }]));
    await expect(resolveRelayScope({ kind: "staff", label: "User", authUserId: "id", managementDevice: true, managementMobileDevice: true })).rejects.toThrow("not permitted");
  });
  it("never allows disabled mobile staff even with the permission", async () => {
    restMock.mockResolvedValue(Response.json([{ user_id: "u", role: "staff", store_id: "STORE-A", is_active: false, permissions: { can_use_management_mobile: true } }]));
    await expect(resolveRelayScope({ kind: "staff", label: "User", authUserId: "id", managementDevice: true, managementMobileDevice: true })).rejects.toThrow("not permitted");
  });
  it.each(["staff", "manager", "admin"])("resolves %s only from the current account", async role => {
    restMock.mockResolvedValue(Response.json([{ user_id: "u", full_name: "User", role, role_slug: role === "manager" ? "supervisor" : role, store_id: "STORE-A", is_active: true, permissions: {} }]));
    const resolving = resolveRelayScope({ kind: "staff", label: "User", authUserId: "auth-id", terminalId: "phone", managementDevice: true });
    if (role === "staff") await expect(resolving).rejects.toThrow("administrator or supervisor");
    else expect(await resolving).toMatchObject({ storeId: "STORE-A", branchRestricted: true, isSupervisor: true });
  });
  it("does not grant a machine identity management access", async () => {
    await expect(resolveRelayScope({ kind: "terminal", label: "phone", managementDevice: true })).rejects.toThrow("administrator or supervisor");
  });
  it("keeps all-branch management users unbound", async () => {
    restMock.mockResolvedValue(Response.json([{ user_id: "u", role: "manager", role_slug: "supervisor", store_id: null, is_active: true, permissions: {} }]));
    expect(await resolveRelayScope({ kind: "staff", label: "User", authUserId: "id", terminalId: "phone", managementDevice: true })).toMatchObject({ storeId: null, branchRestricted: false });
  });
  it("blocks even an administrator from writing a different branch on a bound device", async () => {
    const scope = { ...admin, terminalId: "pc", branchRestricted: true };
    expect((await safeAuthorizeRelayOp({ kind: "insert", table: "sales", rows: [{ id: "s", store_id: "STORE-B" }] }, scope)).ok).toBe(false);
    const own = await safeAuthorizeRelayOp({ kind: "update", table: "shifts", match: { id: "s" }, values: { note: "note" } }, scope);
    expect(own.ok).toBe(true);
    if (own.ok && own.op.kind === "update") expect(own.op.match.store_id).toBe("STORE-A");
  });
});

it("refuses a disabled supervisor on a management phone", async () => {
  restMock.mockResolvedValue(Response.json([{ user_id: "u", role: "manager", role_slug: "supervisor", is_active: false, store_id: null }]));
  await expect(resolveRelayScope({ kind: "staff", label: "User", authUserId: "auth-id", managementDevice: true })).rejects.toThrow("administrator or supervisor");
});

describe("bounded relay ownership checks", () => {
  const key = (i: number) => "00000000-0000-4000-8000-" + String(i).padStart(12, "0");
  const operation = (count = 2) => ({
    kind: "insert" as const, table: "sale_items",
    rows: Array.from({ length: count }, (_,i) => ({ id: key(i + 1), sale_id: key(100 + i) })),
  });
  const page = (rows: unknown[], count = rows.length) => Response.json(rows, {
    headers: { "content-range": (rows.length ? "0-" + (rows.length-1) : "*") + "/" + count },
  });

  it("checks both ownership levels for 64 items in four bounded reads", async () => {
    restMock.mockImplementation(async (path: string, init: {prefer:string}) => {
      expect(init.prefer).toBe("count=exact");
      const ids = path.match(/id=in\.\(([^)]+)\)/)?.[1].split(",") ?? [];
      expect(ids).toHaveLength(32);
      if (path.startsWith("sale_items?")) return page([]);
      return page(ids.map(id => ({ id, store_id: "STORE-A" })).reverse());
    });
    const op = operation(64);
    expect(await safeAuthorizeRelayOp(op, cashier)).toMatchObject({ ok: true, op });
    expect(restMock).toHaveBeenCalledTimes(4);
  });

  it("checks a single shared parent just once and handles a partial final key batch", async () => {
    const op = operation(33);
    for (const item of op.rows) item.sale_id = key(100);
    restMock.mockResolvedValueOnce(page([])).mockResolvedValueOnce(page([{ id: key(33), sale_id: key(100) }]))
      .mockResolvedValueOnce(Response.json([{ store_id: "STORE-A" }]));
    expect(await safeAuthorizeRelayOp(op, cashier)).toMatchObject({ ok: true, op });
    expect(restMock).toHaveBeenCalledTimes(3);
    expect(restMock.mock.calls[2][0]).toContain("sales?id=eq." + key(100));
  });

  it("checks a previously saved parent even if two requested parents are permitted", async () => {
    restMock.mockResolvedValueOnce(page([{ id: key(2), sale_id: key(300) }]))
      .mockResolvedValueOnce(page([100,101,300].map(i => ({ id: key(i), store_id: i === 300 ? "B" : "STORE-A" }))));
    expect(await safeAuthorizeRelayOp(operation(), cashier)).toMatchObject({ ok: false, code: "STORE_FORBIDDEN" });
    expect(restMock.mock.calls[1][0]).toContain(key(300));
  });

  it.each([
    () => page([], 1),
    () => Response.json([]),
    () => page([{ id: key(9), sale_id: key(100) }]),
    () => page([{ id: key(1) }]),
    () => page([null]),
    () => new Response(null, { status: 403 }),
  ])("stops before checking new parents on an unproven child result", async answer => {
    restMock.mockResolvedValueOnce(answer());
    expect(await safeAuthorizeRelayOp(operation(), cashier)).toMatchObject({ ok: false });
    expect(restMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    () => page([{ id: key(100), store_id: "STORE-A" }]),
    () => page([{ id: key(100), store_id: "STORE-A" }, {id: key(101), store_id: "B"}]),
    () => page([100,100].map(i => ({ id: key(i), store_id: "STORE-A" }))),
    () => page([100,101].map(i => ({ id: key(i), store_id: "STORE-A" })), 3),
  ])("denies missing, foreign, duplicate and incomplete parent results", async answer => {
    restMock.mockResolvedValueOnce(page([])).mockResolvedValueOnce(answer());
    expect(await safeAuthorizeRelayOp(operation(), cashier)).toMatchObject({ ok: false });
  });
});
