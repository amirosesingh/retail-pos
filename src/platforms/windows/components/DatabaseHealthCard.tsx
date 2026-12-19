import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { ReactNode } from "react";

type DatabaseState = { connected?: boolean; state?: string; profile?: { database?: string } | null };
type Health = { ok?: boolean; latencyMs?: number; change_tracking_version?: number | string };
type Schema = { ok?: boolean; ready?: boolean; missingTables?: string[]; missingColumns?: unknown[] };

const stateLabel = (value?: string) =>
  (value ?? "unknown").replace(/^enabled_/, "").replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());

export function DatabaseHealthCard({ state, health, schema, children }: { state: DatabaseState; health?: Health; schema?: Schema; children?: ReactNode }) {
  const missing = (schema?.missingTables?.length ?? 0) + (schema?.missingColumns?.length ?? 0);
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-3 sm:pb-3">
        <CardTitle className="text-base">Database health</CardTitle>
        <span className={state.connected ? "rounded-full bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-700 dark:text-emerald-300" : "text-xs text-muted-foreground"}>
          {state.connected ? "SQL connected" : state.connected === false ? "SQL disconnected" : "Checking SQL…"}
        </span>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        <div><div className="text-xs text-muted-foreground">Status</div><div>{stateLabel(state.state)}</div></div>
        <div><div className="text-xs text-muted-foreground">Database</div><div className="break-all">{state.profile?.database ?? "Not selected"}</div></div>
        <div><div className="text-xs text-muted-foreground">Response time</div><div>{health?.ok && health.latencyMs != null ? `${health.latencyMs} ms` : "Unavailable"}</div></div>
        <div><div className="text-xs text-muted-foreground">Schema</div><div>{schema?.ok && (schema.ready ?? missing === 0) ? "Ready" : missing ? `${missing} issue${missing === 1 ? "" : "s"}` : "Unavailable"}</div></div>
        </div>
        {children}
      </CardContent>
    </Card>
  );
}
