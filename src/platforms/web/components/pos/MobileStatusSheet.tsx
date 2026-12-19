/** Mobile connection and security details; activity notifications have their own header bell. */
import { useState } from "react";
import { Cloud, CloudCheck, CloudOff, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { IntegrationDetails } from "./StatusCluster";
import { DatabaseDetails } from "./status/SystemStatus";
import { useDatabaseMenu, useSystemIntegration, databaseMenuState } from "./status/use-system-integration";
import { overallState } from "@/lib/system-health";
import { useSystemStatus } from "@/lib/system-status";
import { cn } from "@/lib/utils";

export function MobileStatusSheet({ className }: { className?: string }) {
  const [open, setOpen] = useState(false);
  const status = useSystemStatus();
  const menu = useDatabaseMenu();
  const [database, setDatabase] = useState(false);
  const close = () => setOpen(false);
  const { checks, alertCount } = useSystemIntegration();
  const systems = overallState(checks);
  const connection = databaseMenuState(status, menu.browserPending, menu.databaseCheck);
  const failed = connection.tone === "error" || status.tone === "offline";
  const healthy = connection.tone === "ok";
  const tone = failed ? "text-destructive" : healthy ? "text-success" : "text-warning";
  const security = (alertCount ?? 0) > 0;
  const indicator = security || systems === "down" || failed ? "text-destructive" : systems === "ok" ? tone : "text-warning";
  const StatusIcon = failed ? CloudOff : security ? ShieldAlert : healthy && systems === "ok" ? CloudCheck : Cloud;

  return (
    <Sheet open={open} onOpenChange={next => { if (next) setDatabase(false); setOpen(next); }}>
      <SheetTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={`Connection and alerts: ${connection.web ? connection.cloud : status.label}${security ? " · Security alerts" : ""}`}
          title={connection.web ? "Central database" : status.detail}
          className={cn("size-9 shrink-0 border-0 bg-transparent shadow-none hover:bg-transparent", className)}
        >
          <StatusIcon className={cn("size-4", indicator)} />
        </Button>
      </SheetTrigger>
      <SheetContent side="bottom" className="max-h-[85vh] overflow-y-auto">
        <SheetTitle className="text-sm">Status &amp; alerts</SheetTitle>
        <div className="mt-2 space-y-2 pb-safe">
          <div className="flex items-center gap-1 rounded-xl bg-muted p-1">
            <button type="button" className={cn("flex-1 rounded-lg px-1 py-2 text-xs font-medium", !database && "bg-card shadow-xs")}
              aria-pressed={!database} onClick={() => setDatabase(false)}>System</button>
            <button type="button" className={cn("flex flex-1 items-center justify-center gap-2 rounded-lg px-1 py-2 text-xs font-medium", database && "bg-card shadow-xs")}
              aria-pressed={database} onClick={() => setDatabase(true)}>
              <Cloud className={cn("size-3.5", tone)} /> {connection.web ? "Database" : "Database & sync"}
            </button>
          </div>
          <div className="overflow-hidden rounded-xl border bg-card">
            {database ? <DatabaseDetails {...menu} status={status} close={close} /> : <IntegrationDetails onNavigate={close} />}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
