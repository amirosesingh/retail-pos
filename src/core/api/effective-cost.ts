import { authenticatedExternalClientSnapshot } from "@/integrations/supabase/external-client";
import { isWebShell } from "@/platform-config/features";
import { sessionEpoch } from "@/lib/session-epoch";
import { effectiveTimeZone } from "@/lib/time-zone";
import type { CostBatch, CostWindow } from "@/lib/effective-cost";

export async function reviewPurchaseCosts(batch: CostBatch, save: boolean, epoch: number, signal: AbortSignal) {
  const { branch, request, operation, plan } = batch;
  const check = () => {
    if (!isWebShell() || signal.aborted || epoch !== sessionEpoch() || request.zone !== effectiveTimeZone())
      throw new Error("Your session or branch clock changed. Reopen Inventory.");
  };
  check();
  const client = await authenticatedExternalClientSnapshot();
  if (!client || !navigator.onLine) throw new Error("Sign in online to review cost dates.");
  check();
  const { data, error } = await client.rpc("review_purchase_costs" as never, {
    p_branch: branch, p_request: request, p_operation: save ? operation : null, p_expected: save ? plan : null,
  } as never).abortSignal(signal);
  check();
  if (error) {
    if (error.code === "PGRST202") throw new Error("Cost dates need the database update. No changes saved.");
    if (error.code === "42501") throw new Error("Check administrator access to this branch and its products.");
    throw new Error(error.code === "P0001" ? error.message : "Unable to confirm costs. Check the connection and retry.");
  }
  const receipt = data as unknown as { operation?: string; plan?: CostWindow[] } | null;
  const rows = receipt?.plan;
  const expected = new Set(request.items.map(item => item.id));
  if (!rows || !Array.isArray(rows) || rows.length !== expected.size || (save && receipt?.operation !== operation)
    || !rows.every(row => expected.delete(row.id) && Number.isInteger(row.bills) && row.bills >= 0 &&
      typeof row.keepCurrent === "boolean" && (row.from === null ? row.source === "now" : Number.isFinite(Date.parse(row.from))) &&
      (row.until === null || Number.isFinite(Date.parse(row.until)))))
    throw new Error("Could not verify the cost review. Check Inventory before continuing.");
  return { ...batch, plan: rows };
}
