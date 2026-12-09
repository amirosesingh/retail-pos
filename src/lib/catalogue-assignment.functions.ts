import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

const proof = {
  sessionToken: z.string().max(400).optional(),
  accessToken: z.string().max(4000).optional(),
  cashierToken: z.string().max(2000).optional(),
  terminalToken: z.string().max(200).optional(),
  deviceBindingProof: z.string().max(8000).optional(),
};
const branch = z.string().min(1).max(128);
const productId = z.uuid();
const item = z.object({ product_id: productId, evidence: z.string().regex(/^[0-9a-f]{64}$/) });
const inputSchema = z.discriminatedUnion("action", [
  z.object({ ...proof, action: z.literal("review"), branchId: branch, after: productId.nullable() }),
  z.object({ ...proof, action: z.literal("assign"), branchId: branch, operationId: z.uuid(), plan: z.array(item).min(1).max(40) }),
]);
const reviewSchema = z.object({
  branchId: branch,
  candidates: z.array(item.extend({
    name: z.string(),
    sku: z.string().nullable(),
    purchases: z.number().int().positive(),
    sales: z.number().int().positive(),
  })).max(40),
  next: productId.nullable(),
});
const receiptSchema = z.object({ branchId: branch, operationId: z.uuid(), assigned: z.number().int().min(1).max(40) });
export type CatalogueAssignmentReview = z.infer<typeof reviewSchema>;

export const runCatalogueAssignment = createServerFn({ method: "POST" })
  .validator((input: unknown) => inputSchema.parse(input))
  .handler(async ({ data }) => {
    const { requireCallerScope } = await import("./privileged-caller.server");
    const { sameBranchId } = await import("./branch-id");
    const scope = await requireCallerScope(data, { permission: "can_edit_product_details" });
    if (scope.kind !== "staff" || scope.terminalId || !scope.appUserId ||
      (scope.role !== "admin" && scope.roleSlug !== "admin") ||
      (scope.storeId ? !sameBranchId(scope.storeId, data.branchId) : scope.branchRestricted)) {
      throw new Error("A back-office Administrator for this location must review the catalogue assignment.");
    }

    const { serviceRest } = await import("@/core/api/pos-relay.server");
    const response = await serviceRest("rpc/pos_legacy_catalogue_assignment", {
      method: "POST",
      redirect: "error",
      body: JSON.stringify({
        p_actor: scope.appUserId,
        p_branch: data.branchId,
        ...(data.action === "review" ? { p_after: data.after } : { p_operation: data.operationId, p_plan: data.plan }),
      }),
    });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const error = z.object({ message: z.string().optional(), code: z.string().optional() }).safeParse(payload);
      const details = error.success ? error.data : undefined;
      if (details?.code === "PGRST202") throw new Error("Catalogue assignment is awaiting its database setup.");
      if (details?.code === "42501") throw new Error("Your current account cannot assign products at this location.");
      if (details?.message === "CATALOGUE_ASSIGNMENT_REVIEW_CHANGED") {
        throw new Error("The evidence changed. Load the review again before assigning these products.");
      }
      throw new Error("The result could not be confirmed. Retry the same assignment or check the review again.");
    }
    if (data.action === "review") {
      const review = reviewSchema.parse(payload);
      if (review.branchId !== data.branchId) throw new Error("The review returned another location.");
      return { action: "review" as const, review };
    }
    const receipt = receiptSchema.parse(payload);
    if (receipt.branchId !== data.branchId || receipt.operationId !== data.operationId || receipt.assigned !== data.plan.length) {
      throw new Error("The database did not confirm this exact catalogue assignment.");
    }
    return { action: "assign" as const, receipt };
  });
