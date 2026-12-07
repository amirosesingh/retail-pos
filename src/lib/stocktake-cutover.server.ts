import { z } from "zod";
import { serviceRest } from "@/core/api/pos-relay.server";
import { runtimeEnvValue, supabaseConfig } from "./external-supabase-config";
import { RELEASE_CHANNEL } from "./release-channel";
import { configuredRetiredOpeningWindow, configuredStockPreopeningTill, configuredStockRolloutWindow } from "./stock-coverage-frontier.server";
import { retiredOpeningAuthorizationSchema, retiredOpeningPublicationSchema, retiredOpeningReasonSchema,
  retiredTerminalIdsSchema } from "./stocktake-retired-contract";
import type { VerifiedTerminalDescriptor } from "./terminal-binding.server";

const uuid = z.string().regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const instant = z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{7}Z$/);
const scopeIdentity = { version: z.literal(1), terminalId: uuid, branchId: z.string().min(1).max(128) };
const identity = { ...scopeIdentity, stocktakeId: uuid };
const tillProofIdentity = { ...scopeIdentity, databaseId: uuid, challengeId: uuid };
const proofFields = { terminalId: uuid, databaseId: uuid, challengeId: uuid, fenceGeneration: uuid,
  localFencedAt: instant, localExpiresAt: instant };
const proofs = z.array(z.object(proofFields).strict()).min(1).max(16);
const openingProof = z.object({ ...proofFields, inventoryHash: digest }).strict();
const counts = z.array(z.tuple([uuid, z.string().regex(/^(?:0|[1-9][0-9]{0,37})$/)])).max(10000);
export const stocktakeCutoverSchema = z.discriminatedUnion("action", [
  z.object({ ...tillProofIdentity, action: z.literal("enroll") }).strict(),
  z.object({ ...tillProofIdentity, action: z.literal("approve-financial") }).strict(),
  z.object({ ...identity, action: z.literal("prepare") }).strict(),
  z.object({ ...identity, action: z.literal("authorize-retired"), retiredTerminalIds: retiredTerminalIdsSchema,
    reason: retiredOpeningReasonSchema }).strict(),
  z.object({ ...identity, action: z.literal("publish-retired"), evidenceHash: digest,
    retiredApprovalHash: digest, proofs: proofs.length(1) }).strict(),
  z.object({ ...identity, action: z.literal("lease"), databaseId: uuid, purpose: z.enum(["arm", "confirm", "release"]) }).strict(),
  z.object({ ...identity, action: z.literal("arm"), proofs }).strict(),
  z.object({ ...identity, action: z.literal("activate-rollout"), proofs }).strict(),
  z.object({ ...scopeIdentity, action: z.literal("resume-rollout"), databaseId: uuid }).strict(),
  z.object({ ...scopeIdentity, action: z.literal("join-rollout"), databaseId: uuid, proof: openingProof.optional() }).strict(),
  z.object({ ...identity, action: z.literal("rollout-roster"), databaseId: uuid }).strict(),
  z.object({ ...identity, action: z.literal("finish-rollout"),
    proofs: z.array(openingProof).length(1) }).strict(),
  z.object({ ...identity, action: z.literal("seal"), rosterHash: digest, cutoff: instant, counts }).strict(),
  z.object({ ...identity, action: z.literal("review") }).strict(),
  z.object({ ...identity, action: z.literal("publish"), evidenceHash: digest, proofs }).strict(),
  z.object({ ...identity, action: z.literal("release") }).strict(),
  z.object({ ...identity, action: z.literal("release-status"), databaseId: uuid }).strict(),
]);

const exactOrigin = z.string().max(255).refine(value => {
  try { const url = new URL(value); return url.protocol === "https:" && url.origin === value; }
  catch { return false; }
});
const syntheticBranch = z.string().regex(/^codex-stock401-[a-f0-9]{6,64}$/);
const enrollmentPilot = z.object({
  backendOrigin: exactOrigin, projectOrigin: exactOrigin, previousBranchId: syntheticBranch, branchId: syntheticBranch,
  marker: z.string().regex(/^CODEX-STOCK401-[A-F0-9]{6,64}$/),
  allowFinancialApproval: z.boolean().optional(),
  allowRolloutActivation: z.boolean().optional(),
  tills: z.tuple([z.object({ terminalId: uuid, databaseId: uuid, authorId: uuid }).strict(),
    z.object({ terminalId: uuid, databaseId: uuid, authorId: uuid }).strict()]),
}).strict().refine(pilot => pilot.previousBranchId !== pilot.branchId && pilot.marker === pilot.branchId.toUpperCase() &&
  pilot.tills[0].terminalId !== pilot.tills[1].terminalId && pilot.tills[0].databaseId !== pilot.tills[1].databaseId &&
  pilot.tills[0].authorId !== pilot.tills[1].authorId);

