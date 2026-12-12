import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

const branch = z.string().trim().min(1).max(128);
export const catalogueTotalsSchema = z.object({
  branchId: branch,
  total: z.number().int().nonnegative(),
  active: z.number().int().nonnegative(),
  archived: z.number().int().nonnegative(),
}).refine(value => value.total === value.active + value.archived);
export type InventoryCatalogueTotals = z.infer<typeof catalogueTotalsSchema>;

const requestSchema = z.object({
  branchId: branch,
  sessionToken: z.string().max(400).optional(),
  cashierToken: z.string().max(2000).optional(),
  terminalToken: z.string().max(200).optional(),
  accessToken: z.string().max(4000).optional(),
  deviceBindingProof: z.string().max(8000).optional(),
});

export const fetchHostedCatalogueTotals = createServerFn({ method: "POST" })
  .validator((input: unknown) => requestSchema.parse(input))
  .handler(async ({ data }): Promise<InventoryCatalogueTotals> => {
    const { requireCallerScope } = await import("./privileged-caller.server");
    const { canCrossBranches } = await import("@/core/api/relay-policy.server");
    const { sameBranchId } = await import("./branch-id");
    const scope = await requireCallerScope(data, { permission: "can_view_inventory" });
    const unboundWarehouseStaff = scope.kind === "staff" && !scope.terminalId &&
      (scope.role === "staff" || scope.roleSlug === "warehouse");
    const branchAllowed = scope.storeId ? sameBranchId(scope.storeId, data.branchId) :
      canCrossBranches(scope) || unboundWarehouseStaff;
    if (scope.kind === "terminal" || !scope.appUserId || scope.permissions["page:inventory"] === false || !branchAllowed) {
      throw new Error("Your account cannot view the catalogue for this location.");
    }
    const { serviceRest } = await import("@/core/api/pos-relay.server");
    const response = await serviceRest("rpc/pos_inventory_catalogue_totals", {
      method: "POST", redirect: "error", body: JSON.stringify({ p_branch: data.branchId }),
    });
    if (!response.ok) throw new Error("The database could not verify the catalogue totals.");
    const counts = catalogueTotalsSchema.parse(await response.json());
    if (counts.branchId !== data.branchId) throw new Error("The database returned counts for a different location.");
    return counts;
  });
