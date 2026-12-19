import { createServerFn } from "@tanstack/react-start";
import { wholesaleRequest } from "./wholesale-input";

export const wholesaleOperation = createServerFn({ method: "POST" })
  .validator((value: unknown) => wholesaleRequest.parse(value))
  .handler(async ({ data }) => {
    const { command, ...proof } = data;
    try {
      const [{ verifyRelayCaller, serviceRest }, { resolveRelayScope }] = await Promise.all([
        import("@/core/api/pos-relay.server"), import("@/core/api/relay-policy.server"),
      ]);
      const caller = await verifyRelayCaller(proof, { strictAvailability: true, rejectUnboundCashier: true });
      const scope = await resolveRelayScope(caller, { strictAvailability: true });
      if (scope.kind === "terminal" || scope.stale || scope.managementReplica || !scope.appUserId ||
          !scope.staffUserId || (scope.role !== "admin" && scope.roleSlug !== "admin") ||
          (scope.branchRestricted && !scope.storeId) ||
          (scope.storeId && (scope.storeId !== command.source || command.action === "rule"))) {
        return { ok: false as const, retry: false, error: "An authorized administrator is required for this location." };
      }
      const account = ["customers", "customer", "statement", "accountIssue"].includes(command.action);
      const result = await serviceRest(account ? "rpc/pos_wholesale_accounts_v1" : "rpc/pos_wholesale_v1", {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(25000), body: JSON.stringify({
          p_actor: scope.appUserId, p_scope: scope.storeId ?? null, p_command: command,
        }),
      });
      if (result.status === 404)
        return { ok: false as const, retry: false, error: "The wholesale database update is unavailable." };
      const value = await result.json() as { code?: string; message?: string; result?: unknown };
      if (result.ok && value && value.result != null) return { ok: true as const, value: value.result };
      if (result.status < 500 && value?.code === "P0001" && value.message?.startsWith("Wholesale · "))
        return { ok: false as const, retry: false, error: value.message.slice(12, 250) };
      if (value?.code === "42501")
        return { ok: false as const, retry: false, error: "Wholesale access was denied for this location." };
      if (value?.code === "23505")
        return { ok: false as const, retry: false, error: "This document or reference already exists. Reload and check it." };
    } catch {
      // An interrupted response may follow a committed write. Never issue a new operation here.
    }
    return { ok: false as const, retry: true, error: "Could not verify the result. Check your connection and retry this operation." };
  });