function boundPilot(branchId: string, project: string, requestUrl?: string) {
  if (RELEASE_CHANNEL !== "beta" || !requestUrl) return null;
  const raw = runtimeEnvValue("POS_STOCK_HISTORY_STOCKTAKE_PILOT");
  if (!raw || raw.length > 2048) return null;
  try {
    const pilot = enrollmentPilot.safeParse(JSON.parse(raw));
    if (!pilot.success || pilot.data.projectOrigin !== project || pilot.data.backendOrigin !== new URL(requestUrl).origin ||
        pilot.data.branchId !== branchId) return null;
    return pilot.data;
  } catch { return null; }
}

export async function stocktakeCutover(input: z.infer<typeof stocktakeCutoverSchema>,
  terminal: VerifiedTerminalDescriptor, subject: string, signal: AbortSignal, requestUrl?: string) {
  if (!subject || terminal.platform !== "pc" || terminal.mode !== "operations" ||
      terminal.id !== input.terminalId || terminal.branchId !== input.branchId)
    return Response.json({ ok: false, code: "STOCK_CUTOVER_SCOPE_DENIED" }, { status: 403 });
  const projectOrigin = new URL(supabaseConfig().url).origin;
  const scope = { p_subject: subject, p_terminal: terminal.id, p_project: projectOrigin, p_branch: input.branchId };
  const names = {
    enroll: "enroll_stocktake_till",
    "approve-financial": "approve_financial_till",
    prepare: "prepare_stocktake_pause",
    "authorize-retired": "authorize_retired_opening",
    "publish-retired": "publish_retired_opening",
    lease: "load_stocktake_lease",
    arm: "arm_stocktake_pause",
    "activate-rollout": "activate_rollout",
    "resume-rollout": "start_automatic_rollout",
    "join-rollout": "join_automatic_rollout",
    "rollout-roster": "automatic_rollout_roster",
    "finish-rollout": "finish_automatic_rollout",
    seal: "seal_stocktake",
    review: "stocktake_for_review",
    publish: "publish_stocktake",
    release: "release_stocktake_pause",
    "release-status": "load_stocktake_release",
  };
  const tillProof = input.action === "enroll" || input.action === "approve-financial";
  const rollout = input.action === "activate-rollout" || input.action === "finish-rollout";
  const automatic = input.action === "resume-rollout" || input.action === "join-rollout" ||
    input.action === "rollout-roster" || input.action === "finish-rollout";
  const audited = input.action === "authorize-retired" || input.action === "publish-retired";
  const window = audited ? configuredRetiredOpeningWindow(input.branchId, projectOrigin, requestUrl)
    : automatic ? configuredStockRolloutWindow(input.branchId, projectOrigin, requestUrl) : null;
  let parameters: Record<string, unknown> = "stocktakeId" in input ? { ...scope, p_id: input.stocktakeId } : scope;
  if (input.action === "authorize-retired" || input.action === "publish-retired") {
    if (!window || window.writers.length !== 1 || window.terminalId !== terminal.id ||
        (input.action === "publish-retired" &&
          (input.proofs[0]?.terminalId !== terminal.id || input.proofs[0]?.databaseId !== window.databaseId)))
      return Response.json({ ok: false, code: "STOCK_CUTOVER_SCOPE_DENIED" }, { status: 403 });
    parameters = input.action === "authorize-retired"
      ? { ...parameters, p_retired: input.retiredTerminalIds, p_reason: input.reason, p_writers: window.writers,
        p_since: window.since, p_until: window.until }
      : { ...parameters, p_evidence_hash: input.evidenceHash, p_proofs: input.proofs,
        p_retired_approval_hash: input.retiredApprovalHash };
  } else if (automatic) {
    const submitted = input.action === "finish-rollout" ? input.proofs[0] : input;
    const writer = window?.writers.find(candidate => candidate.terminalId === terminal.id);
    if (!window || !writer || submitted.terminalId !== terminal.id || submitted.databaseId !== writer.databaseId ||
        (input.action === "resume-rollout" && window.terminalId !== terminal.id) ||
        (input.action === "finish-rollout" && window.writers.length !== 1) ||
        (input.action === "join-rollout" && (window.writers.length < 2 || (input.proof &&
          (input.proof.terminalId !== terminal.id || input.proof.databaseId !== writer.databaseId)))))
      return Response.json({ ok: false, code: "STOCK_CUTOVER_SCOPE_DENIED" }, { status: 403 });
    parameters = input.action === "rollout-roster" ? { ...parameters, p_database: writer.databaseId }
      : { ...parameters, p_since: window.since, p_until: window.until,
        ...(input.action === "resume-rollout" || input.action === "join-rollout" ? { p_database: writer.databaseId } : {}),
        ...(input.action === "join-rollout" ? { p_claim: input.proof ?? null } : {}) };
  } else if (tillProof || rollout) {
    const pilot = boundPilot(input.branchId, projectOrigin, requestUrl);
    if (rollout) {
      if (pilot) {
        if (pilot.allowRolloutActivation !== true || !pilot.tills.some(till => till.terminalId === input.terminalId) ||
            input.proofs.length !== pilot.tills.length || !pilot.tills.every(till =>
              input.proofs.some(proof => proof.terminalId === till.terminalId && proof.databaseId === till.databaseId)))
          return Response.json({ ok: false, code: "STOCK_CUTOVER_SCOPE_DENIED" }, { status: 403 });
      } else {
        // The ordinary till still needs the same owned lease and local fence.
        // This admission binds the request to the approved physical writer.
        const existing = configuredStockPreopeningTill(input.branchId, projectOrigin, requestUrl);
        if (syntheticBranch.safeParse(input.branchId).success || !existing || existing.terminalId !== input.terminalId ||
            input.proofs.length !== 1 || input.proofs[0]?.terminalId !== existing.terminalId ||
            input.proofs[0]?.databaseId !== existing.databaseId)
          return Response.json({ ok: false, code: "STOCK_CUTOVER_SCOPE_DENIED" }, { status: 403 });
      }
    } else if (tillProof) {
      if (!pilot || (input.action === "approve-financial" && pilot.allowFinancialApproval !== true) ||
          !pilot.tills.some(till => till.terminalId === input.terminalId && till.databaseId === input.databaseId))
        return Response.json({ ok: false, code: "STOCK_CUTOVER_SCOPE_DENIED" }, { status: 403 });
      parameters = { ...scope, p_database: input.databaseId, p_challenge: input.challengeId,
        ...(input.action === "enroll" ? { p_previous: pilot.previousBranchId, p_marker: pilot.marker, p_cohort: pilot.tills } : {}) };
    }
  }
  if (input.action === "lease") parameters = { ...parameters, p_database: input.databaseId, p_purpose: input.purpose };
  if (input.action === "release-status") parameters = { ...parameters, p_database: input.databaseId };
  if (input.action === "arm" || rollout) parameters = { ...parameters, p_proofs: input.proofs };
  if (input.action === "publish") parameters = { ...parameters, p_evidence_hash: input.evidenceHash, p_proofs: input.proofs };
  if (input.action === "seal") parameters = {
    p_subject: subject, p_terminal: terminal.id, p_branch: input.branchId, p_id: input.stocktakeId,
    p_roster_hash: input.rosterHash, p_cutoff: input.cutoff, p_counts: input.counts, p_movements: [],
  };
  if (input.action === "review")
    parameters = { p_subject: subject, p_terminal: terminal.id, p_branch: input.branchId, p_id: input.stocktakeId };
  const requestBytes = JSON.stringify(parameters);
  if (Buffer.byteLength(requestBytes, "utf8") > 2_100_000)
    return Response.json({ ok: false, code: "STOCK_CUTOVER_TOO_LARGE" }, { status: 413 });
  try {
    // An armed count returns the frozen roster. Review also includes each
    // recorded count, so both use the bounded full-stocktake response limit.
    const responseLimit = input.action === "arm" || input.action === "review" ? 8 * 1024 * 1024
      : input.action === "rollout-roster" ? 400000 : 262144;
    async function call(name: string, body: string, limit = responseLimit) {
      const response = await serviceRest("rpc/pos_stock_history_" + name,
        { method: "POST", body, signal, ...(tillProof || rollout || automatic || audited ? { redirect: "error" as const } : {}) });
      const raw = await response.text();
      if (Buffer.byteLength(raw, "utf8") > limit) throw new Error("Unexpected stocktake response size");
      return { response, result: JSON.parse(raw) as unknown };
    }
    let { response, result } = await call(names[input.action], requestBytes);
    if (input.action === "resume-rollout" && window && response.ok && z.object({ branchId: z.literal(input.branchId),
      state: z.literal("waiting"), reason: z.literal("ROLLOUT_SCOPE_UNCONFIRMED") }).strict().safeParse(result).success) {
      // The Worker owns the approval window. PostgreSQL still verifies the
      // administrator, current roster and signed upload receipt before enrollment.
      const now = Date.now();
      if (now < Date.parse(window.since) || now + 300_000 > Date.parse(window.until)) {
        result = { branchId: input.branchId, state: "waiting", reason: "ROLLOUT_WINDOW_CLOSED" };
      } else {
        const actor = {
          p_actor: subject, p_terminal: terminal.id, p_project: projectOrigin, p_branch: input.branchId,
        };
        let enrollment = await call("enroll_rollout_shop", JSON.stringify({ ...actor, p_writers: window.writers }), 8192);
        if (window.writers.length === 1 && enrollment.response.status === 404 && z.object({ code: z.literal("PGRST202"),
          message: z.string().includes("pos_stock_history_enroll_rollout_shop") }).safeParse(enrollment.result).success) {
          enrollment = await call("enroll_existing_shop", JSON.stringify({ ...actor,
            p_writer: terminal.id, p_database: input.databaseId }), 8192);
        }
        if (enrollment.response.ok) {
          const status = z.discriminatedUnion("status", [
            z.object({ branchId: z.literal(input.branchId), status: z.literal("enrolled") }).strict(),
            z.object({ branchId: z.literal(input.branchId), status: z.literal("waiting"), reasons: z.array(z.enum([
              "ROLLOUT_WRITERS_PENDING", "ROLLOUT_EXISTING_SHOP_SLOT_IN_USE", "ROLLOUT_RETIRED_WRITERS_UNCONFIRMED",
            ])).length(1) }).strict(),
          ]).parse(enrollment.result);
          if (status.status === "enrolled") ({ response, result } = await call(names[input.action], requestBytes));
          else result = { branchId: input.branchId, state: "waiting", reason: status.reasons[0] };
        } else {
          const error = z.object({ code: z.string().optional(), message: z.string() }).safeParse(enrollment.result);
          const reason = error.success && (error.data.code === "55P03" || error.data.message === "STOCK_CUTOVER_ENROLLMENT_BUSY")
            ? "ROLLOUT_CUTOVER_BUSY" : error.success && error.data.message === "STOCK_CUTOVER_ROSTER_UNCONFIRMED"
              ? "ROLLOUT_WRITER_ROSTER_UNCONFIRMED" : undefined;
          if (reason) result = { branchId: input.branchId, state: "waiting", reason };
          else ({ response, result } = enrollment);
        }
      }
    }
    if (!response.ok) {
      const error = z.object({ message: z.string() }).safeParse(result);
      const code = error.success && /^STOCK(?:_CUTOVER|TAKE)_[A-Z_]{1,60}$/.test(error.data.message)
        ? error.data.message : "STOCK_CUTOVER_UNAVAILABLE";
      const status = response.status === 401 || response.status === 403 ? 403
        : code === "STOCK_CUTOVER_UNAVAILABLE" ? 503 : 409;
      return Response.json({ ok: false, code }, { status });
    }
    const mismatch = z.object({ branchId: z.literal(input.branchId), state: z.literal("waiting"),
      reason: z.literal("ROLLOUT_INVENTORY_MISMATCH"), stocktakeId: uuid, fenceGeneration: uuid }).strict();
    const opened = z.object({ branchId: z.literal(input.branchId), baselineId: uuid, cutoff: instant,
      verificationState: z.literal("verified"), openingKind: z.literal("system_snapshot"), productCount: z.number().int().min(0).max(10000),
    }).strict();
    const verified = input.action === "authorize-retired"
      ? retiredOpeningAuthorizationSchema.refine(opening => opening.branchId === input.branchId &&
        ("state" in opening || (opening.stocktakeId === input.stocktakeId && opening.projectOrigin === projectOrigin))).parse(result)
      : input.action === "publish-retired"
      ? retiredOpeningPublicationSchema.refine(opening => opening.branchId === input.branchId &&
        opening.baselineId === input.stocktakeId).parse(result)
      : input.action === "lease"
      ? z.object({ stocktakeId: z.literal(input.stocktakeId), branchId: z.literal(input.branchId),
        projectOrigin: z.literal(projectOrigin), terminalId: z.literal(terminal.id), databaseId: z.literal(input.databaseId),
        leaseIssuedAt: instant, leaseExpiresAt: instant, state: z.enum(["draining", "armed", "released", "expired"]),
        auditedOpening: z.literal(true).optional(),
      }).strict().parse(result)
      : input.action === "rollout-roster"
      ? z.object({ branchId: z.literal(input.branchId), stocktakeId: z.literal(input.stocktakeId),
        databaseId: z.literal(input.databaseId), productIds: z.array(uuid).max(10000).refine(ids =>
          ids.every((id, index) => index === 0 || id > ids[index - 1])) }).strict().parse(result)
      : input.action === "resume-rollout" || input.action === "join-rollout"
      ? z.union([
        mismatch,
        z.object({ branchId: z.literal(input.branchId), state: z.literal("waiting"), reason: z.enum([
          "ROLLOUT_SCOPE_UNCONFIRMED", "ROLLOUT_WRITERS_PENDING", "ROLLOUT_WINDOW_CLOSED",
          "ROLLOUT_LEASE_ENDED", "ROLLOUT_ORIGINAL_ADMIN_REQUIRED", "ROLLOUT_CUTOVER_BUSY",
          "ROLLOUT_EXISTING_SHOP_SLOT_IN_USE", "ROLLOUT_WRITER_ROSTER_UNCONFIRMED", "ROLLOUT_RETIRED_WRITERS_UNCONFIRMED",
          "ROLLOUT_WAITING_FOR_COORDINATOR",
        ]) }).strict(),
        z.object({ branchId: z.literal(input.branchId), state: z.literal("draining"), stocktakeId: uuid,
          ...(input.action === "join-rollout" ? { needsProof: z.boolean() } : {}) }).strict(),
        z.object({ branchId: z.literal(input.branchId), state: z.literal("verified"), cutoff: instant,
          stocktakeId: uuid.optional(), fenceGeneration: uuid.optional() }).strict()
          .refine(value => Boolean(value.stocktakeId) === Boolean(value.fenceGeneration)),
      ]).parse(result)
      : tillProof
      ? z.object({ branchId: z.literal(input.branchId), projectOrigin: z.literal(projectOrigin), terminalId: z.literal(terminal.id),
        databaseId: z.literal(input.databaseId), cohortReady: z.boolean() }).strict().parse(result)
      : input.action === "finish-rollout"
        ? z.union([mismatch.refine(value => value.stocktakeId === input.stocktakeId &&
          value.fenceGeneration === input.proofs[0]?.fenceGeneration),
        opened.refine(value => value.baselineId === input.stocktakeId)]).parse(result)
      : input.action === "activate-rollout"
        ? opened.refine(value => value.baselineId === input.stocktakeId).parse(result)
        : z.object({ branchId: z.literal(input.branchId), [input.action === "publish" ? "baselineId" : "stocktakeId"]:
          z.literal(input.stocktakeId) }).passthrough().parse(result);
    return Response.json({ ok: true, version: 1, projectOrigin, branchId: input.branchId, terminalId: terminal.id, result: verified });
  } catch {
    return Response.json({ ok: false, code: "STOCK_CUTOVER_UNAVAILABLE" }, { status: 503 });
  }
}
