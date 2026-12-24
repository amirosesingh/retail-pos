import { createHash } from "node:crypto";
import {
  clearanceMaterial,
  reviewedClearanceBill,
} from "../../electron/shared/clearance-receipt.mjs";
import { clearanceApprovalPercent } from "../../electron/shared/clearance-approval.mjs";

export function makeClearanceProof(
  snapshot: unknown,
  payload: Record<string, unknown>,
  amount: unknown,
  actor: string,
  branch: string,
) {
  const serialized = payload.clearance_terms;
  if (
    typeof serialized !== "string" ||
    typeof amount !== "number" ||
    !Number.isFinite(amount) ||
    clearanceApprovalPercent(snapshot, serialized, amount) !== amount
  )
    throw new Error("The clearance approval must match the complete bill.");
  const bill = reviewedClearanceBill(snapshot, payload.coupon_code);
  if (bill.bill !== payload.bill_no || bill.branch !== branch || !actor)
    throw new Error("The branch or bill changed before clearance approval.");
  return {
    actor: actor.toLowerCase(),
    digest: createHash("sha256")
      .update(clearanceMaterial(bill, JSON.parse(serialized)))
      .digest("hex"),
  };
}
