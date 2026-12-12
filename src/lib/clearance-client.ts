import { hostedFunction } from "./hosted-function-client";
import { saveClearance } from "./clearance.functions";
import { getPosCallerAuth } from "./pos-caller-auth";
import type { ClearanceEdit } from "./clearance-campaign";
const save = hostedFunction("clearance.saveClearance", saveClearance);
export async function saveClearanceOnline(edit: ClearanceEdit) {
  return save({ data: { ...(await getPosCallerAuth()), edit } });
}
