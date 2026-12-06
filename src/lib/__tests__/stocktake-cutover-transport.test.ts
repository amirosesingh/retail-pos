import { describe, beforeEach, expect, it, vi } from "vitest";
import { readRetiredOpeningScope } from "../stock-history.server";
import { stocktakeCutover, stocktakeCutoverSchema } from "../stocktake-cutover.server";

const { serviceRest, runtimeEnvValue, release, requireCallerScope } = vi.hoisted(() => ({
  serviceRest: vi.fn(), runtimeEnvValue: vi.fn(), requireCallerScope: vi.fn(), release: { value: "beta" },
}));
vi.mock("@/core/api/pos-relay.server", () => ({ serviceRest }));
vi.mock("../external-supabase-config", () => ({ supabaseConfig: () => ({ url: "https://beta.fixture" }), runtimeEnvValue }));
vi.mock("../privileged-caller.server", () => ({ requireCallerScope }));
vi.mock("@/core/api/relay-policy.server", () => ({ canCrossBranches: () => false }));
vi.mock("../release-channel", () => ({ get RELEASE_CHANNEL() { return release.value; } }));

const terminalId = "11111111-1111-4111-8111-111111111111";
const databaseId = "22222222-2222-4222-8222-222222222222";
const stocktakeId = "33333333-3333-4333-8333-333333333333";
const scope = { version: 1 as const, branchId: "A", terminalId, stocktakeId };
const terminal = { id: terminalId, branchId: "A", platform: "pc", mode: "operations" } as Parameters<typeof stocktakeCutover>[1];
const signal = new AbortController().signal;
beforeEach(() => { serviceRest.mockReset(); runtimeEnvValue.mockReset(); requireCallerScope.mockReset(); release.value = "beta"; });

