import { serviceRest } from "@/core/api/pos-relay.server";
import { runtimeEnvValue, setRuntimeEnv, supabaseConfig } from "./external-supabase-config";
import { RELEASE_CHANNEL } from "./release-channel";

export async function runStockLocationAutomation(bindings: unknown) {
  if (RELEASE_CHANNEL !== "beta") return;
  setRuntimeEnv(bindings);
  if (runtimeEnvValue("POS_STOCK_HISTORY_FLEET_ENABLED") !== "true") return;
  const approvedProject = runtimeEnvValue("POS_STOCK_HISTORY_FLEET_PROJECT");
  const project = new URL(supabaseConfig().url).origin;
  if (project !== approvedProject) {
    throw new Error("Stock history automation requires the approved Beta database.");
  }
  const response = await serviceRest("rpc/pos_stock_history_automation_tick", {
    method: "POST",
    redirect: "error",
    body: JSON.stringify({ p_project: project }),
    signal: AbortSignal.timeout(8_000),
  });
  await response.body?.cancel();
  if (!response.ok) throw new Error("The Beta database could not run stock history automation.");
}
