import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  staff: vi.fn(),
  relayAllowed: vi.fn(),
  relay: vi.fn(),
  persist: vi.fn(),
  ack: vi.fn(),
  wake: vi.fn(),
  local: vi.fn(),
  from: vi.fn(),
  upsert: vi.fn(),
  range: vi.fn(),
  checkpoint: vi.fn(),
  getUser: vi.fn(),
  getSession: vi.fn(),
  rpc: vi.fn(),
  expired: vi.fn(),
  allTables: false,
}));
vi.mock("@/integrations/supabase/external-client", () => ({
  supabaseExternal: {
    from: mocks.from,
    auth: { getUser: mocks.getUser, getSession: mocks.getSession },
  },
  externalClientSnapshot: () => ({
    from: mocks.from,
    auth: { getUser: mocks.getUser, getSession: mocks.getSession },
    rpc: mocks.rpc,
  }),
}));
vi.mock("@/core/api/sync-relay", () => ({
  hasStaffSession: mocks.staff,
  canRelay: mocks.relayAllowed,
  relayOp: mocks.relay,
}));
vi.mock("@/core/local-db/local-db", () => ({ localDb: mocks.local }));
vi.mock("../browser-sync-outbox", async load => ({
  ...await load<typeof import("../browser-sync-outbox")>(),
  persistBrowserBatch: mocks.persist,
  acknowledgeBrowserBatch: mocks.ack,
  wakeBrowserOutbox: mocks.wake,
}));
vi.mock("../sync-outbox", () => ({ isOnline: () => true, isOnlineSyncEnabled: () => true }));
vi.mock("../sync-status", () => ({
  syncState: () => ({}),
  setSyncState: vi.fn(),
  lastSuccessfulPull: () => null,
  lastTablePull: () => null,
  setLastTablePull: mocks.checkpoint,
  setLastSuccessfulPull: mocks.checkpoint,
}));
vi.mock("../sync-policy", () => ({ tableSyncAllowed: (table: string) => mocks.allTables || table === "products" }));
vi.mock("../sync-progress", () => ({
  beginSyncRun: vi.fn(),
  endSyncRun: vi.fn(),
  markTableSync: vi.fn(),
}));
vi.mock("../sync-log", () => ({ logSync: vi.fn() }));
vi.mock("../sync-audit", () => ({ recordSync: vi.fn() }));
vi.mock("../session-expiry", async (loadOriginal) => ({
  ...(await loadOriginal<typeof import("../session-expiry")>()),
  notifySessionExpired: mocks.expired,
}));

import { pullDelta, runOpLive } from "../sync-engine";
import { bumpSessionEpoch } from "../session-epoch";
import { commitOps, db } from "@/core/api/pos-db";
import { importFailureReason, isSystemicImportFailure, persistBatchWithIsolation } from "../product-import";
import type { Product } from "@/core/types/pos-types";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.allTables = false;
  mocks.staff.mockReturnValue(false);
  mocks.local.mockReturnValue(null);
  mocks.relayAllowed.mockReturnValue(true);
  mocks.relay.mockResolvedValue({ ok: true });
  mocks.persist.mockResolvedValue("test-batch");
  mocks.ack.mockResolvedValue(undefined);
  mocks.upsert.mockResolvedValue({ error: null });
  mocks.getUser.mockResolvedValue({ data: { user: { id: "staff-1" } }, error: null });
  mocks.getSession.mockResolvedValue({
    data: { session: { access_token: "staff-jwt" } },
    error: null,
  });
  mocks.rpc.mockResolvedValue({ data: [{ is_active: true }], error: null });
  const query = {
    select: vi.fn(),
    gt: vi.fn(),
    lte: vi.fn(),
    order: vi.fn(),
    range: mocks.range,
    upsert: mocks.upsert,
  };
  for (const method of [query.select, query.gt, query.lte, query.order])
    method.mockReturnValue(query);
  mocks.from.mockReturnValue(query);
});