describe("verified Stock Report cutover transport", () => {
  it("uses the server-bound project, Administrator, terminal and exact database for a lease lookup", async () => {
    const result = { stocktakeId, branchId: "A", projectOrigin: "https://beta.fixture", terminalId, databaseId, state: "armed",
      leaseIssuedAt: "2026-11-21T00:00:00.0000000Z", leaseExpiresAt: "2026-11-21T00:05:00.0000000Z" };
    serviceRest.mockResolvedValue(Response.json(result));
    const response = await stocktakeCutover({ ...scope, action: "lease", databaseId, purpose: "confirm" },
      terminal, "verified-admin", signal);
    expect(await response.json()).toEqual({ ok: true, version: 1, branchId: "A", terminalId, projectOrigin: "https://beta.fixture", result });
    const [path, init] = serviceRest.mock.calls[0];
    expect(path).toBe("rpc/pos_stock_history_load_stocktake_lease");
    expect(JSON.parse(init.body)).toEqual({ p_subject: "verified-admin", p_terminal: terminalId, p_project: "https://beta.fixture",
      p_branch: "A", p_id: stocktakeId, p_database: databaseId, p_purpose: "confirm" });
  });

  it.each(["arm", "confirm"] as const)("passes only the trusted audited lease marker during %s", async purpose => {
    const input = { ...scope, action: "lease" as const, databaseId, purpose };
    expect(stocktakeCutoverSchema.safeParse({ ...input, auditedOpening: true }).success).toBe(false);
    const result = { stocktakeId, branchId: "A", projectOrigin: "https://beta.fixture", terminalId, databaseId, state: "armed",
      leaseIssuedAt: "2026-11-21T00:00:00.0000000Z", leaseExpiresAt: "2026-11-21T00:05:00.0000000Z", auditedOpening: true };
    serviceRest.mockResolvedValueOnce(Response.json(result)).mockResolvedValueOnce(Response.json({ ...result, auditedOpening: false }));
    expect(await (await stocktakeCutover(input, terminal, "admin", signal)).json()).toMatchObject({ result });
    expect(JSON.parse(serviceRest.mock.calls[0][1].body)).not.toHaveProperty("auditedOpening");
    expect((await stocktakeCutover(input, terminal, "admin", signal)).status).toBe(503);
  });

  it("rejects foreign operations terminals and untrusted actor, project or count fields", async () => {
    expect(stocktakeCutoverSchema.safeParse({ ...scope, action: "prepare", subject: "forged", project: "https://other.fixture" }).success).toBe(false);
    expect(stocktakeCutoverSchema.safeParse({ ...scope, action: "arm", proofs: [], pending: 0 }).success).toBe(false);
    expect((await stocktakeCutover({ ...scope, action: "prepare", branchId: "B" }, terminal, "admin", signal)).status).toBe(403);
    expect(serviceRest).not.toHaveBeenCalled();
  });

  it("reads the sealed count for an authorized reviewer without sending a publication or trusting caller evidence", async () => {
    const result = { stocktakeId, branchId: "A", witnessId: "44444444-4444-4444-8444-444444444444",
      evidenceHash: "a".repeat(64), rosterHash: "b".repeat(64), cutoff: "2026-11-21T00:01:00.0000000Z",
      roster: [], physicalCounts: [], correctionMovements: [] };
    expect(stocktakeCutoverSchema.safeParse({ ...scope, action: "review", evidenceHash: result.evidenceHash }).success).toBe(false);
    serviceRest.mockResolvedValue(Response.json(result));
    const response = await stocktakeCutover({ ...scope, action: "review" }, terminal, "verified-reviewer", signal);
    expect(await response.json()).toMatchObject({ ok: true, result });
    const [route, init] = serviceRest.mock.calls[0];
    expect(route).toBe("rpc/pos_stock_history_stocktake_for_review");
    expect(JSON.parse(init.body)).toEqual({ p_subject: "verified-reviewer", p_terminal: terminalId,
      p_branch: "A", p_id: stocktakeId });
  });

  it("preserves a known stocktake hold without trusting a changed response", async () => {
    serviceRest.mockResolvedValueOnce(Response.json({ message: "STOCK_CUTOVER_RELEASE_UNCONFIRMED" }, { status: 400 }));
    const result = await stocktakeCutover({ ...scope, action: "release-status", databaseId }, terminal, "admin", signal);
    expect(result.status).toBe(409);
    expect(await result.json()).toEqual({ ok: false, code: "STOCK_CUTOVER_RELEASE_UNCONFIRMED" });
    serviceRest.mockResolvedValueOnce(Response.json({ stocktakeId, branchId: "B" }));
    expect((await stocktakeCutover({ ...scope, action: "prepare" }, terminal, "admin", signal)).status).toBe(503);
  });

  it("pins the application enrollment to the configured Beta backend, project and two distinct physical tills", async () => {
    const branchId = "codex-stock401-123abc";
    const otherId = "44444444-4444-4444-8444-444444444444";
    const pilot = { backendOrigin: "https://relay.fixture", projectOrigin: "https://beta.fixture", branchId,
      previousBranchId: "codex-stock401-456def", marker: branchId.toUpperCase(), tills: [
        { terminalId, databaseId, authorId: stocktakeId },
        { terminalId: otherId, databaseId: stocktakeId, authorId: databaseId },
      ] };
    const input = { version: 1 as const, action: "enroll" as const, branchId, terminalId, databaseId, challengeId: otherId };
    const verified = { ...terminal, branchId };
    const request = (url = pilot.backendOrigin, payload: typeof input = input) =>
      stocktakeCutover(payload, verified, "verified-admin", signal, `${url}/api/v1/pos/sync`);
    expect(stocktakeCutoverSchema.safeParse({ ...input, p_cohort: pilot.tills }).success).toBe(false);
    expect((await request()).status).toBe(403);
    runtimeEnvValue.mockReturnValue(JSON.stringify(pilot));
    expect((await request("https://other.fixture")).status).toBe(403);
    expect((await request(pilot.backendOrigin, { ...input, databaseId: otherId })).status).toBe(403);
    release.value = "stable";
    expect((await request()).status).toBe(403);
    expect(serviceRest).not.toHaveBeenCalled();
    release.value = "beta";
    const result = { branchId, terminalId, databaseId, projectOrigin: pilot.projectOrigin, cohortReady: false };
    serviceRest.mockResolvedValueOnce(Response.json(result));
    expect(await (await request()).json()).toMatchObject({ ok: true, result });
    const [path, init] = serviceRest.mock.calls[0];
    expect(path).toBe("rpc/pos_stock_history_enroll_stocktake_till");
    expect(init.redirect).toBe("error");
    expect(JSON.parse(init.body)).toEqual({ p_subject: "verified-admin", p_terminal: terminalId, p_project: pilot.projectOrigin,
      p_branch: branchId, p_previous: pilot.previousBranchId, p_marker: pilot.marker, p_cohort: pilot.tills,
      p_database: databaseId, p_challenge: otherId });
    serviceRest.mockResolvedValueOnce(Response.json({ ...result, databaseId: otherId }));
    expect((await request()).status).toBe(503);
  });

  it("requires a separate trusted financial approval flag and forwards only the authenticated till proof", async () => {
    const branchId = "codex-stock401-123abc";
    const challengeId = "44444444-4444-4444-8444-444444444444";
    const pilot = { backendOrigin: "https://relay.fixture", projectOrigin: "https://beta.fixture", branchId,
      previousBranchId: "codex-stock401-456def", marker: branchId.toUpperCase(), tills: [
        { terminalId, databaseId, authorId: stocktakeId },
        { terminalId: challengeId, databaseId: stocktakeId, authorId: databaseId },
      ] };
    const input = { version: 1 as const, action: "approve-financial" as const, branchId, terminalId, databaseId, challengeId };
    const request = (url = pilot.backendOrigin, physicalDatabase: string = databaseId) => stocktakeCutover(
      { ...input, databaseId: physicalDatabase }, { ...terminal, branchId }, "verified-admin", signal, `${url}/api/v1/pos/sync`);
    expect(stocktakeCutoverSchema.safeParse({ ...input, authorId: stocktakeId, allowFinancialApproval: true }).success).toBe(false);
    for (const enabled of [undefined, false]) {
      runtimeEnvValue.mockReturnValue(JSON.stringify({ ...pilot, allowFinancialApproval: enabled }));
      expect((await request()).status).toBe(403);
    }
    runtimeEnvValue.mockReturnValue(JSON.stringify({ ...pilot, allowFinancialApproval: true }));
    expect((await request("https://foreign.fixture")).status).toBe(403);
    expect((await request(pilot.backendOrigin, stocktakeId)).status).toBe(403);
    release.value = "stable";
    expect((await request()).status).toBe(403);
    expect(serviceRest).not.toHaveBeenCalled();

    release.value = "beta";
    const result = { projectOrigin: pilot.projectOrigin, branchId, terminalId, databaseId, cohortReady: false };
    serviceRest.mockResolvedValueOnce(Response.json(result));
    expect(await (await request()).json()).toMatchObject({ ok: true, result });
    const [path, init] = serviceRest.mock.calls[0];
    expect(path).toBe("rpc/pos_stock_history_approve_financial_till");
    expect(init.redirect).toBe("error");
    expect(JSON.parse(init.body)).toEqual({ p_subject: "verified-admin", p_terminal: terminalId, p_project: pilot.projectOrigin,
      p_branch: branchId, p_database: databaseId, p_challenge: challengeId });
    serviceRest.mockResolvedValueOnce(Response.json({ ...result, terminalId: challengeId }));
    expect((await request()).status).toBe(503);
  });

  it("allows a rollout opening only for the enabled Beta pilot and its complete pair of physical till proofs", async () => {
    const branchId = "codex-stock401-123abc";
    const peerId = "44444444-4444-4444-8444-444444444444";
    const pilot = { backendOrigin: "https://relay.fixture", projectOrigin: "https://beta.fixture", branchId,
      previousBranchId: "codex-stock401-456def", marker: branchId.toUpperCase(), tills: [
        { terminalId, databaseId, authorId: stocktakeId },
        { terminalId: peerId, databaseId: stocktakeId, authorId: databaseId },
      ] };
    const cutoff = "2026-11-21T00:01:00.0000000Z";
    const first = { terminalId, databaseId, challengeId: peerId, fenceGeneration: stocktakeId,
      localFencedAt: cutoff, localExpiresAt: "2026-11-21T00:05:00.0000000Z" };
    const peer = { ...first, terminalId: peerId, databaseId: stocktakeId, challengeId: terminalId };
    const input = { ...scope, branchId, action: "activate-rollout" as const, proofs: [first, peer] };
    const request = (payload = input, url = pilot.backendOrigin) =>
      stocktakeCutover(payload, { ...terminal, branchId }, "verified-admin", signal, `${url}/api/v1/pos/sync`);
    expect(stocktakeCutoverSchema.safeParse({ ...input, cutoff }).success).toBe(false);
    runtimeEnvValue.mockReturnValue(JSON.stringify(pilot));
    expect((await request()).status).toBe(403);
    runtimeEnvValue.mockReturnValue(JSON.stringify({ ...pilot, allowRolloutActivation: true }));
    expect((await request(input, "https://other.fixture")).status).toBe(403);
    expect((await request({ ...input, proofs: [first] })).status).toBe(403);
    expect((await request({ ...input, proofs: [first, first] })).status).toBe(403);
    expect((await request({ ...input, proofs: [first, { ...peer, databaseId }] })).status).toBe(403);
    release.value = "stable";
    expect((await request()).status).toBe(403);
    expect(serviceRest).not.toHaveBeenCalled();
    release.value = "beta";
    const result = { branchId, baselineId: stocktakeId, cutoff, openingKind: "system_snapshot",
      verificationState: "verified", productCount: 2 };
    serviceRest.mockResolvedValueOnce(Response.json(result));
    expect(await (await request()).json()).toMatchObject({ ok: true, result });
    const [path, init] = serviceRest.mock.calls[0];
    expect(path).toBe("rpc/pos_stock_history_activate_rollout");
    expect(init.redirect).toBe("error");
    expect(JSON.parse(init.body)).toEqual({ p_subject: "verified-admin", p_terminal: terminalId, p_project: pilot.projectOrigin,
      p_branch: branchId, p_id: stocktakeId, p_proofs: input.proofs });
    serviceRest.mockResolvedValueOnce(Response.json({ ...result, cutoff: "2026-11-21" }));
    expect((await request()).status).toBe(503);
  });

  it("keeps an existing Beta shop on the exact one-till rollout route", async () => {
    runtimeEnvValue.mockImplementation(name => name === "POS_STOCK_HISTORY_PREOPENING_TILL" ? JSON.stringify({
      backendOrigin: "https://relay.fixture", projectOrigin: "https://beta.fixture", branchId: "A", terminalId, databaseId,
    }) : undefined);
    const cutoff = "2026-11-21T00:01:00.0000000Z";
    const proof = { terminalId, databaseId, challengeId: terminalId, fenceGeneration: stocktakeId,
      localFencedAt: cutoff, localExpiresAt: "2026-11-21T00:05:00.0000000Z" };
    const request = (proofs = [proof], origin = "https://relay.fixture") => stocktakeCutover(
      { ...scope, action: "activate-rollout", proofs }, terminal, "verified-admin", signal, `${origin}/api/v1/pos/sync`);
    expect((await request([proof, proof])).status).toBe(403);
    expect((await request([{ ...proof, databaseId: stocktakeId }])).status).toBe(403);
    expect((await request([proof], "https://other.fixture")).status).toBe(403);
    release.value = "stable";
    expect((await request()).status).toBe(403);
    expect(serviceRest).not.toHaveBeenCalled();
    release.value = "beta";
    serviceRest.mockResolvedValueOnce(Response.json({ branchId: "A", baselineId: stocktakeId, cutoff,
      verificationState: "verified", openingKind: "system_snapshot", productCount: 2 }));
    expect((await request()).status).toBe(200);
    expect(serviceRest).toHaveBeenCalledWith("rpc/pos_stock_history_activate_rollout", expect.objectContaining({ redirect: "error" }));
  });

  it("gets the opening window from trusted configuration and refuses another database or origin", async () => {
    const till = { backendOrigin: "https://relay.fixture", projectOrigin: "https://beta.fixture", branchId: "A", terminalId, databaseId };
    const since = "2026-11-21T00:00:00.0000000Z", until = "2026-11-21T01:00:00.0000000Z";
    runtimeEnvValue.mockImplementation(name => name === "POS_STOCK_HISTORY_PREOPENING_TILL" ? JSON.stringify(till)
      : name === "POS_STOCK_HISTORY_AUTOMATIC_ROLLOUT_WINDOW" ? JSON.stringify({ ...till, since, until }) : undefined);
    const input = { version: 1 as const, branchId: "A", terminalId, action: "resume-rollout" as const, databaseId };
    const request = (payload: Parameters<typeof stocktakeCutover>[0] = input, origin = till.backendOrigin) =>
      stocktakeCutover(payload, terminal, "verified-admin", signal, `${origin}/api/v1/pos/sync`);
    expect(stocktakeCutoverSchema.safeParse({ ...input, since, until }).success).toBe(false);
    expect((await request({ ...input, databaseId: stocktakeId })).status).toBe(403);
    expect((await request(input, "https://other.fixture")).status).toBe(403);
    release.value = "stable";
    expect((await request()).status).toBe(403);
    expect(serviceRest).not.toHaveBeenCalled();
    release.value = "beta";
    const started = { branchId: "A", state: "draining", stocktakeId };
    serviceRest.mockResolvedValueOnce(Response.json(started));
    expect(await (await request()).json()).toMatchObject({ ok: true, result: started });
    const [path, init] = serviceRest.mock.calls[0];
    expect(path).toBe("rpc/pos_stock_history_start_automatic_rollout");
    expect(init.redirect).toBe("error");
    expect(JSON.parse(init.body)).toEqual({ p_subject: "verified-admin", p_terminal: terminalId,
      p_project: till.projectOrigin, p_branch: "A", p_database: databaseId, p_since: since, p_until: until });
    const roster = { branchId: "A", stocktakeId, databaseId, productIds: [terminalId, databaseId] };
    serviceRest.mockResolvedValueOnce(Response.json(roster));
    expect(await (await request({ ...scope, action: "rollout-roster", databaseId })).json()).toMatchObject({ ok: true, result: roster });
    expect(serviceRest.mock.calls[1][0]).toBe("rpc/pos_stock_history_automatic_rollout_roster");
    expect(JSON.parse(serviceRest.mock.calls[1][1].body)).toEqual({ p_subject: "verified-admin", p_terminal: terminalId,
      p_project: till.projectOrigin, p_branch: "A", p_id: stocktakeId, p_database: databaseId });
    serviceRest.mockResolvedValueOnce(Response.json({ ...roster, productIds: [databaseId, terminalId] }));
    expect((await request({ ...scope, action: "rollout-roster", databaseId })).status).toBe(503);
    const cutoff = "2026-11-21T00:01:00.0000000Z";
    const legacyProof = { terminalId, databaseId, challengeId: terminalId, fenceGeneration: stocktakeId,
      localFencedAt: cutoff, localExpiresAt: "2026-11-21T00:05:00.0000000Z" };
    expect(stocktakeCutoverSchema.safeParse({ ...scope, action: "finish-rollout", proofs: [legacyProof] }).success).toBe(false);
    const proof = { ...legacyProof, inventoryHash: "f".repeat(64) };
    serviceRest.mockResolvedValueOnce(Response.json({ branchId: "A", baselineId: stocktakeId, cutoff,
      verificationState: "verified", openingKind: "system_snapshot", productCount: 2 }));
    expect((await request({ ...scope, action: "finish-rollout", proofs: [proof] })).status).toBe(200);
    expect(serviceRest.mock.calls[3][0]).toBe("rpc/pos_stock_history_finish_automatic_rollout");
    expect(JSON.parse(serviceRest.mock.calls[3][1].body)).toMatchObject({ p_id: stocktakeId, p_since: since, p_until: until, p_proofs: [proof] });
    const mismatch = { branchId: "A", state: "waiting", reason: "ROLLOUT_INVENTORY_MISMATCH", stocktakeId, fenceGeneration: proof.fenceGeneration };
    serviceRest.mockResolvedValueOnce(Response.json(mismatch));
    expect(await (await request({ ...scope, action: "finish-rollout", proofs: [proof] })).json()).toMatchObject({ ok: true, result: mismatch });
    serviceRest.mockResolvedValueOnce(Response.json({ ...mismatch, fenceGeneration: databaseId }));
    expect((await request({ ...scope, action: "finish-rollout", proofs: [proof] })).status).toBe(503);
    serviceRest.mockResolvedValueOnce(Response.json(mismatch));
    expect(await (await request()).json()).toMatchObject({ ok: true, result: mismatch });
    serviceRest.mockResolvedValueOnce(Response.json({ ...mismatch, fenceGeneration: undefined }));
    expect((await request()).status).toBe(503);
  });

  it("enrolls the approved existing shop on sync and retries the atomic opening without a Web action", async () => {
    const till = { backendOrigin: "https://relay.fixture", projectOrigin: "https://beta.fixture", branchId: "A", terminalId, databaseId };
    const since = "2026-11-21T00:00:00.0000000Z", until = "2026-11-21T01:00:00.0000000Z";
    runtimeEnvValue.mockImplementation(name => name === "POS_STOCK_HISTORY_PREOPENING_TILL" ? JSON.stringify(till)
      : name === "POS_STOCK_HISTORY_AUTOMATIC_ROLLOUT_WINDOW" ? JSON.stringify({ ...till, since, until }) : undefined);
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-21T00:10:00Z"));
    const request = () => stocktakeCutover({ version: 1, branchId: "A", terminalId, action: "resume-rollout", databaseId },
      terminal, "verified-admin", signal, `${till.backendOrigin}/api/v1/pos/sync`);
    const absent = { branchId: "A", state: "waiting", reason: "ROLLOUT_SCOPE_UNCONFIRMED" };
    try {
      serviceRest.mockResolvedValueOnce(Response.json(absent))
        .mockResolvedValueOnce(Response.json({ branchId: "A", status: "waiting", reasons: ["ROLLOUT_RETIRED_WRITERS_UNCONFIRMED"] }));
      expect(await (await request()).json()).toMatchObject({ ok: true,
        result: { ...absent, reason: "ROLLOUT_RETIRED_WRITERS_UNCONFIRMED" } });
      expect(serviceRest.mock.calls.map(([name]) => name)).toEqual([
        "rpc/pos_stock_history_start_automatic_rollout", "rpc/pos_stock_history_enroll_rollout_shop",
      ]);
      expect(JSON.parse(serviceRest.mock.calls[1][1].body)).toEqual({ p_actor: "verified-admin", p_terminal: terminalId,
        p_project: till.projectOrigin, p_branch: "A", p_writers: [{ terminalId, databaseId }] });

      serviceRest.mockClear();
      const draining = { branchId: "A", state: "draining", stocktakeId };
      serviceRest.mockResolvedValueOnce(Response.json(absent))
        .mockResolvedValueOnce(Response.json({ branchId: "A", status: "enrolled" }))
        .mockResolvedValueOnce(Response.json(draining));
      expect(await (await request()).json()).toMatchObject({ ok: true, result: draining });
      expect(serviceRest.mock.calls[0]).toEqual(serviceRest.mock.calls[2]);

      serviceRest.mockClear();
      const alreadyVerified = { branchId: "A", state: "verified", cutoff: "2026-11-21T00:10:00.0000000Z" };
      serviceRest.mockResolvedValueOnce(Response.json(alreadyVerified));
      expect(await (await request()).json()).toMatchObject({ ok: true, result: alreadyVerified });
      expect(serviceRest).toHaveBeenCalledTimes(1);

      serviceRest.mockClear();
      clock.mockReturnValue(Date.parse("2026-11-21T00:56:00Z"));
      serviceRest.mockResolvedValueOnce(Response.json(absent));
      expect(await (await request()).json()).toMatchObject({ ok: true,
        result: { ...absent, reason: "ROLLOUT_WINDOW_CLOSED" } });
      expect(serviceRest).toHaveBeenCalledTimes(1);
    } finally { clock.mockRestore(); }
  });

  it("lets a second approved till submit only its own proof and reserves starting the opening for the coordinator", async () => {
    const other = { terminalId: "ffffffff-ffff-4fff-8fff-ffffffffffff", databaseId: stocktakeId };
    const writers = [other, { terminalId, databaseId }];
    const config = { backendOrigin: "https://relay.fixture", projectOrigin: "https://beta.fixture", branchId: "A", writers };
    const since = "2026-11-21T00:00:00.0000000Z", until = "2026-11-21T01:00:00.0000000Z";
    runtimeEnvValue.mockImplementation(name => name === "POS_STOCK_HISTORY_PREOPENING_TILL" ? JSON.stringify(config)
      : name === "POS_STOCK_HISTORY_AUTOMATIC_ROLLOUT_WINDOW" ? JSON.stringify({ ...config, writers: [...writers].reverse(), since, until }) : undefined);
    const participant = { ...terminal, id: other.terminalId };
    const identity = { version: 1 as const, branchId: "A", ...other };
    const run = (input: Parameters<typeof stocktakeCutover>[0]) => stocktakeCutover(input, participant,
      "verified-admin", signal, `${config.backendOrigin}/api/v1/pos/sync`);
    expect((await run({ ...identity, action: "resume-rollout" })).status).toBe(403);
    const proof = { ...other, challengeId: terminalId, fenceGeneration: databaseId, inventoryHash: "f".repeat(64),
      localFencedAt: "2026-11-21T00:01:00.0000000Z", localExpiresAt: "2026-11-21T00:05:00.0000000Z" };
    expect((await run({ ...identity, action: "join-rollout", proof: { ...proof, databaseId } })).status).toBe(403);
    expect((await run({ ...scope, terminalId: other.terminalId, action: "finish-rollout", proofs: [proof] })).status).toBe(403);
    expect(serviceRest).not.toHaveBeenCalled();
    serviceRest.mockResolvedValueOnce(Response.json({ branchId: "A", state: "draining", stocktakeId, needsProof: false }));
    expect(await (await run({ ...identity, action: "join-rollout", proof })).json()).toMatchObject({ ok: true,
      result: { state: "draining", needsProof: false } });
    const [rpc, init] = serviceRest.mock.calls[0];
    expect(rpc).toBe("rpc/pos_stock_history_join_automatic_rollout");
    expect(JSON.parse(init.body)).toEqual({ p_subject: "verified-admin", p_terminal: other.terminalId,
      p_project: config.projectOrigin, p_branch: "A", p_database: stocktakeId, p_since: since, p_until: until, p_claim: proof });
  });
});

