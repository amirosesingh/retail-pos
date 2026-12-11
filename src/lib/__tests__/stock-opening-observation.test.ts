import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { stockCoverageFrontierJson } from "../../../electron/shared/stock-coverage-frontier.mjs";

const require = createRequire(import.meta.url);
const { createActualStockWriter } = require("../../../scripts/lib/stock-actual-writer-fixture.cjs");
const { stockCoverageFrontierMessage } = require("../../../electron/security/stock-event-author-protocol.cjs");
const observationSql = readFileSync("scripts/preparation/stock-history-recorded-openings.sql", "utf8");
const rolloutSql = readFileSync("scripts/preparation/stock-history-rollout-observation.sql", "utf8");
const stocktakeSql = readFileSync("scripts/preparation/stock-history-physical-stocktakes.sql", "utf8");
const cutoverSql = readFileSync("scripts/preparation/stock-history-stocktake-cutover.sql", "utf8");
const activationSql = readFileSync("scripts/preparation/stock-history-rollout-activation.sql", "utf8");
const receiptBridgeSql = readFileSync("scripts/preparation/stock-history-rollout-receipt-bridge.sql", "utf8");
const receiptedActivitySql = readFileSync("scripts/preparation/stock-history-receipted-activity.sql", "utf8");
const recordedContinuationSql = readFileSync("scripts/preparation/stock-history-recorded-continuation.sql", "utf8");
const reconciledContinuationSql = readFileSync("scripts/preparation/stock-history-reconciled-continuation.sql", "utf8");
const openingCostsSql = readFileSync("scripts/preparation/stock-history-opening-costs.sql", "utf8");
const pilotEnrollmentSql = readFileSync("scripts/preparation/stock-history-stocktake-enrollment.sql", "utf8");
const parallelEnrollmentSql = readFileSync("scripts/preparation/stock-history-parallel-pilot-enrollment.sql", "utf8");
const existingShopEnrollmentSql = readFileSync("scripts/preparation/stock-history-existing-shop-enrollment.sql", "utf8");
const automaticRolloutSql = readFileSync("scripts/preparation/stock-history-automatic-rollout.sql", "utf8");
const openingInventorySql = readFileSync("scripts/preparation/stock-history-opening-inventory-reconciliation.sql", "utf8");
const coordinatedOpeningSql = readFileSync("scripts/preparation/stock-history-coordinated-opening.sql", "utf8");
const zeroProduct = randomUUID();
let fixture: Awaited<ReturnType<typeof createActualStockWriter>>;

type Plan = { candidateHash: string; pairsHash: string; ready: boolean };
type Receipt = { baselineId: string; observationStartedAt: string; observedAt: string };

beforeAll(async () => {
  fixture = await createActualStockWriter({ sourceAdmission: true, capturedAdjustment: true, preexistingZeroProduct: zeroProduct });
  for (const migration of ["20261106065813_stock_history_selected_time_period_reader.sql", "20261106073851_stock_history_coverage_frontiers.sql"]) {
    await fixture.db.exec(readFileSync(`supabase/migrations/${migration}`, "utf8"));
  }
  await fixture.db.exec(observationSql);
  await fixture.db.exec(stocktakeSql);
  await fixture.db.exec(cutoverSql);
  await fixture.db.exec(rolloutSql);
  await fixture.db.exec(rolloutSql);
  await fixture.db.exec(activationSql);
  await fixture.db.exec(activationSql);
  await fixture.db.exec(receiptBridgeSql);
  await fixture.db.exec(receiptedActivitySql);
  await fixture.db.exec(openingCostsSql);
  await fixture.db.exec(openingCostsSql);
}, 30_000);
afterAll(async () => fixture?.db.close());
beforeEach(async () => fixture.db.exec("BEGIN"));
afterEach(async () => fixture.db.exec("ROLLBACK"));

async function scalar<T>(sql: string, args: unknown[] = []): Promise<T> {
  return fixture.scalar(sql, args);
}

async function submitOpeningFrontier(pendingBusiness: string, source: { sourceSequence: string; sourceRoot: string | null } =
  { sourceSequence: "0", sourceRoot: null }) {
  const { project, database, key, pair } = fixture.stockSourceFixture;
  const challengeId = randomUUID();
  const challenge = await scalar<{ nonce: string; cohortHash: string; issuedAt: string }>(
    "SELECT public.pos_stock_history_frontier_challenge($1,$2,'A',$3,$4,$5)",
    [challengeId, project, fixture.terminal, fixture.author, key]);
  const hash = (value: string) => createHash("sha256").update(value).digest("hex");
  const frontier = stockCoverageFrontierJson({
    version: 1, projectOrigin: project, branchId: "A", terminalId: fixture.terminal,
    authorId: fixture.author, databaseId: database, challengeId, nonce: challenge.nonce,
    cohortHash: challenge.cohortHash, writerRevision: "stock-history-source.v1",
    ...source, sourceGeneration: "a".repeat(64), gapHash: hash("[]"),
    pending: { business: pendingBusiness, metadata: "0", unsigned: "0", unknown: "0" }, observedAt: challenge.issuedAt,
  });
  const fields = { version: 1, algorithm: "Ed25519", keyId: key, projectOrigin: project,
    terminalId: fixture.terminal, authorId: fixture.author, subject: fixture.author, branchId: "A",
    challengeId, frontierHash: hash(frontier) };
  const proof = JSON.stringify({ ...fields, signature: sign(null, Buffer.from(stockCoverageFrontierMessage(fields)), pair.privateKey).toString("base64url") });
  return scalar("SELECT public.pos_stock_history_accept_frontier($1,'A',$2,$3,$4,true)",
    [project, fixture.terminal, frontier, proof]);
}

const preview = (actor = fixture.admin, branch = "A") => scalar<Plan>(
  "SELECT public.pos_stock_history_opening_plan($1,$2,$3)", [actor, fixture.terminal, branch]);

const observe = (plan: Plan, id: string = randomUUID(), reason = "Reviewed recorded test stock") => scalar<Receipt>(
  "SELECT public.pos_stock_history_publish_opening($1,$2,'A',$3,$4,$5)",
  [fixture.admin, fixture.terminal, id, plan.candidateHash, reason]);

async function denied(work: () => Promise<unknown>, pattern: string | RegExp) {
  await fixture.db.exec("SAVEPOINT opening_case");
  try { await expect(work()).rejects.toThrow(pattern); }
  finally { await fixture.db.exec("ROLLBACK TO SAVEPOINT opening_case; RELEASE SAVEPOINT opening_case"); }
}

const counts = () => scalar("SELECT jsonb_build_array((SELECT count(*) FROM public.stock_history_baselines)," +
  "(SELECT count(*) FROM public.stock_history_openings),(SELECT count(*) FROM private.stock_history_opening_publications))");

const initializeRollout = (actor = fixture.admin, branch = "A") => scalar(
  "SELECT public.pos_stock_history_initialize_rollout_opening($1,$2,$3)", [actor, fixture.terminal, branch]);

it("recovers an exact older activity pair through its same original receipt without writing stock or history", async () => {
  const operation = await fixture.sourceOperation({ quantity: "-2", includeAdjustmentReceipt: true });
  const receiptId = operation.operations.find((entry: { table: string }) => entry.table === "stock_delta_applied").rows[0].movement_id;
  await operation.upload();
  await fixture.db.exec("SET CONSTRAINTS private.stock_history_effect_source_link, private.stock_history_receipt_effect_link IMMEDIATE");
  const at = "2026-11-04T11:00:00.1234560Z";
  const read = (ids = [receiptId], branch = "A") => scalar(
    "SELECT public.pos_stock_history_receipted_activity($1,$2,$3,$4::uuid[])", [fixture.admin, fixture.terminal, branch, ids]);
  expect(await read()).toEqual([]);
  await fixture.db.query(`INSERT INTO public.item_activity_logs(id,product_id,store_id,activity_type,quantity_delta,created_at)
    VALUES($1,$2,'A','adjustment',-2,$3::timestamptz)`, [receiptId, fixture.product, at]);
  expect(await read([receiptId, randomUUID()])).toEqual([{ id: receiptId, productId: fixture.product, branchId: "A",
    recordedActivityAt: at, delta: -2, before: 10, after: 8 }]);
  expect(await read()).toHaveLength(1);
  expect(await read([receiptId, ...Array.from({ length: 499 }, () => randomUUID())])).toHaveLength(1);
  await denied(() => read(Array.from({ length: 501 }, () => randomUUID())), "STOCK_HISTORY_ACTIVITY_INVALID");
  expect(await scalar("SELECT has_function_privilege('authenticated','public.pos_stock_history_receipted_activity(text,text,text,uuid[])','EXECUTE')")).toBe(false);
  await denied(() => read([receiptId], "B"), "STOCK_HISTORY_BRANCH_DENIED");
  await fixture.db.query("UPDATE public.item_activity_logs SET stock_before=9 WHERE id=$1", [receiptId]);
  expect(await read()).toEqual([]);
  expect(await fixture.stock()).toBe("8");
  expect(await scalar("SELECT count(*) FROM public.stock_history_movements")).toBe(0);
});

