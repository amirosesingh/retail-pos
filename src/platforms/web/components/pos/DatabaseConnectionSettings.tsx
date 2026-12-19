import { usePos } from "@/lib/pos-store";

import { CloudConnectionPanel } from "@/platforms/web/components/pos/settings/panels/CloudConnectionPanel";
import { useState } from "react";
import { useSystemStatus } from "@/lib/system-status";
import { isWindowsShell } from "@/platform-config/features";
import { useAuth } from "@/lib/pos-auth";
import { LocalDatabaseWizard } from "@/platforms/windows/components/LocalDatabaseWizard";
import { LocalDatabaseOperations } from "@/platforms/windows/components/LocalDatabaseOperations";

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="numeric text-sm">{value}</p>
    </div>
  );
}

export function DatabaseConnectionSettings() {
  const status = useSystemStatus();
  const { currentStore } = usePos();
  const { isAdmin, can, user, authUserId } = useAuth();
  const mayManageLocal = isAdmin || can("can_manage_sync_backup");
  const reviewOperator = user?.staffId ?? authUserId ?? undefined;

  const windows = isWindowsShell() && mayManageLocal;
  const [connectionErrors, setConnectionErrors] = useState<string[]>([]);
  const connections = <>
    {windows ? <CloudConnectionPanel presentation="dialog" onCheckErrors={setConnectionErrors} /> : <CloudConnectionPanel presentation="dialog" />}
    {windows && <LocalDatabaseWizard />}
  </>;

  return (
    <div className="w-full space-y-3">
      <div className="grid gap-2 rounded-md border border-border px-3 py-2 text-sm sm:grid-cols-3">
        <Stat label="Branch" value={currentStore.name} />
        <Stat
          label="Central database"
          value={!status.cloudConfigured ? "Not configured" : status.credentialsInvalid ? "Check credentials" :
            status.connectivity === "online" ? "Reachable" : status.connectivity === "connecting" ? "Checking…" : "Unavailable"}
        />
        <Stat
          label="Writing to"
          value={status.databaseMode}
        />
      </div>

      {windows ? <>
        <LocalDatabaseOperations key={JSON.stringify([currentStore.id, reviewOperator])} branchId={currentStore.id} reviewOperator={reviewOperator} connectionErrors={connectionErrors} />
        <details className="rounded-xl border bg-card">
          <summary className="cursor-pointer px-5 py-4 text-sm font-medium">Connection settings and tests</summary>
          <div className="space-y-3 border-t p-3">{connections}</div>
        </details>
      </> : connections}
    </div>
  );
}