describe("cashier sign-in recording without history read access", () => {
  const op = { kind: "upsert" as const, table: "shift_sessions", rows: [{ id: "session-1", store_id: "branch-1" }] };
  it("uses the verified relay without first provoking a direct RLS denial", async () => {
    mocks.staff.mockReturnValue(true);
    await runOpLive("Saving shift sign-in", op);
    expect(mocks.relay).toHaveBeenCalledExactlyOnceWith(op);
    expect(mocks.from).not.toHaveBeenCalled();
  });
  it("preserves a denied relay result instead of bypassing its branch checks", async () => {
    mocks.relay.mockResolvedValue({ok: false, error: "Branch forbidden"});
    await expect(runOpLive("Saving shift sign-in", op)).rejects.toThrow("Branch forbidden");
    expect(mocks.from).not.toHaveBeenCalled();
  });
});

describe("catalogue saves with an authorized server session", () => {
  const row = { id: "new-product", name: "Test shoe", barcode: "001234", owner_store_id: "branch-1" };
  it("keeps an unconfirmed batch for retry and acknowledges only a confirmed save", async () => {
    mocks.staff.mockReturnValue(true);
    const op = { kind: "upsert" as const, table: "products", rows: [row] };
    mocks.relay.mockResolvedValueOnce({ ok: false, code: "SAVE_UNCONFIRMED", error: "No receipt" });
    await expect(commitOps("Saving product", [op])).resolves.toBe("offline");
    expect(mocks.ack).not.toHaveBeenCalled();
    expect(mocks.wake).toHaveBeenCalledOnce();
    await expect(commitOps("Saving product", [op])).resolves.toBe("cloud");
    expect(mocks.ack).toHaveBeenCalledExactlyOnceWith("test-batch");
    expect(mocks.relay.mock.calls).toEqual([[op], [op]]);
    expect(mocks.from).not.toHaveBeenCalled();
  });
  it("does not resubmit an uncertain import when durable browser storage is unavailable", async () => {
    mocks.staff.mockReturnValue(true);
    mocks.persist.mockRejectedValue(new Error("Offline storage could not open"));
    // The exact relay response for a write whose returned IDs did not confirm
    // acceptance. The server may already have committed the original IDs.
    mocks.relay.mockResolvedValueOnce({
      ok: false, code: "SAVE_UNCONFIRMED",
      error: "The server did not confirm the product save. Check Inventory before trying again.",
    });
    const products: Product[] = [1, 2].map(n => ({
      id: `import-product-${n}`, name: `Test item ${n}`, sku: `SKU-${n}`, barcode: `000${n}`,
      category: "Test", price: 10, cost: 5, stockByStore: { "branch-1": 0 },
      reorderLevel: 10, taxRate: 0, ownerStoreId: "branch-1", archived: true,
    }));
    const saved = vi.fn(), failed = vi.fn();
    await persistBatchWithIsolation(products, records => db.commitProducts(records), saved, failed);
    expect(mocks.relay).toHaveBeenCalledOnce();
    expect(mocks.relay.mock.calls[0][0]).toMatchObject({
      table: "products", kind: "upsert",
      rows: products.map(product => ({ id: product.id, sku: product.sku, barcode: product.barcode, owner_store_id: "branch-1" })),
    });
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.ack).not.toHaveBeenCalled();
    expect(mocks.wake).not.toHaveBeenCalled();
    expect(saved).not.toHaveBeenCalled();
    expect(failed).toHaveBeenCalledExactlyOnceWith(products, expect.objectContaining({ code: "SAVE_UNCONFIRMED" }));
    const error = failed.mock.calls[0][1];
    expect(isSystemicImportFailure(error)).toBe(true);
    expect(importFailureReason(error)).toMatch(/confirm.*review.*before retrying/i);
  });
  it.each(["insert", "upsert"] as const)("routes a signed-in staff %s directly to the POS server", async kind => {
    mocks.staff.mockReturnValue(true);
    const op = { kind, table: "products", rows: [row] };
    await runOpLive("Saving product", op);
    expect(mocks.relay).toHaveBeenCalledExactlyOnceWith(op);
    expect(mocks.from).not.toHaveBeenCalled();
  });
  it("keeps the product IDs and owner on a retry after an uncertain response", async () => {
    mocks.staff.mockReturnValue(true);
    const op = { kind: "upsert" as const, table: "products", rows: [row, { ...row, id: "new-2", barcode: "002345" }] };
    mocks.relay.mockResolvedValueOnce({ ok: false, error: "Network timeout" });
    await expect(runOpLive("Saving products", op)).rejects.toThrow("Network timeout");
    await runOpLive("Saving products", op);
    expect(mocks.relay.mock.calls).toEqual([[op], [op]]);
    expect(mocks.from).not.toHaveBeenCalled();
  });
  it.each(["Permission denied", "Branch forbidden", "Sign in again", "Save unconfirmed"])(
    "does not retry a refused product through direct access (%s)", async error => {
      mocks.staff.mockReturnValue(true);
      mocks.relay.mockResolvedValueOnce({ ok: false, error });
      await expect(runOpLive("Saving product", { kind: "upsert", table: "products", rows: [row] })).rejects.toThrow(error);
      expect(mocks.relay).toHaveBeenCalledTimes(1);
      expect(mocks.from).not.toHaveBeenCalled();
    },
  );
});

