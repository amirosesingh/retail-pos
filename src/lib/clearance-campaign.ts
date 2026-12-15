import type { Promotion, Store } from "@/core/types/pos-types";
import { sameRecordId } from "./sale-identity";
import { z } from "zod";

export type ClearanceSaleChoice = {
  index: number;
  campaignId: string;
  revision: string;
  percent: number;
};

/** Sent only to the authoritative sale writer. Never persist credentials with a sale or outbox. */
export type ClearanceCommitPermit = {
  auditId?: string;
  grantToken?: string;
  payload: Record<string, string | number | boolean | null>;
  snapshotHash: string;
  amount: number;
  auth?: { accessToken?: string; cashierToken?: string; sessionToken?: string };
};
export const importMatch = z.union([
  z.object({
    status: z.literal("matched"),
    id: z.string().uuid(),
    name: z.string(),
    barcode: z.string().optional(),
    sku: z.string().optional(),
    archived: z.boolean().optional(),
  }),
  z.object({ status: z.enum(["ambiguous", "mismatch", "missing"]) }),
]);
export type ImportMatch = z.infer<typeof importMatch>;
// Earlier readers reject even paused campaigns with more than 1,000 products.
export const LEGACY_CLEARANCE_ITEM_LIMIT = 1_000;
export const CLEARANCE_ITEM_LIMIT = 5_000;
export const clearanceCount = (n: number) => n.toLocaleString("en-US");
export const CLEARANCE_BUCKET = "clearance_campaigns_v1";
export const UP_TO_BUCKET = "clearance_campaigns_up_to_v1";
export const ITEM_LIMITS_BUCKET = "clearance_campaigns_item_limits_v1";
export const CLEARANCE_BUCKETS = [CLEARANCE_BUCKET, UP_TO_BUCKET, ITEM_LIMITS_BUCKET];
export const clearanceScope = z.object({
  scope: z.enum(["BRANCH", "CLUSTER"]),
  scopeId: z.string().min(1).max(80),
});
export const clearanceValue = z
  .object({
    mode: z.enum(["fixed", "up_to", "item_limits"]).optional(),
    itemLimits: z
      .record(
        z.string().uuid(),
        z
          .number()
          .min(0.01)
          .max(100)
          .refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-8),
      )
      .optional(),
    name: z.string().trim().min(1).max(120),
    active: z.boolean(),
    percent: z.number().positive().max(100),
    productIds: z
      .array(z.string().uuid())
      .min(1)
      .max(CLEARANCE_ITEM_LIMIT, "A clearance campaign can contain up to 5,000 unique items.")
      .refine(
        (ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length,
        "Select each item once.",
      ),
    startsAt: z.string().datetime().nullable(),
    endsAt: z.string().datetime().nullable(),
    revision: z.string().uuid(),
  })
  .strict()
  .refine(
    (v) =>
      v.mode === "item_limits"
        ? !!v.itemLimits &&
          Object.keys(v.itemLimits).length === v.productIds.length &&
          v.productIds.every((id) => Object.hasOwn(v.itemLimits!, id.toLowerCase()))
        : v.itemLimits === undefined,
    "Every selected item needs its own discount limit.",
  )
  .refine(
    (v) => !v.startsAt || !v.endsAt || Date.parse(v.endsAt) > Date.parse(v.startsAt),
    "End time must follow the start time.",
  );
export const clearanceEdit = z
  .object({
    id: z.string().uuid(),
    previous: clearanceScope.extend({ revision: z.string().uuid() }).nullable(),
    target: clearanceScope,
    value: clearanceValue,
  })
  .strict();
export type ClearanceEdit = z.infer<typeof clearanceEdit>;
export type ClearanceScope = z.infer<typeof clearanceScope>;
export type ClearanceCampaign = ClearanceScope &
  Pick<
    ClearanceEdit["value"],
    "productIds" | "startsAt" | "endsAt" | "revision" | "mode" | "itemLimits"
  >;

export function appliesAt(scope: ClearanceScope, branch?: string | null, cluster?: string | null) {
  const target = scope.scope === "BRANCH" ? branch : cluster;
  return !!target && sameRecordId(scope.scopeId, target);
}
export function campaignStores(scope: ClearanceScope, stores: readonly Store[]) {
  return stores.filter(
    (s) => s.active !== false && !s.archivedAt && appliesAt(scope, s.id, s.groupId),
  );
}
export function withinCampaign(c: ClearanceCampaign, now: number) {
  return (
    (!c.startsAt || Date.parse(c.startsAt) <= now) && (!c.endsAt || now < Date.parse(c.endsAt))
  );
}
export function campaignPromotion(
  id: string,
  target: ClearanceScope,
  value: ClearanceEdit["value"],
): Promotion {
  const { name, active, percent, ...schedule } = value;
  return {
    id,
    name,
    active,
    type: "item_sale",
    valueType: "percent",
    value: percent,
    saleCampaign: { ...target, ...schedule },
  };
}
export function clearanceFromBuckets(rows: Record<string, unknown>[]): Promotion[] {
  return rows.flatMap((row) => {
    if (!CLEARANCE_BUCKETS.includes(String(row.key))) return [];
    const scope = clearanceScope.parse({ scope: row.scope, scopeId: row.scope_id });
    const value = typeof row.value === "string" ? JSON.parse(row.value) : row.value;
    const mode =
      row.key === ITEM_LIMITS_BUCKET ? "item_limits" : row.key === UP_TO_BUCKET ? "up_to" : "fixed";
    const campaigns = z.record(z.string().uuid(), z.record(z.string(), z.unknown())).parse(value);
    return Object.entries(campaigns).map(([id, campaign]) =>
      campaignPromotion(id, scope, clearanceValue.parse({ ...campaign, mode })),
    );
  });
}