describe("isolated recorded stock openings", () => {
  it("checks rollout readiness without opening a writer fence or changing stock", async () => {
    const { project, database } = fixture.stockSourceFixture;
    const readiness = (actor = fixture.admin, origin = project, branch = "A") => scalar(
      "SELECT public.pos_stock_history_rollout_readiness($1,$2,$3,$4)", [actor, fixture.terminal, origin, branch]);
    expect(await readiness()).toEqual({ branchId: "A", writers: 0, confirmed: 0, reasons: ["ROLLOUT_SCOPE_UNCONFIRMED"] });
    await denied(() => readiness(fixture.author), /STOCK_(?:OPENING_ADMIN_REQUIRED|HISTORY_ACTOR_DENIED|HISTORY_PERMISSION_DENIED)/);
    await denied(() => readiness(fixture.admin, project, "B"), "STOCK_HISTORY_BRANCH_DENIED");
    const marker = "CODEX-STOCK401-READINESS";
    await fixture.db.exec(`ALTER TABLE public.stores ADD COLUMN IF NOT EXISTS parent_id text,
      ADD COLUMN IF NOT EXISTS archived_at timestamptz,ADD COLUMN IF NOT EXISTS code text;`);
    await fixture.db.query("UPDATE public.stores SET code=$1 WHERE id='A'", [marker]);
    await scalar("SELECT private.stock_history_install_cutover_guard($1,'A',$2,ARRAY[$3::uuid],ARRAY[$4::uuid])",
      [project, marker, fixture.terminal, database]);
    expect(await readiness()).toEqual({ branchId: "A", writers: 1, confirmed: 0, reasons: ["ROLLOUT_WRITERS_PENDING"] });
    expect(await readiness(fixture.admin, "https://different.example")).toMatchObject({
      writers: 0, confirmed: 0, reasons: ["ROLLOUT_SCOPE_UNCONFIRMED"],
    });
    expect(await submitOpeningFrontier("0")).toMatchObject({ state: "accepted" });
    expect(await readiness()).toEqual({ branchId: "A", writers: 1, confirmed: 1, reasons: [] });
    expect(await submitOpeningFrontier("3")).toMatchObject({ state: "unconfirmed", reasons: ["PENDING_BUSINESS"] });
    expect(await readiness()).toEqual({ branchId: "A", writers: 1, confirmed: 0, reasons: ["ROLLOUT_WRITERS_PENDING"] });
    expect(await counts()).toEqual([0, 0, 0]);
    expect(await scalar("SELECT count(*) FROM private.stock_history_cutover_leases")).toBe(0);
    expect(await fixture.stock()).toBe("10");
  });

  it("enrolls an existing private shop beside another location only from its approved physical till proof", async () => {
    const { project, database } = fixture.stockSourceFixture;
    await fixture.db.exec(pilotEnrollmentSql);
    await fixture.db.exec(parallelEnrollmentSql);
    await fixture.db.exec(existingShopEnrollmentSql);
    await fixture.db.exec(`ALTER TABLE public.stores ADD COLUMN IF NOT EXISTS parent_id text,
      ADD COLUMN IF NOT EXISTS archived_at timestamptz,ADD COLUMN IF NOT EXISTS code text;
      UPDATE public.stores SET code=id,group_id='fixture-cluster' WHERE id IN('A','B');`);
    const enroll = (args = [fixture.admin, null, project, "A", fixture.terminal, database]) => scalar(
      "SELECT public.pos_stock_history_enroll_existing_shop($1,$2,$3,$4,$5,$6)", args);
    const waiting = { branchId: "A", status: "waiting", reasons: ["ROLLOUT_WRITERS_PENDING"] };
    expect(await enroll()).toEqual(waiting);
    await denied(() => enroll([fixture.author, fixture.terminal, project, "A", fixture.terminal, database]), /STOCK_(?:OPENING_ADMIN_REQUIRED|HISTORY_ACTOR_DENIED|HISTORY_PERMISSION_DENIED)/);
    await denied(() => enroll([fixture.admin, fixture.terminal, project, "B", fixture.terminal, database]), "STOCK_HISTORY_BRANCH_DENIED");
    expect(await submitOpeningFrontier("0")).toMatchObject({ state: "accepted" });
    expect(await enroll([fixture.admin, fixture.terminal, project, "A", fixture.terminal, randomUUID()])).toEqual(waiting);
    expect(await submitOpeningFrontier("1")).toMatchObject({ state: "unconfirmed" });
    expect(await enroll()).toEqual(waiting);
    expect(await submitOpeningFrontier("0")).toMatchObject({ state: "accepted" });
    expect(await enroll()).toEqual({ branchId: "A", status: "enrolled" });
    expect(await enroll()).toEqual({ branchId: "A", status: "enrolled" });
    expect(await scalar("SELECT count(*) FROM private.stock_history_cutover_scope WHERE store_id='A'")).toBe(1);
    expect(await scalar("SELECT count(*) FROM private.stock_history_cutover_scope WHERE store_id='B'")).toBe(0);
    expect(await scalar("SELECT count(*) FROM private.stock_history_cutover_leases")).toBe(0);
    expect(await scalar("SELECT count(*) FROM public.stock_history_baselines")).toBe(0);
    expect(await fixture.stock()).toBe("10");
  });

  it("captures one rollout snapshot, keeps its observed time on retry, and leaves stock unchanged", async () => {
    const first = await initializeRollout();
    expect(first).toMatchObject({ status: "recorded", branchId: "A", productCount: 2, cutoff: expect.stringMatching(/Z$/) });
    const operation = await fixture.sourceOperation();
    await operation.upload();
    expect(await initializeRollout()).toEqual(first);
    expect(await counts()).toEqual([1, 2, 1]);
    expect(await scalar("SELECT verification_state FROM public.stock_history_baselines")).toBe("unverified");
    expect(await scalar("SELECT quantity::text FROM public.stock_history_openings WHERE product_id=$1", [fixture.product])).toBe("10");
    expect(await fixture.stock()).toBe("7");
  });

  it("waits for captured effects and restricts rollout to the authorized Administrator", async () => {
    await denied(() => initializeRollout(fixture.author), /STOCK_(?:OPENING_ADMIN_REQUIRED|HISTORY_ACTOR_DENIED|HISTORY_PERMISSION_DENIED)/);
    await denied(() => initializeRollout(fixture.admin, "B"), "STOCK_HISTORY_BRANCH_DENIED");
    expect(await scalar("SELECT has_function_privilege('authenticated','public.pos_stock_history_initialize_rollout_opening(text,text,text)','EXECUTE')")).toBe(false);
    const operation = await fixture.sourceOperation();
    await operation.upload();
    expect(await initializeRollout()).toEqual({ status: "waiting", branchId: "A", reasons: ["UNVALIDATED_STOCK_EFFECTS"] });
    expect(await counts()).toEqual([0, 0, 0]);
    await operation.accept();
    expect(await initializeRollout()).toMatchObject({ status: "recorded", branchId: "A", productCount: 2 });
    expect(await scalar("SELECT quantity::text FROM public.stock_history_openings WHERE product_id=$1", [fixture.product])).toBe("7");
  });

  it("stores the quantity and snapshot receipt while leaving the actual report and export unverified", async () => {
    expect(await counts()).toEqual([0, 0, 0]);
    const plan = await preview();
    expect(plan).toMatchObject({ ready: true, effectiveOpeningEligible: false, writerCoverage: "unknown" });
    expect(plan).not.toHaveProperty("pairs");
    expect(plan).not.toHaveProperty("snapshotHash");
    const receipt = await observe(plan);
    expect(receipt).toMatchObject({ effectiveOpeningEligible: false, writerCoverage: "unknown", observationGrade: "recorded_system_snapshot" });
    expect(receipt.observationStartedAt <= receipt.observedAt).toBe(true);
    const stored = await scalar("SELECT jsonb_build_object('opening',b.verification_state,'cursor',b.source_cursor::text," +
      "'verifiedBy',b.verified_by,'snapshot',p.source_revision->>'snapshotHash','qty',o.quantity::text) " +
      "FROM public.stock_history_baselines b JOIN private.stock_history_opening_publications p ON b.id=p.baseline_id " +
      "JOIN public.stock_history_openings o ON b.id=o.baseline_id WHERE b.id=$1 AND o.product_id=$2", [receipt.baselineId, fixture.product]);
    expect(stored).toEqual({ opening: "unverified", cursor: "0", verifiedBy: null, snapshot: expect.stringMatching(/^[a-f0-9]{64}$/), qty: "10" });
    expect(await scalar("SELECT count(*) FROM public.stock_history_heads")).toBe(0);
    const midnight = `${receipt.observedAt.slice(0, 10)}T00:00:00.0000000Z`;
    for (const exportRequested of [false, true]) {
      const args = [fixture.admin, fixture.terminal, receipt.observedAt, exportRequested];
      const point = await scalar("SELECT public.pos_stock_history_page($1,$2,'A',$3,'UTC',NULL,100,NULL,$4,NULL)", args);
      const period = await scalar("SELECT public.pos_stock_history_period_page($1,$2,'A',$3,'UTC',NULL,100,NULL,$4,NULL,$5)", [...args, midnight]);
      for (const page of [point, period]) {
        expect(page).toMatchObject({ status: "incomplete", reasons: ["NO_VERIFIED_OPENING"], rows: [] });
      }
    }
    expect(await fixture.stock()).toBe("10");
  });

  it("replays only the immutable observation and refuses changed evidence", async () => {
    const plan = await preview(), receipt = await observe(plan);
    expect(await observe(plan, receipt.baselineId)).toEqual(receipt);
    await denied(() => observe(plan, receipt.baselineId, "Changed review reason"), "STOCK_OPENING_REPLAY_CONFLICT");
    await denied(() => fixture.db.query("UPDATE public.stock_history_baselines SET verification_state='verified' WHERE id=$1", [receipt.baselineId]), "STOCK_HISTORY_IMMUTABLE");
    expect(await counts()).toEqual([1, 2, 1]);
  });

  it("requires the bound Administrator and denies a foreign branch", async () => {
    await denied(() => preview(fixture.author), /STOCK_(?:OPENING_ADMIN_REQUIRED|HISTORY_ACTOR_DENIED|HISTORY_PERMISSION_DENIED)/);
    await denied(() => preview(fixture.admin, "B"), "STOCK_HISTORY_BRANCH_DENIED");
    expect(await scalar("SELECT has_function_privilege('authenticated','public.pos_stock_history_publish_opening(text,text,text,uuid,text,text)','EXECUTE')")).toBe(false);
    expect(await counts()).toEqual([0, 0, 0]);
  });

  it("holds a real accepted stock effect until its original movement is admitted", async () => {
    const before = await preview(), operation = await fixture.sourceOperation();
    await operation.upload();
    const pending = await preview();
    expect(pending).toMatchObject({ ready: false, reasons: ["UNVALIDATED_STOCK_EFFECTS"] });
    await denied(() => observe(pending), "STOCK_OPENING_EVIDENCE_REQUIRED");
    await operation.accept();
    await denied(() => observe(before), "STOCK_OPENING_SOURCE_CHANGED");
    const receipt = await observe(await preview());
    expect(await scalar("SELECT source_cursor::text FROM public.stock_history_baselines WHERE id=$1", [receipt.baselineId])).toBe("1");
    expect(await scalar("SELECT baseline_id FROM public.stock_history_heads WHERE store_id='A'")).toBeNull();
    expect(await fixture.stock()).toBe("7");
  });

  it("rolls back both opening rows and observation receipt if publication fails after capture", async () => {
    await fixture.db.exec(`CREATE FUNCTION private.stock_opening_fixture_failure() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN RAISE EXCEPTION 'OWNED_OBSERVATION_FAILURE'; END $$;
      CREATE TRIGGER stock_opening_fixture_failure BEFORE INSERT ON private.stock_history_opening_publications
        FOR EACH ROW EXECUTE FUNCTION private.stock_opening_fixture_failure()`);
    const plan = await preview();
    await denied(() => observe(plan), "OWNED_OBSERVATION_FAILURE");
    expect(await counts()).toEqual([0, 0, 0]);
    expect(await fixture.stock()).toBe("10");
  });
});

