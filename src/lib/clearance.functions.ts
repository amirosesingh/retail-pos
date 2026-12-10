import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { clearanceEdit } from "./clearance-campaign";

const input = z.object({
  sessionToken: z.string().max(400).optional(),
  cashierToken: z.string().max(2000).optional(),
  terminalToken: z.string().max(200).optional(),
  accessToken: z.string().max(4000).optional(),
  deviceBindingProof: z.string().max(4000).optional(),
  edit: clearanceEdit,
});
export const saveClearance = createServerFn({ method: "POST" })
  .validator((data: unknown) => input.parse(data))
  .handler(async ({ data }) => {
    const { requireCallerScope } = await import("./privileged-caller.server");
    const { canCrossBranches } = await import("@/core/api/relay-policy.server");
    const { serviceRest } = await import("@/core/api/pos-relay.server");
    const caller = await requireCallerScope(data, { permission: "can_manage_promotions" });
    if (!caller.appUserId || caller.kind === "terminal")
      throw new Error("Sign in as a promotion manager.");
    const cross = canCrossBranches(caller) && !caller.storeId && !caller.terminalId;
    for (const location of [data.edit.target, data.edit.previous]) {
      if (
        location &&
        !cross &&
        (location.scope !== "BRANCH" || location.scopeId !== caller.storeId)
      )
        throw new Error("You can manage clearance only in your assigned branch.");
    }
    const result = await serviceRest("rpc/pos_save_clearance_campaign_v2", {
      method: "POST",
      body: JSON.stringify({
        p_id: data.edit.id,
        p_previous: data.edit.previous,
        p_target: data.edit.target,
        p_value: data.edit.value,
        p_actor: caller.appUserId,
      }),
    });
    if (!result.ok) {
      const reason = await result.json().catch(() => null);
      const message = String(reason?.message ?? "");
      throw new Error(
        message.startsWith("Clearance: ")
          ? message.slice(11)
          : "Clearance could not be saved. Check the connection and Beta database version before retrying.",
      );
    }
    return { ok: true };
  });
