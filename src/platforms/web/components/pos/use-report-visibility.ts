import { useEffect, useState } from "react";
import { readRules } from "@/core/api/report-visibility";
import { sessionEpoch } from "@/lib/session-epoch";
import { createRefreshQueue, subscribeBackgroundRefresh } from "@/lib/background-refresh";
import type { VisibilityRules } from "@/lib/report-visibility";
import type { Sale } from "@/core/types/pos-types";

export const reportVisibilityChanged = "pos:report-visibility-changed";

export function useReportVisibility(
  staff: string | undefined,
  branches: string[],
  purpose: "manage" | "view" = "view",
  history?: Sale[],
) {
  const sales = staff && history?.length ? history : undefined;
  const epoch = sessionEpoch();
  const key = JSON.stringify([staff, epoch, branches, purpose]);
  const [snapshot, setSnapshot] = useState<{
    key: string;
    sales?: Sale[];
    rules?: VisibilityRules;
    error?: string;
  }>();
  const [revision, setRevision] = useState(0);
  const ids = JSON.stringify(branches);
  useEffect(() => {
    if (!staff || !branches.length) {
      setSnapshot(undefined);
      return;
    }
    const controller = new AbortController();
    const signal = controller.signal;
    let revisionAtRead = 0;
    let generation = 0;
    const queue = createRefreshQueue(
      async () => {
        revisionAtRead = generation;
        const rules = await readRules(staff, JSON.parse(ids), epoch, signal, purpose, sales);
        if (!signal.aborted && revisionAtRead === generation && epoch === sessionEpoch())
          setSnapshot({ key, rules, sales });
      },
      (e) => {
        if (!signal.aborted && revisionAtRead === generation)
          setSnapshot({
            key,
            sales,
            error: e instanceof Error ? e.message : "Cannot verify report visibility.",
          });
      },
    );
    function invalidate() {
      generation++;
      setSnapshot(undefined);
      void queue.refresh();
    }
    const unsubscribe = subscribeBackgroundRefresh(queue.refresh);
    window.addEventListener("offline", invalidate);
    window.addEventListener(reportVisibilityChanged, invalidate);
    void queue.refresh();
    return () => {
      queue.stop();
      controller.abort();
      unsubscribe();
      window.removeEventListener("offline", invalidate);
      window.removeEventListener(reportVisibilityChanged, invalidate);
    };
  }, [key, staff, ids, epoch, revision, purpose, branches.length, sales]);
  return {
    rules: snapshot?.key === key && snapshot.sales === sales ? snapshot.rules : undefined,
    error: snapshot?.key === key && snapshot.sales === sales ? snapshot.error : undefined,
    retry: () => {
      setSnapshot(undefined);
      setRevision((x) => x + 1);
    },
  };
}