describe("full-branch physical stocktake preparation", () => {
  it("requires an explicit canonical count for every frozen product including physical zero", async () => {
    const id = randomUUID();
    const start = () => scalar<{ rosterHash: string; roster: { id: string }[] }>(
      "SELECT public.pos_stock_history_start_stocktake($1,$2,$3,'A',$4)",
      [fixture.admin, fixture.terminal, fixture.stockSourceFixture.project, id]);
    const opened = await start();
    expect(opened.roster.map(row => row.id).sort()).toEqual([fixture.product, zeroProduct].sort());
    await fixture.db.exec("SET LOCAL TIME ZONE 'Asia/Brunei'");
    expect(await start()).toEqual(opened);
    const at = await scalar<string>(`SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US')||'0Z'`);
    const seal = (lines: unknown, cutoff = at) => scalar("SELECT public.pos_stock_history_seal_stocktake($1,$2,'A',$3,$4,$5,$6::jsonb,'{}')",
      [fixture.admin, fixture.terminal, id, opened.rosterHash, cutoff, JSON.stringify(lines)]);
    await denied(() => seal([[fixture.product, "10"]]), "STOCKTAKE_ROSTER_INCOMPLETE");
    await denied(() => seal([[fixture.product, "10"], [zeroProduct, 0]]), "STOCKTAKE_INVALID");
    await denied(() => seal([[fixture.product, "10"], [zeroProduct, "-0"]]), "STOCKTAKE_INVALID");
    await denied(() => seal([[fixture.product, "10"], [fixture.product, "10"]]), "STOCKTAKE_DUPLICATE_INPUT");
    await denied(() => seal([[fixture.product, "10"], [zeroProduct, "0"]], "2099-01-01T00:00:00.0000000Z"), "STOCKTAKE_CUTOFF_OUTSIDE_OBSERVATION");
    await denied(() => seal([[fixture.product, "10"], [zeroProduct, "1"]]), "STOCKTAKE_QUANTITIES_UNRECONCILED");
    const count = await seal([[fixture.product, "10"], [zeroProduct, "0"]]);
    expect(count).toMatchObject({ countedPairs: 2, corrections: 0, state: "awaiting_independent_review" });
    expect(await seal([[zeroProduct, "0"], [fixture.product, "10"]])).toEqual(count);
    expect(await scalar("SELECT count(*) FROM public.stock_history_baselines")).toBe(0);
  });

  it("keeps stocktake evidence branch-bound, append-only and confined to the service RPCs", async () => {
    const id = randomUUID(), args = [fixture.admin, fixture.terminal, fixture.stockSourceFixture.project, id];
    await denied(() => scalar("SELECT public.pos_stock_history_start_stocktake($1,$2,$3,'B',$4)", args), "STOCK_HISTORY_BRANCH_DENIED");
    await denied(() => scalar("SELECT public.pos_stock_history_start_stocktake($1,$2,$3,'A',$4)", [fixture.author, ...args.slice(1)]),
      /STOCK_(?:OPENING_ADMIN_REQUIRED|HISTORY_ACTOR_DENIED|HISTORY_PERMISSION_DENIED)/);
    await scalar("SELECT public.pos_stock_history_start_stocktake($1,$2,$3,'A',$4)", args);
    expect(await scalar("SELECT has_function_privilege('authenticated','public.pos_stock_history_stocktake_for_review(text,text,text,uuid)','EXECUTE')")).toBe(false);
    expect(await scalar("SELECT has_table_privilege('service_role','private.stock_history_stocktakes','INSERT')")).toBe(false);
    await denied(() => fixture.db.query("DELETE FROM private.stock_history_stocktakes WHERE id=$1", [id]), "STOCK_HISTORY_IMMUTABLE");
    await denied(() => scalar("SELECT public.pos_stock_history_stocktake_for_review($1,$2,'A',$3)", [fixture.admin, fixture.terminal, id]),
      "STOCKTAKE_COUNT_REQUIRED");
  });
});

it("addresses immutable lease and release readbacks to the exact enrolled terminal and database", async () => {
  const { project, database } = fixture.stockSourceFixture;
  const id = randomUUID(), marker = "CODEX-STOCK401-READBACK";
  const scoped = [fixture.admin, fixture.terminal, project, "A", id];
  const loadLease = (purpose: string, actualDatabase: string = database, actualId: string = id) => scalar(
    "SELECT public.pos_stock_history_load_stocktake_lease($1,$2,$3,$4,$5,$6,$7)",
    [...scoped.slice(0, 4), actualId, actualDatabase, purpose]);
  const loadRelease = (actualDatabase: string = database) => scalar(
    "SELECT public.pos_stock_history_load_stocktake_release($1,$2,$3,$4,$5,$6)", [...scoped, actualDatabase]);
  await fixture.db.exec(`ALTER TABLE public.stores ADD COLUMN IF NOT EXISTS parent_id text,
    ADD COLUMN IF NOT EXISTS archived_at timestamptz,ADD COLUMN IF NOT EXISTS code text;`);
  await fixture.db.query("UPDATE public.stores SET code=$1 WHERE id='A'", [marker]);
  await scalar("SELECT private.stock_history_install_cutover_guard($1,'A',$2,ARRAY[$3::uuid],ARRAY[$4::uuid])", [project, marker, fixture.terminal, database]);
  const prepare = () => scalar<{ leaseIssuedAt: string; leaseExpiresAt: string }>(
    "SELECT public.pos_stock_history_prepare_stocktake_pause($1,$2,$3,$4,$5)", scoped);
  const lease = await prepare();
  const response = await loadLease("arm");
  expect(response).toEqual({ ...lease, terminalId: fixture.terminal, databaseId: database, state: "draining" });
  expect(await loadLease("arm")).toEqual(response);
  expect(await prepare()).toEqual(lease);
  await denied(() => loadLease("arm", randomUUID()), "STOCK_CUTOVER_SCOPE_UNCONFIRMED");
  await denied(() => loadLease("arm", database, randomUUID()), "STOCK_CUTOVER_LEASE_CLOSED");
  await denied(() => loadLease("confirm"), "STOCK_CUTOVER_STOCKTAKE_REQUIRED");
  await denied(() => loadRelease(), "STOCK_CUTOVER_RELEASE_UNCONFIRMED");
  const released = await scalar<{ releasedAt: string }>("SELECT public.pos_stock_history_release_stocktake_pause($1,$2,$3,$4,$5)", scoped);
  expect(await loadRelease()).toMatchObject({ ...released, projectOrigin: project, terminalId: fixture.terminal, databaseId: database, state: "released" });
  expect(await loadLease("release")).toMatchObject({ ...lease, state: "released" });
  await denied(() => loadLease("arm"), "STOCK_CUTOVER_LEASE_CLOSED");
  await denied(() => loadRelease(randomUUID()), "STOCK_CUTOVER_SCOPE_UNCONFIRMED");
  expect(await scalar("SELECT count(*) FROM public.stock_history_baselines")).toBe(0);
});

