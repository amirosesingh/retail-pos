import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { MapPin, RefreshCw } from "lucide-react";
import { effectiveDatabaseMode } from "@/core/local-db/db-mode";
import { localDb } from "@/core/local-db/local-db";
import { Button } from "@/components/ui/button";
import { sameBranchId } from "@/lib/branch-id";
import { desktopBridge } from "@/lib/desktop-bridge-registry";
import type { CatalogueLocation } from "@/lib/inventory-catalogue-locations";
import { catalogueTotalsSchema, fetchHostedCatalogueTotals, type InventoryCatalogueTotals } from "@/lib/inventory-catalogue-totals.functions";
import { isManagementDevice } from "@/lib/management-device";
import { getPosCallerAuth } from "@/lib/pos-caller-auth";
import { sessionEpoch } from "@/lib/session-epoch";
import { InventoryCatalogueStatus } from "./InventoryCatalogueStatus";
import { LoadingSkeleton } from "@/components/shared/LoadingSkeleton";

// Keep Inventory's column policy and formatter dependencies out of sign-in
// and pages that only need the independent counts.
const PreviewRows = lazy(() => import("./InventoryPreviewRows").then(m => ({ default: m.InventoryPreviewRows })));

export function InventoryDatabaseCatalogue({ locations, currentStoreId, scope, loadPhase, onRetryWorkspace, showProducts }: {
  showProducts?: boolean;
  locations: CatalogueLocation[];
  currentStoreId: string;
  scope: string;
  loadPhase?: "loading" | "ready" | "stalled" | "failed";
  onRetryWorkspace?: () => void;
}) {
  const [selection, setSelection] = useState(currentStoreId);
  const [attempt, setAttempt] = useState(0);
  const [answer, setAnswer] = useState<{ key: string; totals?: InventoryCatalogueTotals; error?: string }>();
  const pendingRead = useRef(Promise.resolve());
  const branch = locations.find(location => sameBranchId(location.id, selection)) ?? locations[0];
  const branchId = branch?.id;
  const management = isManagementDevice();
  const bridge = management && typeof window !== "undefined" ? desktopBridge("pos", window.pos ?? null) : localDb();
  const local = !!bridge && (management || effectiveDatabaseMode() === "local");
  const key = JSON.stringify([scope, branchId, attempt, local]);

  useEffect(() => {
    if (!branchId) return;
    let active = true;
    const epoch = sessionEpoch();
    async function read() {
      if (!active || !branchId || epoch !== sessionEpoch()) return;
      try {
        let value: unknown;
        if (local) {
          if (!bridge?.inventoryCatalogueTotals) throw new Error("This Windows build needs the database catalogue reader.");
          const result = await bridge.inventoryCatalogueTotals(branchId);
          if (!result.ok) throw new Error(result.error);
          value = result;
        } else {
          const proof = await getPosCallerAuth();
          if (!active || epoch !== sessionEpoch()) return;
          value = await fetchHostedCatalogueTotals({ data: { ...proof, branchId } });
        }
        const totals = catalogueTotalsSchema.parse(value);
        if (totals.branchId !== branchId) throw new Error("The database returned counts for a different location.");
        if (active && epoch === sessionEpoch()) setAnswer({ key, totals });
      } catch (error) {
        if (active && epoch === sessionEpoch()) {
          setAnswer({ key, error: error instanceof Error ? error.message : "Catalogue totals are unavailable." });
        }
      }
    }
    // A fast location change discards the old result and queues at most one
    // count at a time against the database.
    pendingRead.current = pendingRead.current.then(read);
    return () => { active = false; };
  }, [branchId, bridge, key, local]);

  const result = answer?.key === key ? answer : undefined;
  return <section className={onRetryWorkspace ? "w-full min-w-0 space-y-4 p-4 sm:p-6" : "space-y-4"} aria-label="Inventory catalogue">
    {onRetryWorkspace && <h1 className="text-xl font-semibold">Inventory catalogue</h1>}
    <div className="flex flex-wrap items-end justify-between gap-3">
      {locations.length > 1 ? <label className="min-w-0 flex-1 space-y-1 text-sm">
        <span className="block font-medium">Location</span>
        <select className="block w-full rounded-md border border-input bg-background px-3 py-2" value={branchId}
          onChange={event => setSelection(event.currentTarget.value)}>
          {locations.map(location => <option key={location.id} value={location.id}>
            {location.name}{location.code ? ` · ${location.code}` : ""}
          </option>)}
        </select>
      </label> : branch && <div className="flex min-w-0 items-center gap-2 text-sm font-medium">
        <MapPin className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span>{branch.name}</span>
      </div>}
      <Button variant="outline" size="sm" disabled={!branch || !result} onClick={() => setAttempt(value => value + 1)}>
        <RefreshCw className="size-4" aria-hidden="true" />Refresh counts
      </Button>
    </div>
    {!branch ? <p role="status" className="text-sm text-muted-foreground">No active locations are available.</p> :
      result?.error ? <p role="alert" className="rounded-md border border-destructive/30 p-3 text-sm text-destructive">{result.error}</p> :
        <InventoryCatalogueStatus ready={!!result?.totals} cards
          activeCount={result?.totals?.active ?? 0} archivedCount={result?.totals?.archived ?? 0} />}
    {result?.totals && <div className="space-y-1 text-sm text-muted-foreground">
      <p>{local ? "Source · Local SQL Server" : "Source · Central database"}</p>
      <p>Active products have positive stock at the selected location.</p>
    </div>}
    {onRetryWorkspace && loadPhase === "loading" && (showProducts && branchId === currentStoreId
      ? <Suspense fallback={<LoadingSkeleton label="Preparing inventory" />}>
          <PreviewRows key={currentStoreId} />
        </Suspense>
      : <LoadingSkeleton label="Preparing inventory" />)}
    {onRetryWorkspace && loadPhase !== "loading" && <p className="text-sm text-muted-foreground">{loadPhase === "failed"
      ? "The full Inventory workspace is unavailable. These totals are read independently."
      : "The full Inventory workspace is still being prepared."}</p>}
    {onRetryWorkspace && loadPhase !== "loading" && <Button variant="outline" size="sm" onClick={onRetryWorkspace}>Retry workspace</Button>}
  </section>;
}
