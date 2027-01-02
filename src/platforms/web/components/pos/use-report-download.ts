import { useLayoutEffect, useMemo, useRef } from "react";
import { pageDataScope } from "@/lib/page-data-cache";
import { useAuth } from "@/lib/pos-auth";
import { effectiveTimeZone } from "@/lib/time-zone";
import { downloadReport } from "@/lib/report-download";

// Compare small filter keys by value and the immutable report result by
// identity. Never serialize the workbook or keep it in application storage.
export function useReportDownload(filters: readonly unknown[], revision: unknown) {
  const { user, ready, isAdmin, terminalStoreId } = useAuth();
  const zone = effectiveTimeZone();
  const key = JSON.stringify([pageDataScope(user), ready, isAdmin, terminalStoreId, zone, filters]);
  const view = useMemo(() => ({ key, revision }), [key, revision]);
  const live = useRef<{ view: typeof view; signal: AbortSignal } | null>(null);

  useLayoutEffect(() => {
    const controller = new AbortController();
    live.current = { view, signal: controller.signal };
    return () => {
      live.current = null;
      controller.abort();
    };
  }, [view]);

  return (name: string, rows: (string | number)[][], current?: () => boolean) => {
    const active = live.current;
    if (active?.view !== view || (current && !current())) return;
    const allowed = () => live.current === active && effectiveTimeZone() === zone && (!current || current());
    downloadReport(name, rows, allowed, active.signal);
  };
}
