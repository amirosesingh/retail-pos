import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { ReactNode } from "react";

type DatabaseState = { connected?: boolean; state?: string; profile?: { database?: string } | null };
type Health = { ok?: boolean; latencyMs?: number; change_tracking_version?: number | string };
type Schema = { ok?: boolean; ready?: boolean; missingTables?: string[]; missingColumns?: unknown[] };

const stateLabel = (value?: string) =>
  (value ?? "unknown").replace(/^enabled_/, "").replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());

export function DatabaseHealthCard({ state, health, schema, children, unavailable = false }: { state: DatabaseState; health?: Health; schema?: Schema; children?: ReactNode; unavailable?: boolean }) {
  const missing = (schema?.missingTables?.length ?? 0) + (schema?.missingColumns?.length ?? 0);
  const pending = !unavailable && state.connected == null;
  const connecting = !unavailable && !state.connected && (state.state === "enabled_connecting" || state.state === "enabled_validating");
  const inspecting = !unavailable && (state.connected !== false || connecting);
  const response = health?.ok && health.latencyMs != null ? `${health.latencyMs} ms`
    : inspecting && health?.ok == null ? "Measuring…" : "Unavailable";
  const readiness = schema?.ok && schema.ready === true ? "Ready"
    : missing ? `${missing} issue${missing === 1 ? "" : "s"}`
    : inspecting && schema?.ok == null ? "Checking…" : schema?.ready === false ? "Needs attention" : "Unavailable";
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-3 sm:pb-3">
        <CardTitle className="text-base">Database health</CardTitle>
        <span className={state.connected ? "rounded-full bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-700 dark:text-emerald-300" : "text-xs text-muted-foreground"}>
          {unavailable ? "SQL status unavailable" : state.connected ? "SQL connected" : connecting || pending ? "Checking SQL…" : "SQL disconnected"}
        </span>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        <div><div className="text-xs text-muted-foreground">Status</div><div>{pending ? "Checking…" : unavailable ? "Unavailable" : stateLabel(state.state)}</div></div>
        <div><div className="text-xs text-muted-foreground">Database</div><div className="break-all">{state.profile?.database ?? (pending ? "Checking…" : unavailable ? "Unavailable" : "Not selected")}</div></div>
        <div><div className="text-xs text-muted-foreground">Response time</div><div>{response}</div></div>
        <div><div className="text-xs text-muted-foreground">Schema</div><div>{readiness}</div></div>
        </div>
        {children}
      </CardContent>
    </Card>
  );
}