it("waits for every configured till, retains a retired-writer hold and opens current stock once after both fenced proofs", async () => {
  for (const sql of [pilotEnrollmentSql, parallelEnrollmentSql, existingShopEnrollmentSql, automaticRolloutSql,
    openingInventorySql, coordinatedOpeningSql, coordinatedOpeningSql]) await fixture.db.exec(sql);
  await fixture.db.exec(`ALTER TABLE public.stores ADD COLUMN IF NOT EXISTS parent_id text,
    ADD COLUMN IF NOT EXISTS archived_at timestamptz, ADD COLUMN IF NOT EXISTS code text;
    UPDATE public.stores SET code=id,group_id='coordinated-fixture' WHERE id IN('A','B');`);
  const second = "ffffffff-ffff-4fff-8fff-ffffffffffff";
  await fixture.db.query("INSERT INTO public.terminal_tokens(id,location_id,status) VALUES($1,'A','active')", [second]);
  const retired = randomUUID();
  const project = fixture.stockSourceFixture.project;
  const writers = [fixture.terminal, second].map(terminalId => ({ terminalId, databaseId: randomUUID(), key: randomUUID(),
    pair: generateKeyPairSync("ed25519") }));
  const configured = writers.map(({ terminalId, databaseId }) => ({ terminalId, databaseId }));
  const enroll = (requested = configured) => scalar("SELECT public.pos_stock_history_enroll_rollout_shop($1,NULL,$2,'A',$3::jsonb)",
    [fixture.admin, project, JSON.stringify(requested)]);
  const status = () => scalar("SELECT public.pos_stock_history_rollout_status($1,NULL,$2,'A')", [fixture.admin, project]);
  await fixture.db.exec("SAVEPOINT retired_registration");
  await fixture.db.query("INSERT INTO public.terminal_tokens(id,location_id,status,revoked_at) VALUES($1,'A','revoked',clock_timestamp())", [retired]);
  expect(await enroll()).toMatchObject({ status: "waiting", reasons: ["ROLLOUT_RETIRED_WRITERS_UNCONFIRMED"] });
  expect(await status()).toMatchObject({ reasons: expect.arrayContaining(["ROLLOUT_RETIRED_WRITERS_UNCONFIRMED"]) });
  expect(await scalar("SELECT count(*) FROM private.stock_history_cutover_leases")).toBe(0);
  await fixture.db.exec("ROLLBACK TO SAVEPOINT retired_registration; RELEASE SAVEPOINT retired_registration");

  const hash = (text: string) => createHash("sha256").update(text).digest("hex");
  const dbTime = () => scalar<string>("SELECT private.stock_history_cutover_utc(clock_timestamp())");
  const inventory = hash([fixture.product + ":10", zeroProduct + ":0"].sort().join("\n"));
  async function observeWriter(writer: typeof writers[number], pending: string, lease?: { id: string; expires: string }, inventoryHash = inventory) {
    const { terminalId, databaseId, key, pair } = writer;
    const challengeId = randomUUID(), localFencedAt = await dbTime();
    const challenge = await scalar<{ nonce: string; cohortHash: string }>(
      "SELECT public.pos_stock_history_frontier_challenge($1,$2,'A',$3,$4,$5)", [challengeId, project, terminalId, fixture.admin, key]);
    const claim = lease && { terminalId, databaseId, challengeId, fenceGeneration: randomUUID(),
      localFencedAt, localExpiresAt: lease.expires, inventoryHash };
    const gapHash = claim && lease ? hash(["stock401-pause-v2", "arm", project, "A", lease.id, terminalId, challengeId,
      databaseId, claim.fenceGeneration, claim.localFencedAt, claim.localExpiresAt, claim.inventoryHash].join("\x1f")) : hash("[]");
    const frontier = stockCoverageFrontierJson({ version: 1, projectOrigin: project, branchId: "A", terminalId,
      authorId: fixture.admin, databaseId, challengeId, nonce: challenge.nonce, cohortHash: challenge.cohortHash,
      writerRevision: "stock-history-source.v1", sourceSequence: "0", sourceRoot: null, sourceGeneration: "a".repeat(64),
      gapHash, pending: { business: pending, metadata: "0", unsigned: "0", unknown: "0" }, observedAt: await dbTime() });
    const fields = { version: 1, algorithm: "Ed25519", keyId: key, projectOrigin: project, terminalId,
      authorId: fixture.admin, subject: fixture.admin, branchId: "A", challengeId, frontierHash: hash(frontier) };
    const proof = JSON.stringify({ ...fields, signature: sign(null, Buffer.from(stockCoverageFrontierMessage(fields)), pair.privateKey).toString("base64url") });
    const receipt = await scalar("SELECT public.pos_stock_history_accept_frontier($1,'A',$2,$3,$4,true)",
      [project, terminalId, frontier, proof]);
    expect(receipt).toMatchObject({ state: pending === "0" ? "accepted" : "unconfirmed" });
    return claim;
  }
  async function registerWriter({ terminalId, key, pair }: typeof writers[number]) {
    await fixture.db.query(`INSERT INTO pos_sync_private.shift_author_keys
      (key_id,author_id,terminal_id,project_origin,subject,public_key) VALUES($1,$2::uuid,$3,$4,$2::uuid::text,$5)`,
      [key, fixture.admin, terminalId, project, pair.publicKey.export({ type: "spki", format: "der" }).toString("base64url")]);
  }
  for (const writer of writers) await registerWriter(writer);

  await fixture.db.exec("SAVEPOINT retired_writer_observation");
  await fixture.db.exec("ALTER TABLE public.terminal_tokens ADD COLUMN IF NOT EXISTS replaced_by uuid");
  const oldWriter = { ...writers[0], terminalId: retired, key: randomUUID(), pair: generateKeyPairSync("ed25519") };
  await fixture.db.query("INSERT INTO public.terminal_tokens(id,location_id,status) VALUES($1,'A','active')", [retired]);
  await registerWriter(oldWriter);
  await observeWriter(oldWriter, "0");
  await fixture.db.query(`UPDATE public.terminal_tokens SET status='revoked',revoked_at=clock_timestamp(),replaced_by=$2
    WHERE id=$1`, [retired, writers[0].terminalId]);
  for (const writer of writers) await observeWriter(writer, "0");

  // Pre-retirement evidence leaves a write window. Even the same SQL target
  // and current clean frontiers cannot prove the original writer’s final queue.
  expect(await enroll()).toMatchObject({ status: "waiting", reasons: ["ROLLOUT_RETIRED_WRITERS_UNCONFIRMED"] });
  expect(await status()).toMatchObject({ reasons: expect.arrayContaining(["ROLLOUT_RETIRED_WRITERS_UNCONFIRMED"]) });
  expect(await counts()).toEqual([0, 0, 0]);
  expect(await scalar("SELECT count(*) FROM private.stock_history_cutover_leases")).toBe(0);
  expect(await fixture.stock()).toBe("10");
  await fixture.db.exec("ROLLBACK TO SAVEPOINT retired_writer_observation; RELEASE SAVEPOINT retired_writer_observation");

  await observeWriter(writers[0], "0");
  expect(await enroll()).toMatchObject({ status: "waiting", reasons: ["ROLLOUT_WRITERS_PENDING"] });
  await observeWriter(writers[1], "1");
  expect(await enroll()).toMatchObject({ status: "waiting", reasons: ["ROLLOUT_WRITERS_PENDING"] });
  await observeWriter(writers[1], "0");
  expect(await enroll([...configured].reverse())).toMatchObject({ status: "enrolled" });
  expect(await enroll()).toMatchObject({ status: "enrolled" });
  expect(await counts()).toEqual([0, 0, 0]);

  const window = await scalar<{ since: string; until: string }>(`SELECT jsonb_build_object(
    'since',clock_timestamp()-interval '1 minute','until',clock_timestamp()+interval '10 minutes')`);
  const args = (writer: typeof writers[number]) => [fixture.admin, writer.terminalId, project, "A", writer.databaseId, window.since, window.until];
  const join = (writer: typeof writers[number], claim?: unknown) => scalar("SELECT public.pos_stock_history_join_automatic_rollout($1,$2,$3,$4,$5,$6,$7,$8::jsonb)",
    [...args(writer), claim === undefined ? null : JSON.stringify(claim)]);
  expect(await join(writers[1])).toMatchObject({ state: "waiting", reason: "ROLLOUT_WAITING_FOR_COORDINATOR" });
  const begun = await scalar<{ stocktakeId: string }>("SELECT public.pos_stock_history_start_automatic_rollout($1,$2,$3,$4,$5,$6,$7)", args(writers[0]));
  expect(begun).toMatchObject({ state: "draining", stocktakeId: expect.any(String) });
  expect(await status()).toMatchObject({ opening: { state: "draining" }, writers: 2 });
  const lease = { id: begun.stocktakeId, expires: await scalar<string>("SELECT private.stock_history_cutover_utc(expires_at) FROM private.stock_history_cutover_leases WHERE id=$1", [begun.stocktakeId]) };
  expect(await scalar("SELECT public.pos_stock_history_automatic_rollout_roster($1,$2,$3,$4,$5,$6)",
    [fixture.admin, second, project, "A", lease.id, writers[1].databaseId])).toMatchObject({ productIds: [fixture.product, zeroProduct].sort() });
  const leaderClaim = await observeWriter(writers[0], "0", lease);
  expect(await join(writers[0], leaderClaim)).toMatchObject({ state: "draining", needsProof: false });
  expect(await join(writers[0], leaderClaim)).toMatchObject({ state: "draining", needsProof: false });
  expect(await counts()).toEqual([0, 0, 0]);
  await fixture.db.exec("SAVEPOINT different_till_inventory");
  try {
    const differentClaim = await observeWriter(writers[1], "0", lease, hash([fixture.product + ":9", zeroProduct + ":0"].sort().join("\n")));
    expect(await join(writers[1], differentClaim)).toMatchObject({ state: "draining", needsProof: false });
    expect(await join(writers[0])).toMatchObject({ state: "waiting", reason: "ROLLOUT_INVENTORY_MISMATCH",
      fenceGeneration: leaderClaim?.fenceGeneration });
    expect(await join(writers[1])).toMatchObject({ state: "waiting", reason: "ROLLOUT_INVENTORY_MISMATCH",
      fenceGeneration: differentClaim?.fenceGeneration });
    expect(await counts()).toEqual([0, 0, 0]);
    expect(await fixture.stock()).toBe("10");
  } finally {
    await fixture.db.exec("ROLLBACK TO SAVEPOINT different_till_inventory; RELEASE SAVEPOINT different_till_inventory");
  }
  const secondClaim = await observeWriter(writers[1], "0", lease);
  await denied(() => join(writers[1], { ...secondClaim, inventoryHash: "f".repeat(64) }), "STOCK_CUTOVER_PROOFS_UNCONFIRMED");
  expect(await join(writers[1], secondClaim)).toMatchObject({ state: "draining", needsProof: false });
  expect(await counts()).toEqual([0, 0, 0]);
  const opened = await join(writers[0]);
  expect(opened).toMatchObject({ state: "verified", cutoff: expect.any(String), stocktakeId: lease.id });
  expect(await join(writers[0])).toEqual(opened);
  expect(await join(writers[1])).toMatchObject({ state: "verified", stocktakeId: lease.id, fenceGeneration: secondClaim?.fenceGeneration });
  expect(await scalar("SELECT count(*) FROM public.stock_history_baselines WHERE store_id='A' AND verification_state='verified'")).toBe(1);
  expect(await scalar("SELECT quantity::text FROM public.stock_history_openings WHERE baseline_id=$1 AND product_id=$2", [lease.id, zeroProduct])).toBe("0");
  expect(await fixture.stock()).toBe("10");
  const movement = await fixture.sourceOperation();
  await movement.upload();
  const accepted = await movement.accept();
  expect(await movement.accept()).toEqual(accepted);
  expect(await fixture.stock()).toBe("7");
  expect(await scalar("SELECT count(*) FROM public.stock_history_movements WHERE store_id='A'")).toBe(1);
  expect(await scalar("SELECT quantity::text FROM public.stock_history_openings WHERE baseline_id=$1 AND product_id=$2",
    [lease.id, fixture.product])).toBe("10");
  expect(await join(writers[0])).toEqual(opened);
});