describe("protected background table access", () => {
  it("passes the cloud held-order guard code back to the register", async () => {
    mocks.relayAllowed.mockReturnValue(false);
    const error = { code: "P0001", message: "This shift is closing or closed. The draft cannot be changed." };
    mocks.upsert.mockResolvedValueOnce({ error });
    await expect(runOpLive("Holding ticket", {
      kind: "upsert", table: "held_orders", rows: [{ id: "ticket-1", store_id: "branch-1" }],
    })).rejects.toMatchObject(error);
    expect(mocks.relay).not.toHaveBeenCalled();
  });

  it("does not send anonymous delta reads or advance their checkpoints", async () => {
    await expect(pullDelta()).resolves.toEqual({ merged: 0 });
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.checkpoint).not.toHaveBeenCalled();
  });

  it("stops the remaining tables when sign-out overtakes an in-flight read", async () => {
    mocks.staff.mockReturnValue(true);
    mocks.allTables = true;
    mocks.range.mockImplementationOnce(async () => {
      bumpSessionEpoch();
      mocks.staff.mockReturnValue(false);
      return { data: [{id: "product-1"}], error: null };
    });
    await expect(pullDelta()).resolves.toEqual({ merged: 0 });
    expect(mocks.from).toHaveBeenCalledExactlyOnceWith("products");
    expect(mocks.checkpoint).not.toHaveBeenCalled();
    expect(mocks.expired).not.toHaveBeenCalled();
  });
  it("does not let an old Auth response expire a newer sign-in", async () => {
    mocks.staff.mockReturnValue(true);
    mocks.getUser.mockImplementationOnce(async () => {
      bumpSessionEpoch();
      return {data: {user: null}, error: {status: 403, message: "Session not found"}};
    });
    await pullDelta();
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.expired).not.toHaveBeenCalled();
  });
  it("leaves Electron pulls to its worker even with a staff session", async () => {
    mocks.staff.mockReturnValue(true);
    mocks.local.mockReturnValue({});
    await pullDelta();
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("does not retry a permission denial against another timestamp column", async () => {
    mocks.staff.mockReturnValue(true);
    mocks.range.mockResolvedValue({
      data: null,
      error: { code: "42501", message: "permission denied for table products" },
    });
    await pullDelta();
    expect(mocks.from).toHaveBeenCalledTimes(1);
  });

  it("does not probe business tables after Supabase rejects a stale staff session", async () => {
    mocks.staff.mockReturnValue(true);
    mocks.getUser.mockResolvedValue({
      data: { user: null },
      error: { status: 403, message: "invalid token" },
    });
    await expect(pullDelta()).resolves.toEqual({ merged: 0 });
    expect(mocks.getUser).toHaveBeenCalledTimes(1);
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.expired).toHaveBeenCalledTimes(1);
  });

  it("does not sign staff out for a temporary auth network failure", async () => {
    mocks.staff.mockReturnValue(true);
    mocks.getUser.mockResolvedValue({
      data: { user: null },
      error: { status: 0, message: "Failed to fetch" },
    });
    await expect(pullDelta()).resolves.toEqual({ merged: 0 });
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.expired).not.toHaveBeenCalled();
  });

  it("does not sign staff out when the auth request rejects", async () => {
    mocks.staff.mockReturnValue(true);
    mocks.getUser.mockRejectedValue(new TypeError("network unavailable"));
    await expect(pullDelta()).resolves.toEqual({ merged: 0 });
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.expired).not.toHaveBeenCalled();
  });

  it("still falls back for a genuinely missing timestamp column", async () => {
    mocks.staff.mockReturnValue(true);
    mocks.range
      .mockResolvedValueOnce({
        data: null,
        error: { code: "42703", message: "column products.updated_at does not exist" },
      })
      .mockResolvedValueOnce({ data: [], error: null });
    await pullDelta();
    expect(mocks.from).toHaveBeenCalledTimes(2);
  });

  it("does not probe business tables for a valid non-staff Supabase user", async () => {
    mocks.staff.mockReturnValue(true);
    mocks.rpc.mockResolvedValue({ data: [], error: null });
    await expect(pullDelta()).resolves.toEqual({ merged: 0 });
    expect(mocks.rpc).toHaveBeenCalledWith("current_app_user");
    expect(mocks.from).not.toHaveBeenCalled();
  });
});

