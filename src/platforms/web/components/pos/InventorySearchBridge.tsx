import { useMemo, type ReactNode } from "react";
import { createSearchHandoff, Handoff } from "@/lib/inventory-search-handoff";

export function InventorySearchBridge({ scope, children }: { scope: string | null; children: ReactNode }) {
  const handoff = useMemo(() => scope ? createSearchHandoff(scope) : null, [scope]);
  return <Handoff.Provider value={handoff}>{children}</Handoff.Provider>;
}
