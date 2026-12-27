import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { db, loadCloudProducts } from "@/core/api/pos-db";
import { runOpLive } from "@/lib/sync-engine";
import { bumpSessionEpoch } from "@/lib/session-epoch";
import type { Row, SyncOp } from "@/lib/sync-outbox";

const io = vi.hoisted(() => ({
  query: vi.fn(), save: vi.fn(), stage: vi.fn(), ack: vi.fn(), relay: vi.fn(),
  local: false, pin: false, write: vi.fn(),
}));
vi.mock("@/core/activation/terminal-platform", () => ({
  terminalRuntimePlatform: () => io.local ? "windows" : "web",
}));
vi.mock("@/core/api/db-query", () => ({ routedQuery: io.query }));
vi.mock("@/integrations/supabase/external-client", () => ({
  supabaseExternal: { from: (table: string) => ({
    upsert: (rows: Row[], options: { onConflict: string }) => io.save(table, rows, options.onConflict),
  }) },
}));
vi.mock("@/core/activation/terminal-tokens", () => ({
  hydrateTerminalConfig: async () => {}, readTerminalConfig: () => null,
}));
vi.mock("@/lib/browser-sync-outbox", () => ({
  persistBrowserBatch: io.stage, acknowledgeBrowserBatch: io.ack, wakeBrowserOutbox: vi.fn(),
}));
vi.mock("@/core/api/sync-relay", () => ({
  hasStaffSession: () => !io.pin, canRelay: () => io.pin, relayOp: io.relay,
}));
vi.mock("@/lib/pos-auth-route", async original => ({
  ...await original<typeof import("@/lib/pos-auth-route")>(), preferRelay: () => io.pin,
}));
vi.mock("@/core/local-db/local-db", () => ({
  localDb: () => io.local ? {
    database: { getState: async () => ({ enabled: true, connected: true }) }, writeBatch: io.write,
  } : null,
}));

const pg = new PGlite();
const item = { id: "shoe", name: "Fixture", selling_price: 100, ecom_price: 110 };
const key = "product_price:shoe";
const read = async (shop: string) => (await loadCloudProducts([item.id], { branchId: shop }))[0];
const save = (price: number, online?: number) =>
  db.commitProductPriceOverride(item.id, "A", price, online, "admin");

beforeAll(async () => {
  await pg.exec(`CREATE TABLE settings_scoped (
    scope text, scope_id text, key text, value jsonb, row_version int,
    PRIMARY KEY (scope,scope_id,key))`);
});
afterAll(() => pg.close());

beforeEach(async () => {
  vi.resetAllMocks();
  io.pin = io.local = false;
  io.stage.mockResolvedValue("test-batch");
  io.ack.mockResolvedValue(undefined);
  await pg.exec("TRUNCATE settings_scoped");
  io.query.mockImplementation(async (table, options) => {
    if (table === "products") return [item];
    expect(table).toBe("settings_scoped");
    if (!options.match) return (await pg.query("SELECT * FROM settings_scoped")).rows;
    expect(options).toEqual({ match: { scope: "BRANCH", scope_id: "A", key }, limit: 1 });
    return (await pg.query("SELECT * FROM settings_scoped WHERE scope=$1 AND scope_id=$2 AND key=$3",
      [options.match.scope, options.match.scope_id, options.match.key])).rows;
  });
  io.save.mockImplementation(async (table, rows, conflict) => {
    expect(table).toBe("settings_scoped");
    expect(rows).toHaveLength(1);
    const row = rows[0];
    // Only the historical default and the real table key are valid test inputs.
    expect(["id", "scope,scope_id,key"]).toContain(conflict);
    const target = conflict === "id" ? "(id)" : "(scope,scope_id,key)";
    await pg.query(`INSERT INTO settings_scoped VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT ` + target + ` DO UPDATE SET value=excluded.value, row_version=excluded.row_version`,
      [row.scope, row.scope_id, row.key, JSON.stringify(row.value), row.row_version]);
    return { error: null };
  });
});

