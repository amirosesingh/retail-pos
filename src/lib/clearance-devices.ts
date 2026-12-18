import { z } from "zod";
import { LEGACY_CLEARANCE_ITEM_LIMIT } from "./clearance-campaign";

const result = z.enum(["ready", "update", "unverified", "not_required"]);
export const deviceReport = z
  .object({
    checkedAt: z.string().datetime({ offset: true }),
    total: z.number().int().nonnegative(),
    sellers: z.number().int().nonnegative(),
    pricing: result,
    perItem: result,
    large: result,
    devices: z
      .array(
        z.object({
          name: z.string().nullable(),
          location: z.string().nullable(),
          platform: z.string().nullable(),
          version: z.string().nullable(),
          lastSeen: z.string().nullable(),
          selling: z.boolean(),
          issue: z.enum(["pricing", "perItem", "large", "unverified", "ready"]),
        }),
      )
      .max(100),
  })
  .refine(
    (r) =>
      r.sellers <= r.total &&
      r.devices.length <= r.total &&
      (r.sellers === 0) === (r.pricing === "not_required") &&
      (r.sellers === 0) === (r.perItem === "not_required") &&
      (r.total === 0) === (r.large === "not_required") &&
      (r.perItem !== "ready" || r.pricing === "ready"),
  );

export type DeviceReport = z.infer<typeof deviceReport>;
export const deviceFeatures = {
  pricing: { label: "Fixed, up to and selected-item sales", version: "1.4.90" },
  perItem: { label: "Different limits per item", version: "1.4.91" },
  large: { label: "1,001 to 5,000 items", version: "1.4.94" },
};
export type DeviceFeature = keyof typeof deviceFeatures;

export function compatible(status: DeviceReport[DeviceFeature] | undefined) {
  return status === "ready" || status === "not_required";
}

export function campaignSupport(report: DeviceReport | undefined, mode?: string, count = 0) {
  const pricing: DeviceFeature = mode === "item_limits" ? "perItem" : "pricing";
  const large = count > LEGACY_CLEARANCE_ITEM_LIMIT;
  const canSavePaused = !large || compatible(report?.large);
  return {
    canEnable: compatible(report?.[pricing]) && canSavePaused,
    canSavePaused,
    update:
      large && report?.large === "update"
        ? ("large" as const)
        : report?.[pricing] === "update"
          ? pricing
          : null,
  };
}