describe("audited Beta retired till opening", () => {
  const origin = "https://relay.fixture";
  const requestUrl = origin + "/api/v1/pos/sync";
  const since = "2026-11-21T00:00:00.0000000Z";
  const until = "2026-11-21T00:15:00.0000000Z";
  const cutoff = "2026-11-21T00:01:00.0000000Z";
  const retiredId = "44444444-4444-4444-8444-444444444444";
  const reviewer = "verified-second-admin";
  const proof = { terminalId, databaseId, challengeId: retiredId, fenceGeneration: stocktakeId,
    localFencedAt: cutoff, localExpiresAt: until };
  const bind = {
    backendOrigin: origin, projectOrigin: "https://beta.fixture", branchId: "A", writers: [{ terminalId, databaseId }],
  };
  const authorize = { ...scope, action: "authorize-retired" as const, retiredTerminalIds: [retiredId],
    reason: "Reviewed old backup. Final receipt unavailable." };
  function configure(name = "POS_STOCK_HISTORY_RETIRED_OPENING_WINDOW", config = bind) {
    runtimeEnvValue.mockImplementation(key => key === "POS_STOCK_HISTORY_PREOPENING_TILL" ? JSON.stringify(config)
      : key === name ? JSON.stringify({ ...config, since, until }) : undefined);
  }

  it("requires a separate Beta approval and binds the reviewed list to the server's exact window and approved database", async () => {
    const request = (url = requestUrl) => stocktakeCutover(authorize, terminal, "counter", signal, url);
    expect(stocktakeCutoverSchema.safeParse({ ...authorize, p_subject: reviewer }).success).toBe(false);
    expect(stocktakeCutoverSchema.safeParse({ ...authorize, retiredTerminalIds: [retiredId, retiredId] }).success).toBe(false);
    configure("POS_STOCK_HISTORY_AUTOMATIC_ROLLOUT_WINDOW");
    expect((await request()).status).toBe(403);
    configure();
    expect((await request("https://other.fixture/api/v1/pos/sync")).status).toBe(403);
    release.value = "stable";
    expect((await request()).status).toBe(403);
    release.value = "beta";
    configure(undefined, { ...bind, writers: [...bind.writers, { terminalId: retiredId, databaseId: stocktakeId }] });
    expect((await request()).status).toBe(403);
    expect(serviceRest).not.toHaveBeenCalled();
    configure();
    const receipt = { branchId: "A", stocktakeId, projectOrigin: bind.projectOrigin, leaseIssuedAt: since, leaseExpiresAt: until };
    serviceRest.mockResolvedValueOnce(Response.json(receipt));
    expect(await (await request()).json()).toMatchObject({ ok: true, result: receipt });
    const [path, init] = serviceRest.mock.calls[0];
    expect(path).toBe("rpc/pos_stock_history_authorize_retired_opening");
    expect(init.redirect).toBe("error");
    expect(JSON.parse(init.body)).toEqual({ p_subject: "counter", p_terminal: terminalId, p_project: bind.projectOrigin,
      p_branch: "A", p_id: stocktakeId, p_retired: [retiredId], p_reason: authorize.reason, p_writers: bind.writers, p_since: since, p_until: until });
  });

  it("prefers an existing verified opening over the attempted identity and rejects an unknown or false receipt", async () => {
    configure();
    const savedOpening = { branchId: "A", state: "already_verified", baselineId: retiredId, cutoff };
    serviceRest.mockResolvedValueOnce(Response.json(savedOpening)).mockResolvedValueOnce(Response.json({ branchId: "A" }));
    const request = () => stocktakeCutover(authorize, terminal, "counter", signal, requestUrl);
    expect(await (await request()).json()).toMatchObject({ ok: true, result: savedOpening });
    expect((await request()).status).toBe(503);
  });

  it("reads an accepted opening after the approval window ends without enabling a fresh stocktake", async () => {
    configure();
    requireCallerScope.mockResolvedValue({ kind: "staff", role: "admin", staffUserId: "verified-web-admin", storeId: "A", permissions: {} });
    const accepted = { branchId: "A", state: "already_verified", retiredTerminalIds: [], baselineId: stocktakeId, cutoff };
    const pending = { branchId: "A", state: "needs_review", retiredTerminalIds: [retiredId] };
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.parse(until) + 1);
    try {
      serviceRest.mockResolvedValueOnce(Response.json(accepted)).mockResolvedValueOnce(Response.json(pending));
      await expect(readRetiredOpeningScope({}, "A", requestUrl)).resolves.toEqual(accepted);
      await expect(readRetiredOpeningScope({}, "A", requestUrl)).resolves.toEqual({ ...pending, state: "window_closed" });
      const [path, init] = serviceRest.mock.calls[0];
      expect(path).toBe("rpc/pos_stock_history_retired_opening_scope");
      expect(JSON.parse(init.body)).toEqual({ p_subject: "verified-web-admin", p_terminal: null, p_project: bind.projectOrigin, p_branch: "A" });
      await expect(readRetiredOpeningScope({}, "B", requestUrl)).rejects.toThrow("authorized branch");
      expect(serviceRest).toHaveBeenCalledTimes(2);
    } finally { now.mockRestore(); }
  });
  it("publishes only through the independent audited route with the exact sealed count and matching local fence", async () => {
    configure();
    const request = { ...scope, action: "publish-retired" as const, retiredApprovalHash: "a".repeat(64),
      evidenceHash: "b".repeat(64), proofs: [proof] };
    expect((await stocktakeCutover({ ...request, proofs: [{ ...proof, databaseId: retiredId }] }, terminal, reviewer, signal, requestUrl)).status).toBe(403);
    expect(serviceRest).not.toHaveBeenCalled();
    const receipt = { branchId: "A", baselineId: stocktakeId, cutoff, publishedAt: cutoff, verificationState: "verified",
      custodyHash: "c".repeat(64), coverageFrom: cutoff, coverageThrough: cutoff };
    serviceRest.mockResolvedValueOnce(Response.json(receipt)).mockResolvedValueOnce(Response.json({ ...receipt, coverageFrom: since }));
    const publish = () => stocktakeCutover(request, terminal, reviewer, signal, requestUrl);
    expect(await (await publish()).json()).toMatchObject({ ok: true, result: receipt });
    const [path, init] = serviceRest.mock.calls[0];
    expect(path).toBe("rpc/pos_stock_history_publish_retired_opening");
    expect(JSON.parse(init.body)).toEqual({ p_subject: reviewer, p_terminal: terminalId, p_project: bind.projectOrigin,
      p_branch: "A", p_id: stocktakeId, p_evidence_hash: request.evidenceHash, p_proofs: [proof],
      p_retired_approval_hash: request.retiredApprovalHash });
    expect((await publish()).status).toBe(503);
  });
});