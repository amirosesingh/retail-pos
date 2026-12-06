import { localDb } from "@/core/local-db/local-db";
import { isWindowsShell } from "@/platform-config/features";
import { getPosCallerAuth } from "./pos-caller-auth";
import { posFetch, serverOrigin } from "./server-origin";
import { sessionEpoch } from "./session-epoch";
import { readRetiredOpeningScopeDirect } from "./stock-history.functions";
import {
  retiredOpeningAuthorizationSchema, retiredOpeningPublicationSchema, retiredOpeningScopeSchema, stocktakeFenceProofSchema,
  stocktakeReviewSchema,
} from "./stocktake-retired-contract";
import { z } from "zod";
import type { stocktakeCutoverSchema } from "./stocktake-cutover.server";

type Operation = Extract<z.infer<typeof stocktakeCutoverSchema>, {
  action: "authorize-retired" | "arm" | "seal" | "review" | "publish-retired";
}>;
type Unscoped<T> = T extends Operation ? Omit<T, "version" | "branchId" | "terminalId"> : never;
type Command = Unscoped<Operation>;

function requireHostedOrigin() {
  const origin = serverOrigin();
  if (!origin || new URL(origin).origin !== origin || !origin.startsWith("https://"))
    throw new Error("The approved Windows till needs its configured HTTPS Beta server.");
}
function guardCurrentSession() {
  const epoch = sessionEpoch();
  return () => {
    if (sessionEpoch() !== epoch) throw new Error("The sign-in changed. Check the current stocktake status.");
  };
}

export async function readRetiredOpeningScope(branchId: string, signal?: AbortSignal) {
  const current = guardCurrentSession();
  const proof = await getPosCallerAuth();
  current();
  let reply: unknown;
  if (isWindowsShell()) {
    requireHostedOrigin();
    const response = await posFetch("/api/v1/pos/sync?operation=app_function", {
      method: "POST", redirect: "error", signal, headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "stock-history.retired-opening-scope", data: { ...proof, branchId } }),
    });
    if (!response.ok) throw new Error("The approved stocktake status could not be verified.");
    reply = await response.json();
  } else {
    reply = await readRetiredOpeningScopeDirect({ data: { ...proof, branchId }, signal });
  }
  current();
  return retiredOpeningScopeSchema.refine(scope => scope.branchId === branchId).parse(reply);
}

const messages: Record<string, string> = {
  ESTOCK_STOCKTAKE_PENDING: "The till still has pending uploads. Keep it online and retry the same stocktake after synchronization.",
  ESTOCK_STOCKTAKE_OPENING_EXISTS: "This till already has a saved opening. Reconnect to recover and verify that same opening before publishing anything.",
  ESTOCK_STOCKTAKE_FENCE_CLOSED: "The approved pause ended. Check the stocktake status before taking any further action.",
  STOCKTAKE_QUANTITIES_UNRECONCILED: "The count differs from recorded stock. Check the physical count. For a real discrepancy, wait for the pause to end and use the authorized stock adjustment workflow before requesting a new count.",
  STOCK_CUTOVER_SCOPE_DENIED: "This action requires an authorized Administrator on the approved Windows till.",
};

function stocktakeFailure(code: unknown) {
  return new Error(typeof code === "string" && Object.hasOwn(messages, code) ? messages[code]
    : "The action could not be confirmed. Check the same stocktake status before continuing.");
}

function createStocktakeControls(branchId: string) {
  if (!isWindowsShell()) throw stocktakeFailure("STOCK_CUTOVER_SCOPE_DENIED");
  const localControl = localDb()?.stocktakeControl;
  if (!localControl) throw stocktakeFailure("STOCK_CUTOVER_SCOPE_DENIED");
  const runNative = localControl;
  requireHostedOrigin();
  const current = guardCurrentSession();
  async function local(request: Parameters<typeof runNative>[0]) {
    current();
    const reply = await runNative(request);
    current();
    if (!reply?.ok) throw stocktakeFailure(reply?.code);
    return reply.result;
  }
  async function command(input: Command) {
    current();
    const proof = await getPosCallerAuth();
    current();
    if (!proof.terminalToken || !proof.deviceBindingProof ||
      !(proof.sessionToken || proof.cashierToken || proof.accessToken)) throw stocktakeFailure("STOCK_CUTOVER_SCOPE_DENIED");
    const response = await posFetch("/api/v1/pos/sync", {
      method: "POST", redirect: "error", headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...proof, sqlServerStocktakeCutover: { ...input, version: 1, branchId, terminalId: proof.terminalToken } }),
    });
    const body = await response.json();
    current();
    if (!response.ok || body?.ok !== true || body.version !== 1 || body.branchId !== branchId ||
      body.terminalId !== proof.terminalToken) throw stocktakeFailure(body?.code);
    return body.result as unknown;
  }
  return { command, local };
}

export async function authorizeRetiredOpening(branchId: string, stocktakeId: string, retiredTerminalIds: string[], reason: string) {
  const { command, local } = createStocktakeControls(branchId);
  const opening = z.object({ branchId: z.literal(branchId), openingAbsent: z.boolean() }).strict()
    .parse(await local({ action: "opening-absence" }));
  if (!opening.openingAbsent) throw stocktakeFailure("ESTOCK_STOCKTAKE_OPENING_EXISTS");
  return retiredOpeningAuthorizationSchema.refine(result => result.branchId === branchId &&
    ("state" in result || result.stocktakeId === stocktakeId)).parse(await command({
    action: "authorize-retired", stocktakeId, retiredTerminalIds, reason,
  }));
}

export async function armRetiredOpening(branchId: string, stocktakeId: string) {
  const { command, local } = createStocktakeControls(branchId);
  await local({ action: "arm", stocktakeId });
  const proof = stocktakeFenceProofSchema.parse(await local({ action: "prove", phase: "arm", stocktakeId }));
  await command({ action: "arm", stocktakeId, proofs: [proof] });
}

export async function sealRetiredOpening(branchId: string, stocktakeId: string, cutoff: string, rosterHash: string, counts: [string, string][]) {
  const { command } = createStocktakeControls(branchId);
  await command({ action: "seal", stocktakeId, cutoff, rosterHash, counts });
}

export async function reviewRetiredOpening(branchId: string, stocktakeId: string) {
  const { command } = createStocktakeControls(branchId);
  return stocktakeReviewSchema.refine(result => result.branchId === branchId && result.stocktakeId === stocktakeId)
    .parse(await command({ action: "review", stocktakeId }));
}

export async function releaseRetiredOpening(branchId: string, stocktakeId: string, fenceGeneration: string) {
  const { local } = createStocktakeControls(branchId);
  await local({ action: "release", stocktakeId, fenceGeneration });
}

export async function publishRetiredOpening(branchId: string, stocktakeId: string, cutoff: string, evidenceHash: string,
  retiredApprovalHash: string) {
  const { command, local } = createStocktakeControls(branchId);
  const proof = stocktakeFenceProofSchema.parse(await local({ action: "prove", phase: "confirm", stocktakeId }));
  const result = retiredOpeningPublicationSchema.refine(opening =>
    opening.branchId === branchId && opening.baselineId === stocktakeId && opening.cutoff === cutoff)
    .parse(await command({ action: "publish-retired", stocktakeId, evidenceHash, retiredApprovalHash, proofs: [proof] }));
  const released = await local({ action: "release", stocktakeId, fenceGeneration: proof.fenceGeneration }).then(() => true, () => false);
  return { ...result, released };
}
