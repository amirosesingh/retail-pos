import { hostedFunction } from "./hosted-function-client";
import { lookupClearanceItems, saveClearance } from "./clearance.functions";
import { getPosCallerAuth } from "./pos-caller-auth";
import type { ClearanceEdit, ClearanceScope } from "./clearance-campaign";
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
