import { createHash, randomUUID, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { stockCoverageFrontierJson } from "../../../electron/shared/stock-coverage-frontier.mjs";
import { checkedStockHistoryPage } from "../stock-history-validation";

const require = createRequire(import.meta.url);
const { createActualStockWriter } = require("../../../scripts/lib/stock-actual-writer-fixture.cjs");
const { stockCoverageFrontierMessage } = require("../../../electron/security/stock-event-author-protocol.cjs");
const read = (name: string) => readFileSync(name, "utf8");
const preparation = (name: string) => read(`scripts/preparation/${name}.sql`);
const project = "https://stock.fixture";
let fixture: Awaited<ReturnType<typeof createActualStockWriter>>;
const tick = (origin = project) => fixture.scalar("SELECT public.pos_stock_history_automation_tick($1)", [origin]);
const rollClock = () => fixture.db.exec("UPDATE private.stock_history_location_automation SET checked_at=clock_timestamp()-interval '2 minutes'");
const state = (branch: string) => fixture.scalar(
  "SELECT public.pos_stock_history_automation_status($1,NULL,$2,$3)", [fixture.admin, project, branch],
);

beforeAll(async () => {
  fixture = await createActualStockWriter({ capturedAdjustment: true, sourceAdmission: true });
  await fixture.db.exec(read("supabase/migrations/20261106065813_stock_history_selected_time_period_reader.sql"));
  await fixture.db.exec(read("supabase/migrations/20261106073851_stock_history_coverage_frontiers.sql"));
  await fixture.db.exec(preparation("stock-history-recorded-openings"));
  await fixture.db.exec(preparation("stock-history-physical-stocktakes"));
  await fixture.db.exec(preparation("stock-history-stocktake-cutover"));
  await fixture.db.exec(preparation("stock-history-replica-export"));
  await fixture.db.exec(preparation("stock-history-recorded-continuation"));
  await fixture.db.exec(`ALTER TABLE public.stores ADD COLUMN IF NOT EXISTS archived_at timestamptz,
    ADD COLUMN IF NOT EXISTS location_type text, ADD COLUMN IF NOT EXISTS parent_id text;
    ALTER TABLE private.stock_history_cutover_scope ADD COLUMN IF NOT EXISTS retired_at timestamptz`);
  await fixture.db.query("UPDATE public.app_users SET store_id=NULL WHERE user_id=$1", [fixture.admin]);
  await fixture.db.exec(preparation("stock-history-location-automation"));
  await fixture.db.exec(preparation("stock-history-location-automation"));
  await fixture.db.exec(preparation("stock-history-location-replica-proof"));
}, 30_000);

afterAll(async () => fixture?.db.close());
beforeEach(() => fixture.db.exec("BEGIN"));
afterEach(() => fixture.db.exec("ROLLBACK"));

async function submitFrontier(business: string) {
  const { key, database, pair } = fixture.stockSourceFixture;
  const challengeId = randomUUID();
  const challenge = await fixture.scalar(
    "SELECT public.pos_stock_history_frontier_challenge($1,$2,'A',$3,$4,$5)",
    [challengeId, project, fixture.terminal, fixture.author, key],
  );
  const hash = (value: string) => createHash("sha256").update(value).digest("hex");
  const frontierJson = stockCoverageFrontierJson({ version: 1, projectOrigin: project, branchId: "A",
    terminalId: fixture.terminal, authorId: fixture.author, databaseId: database, challengeId,
    nonce: challenge.nonce, cohortHash: challenge.cohortHash, writerRevision: "stock-history-source.v1",
    sourceSequence: "0", sourceRoot: null, sourceGeneration: "c".repeat(64), gapHash: hash("[]"),
    pending: { business, metadata: "0", unsigned: "0", unknown: "0" }, observedAt: challenge.issuedAt });
  const fields = { version: 1, algorithm: "Ed25519", keyId: key, projectOrigin: project, terminalId: fixture.terminal,
    authorId: fixture.author, subject: fixture.author, branchId: "A", challengeId, frontierHash: hash(frontierJson) };
  const proof = JSON.stringify({ ...fields, signature: sign(null, Buffer.from(stockCoverageFrontierMessage(fields)), pair.privateKey).toString("base64url") });
  return fixture.scalar("SELECT public.pos_stock_history_accept_frontier($1,'A',$2,$3,$4,true)",
    [project, fixture.terminal, frontierJson, proof]);
}

describe("automatic stock history per database location", () => {
  it("records existing and newly created till-less locations once, preserves zero, and leaves inventory and verified heads intact", async () => {
    await fixture.db.exec(`UPDATE public.stores SET is_active=false WHERE id='B';
      INSERT INTO public.stores(id,name,is_active,location_type,group_id) VALUES
      ('warehouse-existing','Existing warehouse',true,'central_warehouse','warehouse-own-cluster'),
      ('inactive','Inactive warehouse',false,'sub_warehouse','inactive-cluster')`);
    const product = await fixture.scalar("SELECT gen_random_uuid()");
    await fixture.db.query(`INSERT INTO public.products(id,name,barcode,owner_store_id,stock_by_store,stock_quantity)
      VALUES($1,'Warehouse zero','warehouse-zero','warehouse-existing','{"warehouse-existing":0}'::jsonb,0)`, [product]);
    const inventory = await fixture.scalar("SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) FROM public.products p");
    expect(await tick()).toMatchObject({ busy: false, locations: [
      { branchId: "A", reasons: ["NO_VERIFIED_OPENING"] },
      { branchId: "warehouse-existing", reasons: ["NO_VERIFIED_OPENING"] },
    ] });
    const baseline = await fixture.scalar("SELECT id FROM public.stock_history_baselines WHERE store_id='warehouse-existing'");
    expect(await fixture.scalar("SELECT quantity::text FROM public.stock_history_openings WHERE baseline_id=$1 AND product_id=$2",
      [baseline, product])).toBe("0");
    expect(await state("warehouse-existing")).toMatchObject({ branchId: "warehouse-existing", openingGrade: "recorded",
      acceptedThroughTicks: null, lastVerifiedThroughTicks: null, reasons: ["NO_VERIFIED_OPENING"] });
    const { openingAt } = await state("warehouse-existing");
    const readOpening = (cutoff: string) => fixture.scalar(`SELECT public.pos_stock_history_automation_observed_page(
      $1,NULL,$2,'warehouse-existing',$3,'Asia/Brunei',NULL,100,NULL)`, [fixture.admin, project, cutoff]);
    expect(await readOpening("2026-01-01T00:00:00.0000000Z")).toEqual({ recordedOpeningAt: openingAt });
    const recorded = checkedStockHistoryPage(await readOpening(openingAt), "warehouse-existing");
    expect(recorded).toMatchObject({ status: "incomplete", reasons: ["OPENING_OBSERVED"],
      cutoff: openingAt, coverage: { balanceGrade: "recorded_opening", writers: "unknown" },
      rows: [expect.objectContaining({ productId: product, quantity: "0" })] });
    await fixture.db.exec(`INSERT INTO public.stores(id,name,is_active,location_type,group_id)
      VALUES('warehouse-created','New warehouse',true,'sub_warehouse','warehouse-own-cluster')`);
    expect(await tick()).toMatchObject({ locations: [{ branchId: "warehouse-created", reasons: ["NO_VERIFIED_OPENING"] }] });
    await rollClock();
    await tick();
    expect(await fixture.scalar("SELECT count(*)::integer FROM public.stock_history_baselines WHERE store_id='warehouse-existing'")).toBe(1);
    expect(await fixture.scalar("SELECT count(*)::integer FROM public.stock_history_baselines WHERE verification_state='verified'")).toBe(0);
    expect(await fixture.scalar("SELECT count(*)::integer FROM public.stock_history_heads")).toBe(0);
    expect(await fixture.scalar("SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) FROM public.products p")).toEqual(inventory);
  });

  it("keeps separate eligible checks running when another location cannot establish an opening", async () => {
    const product = await fixture.scalar("SELECT gen_random_uuid()");
    await fixture.db.exec(`INSERT INTO public.stores(id,name,is_active,location_type,group_id)
      VALUES('warehouse-usable','Usable warehouse',true,'central_warehouse','warehouse-own-cluster')`);
    await fixture.db.query(`INSERT INTO public.products(id,name,barcode,owner_store_id,stock_by_store,stock_quantity)
      VALUES($1,'Invalid fixture quantity','invalid-quantity','A','{"A":"bad"}'::jsonb,0)`, [product]);
    const result = await tick();
    expect(result).toMatchObject({ locations: expect.arrayContaining([
      { branchId: "A", reasons: ["OPENING_EVIDENCE_REQUIRED"] },
      { branchId: "warehouse-usable", reasons: ["NO_VERIFIED_OPENING"] },
    ]) });
    expect(await state("A")).toMatchObject({ openingGrade: null, lastVerifiedThroughTicks: null });
    expect(await state("warehouse-usable")).toMatchObject({ openingGrade: "recorded" });
  });

  it("rejects another project and keeps privileged tick execution off the staff path", async () => {
    await tick();
    await fixture.db.exec("SAVEPOINT different_project");
    await expect(tick("https://foreign.fixture")).rejects.toThrow("STOCK_AUTOMATION_SCOPE_INVALID");
    await fixture.db.exec("ROLLBACK TO SAVEPOINT different_project");
    await fixture.db.exec("SAVEPOINT staff_check; SET test.auth_role='authenticated'");
    await expect(tick()).rejects.toThrow("SYNC_FORBIDDEN");
    await fixture.db.exec("ROLLBACK TO SAVEPOINT staff_check");
    expect(await fixture.scalar(`SELECT has_function_privilege('authenticated','public.pos_stock_history_automation_tick(text)','EXECUTE')`)).toBe(false);
  });

  it("certifies only a complete current writer roster and rejects an offline or pending writer", async () => {
    const certify = () => fixture.scalar("SELECT private.stock_history_automation_writers_confirmed($1,'A',0)", [project]);
    const { database } = fixture.stockSourceFixture;
    await fixture.db.query(`INSERT INTO private.stock_history_cutover_scope(store_id,project_origin,cluster_id,marker)
      VALUES('A',$1,'cluster-A','A')`, [project]);
    await fixture.db.query(`INSERT INTO private.stock_history_cutover_enrollment(store_id,terminal_id,database_id)
      VALUES('A',$1,$2)`, [fixture.terminal, database]);
    expect(await certify()).toBe(false);
    expect(await submitFrontier("0")).toMatchObject({ state: "accepted" });
    expect(await certify()).toBe(true);
    expect(await submitFrontier("1")).toMatchObject({ state: "unconfirmed" });
    expect(await certify()).toBe(false);
  });

  it("accounts for a warehouse's possible related native writers even when it has no direct till", async () => {
    await fixture.db.exec(`INSERT INTO public.stores(id,name,is_active,location_type,group_id)
      VALUES('hosted-warehouse','Hosted warehouse',true,'central_warehouse','cloud-only')`);
    const writers = () => fixture.scalar("SELECT private.stock_history_automation_writers_confirmed($1,'hosted-warehouse',0)", [project]);
    expect(await writers()).toBe(true);
    await fixture.db.exec("UPDATE public.stores SET group_id='cluster-A' WHERE id='hosted-warehouse'");
    expect(await writers()).toBe(false);
  });

  it("carries a proven quiet warehouse forward and stops when an unaccounted writer gains scope", async () => {
    await fixture.db.exec(`INSERT INTO public.stores(id,name,is_active,location_type,group_id)
      VALUES('warehouse-quiet','Quiet warehouse',true,'central_warehouse','cloud-only')`);
    const id = randomUUID();
    // This fixture starts with an independently verified empty opening.
    await fixture.db.query(`WITH t AS (SELECT private.stock_history_cutover_utc(clock_timestamp()-interval '1 minute') at)
      INSERT INTO public.stock_history_baselines(id,store_id,cutoff_at_raw,cutoff_ticks,captured_at_raw,captured_ticks,
        source_cursor,opening_kind,verification_state,expected_pairs,terminal_watermarks,verified_by,evidence_hash)
      SELECT $1,'warehouse-quiet',at,private.stock_history_ticks(at),at,private.stock_history_ticks(at),
        0,'system_snapshot','verified',0,jsonb_build_object('projectOrigin',$2::text),'isolated fixture',repeat('a',64) FROM t`, [id, project]);
    await fixture.db.query(`INSERT INTO public.stock_history_heads(store_id,baseline_id,coverage_state,coverage_from_ticks,coverage_through_ticks)
      SELECT store_id,id,'complete',cutoff_ticks,cutoff_ticks FROM public.stock_history_baselines WHERE id=$1`, [id]);
    await tick();
    expect(await state("warehouse-quiet")).toMatchObject({ openingGrade: "verified",
      verifiedAcceptedThroughTicks: expect.stringMatching(/^\d+$/), reasons: [] });
    const cutoff = await fixture.scalar("SELECT private.stock_history_cutover_utc(clock_timestamp()-interval '15 seconds')");
    const readWarehouse = () => fixture.scalar(`SELECT public.pos_stock_history_automation_accepted_page(
      $1,NULL,$2,'warehouse-quiet',$3,'Asia/Brunei',NULL,100,NULL,NULL,false)`, [fixture.admin, project, cutoff]);
    expect(await readWarehouse()).toMatchObject({ branchId: "warehouse-quiet", cutoff, status: "complete",
      rows: [], sourceRevision: expect.stringMatching(/^stock-history-automation\.v1:opening:/) });
    await fixture.db.exec("UPDATE public.stores SET group_id='cluster-A' WHERE id='warehouse-quiet'");
    expect(await readWarehouse()).toBeNull();
  });

  it("gives Windows a proof only for its authorized current replica and withdraws it when the writer has pending work", async () => {
    const id = randomUUID();
    const { database } = fixture.stockSourceFixture;
    await fixture.db.query(`INSERT INTO private.stock_history_cutover_scope(store_id,project_origin,cluster_id,marker)
      VALUES('A',$1,'cluster-A','A')`, [project]);
    await fixture.db.query(`INSERT INTO private.stock_history_cutover_enrollment(store_id,terminal_id,database_id)
      VALUES('A',$1,$2)`, [fixture.terminal, database]);
    const opening = await fixture.scalar("SELECT private.stock_history_opening_candidate('A')");
    await fixture.db.query(`WITH t AS (SELECT private.stock_history_cutover_utc(clock_timestamp()-interval '1 minute') at)
      INSERT INTO public.stock_history_baselines(id,store_id,cutoff_at_raw,cutoff_ticks,captured_at_raw,captured_ticks,
        source_cursor,opening_kind,verification_state,expected_pairs,terminal_watermarks,verified_by,evidence_hash)
      SELECT $1,'A',at,private.stock_history_ticks(at),at,private.stock_history_ticks(at),
        0,'system_snapshot','verified',$3,jsonb_build_object('projectOrigin',$2::text),'isolated fixture',repeat('a',64) FROM t`,
      [id, project, opening.pairCount]);
    await fixture.db.query(`INSERT INTO public.stock_history_openings(id,baseline_id,product_id,store_id,quantity,product_name)
      SELECT gen_random_uuid(),$1,(p->>'id')::uuid,'A',(p->>'quantity')::numeric,p->>'name'
      FROM jsonb_array_elements($2::jsonb) p`, [id, JSON.stringify(opening.pairs)]);
    await fixture.db.query(`INSERT INTO public.stock_history_heads(store_id,baseline_id,coverage_state,coverage_from_ticks,coverage_through_ticks)
      SELECT store_id,id,'complete',cutoff_ticks,cutoff_ticks FROM public.stock_history_baselines WHERE id=$1`, [id]);
    const manifest = await fixture.scalar("SELECT public.pos_stock_history_replica_manifest('A',$1)", [fixture.terminal]);
    const verify = (origin = project, snapshot = manifest.manifest.snapshotId, terminal = fixture.terminal) =>
      fixture.scalar("SELECT public.pos_stock_history_automation_replica_proof($1,'A',$2,$3)", [origin, terminal, snapshot]);
    expect(await verify()).toBeNull();
    expect(await submitFrontier("0")).toMatchObject({ state: "accepted" });
    await tick();
    expect(await verify()).toEqual(expect.stringMatching(/^\d+$/));
    expect(await verify("https://other.fixture")).toBeNull();
    expect(await verify(project, randomUUID())).toBeNull();
    await fixture.db.exec("SAVEPOINT unbound_terminal");
    await expect(verify(project, manifest.manifest.snapshotId, randomUUID())).rejects.toThrow("STOCK_HISTORY_REPLICA_SCOPE_DENIED");
    await fixture.db.exec("ROLLBACK TO SAVEPOINT unbound_terminal");
    expect(await submitFrontier("1")).toMatchObject({ state: "unconfirmed" });
    expect(await verify()).toBeNull();
  });
});
