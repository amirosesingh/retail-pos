import { createServerFn } from "@tanstack/react-start";
import type { CountReceipt, CountSummary, DeliveryLabel } from "./transfer-count";
import { z } from "zod";

const id = z.string().uuid();
const command = z.discriminatedUnion("action", [
  z.object({ action: z.literal("submit"), id, note: z.string().trim().max(500),
    lines: z.array(z.object({ productId: id, qty: z.number().int().min(0).max(2147483647) }).strict()).min(1) }).strict(),
  z.object({ action: z.literal("open"), offset: z.number().int().min(0).max(1000000) }).strict(),
  z.object({ action: z.literal("labels"), id }).strict(),
  z.object({ action: z.literal("detail"), id }).strict(),
  z.object({ action: z.literal("resolve"), id, decision: z.enum(["confirmed","returned","documented"]),
    note: z.string().trim().min(3).max(500) }).strict(),
]);
export type CountCommand = z.infer<typeof command>;
const request = z.object({
  sessionToken: z.string().min(10).max(400).optional(),
  accessToken: z.string().max(4000).optional(),
  terminalToken: z.string().max(200).optional(),
  cashierToken: z.string().max(2000).optional(),
  deviceBindingProof: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
  command,
}).strict();

export const transferCount = createServerFn({method:"POST"})
  .validator((value: unknown) => request.parse(value))
  .handler(async ({data}) => {
    const {command, ...auth} = data;
    try {
      const {verifyRelayCaller,serviceRest} = await import("@/core/api/pos-relay.server");
      const {resolveRelayScope,canCrossBranches} = await import("@/core/api/relay-policy.server");
      const scope = await resolveRelayScope(await verifyRelayCaller(auth, {
        strictAvailability:true, rejectUnboundCashier:true,
      }), {strictAvailability:true});
      const admin = scope.role === "admin" || scope.roleSlug === "admin";
      const review = admin || scope.permissions.can_approve_transfer === true;
      const receive = admin || scope.permissions.can_receive_transfer === true;
      if (scope.stale || scope.kind === "terminal" || scope.managementReplica || !scope.appUserId || !scope.staffUserId ||
          (!canCrossBranches(scope) && !scope.storeId) ||
          !(command.action === "submit" || command.action === "labels" ? receive : command.action === "detail" ? review || receive : review))
        return {ok:false as const, error:"Transfer permission required."};
      const response = await serviceRest("rpc/pos_transfer_count_v1",{
        method:"POST",redirect:"error",signal:AbortSignal.timeout(25000),
        body:JSON.stringify({p_actor:scope.appUserId,p_scope:canCrossBranches(scope) ? null : scope.storeId,p_command:command}),
      });
      if (response.ok) return {ok:true as const, value: await response.json() as CountReceipt | CountSummary[] | DeliveryLabel[] | null};
      if (response.status === 404) return {ok:false as const,error:"The receiving database update is required."};
      if ([401,403].includes(response.status)) return {ok:false as const,error:"Transfer access denied."};
      if (response.status < 500) return {ok:false as const,error:"Check the count and reopen the transfer to confirm its current status."};
    } catch { /* A lost response must not send a second posting through an older path. */ }
    return {ok:false as const,error:"Could not confirm the transfer. Reconnect and retry the same count."};
  });
