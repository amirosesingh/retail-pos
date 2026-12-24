import { createHash } from "node:crypto";
import { assessClearanceSale } from "../../electron/shared/clearance-sale-policy.mjs";
import { clearanceMaterial } from "../../electron/shared/clearance-receipt.mjs";
import { checkBusinessAuthorization } from "./business-authorization.server";
import type { RelayScope } from "@/core/api/relay-policy.server";
import type { ClearanceCommitPermit } from "./clearance-campaign";

type Post = (path: string, init: RequestInit) => Promise<Response>;
const post = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });

// An empty campaign context is still checked for equality by the sale
// transaction. A campaign enabled while the tender is open triggers a refresh.
export async function commitReviewedClearanceSale(
  args: Record<string, unknown>,
  scope: RelayScope,
  service: Post,
) {
  const sale = args._sale as Record<string, unknown>;
  const items = args._items;
  if (!Array.isArray(items) || typeof sale?.store_id !== "string")
    throw new Error("A complete sale is required.");
  const proof = args._clearance as ClearanceCommitPermit | undefined;
  const actor = scope.staffUserId;
  if (!actor) throw new Error("Sign in as the cashier before saving a clearance sale.");
  const graph = {
    _sale: sale,
    _items: items,
    _payments: args._payments ?? [],
    _movements: args._movements ?? [],
    _member: args._member ?? null,
    _exchange_bill: args._exchange_bill ?? null,
  };
  const commit = (context: unknown, expires: number | null, replayOnly: boolean) =>
    service(
      "rpc/pos_clearance_checkout_v1",
      post({
        ...graph,
        p_actor: actor,
        p_terminal: scope.terminalId ?? null,
        p_context: context,
        p_expires: expires ? new Date(expires).toISOString() : null,
        p_replay_only: replayOnly,
        p_choices: args._clearance_choices ?? [],
      }),
    );
  const confirmed = async (response: Response) => {
    const receipt = await response.json().catch(() => null);
    if (typeof sale.id !== "string" || typeof receipt?.id !== "string" || receipt.id.toLowerCase() !== sale.id.toLowerCase())
      throw new Error("The clearance receipt was not confirmed. Retry the same bill.");
    return { ok: true };
  };
  // Recovery reads only the original authorized receipt. No fresh pricing or
  // approval is necessary to confirm a payment the writer already accepted.
  if (args._clearance_replay_only === true) {
    const replay = await commit(null, null, true);
    if (!replay.ok) {
      const reason = await replay.json().catch(() => null);
      if (reason?.code === "PCL01")
        return { ok: false, code: "CLEARANCE_NO_RECEIPT", error: reason.message };
      throw new Error("The original clearance receipt could not be confirmed.");
    }
    await confirmed(replay);
    return { ok: true, data: { id: sale.id } };
  }
  const facts = await service(
    "rpc/pos_clearance_sale_context_v1",
    post({ p_branch: sale.store_id, p_terminal: scope.terminalId ?? null, p_items: items, p_approver: sale.authorized_by ?? null }),
  );
  if (!facts.ok)
    throw new Error("The clearance pricing service is unavailable. Refresh the app and retry.");
  const context = await facts.json();
  let expires: number | null = null;
  try {
    const choices = args._clearance_choices ?? [];
    if (!Array.isArray(choices)) throw new Error("Review the clearance percentage choices.");
    if (context === null && (proof || choices.length))
      throw new Error("The clearance campaign changed. Review the bill before charging.");
    // Already-installed clients predate the rounding marker. This metadata is
    // only for the relay. Never change the financial graph or the replay key.
    const version = args._clearance_rounding;
    if (version !== undefined && version !== 2)
      throw new Error("Refresh the app to use the current clearance rounding rules.");
    const review = context === null ? { required: 0 } :
      assessClearanceSale(sale, items, context, choices, Date.now(), version === undefined ? 1 : 2);
    if (review.required && "bill" in review && review.bill) {
      if (
        !proof?.grantToken ||
        proof.payload?.discount_scope !== "clearance" ||
        !Number.isFinite(proof.amount) ||
        proof.amount < review.required
      )
        throw new Error("Manager approval is required for this clearance bill.");
      const verified = await checkBusinessAuthorization(
        { id: actor, role: scope.roleSlug ?? scope.role ?? "staff" },
        {
          actionKey: "discount_over_limit",
          storeId: sale.store_id,
          payload: proof.payload,
          snapshotHash: proof.snapshotHash,
          grantToken: proof.grantToken,
          requestedAmount: proof.amount,
        },
      );
      const digest = createHash("sha256")
        .update(clearanceMaterial(review.bill, review.terms))
        .digest("hex");
      if (
        !verified.ok ||
        !verified.required ||
        verified.grant.clearanceProof?.digest !== digest ||
        verified.grant.clearanceProof.actor !== actor.toLowerCase() ||
        verified.grant.approvedAmount !== proof.amount ||
        !verified.grant.approvedBy ||
        verified.grant.approvedBy !== sale.authorized_by ||
        (verified.grant.requestId ?? null) !== (sale.authorization_request_id ?? null)
      )
        throw new Error(
          "Manager approval must cover the current cashier and exact clearance bill.",
        );
      expires = verified.grant.exp;
    }
  } catch (error) {
    const retry = await commit(context, null, true);
    if (retry.ok) return confirmed(retry);
    throw error;
  }
  const result = await commit(context, expires, false);
  if (!result.ok) {
    const reason = await result.json().catch(() => null);
    throw new Error(
      typeof reason?.message === "string"
        ? reason.message.slice(0, 350)
        : "The sale could not be committed.",
    );
  }
  return confirmed(result);
}
