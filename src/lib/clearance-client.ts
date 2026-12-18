import { hostedFunction } from "./hosted-function-client";
import { checkClearanceDevices, lookupClearanceItems, saveClearance } from "./clearance.functions";
import { getPosCallerAuth } from "./pos-caller-auth";
import { deviceReport, campaignSupport } from "./clearance-devices";
import type { ClearanceEdit, ClearanceScope } from "./clearance-campaign";
const check = hostedFunction("clearance.checkDevices", checkClearanceDevices);
export async function loadClearanceDevices(
  view: "marketing" | "settings",
  target: ClearanceScope,
  signal?: AbortSignal,
) {
  const deadline = AbortSignal.timeout(12_000);
  const report = await check({
    data: { ...(await getPosCallerAuth()), view, target },
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  });
  return deviceReport.parse(report);
}
export async function requireItemSaleClientsReady(branchId: string) {
  const report = await loadClearanceDevices("marketing", { scope: "BRANCH", scopeId: branchId });
  if (!campaignSupport(report).canEnable)
    throw new Error("Check selling devices in Settings before saving a selected-item sale.");
}
const lookup = hostedFunction("clearance.lookupItems", lookupClearanceItems);
export async function lookupClearanceBatch(
  target: ClearanceScope,
  rows: { name?: string; barcode?: string; sku?: string }[],
) {
  const result = await lookup({ data: { ...(await getPosCallerAuth()), target, rows } });
  return result.matches;
}
const save = hostedFunction("clearance.saveClearance", saveClearance);
export async function saveClearanceOnline(edit: ClearanceEdit) {
  return save({ data: { ...(await getPosCallerAuth()), edit } });
}
