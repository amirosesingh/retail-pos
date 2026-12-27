import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

describe("SQL Server checkpoints 7 through 12", () => {
  it("validates same-aggregate sale items by their explicit branch", () => {
    const schema = readFileSync("supabase/schema.sql", "utf8");
    const migration = readFileSync(
      "supabase/migrations/20260927085119_fix_sale_item_aggregate_branch_guard.sql",
      "utf8",
    );
    const guard = "r->>'branch_id' IS NULL OR r->>'branch_id'<>p_branch_id";
    expect(schema).toContain("WHEN 'sale_items' THEN SELECT COALESCE(jsonb_agg");
    expect(schema).toContain(guard);
    expect(migration).toContain(guard);
    expect(migration).toContain("unexpected sale_items guard; migration stopped safely");
  });

  it("deploys the canonical explicit-branch guard to change-tracked sale items", () => {
    const schema = readFileSync("supabase/schema.sql", "utf8");
    const migration = readFileSync(
      "supabase/migrations/20260927090830_fix_sale_item_batch_branch_guard.sql",
      "utf8",
    );
    const guard = "COALESCE(p_rows,'[]'::jsonb)) r WHERE r->>'branch_id' IS NULL OR r->>'branch_id'<>p_branch_id";
    expect(schema).toContain(guard);
    expect(migration).toContain(guard);
    expect(migration).toContain("unexpected sale_items guard; migration stopped safely");
  });

  it("canonicalizes missing or SQL-equivalent audit branches before enforcing isolation", () => {
    const schema = readFileSync("supabase/schema.sql", "utf8");
    const migration = readFileSync(
      "supabase/migrations/20260927085816_normalize_legacy_audit_log_branch.sql",
      "utf8",
    );
    const stamp = "NULLIF(btrim(r->>'store_id'),'') IS NULL OR lower(btrim(r->>'store_id'))=lower(btrim(p_branch_id)) THEN r||jsonb_build_object('store_id',p_branch_id)";
    const reject = "WHERE r->>'store_id' IS NULL OR r->>'store_id'<>p_branch_id";
    expect(schema).toContain(stamp);
    expect(schema).toContain(reject);
    expect(migration).toContain("NULLIF(btrim(r->>'store_id'),'') IS NULL THEN r||jsonb_build_object('store_id',p_branch_id)");
    expect(migration).toContain("WHERE r->>'store_id'<>p_branch_id");
    expect(migration).toContain("unexpected audit_logs guard; migration stopped safely");
  });

  it("uses stable batch identities and a transactional cloud aggregate receipt", async () => {
    const { stableUuid } = await import("../../../electron/db/repositories/aggregates.cjs");
    const { collapseChanges } = await import("../../../electron/sync/push-worker.cjs");
    const payload = { branchId: "B1", table: "sales", from: 9, changes: [{ version: 10, key: { id: "S1" } }] };
    expect(stableUuid(payload)).toBe(stableUuid(JSON.parse(JSON.stringify(payload))));

    const schema = readFileSync("supabase/schema.sql", "utf8");
    expect(schema).toContain("pos_sync_push_aggregate");
    expect(schema).toContain("SYNC_IDEMPOTENCY_MISMATCH");
    expect(schema).toMatch(/FOR v_op[\s\S]+INSERT INTO public\.sync_idempotency_receipts/);
    expect(schema).toContain("SYNC_BRANCH_FORBIDDEN");
    expect(schema).toMatch(/sync_delete_sales\(p_changes jsonb,p_branch_id text,p_terminal_id text\)/);
    expect(schema).toContain("REVOKE ALL ON FUNCTION public.sync_apply_sales(jsonb) FROM PUBLIC");
    expect(schema).toMatch(/sync_apply_item_activity_logs[\s\S]+stock_apply_delta/);
    expect(schema).toMatch(/sync_apply_products[\s\S]+DO UPDATE SET[\s\S]+WHERE EXCLUDED\."row_version">public\."products"\."row_version"/);
    expect(schema).toMatch(/pos_sync_push_aggregate[\s\S]+product_rows\(row_value\)/);
    expect(collapseChanges([
      { entity_type: "sales", entity_id: "S1", operation: "delete" },
      { entity_type: "sales", entity_id: "S1", operation: "insert" },
    ])).toEqual([{ entity_type: "sales", entity_id: "S1", operation: "insert" }]);
  });

  it("rolls back inbound data without advancing its cursor", async () => {
    const commit = vi.fn(); const rollback = vi.fn();
    class Transaction { begin = vi.fn(); commit = commit; rollback = rollback; }
    const checkpoints = { get: vi.fn().mockResolvedValue(null), save: vi.fn() };
    const cloud = {
      pullBatch: vi.fn().mockResolvedValue({ count: 1, cursor: 8, rows: [{ table_name: "products", entity_id: '{"id":"P1"}', row_version: 2, row_data: { id: "P1" } }], tombstones: [] }),
      applyLocalBatch: vi.fn().mockRejectedValue(new Error("injected apply failure")),
    };
    const reader = { unacknowledged: vi.fn().mockResolvedValue(new Set()) };
    const conflicts = { record: vi.fn() };
    const { PullWorker } = await import("../../../electron/sync/pull-worker.cjs");
    const worker = new PullWorker({ connectionManager: { sql: () => ({ Transaction, ISOLATION_LEVEL: { SERIALIZABLE: 4 } }), pool: {} }, cloud, checkpoints, reader, conflicts, registry: { tables: [{ cloudTable: "products", sqlServerTable: "products", dependencyOrder: 1 }] } });
    await expect(worker.run({ branchId: "B1" })).rejects.toThrow("injected");
    expect(rollback).toHaveBeenCalledOnce();
    expect(commit).not.toHaveBeenCalled();
    expect(checkpoints.save).not.toHaveBeenCalled();
  });

  it("loads store groups before a store arrives ahead of its parent in the feed", async () => {
    const applied: string[] = [];
    const appliedRows: unknown[] = [];
    class Transaction {
      begin = vi.fn();
      commit = vi.fn();
      rollback = vi.fn();
    }
    class Request {
      input = vi.fn();
      query = vi.fn().mockResolvedValue({ recordset: [] });
    }
    const checkpoints = { get: vi.fn().mockResolvedValue(null), save: vi.fn() };
    const cloud = {
      pullBatch: vi.fn().mockResolvedValue({
        count: 1, cursor: 8,
        rows: [{ table_name: "stores", entity_id: '{"id":"S1"}', row_data: { id: "S1", group_id: "G1" } }],
        tombstones: [],
      }),
      bootstrapPage: vi.fn().mockResolvedValue({ rows: [{ id: "G1" }, { id: "G2" }], cursor: null }),
      applyLocalBatch: vi.fn(async (_transaction: unknown, table: { cloudTable: string }, batch: unknown) => {
        applied.push(table.cloudTable);
        if (table.cloudTable === "store_groups") appliedRows.push(batch);
      }),
    };
    const registry = { tables: [
      { cloudTable: "store_groups", sqlServerTable: "store_groups", dependencyOrder: 0, columns: [{ cloudColumn: "id", primaryKey: true }] },
      { cloudTable: "stores", sqlServerTable: "stores", dependencyOrder: 1, columns: [{ cloudColumn: "id", primaryKey: true }] },
    ] };
    const worker = new (await import("../../../electron/sync/pull-worker.cjs")).PullWorker({
      connectionManager: { sql: () => ({ Request, Transaction, ISOLATION_LEVEL: { SERIALIZABLE: 4 } }), pool: {} },
      cloud, checkpoints, registry,
      reader: { unacknowledged: vi.fn().mockResolvedValue(new Set()) },
      conflicts: { record: vi.fn() },
    });
    await expect(worker.run({ branchId: "B1" })).resolves.toMatchObject({ merged: 1 });
    expect(applied).toEqual(["store_groups", "stores"]);
    expect(appliedRows).toEqual([{ rows: [{ entity_id: '{"id":"G1"}', row_data: { id: "G1" }, tombstone: false }], tombstones: [] }]);
    expect(checkpoints.save).toHaveBeenCalledWith("B1", "__feed__", "pull", { committed_cursor: 8 }, expect.any(Transaction));
  });

  it("does not apply a store or advance the feed if its group refresh fails", async () => {
    class Transaction {
      begin = vi.fn();
      commit = vi.fn();
      rollback = vi.fn();
    }
    class Request {
      input = vi.fn();
      query = vi.fn().mockResolvedValue({ recordset: [] });
    }
    const checkpoints = { get: vi.fn().mockResolvedValue(null), save: vi.fn() };
    const cloud = {
      pullBatch: vi.fn().mockResolvedValue({
        count: 1, cursor: 8,
        rows: [{ table_name: "stores", entity_id: '{"id":"S1"}', row_data: { id: "S1", group_id: "G1" } }],
        tombstones: [],
      }),
      bootstrapPage: vi.fn().mockRejectedValue(new Error("group refresh failed")),
      applyLocalBatch: vi.fn(),
    };
    const worker = new (await import("../../../electron/sync/pull-worker.cjs")).PullWorker({
      connectionManager: { sql: () => ({ Request, Transaction, ISOLATION_LEVEL: { SERIALIZABLE: 4 } }), pool: {} },
      cloud, checkpoints,
      registry: { tables: [{ cloudTable: "store_groups", sqlServerTable: "store_groups", dependencyOrder: 0, columns: [{ cloudColumn: "id", primaryKey: true }] }] },
      reader: { unacknowledged: vi.fn() }, conflicts: { record: vi.fn() },
    });
    await expect(worker.run({ branchId: "B1" })).rejects.toThrow("group refresh failed");
    expect(cloud.applyLocalBatch).not.toHaveBeenCalled();
    expect(checkpoints.save).not.toHaveBeenCalled();
  });

  it("retries an uncertain outbound commit with the exact same batch ID", async () => {
    vi.useFakeTimers();
    try {
      const change = { version: 4, operation: "I", remote: false, key: { id: "S1" }, entityId: '{"id":"S1"}' };
      const reader = {
        pendingAggregates: vi.fn().mockResolvedValue([]),
        changedIds: vi.fn().mockResolvedValueOnce([change]).mockResolvedValueOnce([]),
        rows: vi.fn().mockResolvedValue([{ id: "S1", store_id: "B1" }]),
      };
      const cloud = { pushBatch: vi.fn(async (batch: { batchId: string }) => ({ ok: true, replayed: true, batch_id: batch.batchId }))
        .mockRejectedValueOnce(new Error("ack lost")) };
      const checkpoints = { get: vi.fn().mockResolvedValue({ change_tracking_version: 3 }), save: vi.fn() };
      const { PushWorker } = await import("../../../electron/sync/push-worker.cjs");
      const worker = new PushWorker({ reader, cloud, checkpoints, registry: { tables: [{ cloudTable: "sales", sqlServerTable: "sales", dependencyOrder: 0, direction: "bidirectional", columns: [{ primaryKey: true }] }] } });
      const running = worker.run({ branchId: "B1" });
      await vi.runAllTimersAsync();
      await expect(running).resolves.toMatchObject({ pushed: 1 });
      expect(cloud.pushBatch).toHaveBeenCalledTimes(2);
      expect(cloud.pushBatch.mock.calls[0][0].batchId).toBe(cloud.pushBatch.mock.calls[1][0].batchId);
      expect(reader.rows).toHaveBeenCalledWith(
        expect.objectContaining({ sqlServerTable: "sales" }),
        [change],
        { branchId: "B1" },
      );
      expect(checkpoints.save).toHaveBeenCalledWith("B1", "sales", "push", { change_tracking_version: 4 });
    } finally { vi.useRealTimers(); }
  });

  it("repairs normal branch batches while still filtering cached settings rows", async () => {
    const purchase = { version: 4, operation: "I", remote: false, key: { id: "P1" } };
    const cached = { version: 5, operation: "I", remote: false,
      key: { scope: "GLOBAL", scope_id: "", key: "cached" } };
    const branch = { version: 6, operation: "I", remote: false,
      key: { scope: "BRANCH", scope_id: "B1", key: "price" } };
    const reader = {
      pendingAggregates: vi.fn().mockResolvedValue([]),
      changedIds: vi.fn()
        .mockResolvedValueOnce([purchase]).mockResolvedValueOnce([])
        .mockResolvedValueOnce([cached, branch]).mockResolvedValueOnce([]),
      rows: vi.fn(async (table, changes) => table.cloudTable === "purchase_orders"
        ? [{ id: "P1", store_id: null }]
        : changes.map((change: { key: Record<string, string> }) => ({ ...change.key, value: "1" }))),
    };
    const cloud = { pushBatch: vi.fn(async (batch: { batchId: string; rows: unknown[]; changes: unknown[] }) => ({ ok: true, batch_id: batch.batchId })), terminalId: () => "T1" };
    const checkpoints = { get: vi.fn().mockResolvedValue(null), save: vi.fn() };
    const { PushWorker } = await import("../../../electron/sync/push-worker.cjs");
    await new PushWorker({ reader, cloud, checkpoints, registry: { tables: [
      { cloudTable: "purchase_orders", sqlServerTable: "purchase_orders", scope: "branch",
        direction: "bidirectional", dependencyOrder: 0,
        columns: [{ cloudColumn: "id", primaryKey: true }, { cloudColumn: "store_id" }] },
      { cloudTable: "settings_scoped", sqlServerTable: "settings_scoped", scope: "branch",
        direction: "bidirectional", dependencyOrder: 1,
        columns: [{ cloudColumn: "scope", primaryKey: true }] },
    ] } }).run({ branchId: "B1" });

    expect(cloud.pushBatch.mock.calls[0][0].rows)
      .toEqual([{ id: "P1", store_id: "B1" }]);
    expect(cloud.pushBatch.mock.calls[1][0].changes).toEqual([branch]);
    expect(cloud.pushBatch.mock.calls[1][0].rows)
      .toEqual([{ scope: "BRANCH", scope_id: "B1", key: "price", value: "1" }]);
  });

  it("advances past cloud-applied SQL changes without echoing them back to Supabase", async () => {
    const remoteChange = {
      version: 12,
      operation: "U",
      remote: true,
      key: { id: "P1" },
      entityId: '{"id":"P1"}',
    };
    const reader = {
      pendingAggregates: vi.fn().mockResolvedValue([]),
      changedIds: vi.fn().mockResolvedValueOnce([remoteChange]).mockResolvedValueOnce([]),
      rows: vi.fn(),
    };
    const cloud = { pushBatch: vi.fn(), terminalId: vi.fn().mockReturnValue("T1") };
    const checkpoints = {
      get: vi.fn().mockResolvedValue({ change_tracking_version: 11 }),
      save: vi.fn(),
    };
    const { PushWorker } = await import("../../../electron/sync/push-worker.cjs");
    const worker = new PushWorker({
      reader,
      cloud,
      checkpoints,
      registry: {
        tables: [
          {
            cloudTable: "products",
            sqlServerTable: "products",
            dependencyOrder: 0,
            direction: "bidirectional",
            columns: [{ primaryKey: true }],
          },
        ],
      },
    });
    await expect(worker.run({ branchId: "B1" })).resolves.toEqual({ pushed: 0, deferredTables: [] });
    expect(reader.rows).not.toHaveBeenCalled();
    expect(cloud.pushBatch).not.toHaveBeenCalled();
    expect(checkpoints.save).toHaveBeenCalledWith("B1", "products", "push", {
      change_tracking_version: 12,
    });
  });

  it("drains every bounded aggregate page before reporting push completion", async () => {
    const aggregate = (id: string) => ({
      aggregateId: id,
      changes: [{ entity_type: "sales", entity_id: `{"id":"${id}"}`, operation: "insert", key: { id } }],
    });
    const reader = {
      pendingAggregates: vi.fn()
        .mockResolvedValueOnce([aggregate("00000000-0000-4000-8000-000000000001")])
        .mockResolvedValueOnce([aggregate("00000000-0000-4000-8000-000000000002")])
        .mockResolvedValueOnce([]),
      rows: vi.fn(async (_table, changes) => changes.map((change: { key: { id: string } }) => ({ id: change.key.id, store_id: "B1" }))),
      acknowledgeAggregate: vi.fn(),
      failAggregate: vi.fn(),
      changedIds: vi.fn().mockResolvedValue([]),
    };
    const cloud = { pushAggregate: vi.fn(async (batch: { batchId: string; operations: unknown[] }) => ({ ok: true, batch_id: batch.batchId })), terminalId: vi.fn().mockReturnValue("T1") };
    const checkpoints = { get: vi.fn().mockResolvedValue(null), save: vi.fn() };
    const { PushWorker } = await import("../../../electron/sync/push-worker.cjs");
    const worker = new PushWorker({
      reader,
      cloud,
      checkpoints,
      registry: { tables: [{ cloudTable: "sales", sqlServerTable: "sales", dependencyOrder: 0, direction: "bidirectional", scope: "branch", columns: [{ primaryKey: true }] }] },
    });
    await expect(worker.run({ branchId: "B1", batchSize: 100 })).resolves.toEqual({ pushed: 2, deferredTables: [] });
    expect(reader.pendingAggregates).toHaveBeenCalledTimes(3);
    expect(cloud.pushAggregate).toHaveBeenCalledTimes(2);
    expect(reader.acknowledgeAggregate).toHaveBeenCalledTimes(2);
  });

  it("defers a membership page that claims more data without advancing its cursor", async () => {
    const checkpoints = {
      get: vi.fn(async (_branch: string, table: string) =>
        table === "__membership_directory__" ? { committed_cursor: 8 } : null,
      ),
      save: vi.fn(),
    };
    const cloud = {
      membershipDirectory: vi.fn().mockResolvedValue({
        ok: true,
        mirrored: 0,
        nextRevision: 8,
        hasMore: true,
      }),
      pullBatch: vi.fn().mockResolvedValue({ count: 0, rows: [], tombstones: [] }),
    };
    const { PullWorker } = await import("../../../electron/sync/pull-worker.cjs");
    const worker = new PullWorker({
      connectionManager: {},
      cloud,
      checkpoints,
      registry: { tables: [] },
      reader: {},
      conflicts: {},
    });
    await expect(worker.run({ branchId: "B1" })).resolves.toMatchObject({
      membershipMirrored: 0,
      membershipDeferred: true,
    });
    expect(cloud.membershipDirectory).toHaveBeenCalledOnce();
    expect(cloud.pullBatch).toHaveBeenCalledOnce();
    expect(checkpoints.save).not.toHaveBeenCalled();
  });

  it.each([Number.NaN, 7])(
    "does not save an invalid or regressing membership cursor (%s)",
    async (nextRevision) => {
      const checkpoints = {
        get: vi.fn(async (_branch: string, table: string) =>
          table === "__membership_directory__" ? { committed_cursor: 8 } : null,
        ),
        save: vi.fn(),
      };
      const cloud = {
        membershipDirectory: vi.fn().mockResolvedValue({
          ok: true,
          mirrored: 0,
          nextRevision,
          hasMore: false,
        }),
        pullBatch: vi.fn().mockResolvedValue({ count: 0, rows: [], tombstones: [] }),
      };
      const { PullWorker } = await import("../../../electron/sync/pull-worker.cjs");
      const worker = new PullWorker({
        connectionManager: {},
        cloud,
        checkpoints,
        registry: { tables: [] },
        reader: {},
        conflicts: {},
      });

      await expect(worker.run({ branchId: "B1" })).resolves.toMatchObject({
        membershipDeferred: true,
      });
      expect(checkpoints.save).not.toHaveBeenCalled();
      expect(cloud.pullBatch).toHaveBeenCalledOnce();
    },
  );

  it("runs the private member-profile cleanup only before migration 5 is recorded", () => {
    const installer = readFileSync("database/sqlserver/retail-pos-local-database.sql", "utf8");
    const migration = readFileSync(
      "database/sqlserver/migrations/005_staff_sql_and_member_directory.sql",
      "utf8",
    );
    const guardedCleanup =
      /IF NOT EXISTS \(SELECT 1 FROM dbo\.pos_schema_migrations WHERE version = 5\)\s+BEGIN\s+UPDATE dbo\.members\s+SET email = NULL/;
    expect(installer).toMatch(guardedCleanup);
    expect(migration).toMatch(guardedCleanup);
  });

  it("selects complete journal aggregates rather than cutting one at the row limit", () => {
    const reader = readFileSync("electron/sync/change-reader.cjs", "utf8");
    expect(reader).toMatch(/SELECT TOP \(@limit\) aggregate_id,MIN\(change_id\)/);
    expect(reader).toMatch(/JOIN selected ON selected\.aggregate_id=journal\.aggregate_id/);
  });

  it("shares one concurrent sync and reads live journal counters", async () => {
    const pendingSummary = vi.fn().mockResolvedValue({ pending: 7, failed: 2 });
    let releasePush!: () => void;
    const pushDone = new Promise<void>((resolve) => { releasePush = resolve; });
    const push = vi.fn(async () => { await pushDone; return { pushed: 1 }; });
    const pull = vi.fn().mockResolvedValue({ pulled: 1, conflicts: 0 });
    const { SyncCoordinator } = await import("../../../electron/sync/coordinator.cjs");
    const coordinator = new SyncCoordinator({
      pushWorker: { reader: { connectionManager: { pool: {} }, pendingSummary }, run: push },
      pullWorker: { run: pull },
    });
    await expect(coordinator.refresh("B1")).resolves.toMatchObject({ pending: 7, failed: 2 });
    const first = coordinator.runNow({ branchId: "B1" });
    const second = coordinator.runNow({ branchId: "B1" });
    releasePush();
    await expect(first).resolves.toMatchObject({ ok: true, pushed: 1, pulled: 1 });
    await expect(second).resolves.toMatchObject({ ok: true, pushed: 1, pulled: 1 });
    expect(push).toHaveBeenCalledOnce();
    expect(pull).toHaveBeenCalledOnce();
  });

  it("queues a sync request when its branch differs from the active run", async () => {
    let releasePush!: () => void;
    const firstPush = new Promise<void>((resolve) => { releasePush = resolve; });
    const push = vi.fn()
      .mockImplementationOnce(async () => { await firstPush; return { pushed: 1 }; })
      .mockResolvedValue({ pushed: 1 });
    const pull = vi.fn().mockResolvedValue({ pulled: 1, conflicts: 0 });
    const { SyncCoordinator } = await import("../../../electron/sync/coordinator.cjs");
    const coordinator = new SyncCoordinator({
      pushWorker: { reader: {}, run: push },
      pullWorker: { run: pull },
    });
    const first = coordinator.runNow({ branchId: "B1" });
    const second = coordinator.runNow({ branchId: "B2" });
    releasePush();
    await Promise.all([first, second]);
    expect(push).toHaveBeenNthCalledWith(1, { branchId: "B1", onProgress: expect.any(Function), onWork: expect.any(Function) });
    expect(push).toHaveBeenNthCalledWith(2, { branchId: "B2", onProgress: expect.any(Function), onWork: expect.any(Function) });
  });

  it("names the rejected table when cloud branch validation fails", async () => {
    const failure = Object.assign(new Error("SYNC_BRANCH_FORBIDDEN"), {
      code: "P0001", detail: "purchase_orders",
    });
    const { SyncCoordinator } = await import("../../../electron/sync/coordinator.cjs");
    const coordinator = new SyncCoordinator({
      pushWorker: { reader: {}, run: vi.fn().mockRejectedValue(failure) },
      pullWorker: { run: vi.fn() },
    });
    await expect(coordinator.runNow({ branchId: "B1" })).resolves.toMatchObject({
      ok: false, code: "P0001", table: "purchase_orders",
      error: "SYNC_BRANCH_FORBIDDEN (table: purchase_orders)",
    });
    expect(coordinator.snapshot().lastError)
      .toBe("SYNC_BRANCH_FORBIDDEN (table: purchase_orders)");
  });

  it.each([false, true])("preserves a fenced product page through verified handback (%s)", async (pending) => {
    const held = Object.assign(new Error("The product still belongs to grouped stock."), {
      code: "ESYNC_GROUPED_STOCK_PARENT_FENCED", table: "products",
    });
    const handback = vi.fn().mockImplementation(async () => {
      if (pending) throw Object.assign(new Error("An exact receipt is pending."), { code: "ELOCAL_UPLOAD_PENDING" });
    });
    const pull = vi.fn().mockRejectedValueOnce(held).mockResolvedValueOnce({ merged: 1 });
    const { SyncCoordinator } = await import("../../../electron/sync/coordinator.cjs");
    const coordinator = new SyncCoordinator({
      pushWorker: { reader: {}, run: vi.fn() },
      pullWorker: { run: pull, returnGroupedSettingsHandoff: handback },
      groupedSettingsPilotMode: "handback",
      groupedSettingsPilot: { branchId: "B1", terminalId: "10000000-0000-0000-0000-000000000000",
        databaseGuid: "20000000-0000-0000-0000-000000000000", backendOrigin: "https://relay.invalid",
        projectOrigin: "https://project.invalid", projection: "settings_cash_v1", recovery: "paged_stock_v1", extended: true },
    });
    const result = await coordinator.runNow({ branchId: "B1", pullOnly: true });
    expect(handback).toHaveBeenCalledOnce();
    expect(pull).toHaveBeenCalledTimes(pending ? 1 : 2);
    expect(result).toMatchObject(pending
      ? { ok: false, code: held.code, groupedSettingsPilot: { status: "DEFERRED" } }
      : { ok: true, merged: 1, groupedSettingsPilot: { status: "HANDED_BACK" } });
  });

  it("runs a distinct final catch-up pass and refuses unacknowledged rows", async () => {
    const pendingSummary = vi.fn()
      .mockResolvedValueOnce({ pending: 0, failed: 0 })
      .mockResolvedValueOnce({ pending: 1, failed: 0 })
      .mockResolvedValueOnce({ pending: 1, failed: 0 });
    const push = vi.fn().mockResolvedValue({ pushed: 1 });
    const pull = vi.fn().mockResolvedValue({ merged: 1, conflicts: 0 });
    const { SyncCoordinator } = await import("../../../electron/sync/coordinator.cjs");
    const coordinator = new SyncCoordinator({
      pushWorker: { reader: { connectionManager: { pool: {} }, pendingSummary }, run: push },
      pullWorker: { run: pull },
    });
    await expect(coordinator.runFinal({ branchId: "B1", batchSize: 100 })).resolves.toMatchObject({
      ok: false,
      code: "ESYNC_PENDING",
      pending: 1,
    });
    expect(push).toHaveBeenCalledWith({ branchId: "B1", batchSize: 100, final: true, pushOnly: true, includeActivity: true, onProgress: expect.any(Function), onWork: expect.any(Function) });
  });

  it("keeps an unacknowledged local row and retains the cloud page for retry", async () => {
    const commit = vi.fn();
    const rollback = vi.fn();
    class Transaction { begin = vi.fn(); commit = commit; rollback = rollback; }
    const checkpoints = { get: vi.fn().mockResolvedValue(null), save: vi.fn() };
    const cloud = {
      pullBatch: vi.fn().mockResolvedValue({ count: 1, cursor: 9, rows: [{ table_name: "products", entity_id: '{"id":"P1"}', row_version: 3, row_data: { id: "P1" } }], tombstones: [] }),
      applyLocalBatch: vi.fn(),
    };
    const reader = { unacknowledged: vi.fn().mockResolvedValue(new Set(['{"id":"P1"}'])) };
    const conflicts = { record: vi.fn() };
    const { PullWorker } = await import("../../../electron/sync/pull-worker.cjs");
    const worker = new PullWorker({ connectionManager: { sql: () => ({ Transaction, ISOLATION_LEVEL: { SERIALIZABLE: 4 } }), pool: {} }, cloud, checkpoints, reader, conflicts, registry: { tables: [{ cloudTable: "products", sqlServerTable: "products", dependencyOrder: 1 }] } });
    await expect(worker.run({ branchId: "B1" })).resolves.toMatchObject({ merged: 0, conflicts: 0, deferredLocalChanges: true });
    expect(cloud.applyLocalBatch).not.toHaveBeenCalled();
    expect(conflicts.record).not.toHaveBeenCalled();
    expect(checkpoints.save).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
    expect(rollback).toHaveBeenCalledOnce();
  });

  it("streams one million rows through bounded resumable job pages", async () => {
    let held = 0; let cursor = 0;
    const repository = { create: vi.fn(), checkpoint: vi.fn() };
    const { JobManager } = await import("../../../electron/jobs/manager.cjs");
    const manager = new JobManager(repository, { maxBytes: 6 * 1024 * 1024 });
    const result = await manager.runPaged("million", {
      fetchPage: async ({ limit }: { limit: number }) => {
        const count = Math.min(limit, 1_000_000 - cursor);
        const rows = Array.from({ length: count }, (_, index) => cursor + index + 1);
        held = Math.max(held, rows.length); cursor += count;
        return { rows, cursor: String(cursor), done: cursor === 1_000_000 };
      },
      processPage: async () => null,
    });
    expect(result.status).toBe("completed");
    expect(result.completed_rows).toBe(1_000_000);
    expect(held).toBeLessThanOrEqual(2000);
    expect(repository.checkpoint).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ last_committed_cursor: "1000000" }), null);
  });

  it("contains resumable branch bootstrap without automatic business history deletion", () => {
    const bootstrap = readFileSync("electron/jobs/bootstrap.cjs", "utf8");
    const retention = readFileSync("electron/jobs/retention.cjs", "utf8");
    const schema = readFileSync("supabase/schema.sql", "utf8");
    expect(schema).toContain("pos_sync_bootstrap");
    expect(schema).toContain("p_history_days>=7300");
    expect(bootstrap).toContain("last_committed_cursor");
    expect(bootstrap).toContain("transaction.commit");
    expect(retention).not.toMatch(/\b(DELETE|TRUNCATE|DROP)\b/i);
    expect(readFileSync("electron/jobs/lifecycle.cjs","utf8")).not.toContain("await this.retain(branchId,historyDays);");
  });

  it("resumes branch bootstrap from its committed table and page cursor", async () => {
    const committed = vi.fn();
    class Transaction {
      begin = vi.fn();
      commit = committed;
      rollback = vi.fn();
    }
    const checkpoint = vi.fn();
    const cloud = {
      bootstrapPage: vi.fn().mockResolvedValueOnce({ rows: [{ id: "S2" }], cursor: null }),
      applyLocalBatch: vi.fn(),
    };
    const checkpoints = { save: vi.fn() };
    const connectionManager = {
      sql: () => ({ Transaction, ISOLATION_LEVEL: { SERIALIZABLE: 4 } }),
      pool: { request: () => ({ query: vi.fn().mockResolvedValue({ recordset: [{ current_version: 12 }] }) }) },
    };
    const registry = {
      tables: [
        { cloudTable: "stores", sqlServerTable: "stores", dependencyOrder: 0, columns: [{ cloudColumn: "id", primaryKey: true }] },
        { cloudTable: "sales", sqlServerTable: "sales", dependencyOrder: 1, columns: [{ cloudColumn: "id", primaryKey: true }] },
      ],
    };
    const context = {
      job: { dependency_index: 1, last_committed_cursor: "page-4", completed_rows: 200, batch_size: 500, batch_number: 4 },
      waitWhilePaused: vi.fn(),
      checkpoint,
    };
    const { runBootstrap } = await import("../../../electron/jobs/bootstrap.cjs");
    await expect(runBootstrap({ registry, cloud, connectionManager, checkpoints, branchId: "B1", historyDays: 90, context })).resolves.toEqual({ completed: 201 });
    expect(cloud.bootstrapPage).toHaveBeenCalledWith({ table: "sales", branchId: "B1", historyDays: 90, cursor: "page-4", limit: 100 });
    expect(cloud.applyLocalBatch).toHaveBeenCalledOnce();
    expect(checkpoint).toHaveBeenCalledWith(expect.objectContaining({ completed_rows: 201, dependency_index: 1 }), expect.any(Transaction));
    expect(checkpoints.save).toHaveBeenCalledWith("B1", "sales", "push", { change_tracking_version: 12 });
    expect(committed).toHaveBeenCalledOnce();
  });

  it("records the table being requested before a bootstrap failure", async () => {
    const failure = new Error("SYNC_TABLE_FORBIDDEN");
    const checkpoint = vi.fn();
    const cloud = {
      bootstrapPage: vi.fn().mockRejectedValue(failure),
      applyLocalBatch: vi.fn(),
    };
    const context = {
      job: { dependency_index: 0, last_committed_cursor: null, batch_size: 500 },
      waitWhilePaused: vi.fn(),
      checkpoint,
    };
    const registry = {
      tables: [
        {
          cloudTable: "shift_notifications",
          sqlServerTable: "shift_notifications",
          dependencyOrder: 0,
          columns: [{ cloudColumn: "id", primaryKey: true }],
        },
      ],
    };
    const { runBootstrap } = await import("../../../electron/jobs/bootstrap.cjs");

    await expect(
      runBootstrap({
        registry,
        cloud,
        connectionManager: { pool: { request: () => ({ query: vi.fn().mockResolvedValue({ recordset: [{ current_version: 1 }] }) }) } },
        checkpoints: {},
        branchId: "B1",
        historyDays: 7300,
        context,
      }),
    ).rejects.toBe(failure);

    expect(checkpoint).toHaveBeenCalledWith({
      status: "running",
      phase: "bootstrap",
      current_table: "shift_notifications",
      estimated_total_rows: null,
      dependency_index: 0,
      last_committed_cursor: null,
    });
  });

  it("passes sync checkpoints through the reinstall lifecycle", async () => {
    const checkpoints = { save: vi.fn() };
    const { LocalDataLifecycle } = await import("../../../electron/jobs/lifecycle.cjs");
    const lifecycle = new LocalDataLifecycle({
      connectionManager: {}, databaseService: {}, jobManager: {}, jobRepository: {},
      registry: {}, cloud: {}, syncCoordinator: {}, checkpoints,
    });
    expect(lifecycle.checkpoints).toBe(checkpoints);
    expect(lifecycle.bootstrapType(30)).toBe("bootstrap_30");
    expect(lifecycle.bootstrapType(7300)).toBe("bootstrap_7300");
  });

  it("refreshes a reference table even when an older bootstrap is already complete", async () => {
    class Transaction {
      begin = vi.fn();
      commit = vi.fn();
      rollback = vi.fn();
    }
    const table = {
      cloudTable: "store_groups", sqlServerTable: "store_groups", dependencyOrder: 0,
      columns: [{ cloudColumn: "id", primaryKey: true }],
    };
    const cloud = {
      bootstrapPage: vi.fn().mockResolvedValue({ rows: [{ id: "default" }], cursor: null }),
      applyLocalBatch: vi.fn(),
    };
    const { refreshTable } = await import("../../../electron/jobs/bootstrap.cjs");
    await expect(refreshTable({
      registry: { tables: [table] }, cloud,
      connectionManager: { sql: () => ({ Transaction, ISOLATION_LEVEL: { SERIALIZABLE: 4 } }), pool: {} },
      branchId: "B1", historyDays: 90, tableName: "store_groups",
    })).resolves.toEqual({ completed: 1 });
    expect(cloud.bootstrapPage).toHaveBeenCalledWith({ table: "store_groups", branchId: "B1", historyDays: 90, cursor: null, limit: 100 });
    expect(cloud.applyLocalBatch).toHaveBeenCalledWith(expect.any(Transaction), table, expect.objectContaining({
      rows: [expect.objectContaining({ row_data: { id: "default" } })],
    }));
  });

  it("pushes pending local work before the first cloud bootstrap", async () => {
    const order: string[] = [];
    const lifecycle = new (await import("../../../electron/jobs/lifecycle.cjs")).LocalDataLifecycle({
      connectionManager: {},
      databaseService: { transition: vi.fn(), markReady: vi.fn() },
      jobManager: {},
      jobRepository: { active: vi.fn().mockResolvedValue(null), completed: vi.fn().mockResolvedValue(null) },
      registry: {}, cloud: {}, checkpoints: {},
      syncCoordinator: {
        runPush: vi.fn(async () => { order.push("push"); return { pushed: 1 }; }),
        runNow: vi.fn(async () => { order.push("sync"); return { ok: true }; }),
      },
    });
    lifecycle.bootstrap = vi.fn(async () => { order.push("bootstrap"); return {}; });
    lifecycle.retain = vi.fn(async () => ({}));
    lifecycle.reconcile = vi.fn(async () => []);
    await lifecycle.ensure({ branchId: "B1", historyDays: 90 });
    expect(order).toEqual(["push", "bootstrap", "sync"]);
  });

  it("repairs every expired table checkpoint with scoped refreshes before continuing", async () => {
    class Transaction {
      request() { return {
        input() { return this; },
        query: async (text: string) => ({ recordset: text.includes("AS minimum") ? [{ minimum: 0, pending: 0 }] : [] }),
      }; }
      begin = vi.fn();
      commit = vi.fn();
      rollback = vi.fn();
    }
    const couponTable = {
      cloudTable: "coupon_campaigns", sqlServerTable: "coupon_campaigns", dependencyOrder: 0,
      columns: [{ cloudColumn: "id", sqlServerColumn: "id", primaryKey: true }],
    };
    const drawerTable = {
      cloudTable: "drawer_events", sqlServerTable: "drawer_events", dependencyOrder: 1,
      columns: [{ cloudColumn: "id", sqlServerColumn: "id", primaryKey: true }],
    };
    const checkpoints = { get: vi.fn(async () => null), save: vi.fn(), advanceRecovery: vi.fn() };
    const cloud = {
      bootstrapPage: vi.fn(async ({ table }: { table: string }) => ({
        rows: table === "coupon_campaigns"
          ? [{ id: "C1", row_version: 2 }]
          : [{ id: "D1", row_version: 1 }],
        cursor: null,
      })),
      applyLocalBatch: vi.fn(),
    };
    const pushWorker = {
      run: vi.fn()
        .mockRejectedValueOnce(Object.assign(new Error("expired coupon"), {
          code: "ECHANGEGAP", table: "coupon_campaigns",
        }))
        .mockRejectedValueOnce(Object.assign(new Error("expired drawer"), {
          code: "ECHANGEGAP", table: "drawer_events",
        }))
        .mockResolvedValueOnce({ pushed: 0 }),
    };
    const lifecycle = new (await import("../../../electron/jobs/lifecycle.cjs")).LocalDataLifecycle({
      connectionManager: {
        sql: () => ({ Transaction, ISOLATION_LEVEL: { SERIALIZABLE: 4 } }),
        pool: { request: () => ({
          input() { return this; },
          query: async (text: string) => ({ recordset: text.includes("AS needs_review")
            ? [{ total: "0", needs_review: null, has_failure: null }]
            : text.includes("sync_change_journal") ? [] : text.includes("current_version")
            ? [{ current_version: 1223 }] : [{ id: text.includes("[coupon_campaigns]") ? "C1" : "D1" }] }),
        }) },
      },
      reader: {
        unacknowledged: async () => new Set(),
        serializableTransaction: (work: (tx: Transaction) => unknown) => work(new Transaction()),
      },
      databaseService: { transition: vi.fn(), markReady: vi.fn() },
      jobManager: {},
      jobRepository: {
        active: vi.fn().mockResolvedValue(null),
        completed: vi.fn().mockResolvedValue({ status: "completed" }),
      },
      registry: { tables: [couponTable, drawerTable] }, cloud, checkpoints,
      syncCoordinator: { runPush: pushWorker.run, runNow: vi.fn().mockResolvedValue({ ok: true }) },
    });
    lifecycle.bootstrap = vi.fn();
    lifecycle.retain = vi.fn().mockResolvedValue({});
    lifecycle.reconcile = vi.fn().mockResolvedValue([]);

    await expect(lifecycle.ensure({ branchId: "B1", historyDays: 90, force: true })).resolves.toMatchObject({ ok: true });
    expect(cloud.bootstrapPage).toHaveBeenCalledWith({ table: "coupon_campaigns", branchId: "B1", historyDays: 90, cursor: null, limit: 100 });
    expect(cloud.bootstrapPage).toHaveBeenCalledWith({ table: "drawer_events", branchId: "B1", historyDays: 90, cursor: null, limit: 100 });
    expect(cloud.applyLocalBatch).toHaveBeenCalledWith(expect.any(Transaction), couponTable, expect.objectContaining({
      rows: [expect.objectContaining({ row_data: { id: "C1", row_version: 2 } })],
    }));
    expect(checkpoints.save).toHaveBeenCalledWith("B1", expect.stringMatching(/^mirror\//), "recover", expect.objectContaining({ change_tracking_version: 1223 }), expect.any(Transaction));
    for (const name of ["coupon_campaigns", "drawer_events"]) {
      expect(checkpoints.advanceRecovery).toHaveBeenCalledWith("B1", name, 1223, expect.any(Transaction));
    }
    expect(pushWorker.run).toHaveBeenCalledTimes(3);
    expect(lifecycle.bootstrap).not.toHaveBeenCalled();
  });

  it("stops if the same expired checkpoint repeats after recovery", async () => {
    const expired = () => Object.assign(new Error("still expired"), {
      code: "ECHANGEGAP", table: "coupon_campaigns",
    });
    const lifecycle = new (await import("../../../electron/jobs/lifecycle.cjs")).LocalDataLifecycle({
      connectionManager: {}, databaseService: {}, jobManager: {}, jobRepository: {},
      registry: { tables: [] }, cloud: {}, checkpoints: {},
      syncCoordinator: { runPush: vi.fn().mockRejectedValue(expired()) },
    });
    lifecycle.recoverChangeTrackingGap = vi.fn().mockResolvedValue({});

    await expect(lifecycle.pushWithGapRecovery("B1", 90)).rejects.toMatchObject({ code: "ECHANGEGAP" });
    expect(lifecycle.recoverChangeTrackingGap).toHaveBeenCalledTimes(1);
    expect(lifecycle.syncCoordinator.runPush).toHaveBeenCalledTimes(2);
  });
});