const auditRows = [
  {
    id: "entry-1",
    at: "2026-09-29T14:02:00Z",
    staffName: "Cashier",
    category: "Sales",
    action: "Sale",
    module: "POS",
    details: { storeId: "branch-1" },
  },
];

describe("PIN audit uploads", () => {
  it("sends audit rows through the proven relay", async () => {
    await expect(db.pushAuditLogs(auditRows)).resolves.toEqual(["entry-1"]);
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.relay).toHaveBeenCalledWith(
      expect.objectContaining({
        table: "audit_logs",
        rows: [expect.objectContaining({ id: "entry-1", store_id: "branch-1" })],
      }),
    );
  });

  it("does not acknowledge failed relay uploads or fall back to anonymous writes", async () => {
    mocks.relay.mockResolvedValue({ ok: false, error: "Unavailable" });
    await expect(db.pushAuditLogs(auditRows)).rejects.toThrow("Unavailable");
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("keeps unsigned audit entries pending without a database request", async () => {
    mocks.relayAllowed.mockReturnValue(false);
    await expect(db.pushAuditLogs(auditRows)).rejects.toThrow("Sign in");
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.relay).not.toHaveBeenCalled();
  });
});

describe("signed-in audit uploads", () => {
  it("preserves branch ownership on direct Supabase writes", async () => {
    mocks.staff.mockReturnValue(true);

    await expect(db.pushAuditLogs(auditRows)).resolves.toEqual(["entry-1"]);

    expect(mocks.from).toHaveBeenCalledWith("audit_logs");
    expect(mocks.upsert).toHaveBeenCalledWith(
      [expect.objectContaining({ id: "entry-1", store_id: "branch-1" })],
      { onConflict: "id", ignoreDuplicates: true },
    );
    expect(mocks.relay).not.toHaveBeenCalled();
  });

  it("does not probe protected tables when Auth has no bearer session", async () => {
    mocks.staff.mockReturnValue(true);
    mocks.getSession.mockResolvedValue({ data: { session: null }, error: null });
    await expect(pullDelta()).resolves.toEqual({ merged: 0 });
    expect(mocks.from).not.toHaveBeenCalled();
  });
});
