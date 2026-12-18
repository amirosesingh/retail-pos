import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { deviceReport } from "./clearance-devices";
import {
  clearanceEdit,
  clearanceScope,
  importMatch,
  type ClearanceScope,
} from "./clearance-campaign";

const auth = z.object({
  sessionToken: z.string().max(400).optional(),
  cashierToken: z.string().max(2000).optional(),
  terminalToken: z.string().max(200).optional(),
  accessToken: z.string().max(4000).optional(),
  deviceBindingProof: z.string().max(4000).optional(),
});
const statusInput = auth
  .extend({
    view: z.enum(["marketing", "settings"]),
    target: clearanceScope.strict(),
  })
  .strict();
export const checkClearanceDevices = createServerFn({ method: "POST" })
  .validator((raw: unknown) => statusInput.parse(raw))
  .handler(async ({ data }) => {
    const settings = data.view === "settings";
    const { cross } = await requireCampaignAccess(data, [data.target], settings);
    const details = settings && cross;
    const { serviceRest } = await import("@/core/api/pos-relay.server");
    const res = await serviceRest("rpc/pos_clearance_device_status_v1", {
      method: "POST",
      body: JSON.stringify({ p_details: details }),
    });
    if (!res.ok) throw new Error("Device verification is unavailable. Retry from Settings.");
    const report = deviceReport.parse(await res.json());
    // Never forward terminal names, versions or locations outside fleet management.
    return details ? report : { ...report, devices: [] };
  });

const input = auth.extend({ edit: clearanceEdit });
async function requireCampaignAccess(
  credentials: z.infer<typeof auth>,
  locations: (ClearanceScope | null)[],
  settings = false,
) {
  const { requireCallerScope } = await import("./privileged-caller.server");
  const { canCrossBranches } = await import("@/core/api/relay-policy.server");
  // Browser sessions use the signed-in account. On installed devices the same
  // verifier also enforces the registered device and assigned location.
  const caller = await requireCallerScope(credentials, {
    permission: settings ? "can_manage_terminals" : "can_manage_promotions",
  });
  if (!caller.appUserId || caller.kind === "terminal")
    throw new Error("Sign in with an authorized staff account.");
  const cross = canCrossBranches(caller) && !caller.storeId && !caller.terminalId;
  // A registered management device can read the aggregate with terminal
  // permission. It never gains cross-branch campaign editing or device detail.
  const managementSummary = settings && caller.managementDevice && !caller.storeId;
  if (
    !cross &&
    !managementSummary &&
    locations.some((loc) => loc && (loc.scope !== "BRANCH" || loc.scopeId !== caller.storeId))
  )
    throw new Error("You can manage clearance only in your assigned branch.");
  return { actor: caller.appUserId, cross };
}
const code = z.string().trim().min(1).max(500).optional();
const probe = z
  .object({ barcode: code, name: code, sku: code })
  .strict()
  .refine((v) => v.barcode || v.sku || v.name);
const lookupInput = auth.extend({ target: clearanceScope, rows: z.array(probe).min(1).max(128) });
export const lookupClearanceItems = createServerFn({ method: "POST" })
  .validator((data: unknown) => lookupInput.parse(data))
  .handler(async ({ data }) => {
    await requireCampaignAccess(data, [data.target]);
    const { serviceRest } = await import("@/core/api/pos-relay.server");
    const res = await serviceRest("rpc/pos_clearance_import_matches_v1", {
      method: "POST",
      body: JSON.stringify({
        p_scope: data.target.scope,
        p_scope_id: data.target.scopeId,
        p_rows: data.rows,
      }),
    });
    if (!res.ok)
      throw new Error(
        "Could not check the selected catalogue. Retry the import when it is available.",
      );
    const matches = z
      .array(importMatch)
      .length(data.rows.length)
      .parse(await res.json());
    const ids = [...new Set(matches.flatMap((m) => (m.status === "matched" ? [m.id] : [])))];
    if (!ids.length) return { matches };
    // Only expand product IDs returned by the manager's scoped catalogue lookup.
    const params = new URLSearchParams({
      select: "id,barcode,sku,is_archived",
      id: "in.(" + ids.join(",") + ")",
      deleted_at: "is.null",
    });
    const result = await serviceRest("products?" + params.toString(), { method: "GET" });
    if (!result.ok)
      throw new Error("Could not load the matched barcodes and SKUs. Retry the catalogue lookup.");
    const rows = z
      .array(
        z.object({
          id: z.string().uuid(),
          barcode: z.string().nullable(),
          sku: z.string().nullable(),
          is_archived: z.boolean(),
        }),
      )
      .parse(await result.json());
    const codes = new Map(rows.map((row) => [row.id, row]));
    return {
      matches: matches.map((m) => {
        if (m.status !== "matched") return m;
        const row = codes.get(m.id);
        if (!row) throw new Error("The matched catalogue changed. Please retry the lookup.");
        return {
          ...m,
          barcode: row.barcode ?? undefined,
          sku: row.sku ?? undefined,
          archived: row.is_archived,
        };
      }),
    };
  });
export const saveClearance = createServerFn({ method: "POST" })
  .validator((data: unknown) => input.parse(data))
  .handler(async ({ data }) => {
    const { actor } = await requireCampaignAccess(data, [data.edit.target, data.edit.previous]);
    const { serviceRest } = await import("@/core/api/pos-relay.server");
    const result = await serviceRest("rpc/pos_save_clearance_campaign_v3", {
      method: "POST",
      body: JSON.stringify({
        p_id: data.edit.id,
        p_previous: data.edit.previous,
        p_target: data.edit.target,
        p_value: data.edit.value,
        p_actor: actor,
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