it("creates, revises and replays the shop price without touching the shared or online price", async () => {
  await expect(save(95, 98)).resolves.toBe("cloud");
  expect(io.ack).toHaveBeenCalledWith("test-batch");
  expect(await read("A")).toMatchObject({ price: 95, ecomPrice: 98 });
  await save(93.25);
  const op: SyncOp = io.stage.mock.calls[1][1][0];
  expect(op).toMatchObject({ onConflict: "scope,scope_id,key", rows: [{
    scope: "BRANCH", scope_id: "A", key, row_version: 2,
    value: { selling_price: 93.25, ecom_price: 98 },
  }] });
  await runOpLive("Retry", op);
  expect((await pg.query("SELECT * FROM settings_scoped")).rows).toHaveLength(1);
  expect(await read("A")).toMatchObject({ price: 93.25, ecomPrice: 98 });
  expect(await read("B")).toMatchObject({ price: 100, ecomPrice: 110 });
});

it("can replay an older queued price without an explicit conflict target", async () => {
  const queued: SyncOp = { kind: "upsert", table: "settings_scoped", rows: [{
    scope: "BRANCH", scope_id: "A", key, value: { selling_price: 92 }, row_version: 1,
  }] };
  await runOpLive("Retry", queued);
  expect(await read("A")).toMatchObject({ price: 92 });
  expect(queued).not.toHaveProperty("onConflict");
});

it.each(["42501", "57014"])("does not replace an unreadable price with defaults on %s", async code => {
  io.query.mockRejectedValueOnce(Object.assign(new Error("Read failed"), { code }));
  await expect(save(94)).rejects.toMatchObject({ code });
  expect(io.stage).not.toHaveBeenCalled();
  expect(io.save).not.toHaveBeenCalled();
});

it("stops before staging a price when a new session took over during the read", async () => {
  io.query.mockImplementationOnce(async () => { bumpSessionEpoch(); return []; });
  await expect(save(94)).rejects.toThrow(/session/i);
  expect(io.stage).not.toHaveBeenCalled();
  expect(io.save).not.toHaveBeenCalled();
});

it("does not submit an old shop edit after the selected shop changed", async () => {
  await expect(db.commitProductPriceOverride(item.id, "A", 94, undefined, "admin", () => false))
    .rejects.toThrow(/shop changed/i);
  expect(io.save).not.toHaveBeenCalled();
  expect(io.stage).not.toHaveBeenCalled();
});

it("preserves another shop's own price and the shared product on a denied save", async () => {
  await pg.query("INSERT INTO settings_scoped VALUES ('BRANCH','B',$1,$2,1)",
    [key, JSON.stringify({ selling_price: 85, ecom_price: 91 })]);
  await save(95);
  io.save.mockResolvedValueOnce({ error: { code: "42501", message: "Permission denied" } });
  await expect(save(90)).rejects.toThrow();
  expect(await read("A")).toMatchObject({ price: 95 });
  expect(await read("B")).toMatchObject({ price: 85, ecomPrice: 91 });
  expect(await read("C")).toMatchObject({ price: 100, ecomPrice: 110 });
});

it("keeps a PIN operator on the authorized relay and respects denial", async () => {
  io.pin = true;
  io.relay.mockResolvedValue({ ok: false, code: "PERMISSION_DENIED", error: "Denied" });
  await expect(save(93)).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  expect(io.relay).toHaveBeenCalledOnce();
  expect(io.query).not.toHaveBeenCalled();
  expect(io.save).not.toHaveBeenCalled();
});

it("keeps a local SQL refusal local and preserves the requested shop and online price", async () => {
  io.local = true;
  io.query.mockResolvedValueOnce([{ value: '{"selling_price":93,"ecom_price":94}', row_version: 7 }]);
  io.write.mockResolvedValueOnce({ ok: false, code: "STORE_FORBIDDEN" });
  await expect(save(90)).rejects.toMatchObject({ code: "STORE_FORBIDDEN" });
  expect(io.write.mock.calls[0][1]).toMatchObject([{ onConflict: "scope,scope_id,key", rows: [{
    scope_id: "A", key, value: { selling_price: 90, ecom_price: 94 }, row_version: 8,
  }] }]);
  expect(io.stage).not.toHaveBeenCalled();
  expect(io.save).not.toHaveBeenCalled();
});