it.each(["no prior effect", "matching receipt", "missing receipt", "enrolled without older receipts"])("checks %s at a fenced reporting-only opening", async (evidence) => {
  const { project, database, key, pair } = fixture.stockSourceFixture;
  const marker = "CODEX-STOCK401-ROLLOUT";
  const scope = [fixture.admin, fixture.terminal, project, "A", randomUUID()];
  const hash = (value: string) => createHash("sha256").update(value).digest("hex");
  const dbTime = () => scalar<string>("SELECT private.stock_history_cutover_utc(clock_timestamp())");
  const activate = (proofs: unknown, args = scope) => scalar<{ cutoff: string }>(
    "SELECT public.pos_stock_history_activate_rollout($1,$2,$3,$4,$5,$6::jsonb)", [...args, JSON.stringify(proofs)]);
  const prepare = (args = scope) => scalar<{ leaseIssuedAt: string; leaseExpiresAt: string }>(
    "SELECT public.pos_stock_history_prepare_stocktake_pause($1,$2,$3,$4,$5)", args);
  const windows = await scalar<{ since: string; until: string }>(`SELECT jsonb_build_object(
    'since',clock_timestamp()-interval '1 minute','until',clock_timestamp()+interval '10 minutes')`);
  const resume = (databaseId = database, window = windows) => scalar<{
    state: string; stocktakeId?: string; fenceGeneration?: string; cutoff?: string; reason?: string;
  }>("SELECT public.pos_stock_history_start_automatic_rollout($1,$2,$3,$4,$5,$6,$7)",
    [...scope.slice(0, 4), databaseId, window.since, window.until]);
  const publish = (proofs: unknown) => scalar<{ cutoff: string }>(
    "SELECT public.pos_stock_history_finish_automatic_rollout($1,$2,$3,$4,$5,$6,$7,$8::jsonb)",
    [...scope, windows.since, windows.until, JSON.stringify(proofs)]);
  const progress = () => scalar("SELECT public.pos_stock_history_rollout_progress($1,NULL,$2,$3)",
    [fixture.admin, project, "A"]);
  const readReport = (cutoff: string) => scalar("SELECT public.pos_stock_history_page($1,$2,'A',$3,'UTC',NULL,100,NULL,false,NULL)",
    [fixture.admin, fixture.terminal, cutoff]);
  const hasLegacyEffect = evidence !== "no prior effect";
  const snapshotOnly = evidence === "enrolled without older receipts";
  if (snapshotOnly) {
    await fixture.db.exec("ALTER TABLE public.products ADD COLUMN IF NOT EXISTS is_archived boolean DEFAULT false");
    await fixture.db.query("UPDATE public.products SET is_archived=true WHERE id=$1", [zeroProduct]);
  }
  await fixture.db.query("UPDATE public.products SET cost_price=1.2345 WHERE id=$1", [fixture.product]);
  if (hasLegacyEffect) {
    if (evidence === "matching receipt") {
      const operation = await fixture.sourceOperation({ includeAdjustmentReceipt: true });
      await operation.upload();
    } else {
      if (snapshotOnly) {
        await fixture.db.query(`UPDATE public.products SET stock_quantity=9,
          stock_by_store=jsonb_set(stock_by_store,'{A}','9') WHERE id=$1`, [fixture.product]);
        await fixture.db.exec("SELECT pg_sleep(0.003)");
      }
      await fixture.db.query(`UPDATE public.products SET stock_quantity=7,
        stock_by_store=jsonb_set(stock_by_store,'{A}','7') WHERE id=$1`, [fixture.product]);
    }
    await fixture.db.exec("SET CONSTRAINTS private.stock_history_effect_source_link, private.stock_history_receipt_effect_link IMMEDIATE");
    expect(await preview()).toMatchObject({ ready: false, reasons: ["UNVALIDATED_STOCK_EFFECTS"] });
    expect(await scalar(`SELECT jsonb_array_length(private.stock_history_first_opening_legacy_sources(
      'A',clock_timestamp(),private.stock_history_opening_candidate('A')->'pairs'))`)).toBe(evidence === "matching receipt" ? 1 : 0);
    if (snapshotOnly) {
      const summarize = (quantity: string) => scalar(`SELECT private.stock_history_first_opening_snapshot_effects(
        'A',clock_timestamp(),jsonb_build_array(jsonb_build_object('id',$1::text,'quantity',$2::text)),'[]'::jsonb)`,
      [fixture.product, quantity]);
      expect(await summarize("7")).toEqual(expect.arrayContaining([
        expect.objectContaining({ before: "10", after: "9" }), expect.objectContaining({ before: "9", after: "7" }),
      ]));
      expect(await summarize("8")).toBeNull();
      await fixture.db.exec("SAVEPOINT broken_opening_chain");
      try {
        await fixture.db.query(`INSERT INTO private.stock_history_accepted_effects
          (transaction_id,store_id,product_id,previous_quantity,next_quantity,quantity_delta,operation,product_snapshot)
          VALUES(txid_current(),'A',$1,100,7,-93,'UPDATE','{}')`, [fixture.product]);
        expect(await summarize("7")).toBeNull();
      } finally {
        await fixture.db.exec("ROLLBACK TO SAVEPOINT broken_opening_chain; RELEASE SAVEPOINT broken_opening_chain");
      }
    }
  }
  await fixture.db.exec(`ALTER TABLE public.stores ADD COLUMN IF NOT EXISTS parent_id text,
    ADD COLUMN IF NOT EXISTS archived_at timestamptz, ADD COLUMN IF NOT EXISTS code text;`);
  if (evidence === "matching receipt" || snapshotOnly) {
    await fixture.db.exec(pilotEnrollmentSql);
    await fixture.db.exec(parallelEnrollmentSql);
    await fixture.db.exec(existingShopEnrollmentSql);
    await fixture.db.exec("UPDATE public.stores SET code=id,group_id='fixture-cluster' WHERE id IN('A','B');");
    expect(await submitOpeningFrontier("0")).toMatchObject({ state: "accepted" });
    expect(await scalar("SELECT public.pos_stock_history_enroll_existing_shop($1,$2,$3,'A',$4,$5)",
      [fixture.admin, fixture.terminal, project, fixture.terminal, database])).toEqual({ branchId: "A", status: "enrolled" });
  } else {
    await fixture.db.query("UPDATE public.stores SET code=$1 WHERE id='A'", [marker]);
    await scalar("SELECT private.stock_history_install_cutover_guard($1,'A',$2,ARRAY[$3::uuid],ARRAY[$4::uuid])",
      [project, marker, fixture.terminal, database]);
  }
  if (snapshotOnly) {
    await fixture.db.exec(automaticRolloutSql);
    await fixture.db.exec(automaticRolloutSql);
    await fixture.db.exec(openingInventorySql);
    await fixture.db.exec(openingInventorySql);
    expect(await scalar("SELECT has_function_privilege('authenticated','public.pos_stock_history_start_automatic_rollout(text,text,text,text,uuid,timestamptz,timestamptz)','EXECUTE')"))
      .toBe(false);
    expect(await resume(randomUUID())).toMatchObject({ state: "waiting", reason: "ROLLOUT_SCOPE_UNCONFIRMED" });
    const future = await scalar<typeof windows>(`SELECT jsonb_build_object(
      'since',clock_timestamp()+interval '1 hour','until',clock_timestamp()+interval '2 hours')`);
    expect(await resume(database, future)).toMatchObject({ state: "waiting", reason: "ROLLOUT_WINDOW_CLOSED" });
    expect(await scalar("SELECT count(*) FROM private.stock_history_cutover_leases")).toBe(0);
    const state = await resume();
    expect(state).toMatchObject({ state: "draining", stocktakeId: expect.any(String) });
    scope[4] = state.stocktakeId!;
    expect(await resume()).toEqual(state);
    expect(await progress()).toMatchObject({ opening: { state: "draining" } });
    const roster = (databaseId = database) => scalar(
      "SELECT public.pos_stock_history_automatic_rollout_roster($1,$2,$3,$4,$5,$6)", [...scope, databaseId]);
    expect(await roster()).toEqual({ branchId: "A", stocktakeId: scope[4], databaseId: database,
      productIds: [fixture.product, zeroProduct].sort() });
    await denied(() => roster(randomUUID()), "STOCK_CUTOVER_SCOPE_UNCONFIRMED");
    expect(await scalar("SELECT count(*) FROM private.stock_history_cutover_leases")).toBe(1);
  }
  const id = scope[4];
  const lease = await prepare();
  const fenceGeneration = randomUUID(), localFencedAt = await dbTime();
  const signedClaim = async (inventoryHash?: string) => {
    const claim = { terminalId: fixture.terminal, databaseId: database, challengeId: randomUUID(),
      fenceGeneration, localFencedAt, localExpiresAt: lease.leaseExpiresAt, ...(inventoryHash ? { inventoryHash } : {}) };
    const challenge = await scalar<{ nonce: string; cohortHash: string }>(
      "SELECT public.pos_stock_history_frontier_challenge($1,$2,'A',$3,$4,$5)",
      [claim.challengeId, project, fixture.terminal, fixture.author, key]);
    const gapHash = hash([inventoryHash ? "stock401-pause-v2" : "stock401-pause-v1", "arm", project, "A", id,
      claim.terminalId, claim.challengeId, database, fenceGeneration, localFencedAt, claim.localExpiresAt,
      ...(inventoryHash ? [inventoryHash] : [])].join("\x1f"));
    const frontier = stockCoverageFrontierJson({
      version: 1, projectOrigin: project, branchId: "A", terminalId: fixture.terminal,
      authorId: fixture.author, databaseId: database, challengeId: claim.challengeId, nonce: challenge.nonce,
      cohortHash: challenge.cohortHash, writerRevision: "stock-history-source.v1", sourceSequence: "0", sourceRoot: null,
      sourceGeneration: "a".repeat(64), gapHash, pending: { business: "0", metadata: "0", unsigned: "0", unknown: "0" },
      observedAt: await dbTime(),
    });
    const fields = { version: 1, algorithm: "Ed25519", keyId: key, projectOrigin: project,
      terminalId: fixture.terminal, authorId: fixture.author, subject: fixture.author, branchId: "A",
      challengeId: claim.challengeId, frontierHash: hash(frontier) };
    const proof = JSON.stringify({ ...fields,
      signature: sign(null, Buffer.from(stockCoverageFrontierMessage(fields)), pair.privateKey).toString("base64url") });
    expect(await scalar("SELECT public.pos_stock_history_accept_frontier($1,'A',$2,$3,$4,true)",
      [project, fixture.terminal, frontier, proof])).toMatchObject({ state: "accepted" });
    return claim;
  };
  const inventory = (quantity: string) => hash([fixture.product + ":" + quantity, zeroProduct + ":0"].sort().join("\n"));
  if (snapshotOnly) {
    const stale = await signedClaim(inventory("8"));
    await denied(() => activate([stale]), "STOCK_CUTOVER_INVENTORY_MISMATCH");
    await denied(() => publish([{ ...stale, inventoryHash: inventory("7") }]), "STOCK_CUTOVER_PROOFS_UNCONFIRMED");
    await denied(() => publish([{ ...stale, inventoryHash: undefined }]), "STOCK_CUTOVER_PROOFS_INVALID");
    await fixture.db.exec("SAVEPOINT rejected_opening");
    try {
      const mismatch = { branchId: "A", state: "waiting", reason: "ROLLOUT_INVENTORY_MISMATCH", stocktakeId: id, fenceGeneration };
      expect(await publish([stale])).toEqual(mismatch);
      expect(await resume()).toEqual(mismatch);
      expect(await progress()).toMatchObject({ opening: { state: "needs_reconciliation" } });
      expect(await scalar("SELECT public.pos_stock_history_load_stocktake_release($1,$2,$3,$4,$5,$6)",
        [...scope, database])).toMatchObject({ stocktakeId: id, state: "released" });
      expect(await counts()).toEqual([0, 0, 0]);
      expect(await fixture.stock()).toBe("7");
    } finally {
      await fixture.db.exec("ROLLBACK TO SAVEPOINT rejected_opening; RELEASE SAVEPOINT rejected_opening");
    }
    expect(await counts()).toEqual([0, 0, 0]);
    expect(await fixture.stock()).toBe("7");
  }
  const claim = await signedClaim(snapshotOnly ? inventory("7") : undefined);
  await denied(() => activate([]), "STOCK_CUTOVER_PROOFS_INVALID");
  await denied(() => activate([{ ...claim, databaseId: randomUUID() }]), "STOCK_CUTOVER_PROOFS_UNCONFIRMED");
  await denied(() => activate([claim], [fixture.admin, fixture.terminal, "https://other.fixture", "A", id]), "STOCK_CUTOVER_SCOPE_UNCONFIRMED");
  expect(await counts()).toEqual([0, 0, 0]);
  if (evidence === "missing receipt") {
    await denied(() => activate([claim]), "STOCK_CUTOVER_SOURCE_CHANGED");
    expect(await counts()).toEqual([0, 0, 0]);
    expect(await scalar("SELECT count(*) FROM private.stock_history_effect_coverage")).toBe(0);
    expect(await fixture.stock()).toBe("7");
    return;
  }
  const before = await dbTime();
  const opened = await (snapshotOnly ? publish([claim]) : activate([claim]));
  const after = await dbTime();
  expect(opened).toEqual({ baselineId: id, branchId: "A", cutoff: expect.any(String), verificationState: "verified",
    openingKind: "system_snapshot", productCount: 2 });
  expect(opened.cutoff > before && opened.cutoff < after).toBe(true);
  expect(await readReport(opened.cutoff)).toMatchObject({ status: "complete",
    rows: expect.arrayContaining([expect.objectContaining({ productId: zeroProduct, quantity: "0" })]) });
  expect(await readReport(after)).toMatchObject({ reasons: expect.arrayContaining(["INCOMPLETE_MOVEMENTS"]) });
  const pairs = await scalar("SELECT jsonb_object_agg(product_id::text,quantity::text) FROM public.stock_history_openings WHERE baseline_id=$1", [id]);
  const expectedBalance = hasLegacyEffect ? "7" : "10";
  expect(pairs).toEqual({ [fixture.product]: expectedBalance, [zeroProduct]: "0" });
  expect(await fixture.stock()).toBe(expectedBalance);
  const costs = (at: string, actor = fixture.admin) => scalar(
    "SELECT public.pos_stock_history_opening_costs($1,$2,'A',$3,$4::uuid[])", [actor, fixture.terminal, at, [fixture.product, zeroProduct]]);
  expect(await costs(opened.cutoff)).toEqual([{ productId: fixture.product, unitCost: "1.2345",
    stockCost: hasLegacyEffect ? "8.6415" : "12.3450" }]);
  expect(await costs(before)).toEqual([]);
  await denied(() => costs(opened.cutoff, fixture.author), /STOCK_HISTORY_(?:COST_)?PERMISSION_DENIED/);
  await fixture.db.query("UPDATE public.products SET cost_price=2.3456 WHERE id=$1", [fixture.product]);
  expect(await costs(opened.cutoff)).toMatchObject([{ unitCost: "1.2345" }]);
  expect(await scalar("SELECT count(*) FROM public.stock_history_movements")).toBe(0);
  expect(await scalar("SELECT count(*) FROM private.stock_history_effect_coverage WHERE baseline_id=$1 AND movement_id IS NULL", [id]))
    .toBe(snapshotOnly ? 2 : hasLegacyEffect ? 1 : 0);
  if (snapshotOnly) {
    expect(await scalar("SELECT terminal_watermarks->'openingSnapshotOnlyEffects' FROM public.stock_history_baselines WHERE id=$1", [id]))
      .toEqual({ count: 2, sha256: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(await initializeRollout()).toEqual({ status: "already_verified", branchId: "A", cutoff: opened.cutoff });
    expect(await resume()).toEqual({ state: "verified", branchId: "A", cutoff: opened.cutoff,
      stocktakeId: id, fenceGeneration: claim.fenceGeneration });
    expect(await progress()).toMatchObject({ opening: { state: "verified", kind: "database_reconciled", cutoff: opened.cutoff } });
    expect(await publish([claim])).toEqual(opened);
    expect(await scalar("SELECT released_at IS NOT NULL FROM private.stock_history_cutover_leases WHERE id=$1", [id])).toBe(true);
    expect(await scalar("SELECT active_id FROM private.stock_history_cutover_scope WHERE store_id='A'")).toBeNull();
  }
  await expect(readReport(before)).resolves.toMatchObject({ reasons: expect.arrayContaining(["BEFORE_BASELINE"]), rows: [] });
  if (evidence === "matching receipt") {
    await fixture.db.query("UPDATE public.products SET stock_by_store=jsonb_set(stock_by_store,'{B}','4') WHERE id=$1", [fixture.product]);
    expect(await fixture.stock()).toBe("7");
    expect(await scalar("SELECT stock_by_store->>'B' FROM public.products WHERE id=$1", [fixture.product])).toBe("4");
  }
  await scalar("SELECT public.pos_stock_history_release_stocktake_pause($1,$2,$3,$4,$5)", scope);
  expect(await activate([claim])).toEqual(opened);
  await denied(() => activate([{ ...claim, fenceGeneration: randomUUID() }]), "STOCK_CUTOVER_REPLAY_CONFLICT");
  const next = [...scope.slice(0, 4), randomUUID()];
  await prepare(next);
  await denied(() => activate([claim], next), "STOCK_CUTOVER_ALREADY_PUBLISHED");
  expect(await counts()).toEqual([1, 2, 0]);
  expect(await scalar("SELECT has_function_privilege('authenticated','public.pos_stock_history_activate_rollout(text,text,text,text,uuid,jsonb)','EXECUTE')")).toBe(false);
  if (evidence !== "no prior effect" && !snapshotOnly) return;
  await scalar("SELECT public.pos_stock_history_release_stocktake_pause($1,$2,$3,$4,$5)", next);
  const prefixStart = recordedContinuationSql.indexOf("CREATE FUNCTION private.stock_history_recorded_through");
  const prefixEnd = recordedContinuationSql.indexOf("-- Keep the independently verified opening", prefixStart);
  await fixture.db.exec(recordedContinuationSql.slice(prefixStart, prefixEnd));
  await fixture.db.exec(reconciledContinuationSql);
  const inspect = () => scalar("SELECT private.stock_history_recorded_through('A')::text");
  expect(await inspect()).toBeNull();
  expect(await scalar("SELECT has_function_privilege('service_role','private.stock_history_reconciled_recorded_through(text)','EXECUTE')")).toBe(false);
  await fixture.db.exec(reconciledContinuationSql);

  const operation = await fixture.sourceOperation();
  await operation.upload();
  const afterAdjustment = snapshotOnly ? "4" : "7";
  expect(await fixture.stock()).toBe(afterAdjustment);
  expect(await inspect()).toBeNull();
  const accepted = await operation.accept();
  const cutoffTicks = await scalar<string>("SELECT private.stock_history_ticks($1)::text", [accepted.receipts[0].acceptedAt]);
  expect(await inspect()).toBe(cutoffTicks);
  expect(await operation.accept()).toEqual(accepted);
  expect(await inspect()).toBe(cutoffTicks);
  expect(await scalar("SELECT count(*) FROM public.stock_history_movements")).toBe(1);
  expect(await scalar("SELECT coverage_state FROM public.stock_history_heads WHERE store_id='A'")).toBe("incomplete");
  expect(await fixture.stock()).toBe(afterAdjustment);
  expect(await scalar("SELECT private.stock_history_recorded_through('B')::text")).toBeNull();

  if (snapshotOnly) {
    await fixture.db.exec("ALTER TABLE public.stores ADD COLUMN IF NOT EXISTS location_type text");
    await fixture.db.exec(readFileSync("scripts/preparation/stock-history-replica-export.sql", "utf8").replace(/^BEGIN;|^COMMIT;/gm, ""));
    const readerStart = recordedContinuationSql.indexOf("CREATE OR REPLACE FUNCTION private.stock_history_replica_source");
    await fixture.db.exec(recordedContinuationSql.slice(readerStart).replace(/^COMMIT;$/gm, ""));
    await fixture.db.exec(readFileSync("scripts/preparation/stock-history-location-automation.sql", "utf8"));
    const message = JSON.parse(JSON.parse(operation.submission.sourceCohortJson).proofJson);
    const source = { sourceSequence: message.sourceSequence, sourceRoot: message.sourceRoot };
    const tick = () => scalar("SELECT public.pos_stock_history_automation_tick($1)", [project]);
    const readAccepted = (revision: string | null = null) => scalar<{ sourceRevision: string } | null>(
      "SELECT public.pos_stock_history_automation_accepted_page($1,$2,$3,'A',$4,'Asia/Brunei',NULL,50,$5,NULL,false)",
      [fixture.admin, fixture.terminal, project, accepted.receipts[0].acceptedAt, revision]);
    await tick();
    expect(await readAccepted()).toBeNull();
    const status = () => scalar("SELECT public.pos_stock_history_automation_status($1,$2,$3,'A')",
      [fixture.admin, fixture.terminal, project]);
    const wireTicks = cutoffTicks.split(".")[0];
    expect(await status()).toMatchObject({ acceptedThroughTicks: wireTicks, verifiedAcceptedThroughTicks: null });
    expect(await submitOpeningFrontier("0", source)).toMatchObject({ state: "accepted" });
    await fixture.db.exec("UPDATE private.stock_history_location_automation SET checked_at=clock_timestamp()-interval '2 minutes'");
    await tick();
    expect(await status()).toMatchObject({ verifiedAcceptedThroughTicks: wireTicks });
    const verified = await readAccepted();
    expect(verified).toMatchObject({ status: "complete", pendingCount: "0", sourceRevision: expect.stringMatching(/^stock-history-automation\.v1:/),
      coverage: { balanceGrade: "verified", writers: "confirmed", timeGrade: "recorded" },
      rows: expect.arrayContaining([expect.objectContaining({ productId: fixture.product, quantity: afterAdjustment })]) });
    expect(await readAccepted(verified!.sourceRevision)).toMatchObject({ sourceRevision: verified!.sourceRevision });
    expect(await submitOpeningFrontier("1", source)).toMatchObject({ state: "unconfirmed" });
    expect(await readAccepted()).toBeNull();
    await denied(() => readAccepted(verified!.sourceRevision), "STOCK_HISTORY_SOURCE_CHANGED");
  }

  await fixture.db.query("UPDATE public.products SET stock_by_store=jsonb_set(stock_by_store,'{A}','6') WHERE id=$1", [fixture.product]);
  expect(await inspect()).toBeNull();
  expect(await fixture.stock()).toBe("6");
});

it("opens audited retired stock once with exact active fences and independent review", async () => {
  const companionSql = readFileSync("scripts/preparation/stock-history-audited-retired-opening.sql", "utf8");
  const replicaSql = readFileSync("scripts/preparation/stock-history-replica-export.sql", "utf8");
  for (const sql of [pilotEnrollmentSql, parallelEnrollmentSql, existingShopEnrollmentSql, automaticRolloutSql,
    openingInventorySql, coordinatedOpeningSql, replicaSql, recordedContinuationSql, reconciledContinuationSql,
    companionSql, companionSql]) await fixture.db.exec(sql.replace(/^BEGIN;|^COMMIT;/gm, ""));
  await fixture.db.exec(`ALTER TABLE public.stores ADD COLUMN IF NOT EXISTS parent_id text,
    ADD COLUMN IF NOT EXISTS archived_at timestamptz, ADD COLUMN IF NOT EXISTS code text;
    UPDATE public.stores SET code=id,group_id='audited-retired-fixture' WHERE id IN('A','B');`);
  const beta = /IF p_project IS DISTINCT FROM '([^']+)'/.exec(companionSql)?.[1];
  if (!beta) throw new Error("The reviewed companion has no Beta project pin.");
  const { terminal, admin } = fixture;
  const old = [randomUUID(), randomUUID()].sort(), id = randomUUID(), database = randomUUID(), reviewer = randomUUID();
  const reason = "Both original final uploads could not be recovered.";
  await fixture.db.query(`INSERT INTO public.terminal_tokens(id,location_id,status,revoked_at)
    SELECT id,'A','revoked',clock_timestamp() FROM unnest($1::uuid[]) id`, [old]);
  await fixture.db.query(`INSERT INTO app_users(id,user_id,role,role_slug,store_id,is_active,permissions)
    SELECT $1,$1::uuid::text,role,role_slug,store_id,is_active,permissions FROM app_users WHERE id=$2`, [reviewer, admin]);
  const signing = new Map([admin, reviewer].map(actor => [actor, { key: randomUUID(), pair: generateKeyPairSync("ed25519") }]));
  for (const [actor, { key, pair }] of signing) await fixture.db.query(`INSERT INTO pos_sync_private.shift_author_keys
    (key_id,author_id,terminal_id,project_origin,subject,public_key) VALUES($1,$2::uuid,$3,$4,$2::uuid::text,$5)`,
    [key, actor, terminal, beta, pair.publicKey.export({ type: "spki", format: "der" }).toString("base64url")]);
  await fixture.db.exec("ALTER TABLE public.products ADD COLUMN IF NOT EXISTS is_archived boolean DEFAULT false");
  await fixture.db.query("UPDATE public.products SET is_archived=true WHERE id=$1", [zeroProduct]);
  const oldEffect = await fixture.sourceOperation({ quantity: "-5", includeAdjustmentReceipt: true });
  await oldEffect.upload();
  await fixture.db.exec("SET CONSTRAINTS private.stock_history_effect_source_link, private.stock_history_receipt_effect_link IMMEDIATE");
  expect(await preview()).toMatchObject({ reasons: ["UNVALIDATED_STOCK_EFFECTS"] });
  const window = await scalar<{ since: string; until: string }>(`SELECT jsonb_build_object(
    'since',clock_timestamp()-interval '1 minute','until',clock_timestamp()+interval '10 minutes')`);
  const args = [admin, terminal, beta, "A", id];
  const writers = [{ terminalId: terminal, databaseId: database }];
  const receipts = () => scalar("SELECT count(*) FROM public.stock_delta_applied");
  const originalReceiptCount = await receipts();
  const status = (actor = admin, device: string | null = terminal) => scalar<{
    state: string; retiredApprovalHash: string; cutoff?: string;
  }>("SELECT public.pos_stock_history_retired_opening_scope($1,$2,$3,'A')", [actor, device, beta]);
  const authorize = (retired = old, scope = args, notes = reason, roster = writers, approved = window) => scalar<{ leaseExpiresAt: string }>(
    "SELECT public.pos_stock_history_authorize_retired_opening($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
    [...scope, retired, notes, JSON.stringify(roster), approved.since, approved.until]);
  expect(await status(admin, null)).toMatchObject({ state: "needs_review", retiredTerminalIds: old });
  await denied(() => authorize([old[0]]), "STOCK_CUTOVER_ROSTER_UNCONFIRMED");
  await denied(() => authorize(old, [admin, terminal, "https://production.invalid", "A", id]), "STOCK_CUTOVER_SCOPE_UNCONFIRMED");
  await denied(() => authorize(old, [admin, old[0], beta, "A", id]), /STOCK(?:_TAKE|TAKE|_HISTORY)_TERMINAL_DENIED/);
  expect(await counts()).toEqual([0, 0, 0]);
  expect(await scalar("SELECT count(*) FROM private.stock_history_retired_opening_audits")).toBe(0);
  const lease = await authorize();
  expect(await authorize([...old].reverse())).toEqual(lease);
  await fixture.db.exec("SAVEPOINT reviewed_renewed_window");
  await fixture.db.query("UPDATE private.stock_history_cutover_leases SET issued_at=statement_timestamp()-interval '10 minutes',expires_at=statement_timestamp()-interval '5 minutes' WHERE id=$1", [id]);
  expect(await status()).toMatchObject({ state: "lease_ended", stocktakeId: id, previousApprovalSince: expect.any(String) });
  await denied(() => authorize(), "STOCK_CUTOVER_LEASE_CLOSED");
  const newId = randomUUID(), newArgs = [...args.slice(0, 4), newId];
  await denied(() => authorize(old, newArgs), "STOCK_CUTOVER_WINDOW_REAPPROVAL_REQUIRED");
  const renewed = await scalar<{ since: string; until: string }>(
    "SELECT jsonb_build_object('since',clock_timestamp()-interval '1 second','until',clock_timestamp()+interval '10 minutes')");
  expect(await authorize(old, newArgs, reason, writers, renewed)).toMatchObject({ stocktakeId: newId });
  expect(await status()).toMatchObject({ state: "draining", stocktakeId: newId });
  expect(await authorize(old, newArgs, reason, writers, renewed)).toMatchObject({ stocktakeId: newId });
  expect(await scalar("SELECT count(*) FROM private.stock_history_retired_opening_audits")).toBe(2);
  expect(await counts()).toEqual([0, 0, 0]);
  await fixture.db.exec("ROLLBACK TO SAVEPOINT reviewed_renewed_window; RELEASE SAVEPOINT reviewed_renewed_window");
  expect(await scalar("SELECT public.pos_stock_history_load_stocktake_lease($1,$2,$3,$4,$5,$6,'arm')", [...args, database]))
    .toMatchObject({ stocktakeId: id, auditedOpening: true });
  await denied(() => fixture.db.query("UPDATE private.stock_history_retired_opening_audits SET reason='Alter a sealed authorization' WHERE stocktake_id=$1", [id]),
    "STOCK_HISTORY_IMMUTABLE");
  await denied(() => authorize(old, args, "A changed reason blocks replay."), "STOCK_CUTOVER_REPLAY_CONFLICT");
  await denied(() => scalar("SELECT public.pos_stock_history_prepare_stocktake_pause($1,$2,$3,$4,$5)", [...args.slice(0, 4), randomUUID()]),
    "STOCK_CUTOVER_AUDIT_REQUIRED");
  const approval = await status();
  expect(approval).toMatchObject({ state: "draining", canCount: true, canReview: false, retiredReason: reason,
    retiredApprovalHash: expect.stringMatching(/^[a-f0-9]{64}$/) });

  const hash = (value: string) => createHash("sha256").update(value).digest("hex");
  const dbTime = () => scalar<string>("SELECT private.stock_history_cutover_utc(clock_timestamp())");
  const localFencedAt = await dbTime(), fenceGeneration = randomUUID();
  async function prove(phase: "arm" | "confirm", actor: string, domain = "stock401-audited-pause-v1") {
    const {key,pair} = signing.get(actor)!;
    const challengeId = randomUUID();
    const challenge = await scalar<{ nonce: string; cohortHash: string }>(
      "SELECT public.pos_stock_history_frontier_challenge($1,$2,'A',$3,$4,$5)", [challengeId, beta, terminal, actor, key]);
    const claim = { terminalId: terminal, databaseId: database, challengeId, fenceGeneration, localFencedAt, localExpiresAt: lease.leaseExpiresAt };
    const gapHash = hash([domain, phase, beta, "A", id, terminal, challengeId, database, fenceGeneration,
      localFencedAt, lease.leaseExpiresAt].join("\x1f"));
    const frontier = stockCoverageFrontierJson({ version: 1, projectOrigin: beta, branchId: "A", terminalId: terminal,
      authorId: actor, databaseId: database, challengeId, nonce: challenge.nonce, cohortHash: challenge.cohortHash,
      writerRevision: "stock-history-source.v1", sourceSequence: "0", sourceRoot: null, sourceGeneration: "a".repeat(64),
      gapHash, pending: { business: "0", metadata: "0", unsigned: "0", unknown: "0" }, observedAt: await dbTime() });
    const fields = { version: 1, algorithm: "Ed25519", keyId: key, projectOrigin: beta, terminalId: terminal,
      authorId: actor, subject: actor, branchId: "A", challengeId, frontierHash: hash(frontier) };
    const proof = JSON.stringify({ ...fields, signature: sign(null, Buffer.from(stockCoverageFrontierMessage(fields)), pair.privateKey).toString("base64url") });
    expect(await scalar("SELECT public.pos_stock_history_accept_frontier($1,'A',$2,$3,$4,true)", [beta, terminal, frontier, proof]))
      .toMatchObject({ state: "accepted" });
    return claim;
  }
  const arm = (proofs: unknown[]) => scalar<{ rosterHash: string; cutoff: string }>(
    "SELECT public.pos_stock_history_arm_stocktake_pause($1,$2,$3,$4,$5,$6)", [...args, JSON.stringify(proofs)]);
  const oldArm = await prove("arm", admin, "stock401-pause-v1");
  await denied(() => arm([oldArm]), "STOCK_CUTOVER_PROOFS_UNCONFIRMED");
  const first = await prove("arm", admin);
  await denied(() => arm([{ ...first, databaseId: randomUUID() }]), "STOCK_CUTOVER_PROOFS_UNCONFIRMED");
  const opened = await arm([first]);
  expect(await arm([first])).toEqual(opened);
  await denied(() => fixture.db.query("UPDATE public.products SET stock_quantity=999 WHERE id=$1", [fixture.product]),
    /STOCK_CUTOVER_(?:WRITE_PAUSED|PAUSED|WRITES_PAUSED)/);
  expect(await status()).toMatchObject({ state: "counting", rosterHash: opened.rosterHash, cutoff: opened.cutoff });
  const seal = (lines: string[][]) => scalar<{ evidenceHash: string }>(
    "SELECT public.pos_stock_history_seal_stocktake($1,$2,'A',$3,$4,$5,$6,'{}')",
    [admin, terminal, id, opened.rosterHash, opened.cutoff, JSON.stringify(lines)]);
  await denied(() => seal([[fixture.product, "5"]]), "STOCKTAKE_ROSTER_INCOMPLETE");
  await denied(() => seal([[fixture.product, "5"], [zeroProduct, "1"]]), "STOCKTAKE_QUANTITIES_UNRECONCILED");
  expect(await fixture.stock()).toBe("5");
  expect(await receipts()).toBe(originalReceiptCount);
  expect(await counts()).toEqual([0, 0, 0]);
  const sealed = await seal([[fixture.product, "5"], [zeroProduct, "0"]]);
  expect(await seal([[zeroProduct, "0"], [fixture.product, "5"]])).toEqual(sealed);
  expect(await status(reviewer)).toMatchObject({ state: "awaiting_review", canReview: true, canCount: false,
    retiredApprovalHash: approval.retiredApprovalHash });
  expect(await scalar("SELECT public.pos_stock_history_load_stocktake_lease($1,$2,$3,$4,$5,$6,'confirm')",
    [reviewer, ...args.slice(1), database])).toMatchObject({ stocktakeId: id, auditedOpening: true });
  const publish = (proof: Awaited<ReturnType<typeof prove>>, actor = reviewer, review = approval.retiredApprovalHash) => scalar(
    "SELECT public.pos_stock_history_publish_retired_opening($1,$2,$3,$4,$5,$6,$7,$8)",
    [actor, ...args.slice(1), sealed.evidenceHash, JSON.stringify([proof]), review]);
  const oldConfirm = await prove("confirm", reviewer, "stock401-pause-v1");
  await denied(() => publish(oldConfirm), "STOCK_CUTOVER_PROOFS_UNCONFIRMED");
  const last = await prove("confirm", reviewer);
  await denied(() => publish(last, admin), "STOCKTAKE_INDEPENDENT_REVIEW_REQUIRED");
  await denied(() => publish(last, reviewer, "b".repeat(64)), "STOCK_CUTOVER_AUDIT_REQUIRED");
  await denied(() => scalar("SELECT public.pos_stock_history_publish_stocktake($1,$2,$3,$4,$5,$6,$7)",
    [reviewer, ...args.slice(1), sealed.evidenceHash, JSON.stringify([last])]), "STOCK_CUTOVER_AUDIT_REQUIRED");
  await denied(() => scalar("SELECT public.pos_stock_history_activate_rollout($1,$2,$3,$4,$5,$6)",
    [...args, JSON.stringify([first])]), "STOCK_CUTOVER_LEASE_CLOSED");
  expect(await counts()).toEqual([0, 0, 0]);
  const published = await publish(last);
  expect(published).toMatchObject({ baselineId: id, cutoff: opened.cutoff, coverageFrom: opened.cutoff, verificationState: "verified" });
  expect(await publish(last)).toEqual(published);
  expect(await authorize(old, [...args.slice(0, 4), randomUUID()]))
    .toMatchObject({ state: "already_verified", baselineId: id, cutoff: opened.cutoff });
  expect(await status(reviewer)).toMatchObject({ state: "already_verified", baselineId: id, cutoff: opened.cutoff, fenceGeneration });
  expect(await scalar("SELECT active_id FROM private.stock_history_cutover_scope WHERE store_id='A'")).toBeNull();
  expect(await scalar("SELECT verification_state || ':' || opening_kind FROM public.stock_history_baselines WHERE id=$1", [id])).toBe("verified:physical_count");
  expect(await scalar("SELECT quantity::text FROM public.stock_history_openings WHERE baseline_id=$1 AND product_id=$2", [id, zeroProduct])).toBe("0");
  expect(await scalar("SELECT count(*) FROM public.terminal_tokens WHERE id::uuid=ANY($1::uuid[]) AND status='revoked'", [old])).toBe(2);
  expect(await scalar("SELECT count(*) FROM public.stock_history_movements")).toBe(0);
  expect(await fixture.stock()).toBe("5");
  expect(await scalar("SELECT quantity::text FROM public.stock_history_openings WHERE baseline_id=$1 AND product_id=$2", [id, fixture.product])).toBe("5");
  expect(await receipts()).toBe(originalReceiptCount);
  const earlier = await scalar<string>("SELECT private.stock_history_cutover_utc($1::timestamptz-interval '1 second')", [opened.cutoff]);
  expect(await scalar("SELECT public.pos_stock_history_page($1,$2,'A',$3,'UTC',NULL,100,NULL,false,NULL)", [admin, terminal, earlier]))
    .toMatchObject({ status: "unsupported", rows: [] });
  expect(await scalar("SELECT public.pos_stock_history_page($1,$2,'A',$3,'UTC',NULL,100,NULL,false,NULL)", [admin, terminal, opened.cutoff]))
    .toMatchObject({ status: "complete", reasons: [], rows: expect.arrayContaining([
      expect.objectContaining({ productId: zeroProduct, quantity: "0" }),
    ]) });

  await fixture.db.exec("ALTER TABLE public.stores ADD COLUMN IF NOT EXISTS location_type text");
  await fixture.db.exec(readFileSync("scripts/preparation/stock-history-location-automation.sql", "utf8"));
  const continuation = readFileSync("scripts/preparation/stock-history-audited-automation-continuation.sql", "utf8");
  await fixture.db.exec(continuation);
  await fixture.db.exec(continuation);
  const confirmedAt = await scalar<string>(`SELECT private.stock_history_cutover_utc(issued_at)
    FROM private.stock_history_frontier_challenges WHERE id=$1`, [last.challengeId]);
  const confirmed = (at: string) => scalar("SELECT private.stock_history_automation_writers_confirmed($1,'A',private.stock_history_ticks($2))",
    [beta, at]);
  expect(await confirmed(earlier)).toBe(false);
  expect(await confirmed(confirmedAt)).toBe(true);
  await scalar("SELECT public.pos_stock_history_automation_tick($1)", [beta]);
  const automaticReport = (at: string, revision?: string, start?: string, branch = "A") => scalar<{sourceRevision: string} | null>(
    "SELECT public.pos_stock_history_automation_accepted_page($1,$2,$3,$4,$5,'UTC',NULL,100,$6,$7,false)",
    [admin, branch === "A" ? terminal : null, beta, branch, at, revision ?? null, start ?? null]);
  const confirmedReport = await automaticReport(confirmedAt);
  expect(confirmedReport).toMatchObject({ status: "complete", cutoff: confirmedAt, rows: expect.arrayContaining([
    expect.objectContaining({ productId: fixture.product, quantity: "5" }),
    expect.objectContaining({ productId: zeroProduct, quantity: "0" }),
  ]) });
  expect(await automaticReport(earlier)).toBeNull();
  expect(await automaticReport(confirmedAt, confirmedReport!.sourceRevision))
    .toMatchObject({ sourceRevision: confirmedReport!.sourceRevision, cutoff: confirmedAt });
  await denied(() => automaticReport(opened.cutoff, confirmedReport!.sourceRevision), "STOCK_HISTORY_SOURCE_CHANGED");
  await fixture.db.exec("SAVEPOINT unaccounted_retired_till");
  await fixture.db.query(`INSERT INTO public.terminal_tokens(id,location_id,status,revoked_at)
    VALUES($1,'A','revoked',clock_timestamp())`, [randomUUID()]);
  expect(await confirmed(confirmedAt)).toBe(false);
  expect(await automaticReport(confirmedAt)).toBeNull();
  await fixture.db.exec("ROLLBACK TO SAVEPOINT unaccounted_retired_till");

  const late = await fixture.sourceOperation({ includeAdjustmentReceipt: true });
  await late.upload();
  expect(await fixture.stock()).toBe("2");
  expect(await automaticReport(confirmedAt)).toBeNull();
  expect(await scalar("SELECT public.pos_stock_history_page($1,$2,'A',$3,'UTC',NULL,100,NULL,false,NULL)", [admin, terminal, await dbTime()]))
    .toMatchObject({ status: "incomplete", reasons: expect.arrayContaining(["UNVALIDATED_STOCK_EFFECTS"]), rows: [] });
  expect(await scalar("SELECT public.pos_stock_history_page($1,$2,'A',$3,'UTC',NULL,100,NULL,false,NULL)", [admin, terminal, opened.cutoff]))
    .toMatchObject({ status: "complete", reasons: [] });
  const { manifest } = await scalar<{manifest: {pages: string[][]}}>("SELECT public.pos_stock_history_replica_manifest('A',$1)", [terminal]);
  const ticks = await scalar("SELECT trunc(private.stock_history_ticks($1))::text", [opened.cutoff]);
  expect(manifest).toMatchObject({ coverageState: "complete", coverageFrom: ticks, coverageThrough: ticks,
    headCursor: "0", baseline: expect.arrayContaining([id, opened.cutoff]) });
  expect(manifest.pages.every(page => page[0] === "openings")).toBe(true);
  await denied(() => scalar("SELECT public.pos_stock_history_replica_manifest('A',$1)", [old[0]]), "STOCK_HISTORY_REPLICA_SCOPE_DENIED");
  await late.accept();
  const acceptedAt = await scalar<string>(`SELECT private.stock_history_cutover_utc(ingested_at)
    FROM public.stock_history_movements WHERE id=$1`, [late.row.id]);
  expect(acceptedAt).toEqual(expect.any(String));
  const laterProof = await prove("confirm", reviewer);
  const laterAt = await scalar<string>(`SELECT private.stock_history_cutover_utc(issued_at)
    FROM private.stock_history_frontier_challenges WHERE id=$1`, [laterProof.challengeId]);
  expect(laterAt > acceptedAt).toBe(true);
  await fixture.db.exec("UPDATE private.stock_history_location_automation SET checked_at=clock_timestamp()-interval '2 minutes'");
  await scalar("SELECT public.pos_stock_history_automation_tick($1)", [beta]);
  const beforeMovement = await automaticReport(confirmedAt);
  expect(beforeMovement).toMatchObject({ status: "complete", rows: expect.arrayContaining([
    expect.objectContaining({ productId: fixture.product, quantity: "5" }),
  ]) });
  for (const cutoff of [acceptedAt, laterAt]) {
    expect(await automaticReport(cutoff)).toMatchObject({ status: "complete", cutoff, rows: expect.arrayContaining([
      expect.objectContaining({ productId: fixture.product, quantity: "2" }),
      expect.objectContaining({ productId: zeroProduct, quantity: "0" }),
    ]) });
  }
  expect(await automaticReport(await dbTime())).toBeNull();
  expect(await scalar("SELECT public.pos_stock_history_page($1,$2,'A',$3,'UTC',NULL,100,NULL,false,NULL)", [admin, terminal, earlier]))
    .toMatchObject({ status: "unsupported", rows: [] });
  expect(await scalar("SELECT public.pos_stock_history_page($1,$2,'A',$3,'UTC',NULL,100,NULL,false,NULL)", [admin, terminal, opened.cutoff]))
    .toMatchObject({ status: "complete", reasons: [] });

  await fixture.db.query("UPDATE public.app_users SET store_id=NULL WHERE id=$1", [admin]);
  await fixture.db.exec(`INSERT INTO public.stores(id,code,name,is_active,location_type,group_id,private_catalogue)
    VALUES('quiet-warehouse','quiet-warehouse','Quiet warehouse',true,'central_warehouse','isolated-warehouse',true)`);
  const quietId = randomUUID();
  // A disposable warehouse has a previously verified opening. Its report
  // should cover a quiet business day without depending on a till.
  await fixture.db.query(`WITH t AS (SELECT private.stock_history_cutover_utc(clock_timestamp()-interval '2 days') at)
    INSERT INTO public.stock_history_baselines(id,store_id,cutoff_at_raw,cutoff_ticks,captured_at_raw,captured_ticks,
      source_cursor,opening_kind,verification_state,expected_pairs,terminal_watermarks,verified_by,evidence_hash)
    SELECT $1,'quiet-warehouse',at,private.stock_history_ticks(at),at,private.stock_history_ticks(at),
      0,'system_snapshot','verified',0,jsonb_build_object('projectOrigin',$2::text),'isolated fixture',repeat('a',64) FROM t`, [quietId, beta]);
  await fixture.db.query(`INSERT INTO public.stock_history_heads(store_id,baseline_id,coverage_state,coverage_from_ticks,coverage_through_ticks)
    SELECT store_id,id,'complete',cutoff_ticks,cutoff_ticks FROM public.stock_history_baselines WHERE id=$1`, [quietId]);
  await scalar("SELECT public.pos_stock_history_automation_tick($1)", [beta]);
  const day = await scalar<string>("SELECT to_char((clock_timestamp() AT TIME ZONE 'Asia/Brunei')-interval '1 day','YYYY-MM-DD')");
  const period = await scalar<{start: string; endExclusive: string}>("SELECT private.stock_history_calendar_day($1,'Asia/Brunei')", [day]);
  const finalSecond = await scalar<string>("SELECT private.stock_history_cutover_utc($1::timestamptz-interval '1 second')",
    [period.endExclusive]);
  const dayEnd = finalSecond.replace(".0000000Z", ".9999999Z");
  expect(await scalar(`SELECT public.pos_stock_history_automation_accepted_page(
    $1,NULL,$2,'quiet-warehouse',$3,'Asia/Brunei',NULL,100,NULL,$4,false)`, [admin, beta, dayEnd, period.start]))
    .toMatchObject({ status: "complete", period: { start: period.start, endExclusive: period.endExclusive, through: dayEnd, fullDay: true },
      rows: [] });
}, 30_000);
