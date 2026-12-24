import { subscribeBackgroundRefresh } from "./background-refresh";
import { subscribeSalesChange } from "./sync-engine";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { PAGE_DATA_CACHE, pageDataScope } from "./page-data-cache";
import { loadCloudReportSalesPage, loadSalesPage, rowToSale } from "@/core/api/pos-db";
import { isTerminalApp } from "@/platform-config/platform";
import { readReportGroups } from "./report-sales-groups";
import { isManagementDevice } from "./management-device";
import { readManagementReport } from "./management-report-client";
import { effectiveDatabaseMode } from "@/core/local-db/db-mode";
import type { Sale } from "@/core/types/pos-types";
import { uniqueSales } from "./sale-identity";
import { canonicalBranchId } from "./branch-id";
import { useAuth } from "./pos-auth";

import { effectiveTimeZone, inPosDayRange } from "./time-zone";
import { reportSalesBounds } from "./report-sales-bounds";

const reportReaders = new WeakMap<QueryClient, Map<string, number>>();
function retainReportRead(client: QueryClient, key: string) {
  let readers = reportReaders.get(client);
  if (!readers) { readers = new Map(); reportReaders.set(client, readers); }
  readers.set(key, (readers.get(key) ?? 0) + 1);
  return () => {
    const remaining = (readers!.get(key) ?? 1) - 1;
    if (remaining > 0) readers!.set(key, remaining);
    else {
      readers!.delete(key);
      void client.cancelQueries({ queryKey: ["report-sales", key], exact: true });
    }
  };
}

/**
 * Date-bounded, keyset-paged report history.
 *
 * The register keeps only recent bills in memory for speed. Reports walk SQL
 * pages only as far back as the selected date, deduplicate the live seed and
 * discard the previous range when filters change.
 */
export function useReportSales(
  seed: Sale[],
  storeIds: string[],
  from: string,
  to: string,
  enabled = true,
  source: "auto" | "cloud" = "auto",
): { sales: Sale[]; loading: boolean; refreshing: boolean; error: string; refresh: () => void } {
  const { ready, user } = useAuth();
  const queryClient = useQueryClient();
  enabled = enabled && ready && Boolean(user);
  const reportZone = effectiveTimeZone();
  const managementReplica = source === "auto" && isManagementDevice();
  const offlineRead = source === "auto" && (managementReplica || effectiveDatabaseMode() === "local");
  const selected = [...new Set(storeIds.map(canonicalBranchId).filter(Boolean))].sort();
  const storeKey = selected.length ? JSON.stringify(selected) : "";
  const { start, end } = useMemo(() => reportSalesBounds(from, to, reportZone), [from, to, reportZone]);
  const seedRows = useMemo(() => {
    if (!enabled || source === "cloud" || managementReplica) return [];
    const stores = new Set(storeKey ? (JSON.parse(storeKey) as string[]) : []);
    return seed.filter((sale) => {
      const at = Date.parse(sale.createdAt);
      return (
        at >= start && at <= end && inPosDayRange(sale.createdAt, from, to, reportZone) && (!stores.size || stores.has(canonicalBranchId(sale.storeId)))
      );
    });
  }, [enabled, seed, storeKey, start, end, from, to, reportZone, source, managementReplica]);
  const [revision, setRevision] = useState(0);
  const completedRevision = useRef(0);
  const refreshState = useRef({ running: false, queued: false });
  const refresh = useCallback(() => {
    if (!enabled) return;
    if (refreshState.current.running) refreshState.current.queued = true;
    else setRevision(value => value + 1);
  }, [enabled]);
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const scopedStores = new Set(storeKey ? (JSON.parse(storeKey) as string[]) : []);
    const off = subscribeSalesChange((change) => {
      // A sale in another branch cannot change this report. Management's
      // unscoped view (empty storeKey) still accepts every branch hint.
      if (change?.storeId && scopedStores.size && !scopedStores.has(canonicalBranchId(change.storeId))) return;
      if (timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        refresh();
      }, 100);
    });
    // Sales-change hints stay immediate; a full historical reconciliation is
    // only a fallback for missed events, not a once-per-minute table download.
    const offCatchup = subscribeBackgroundRefresh(refresh, 300_000, offlineRead);
    return () => {
      off();
      if (timer) clearTimeout(timer);
      offCatchup();
    };
  }, [enabled, storeKey, offlineRead, refresh]);
  const rangeKey = JSON.stringify([pageDataScope(user), storeKey, from, to, reportZone, source, managementReplica]);
  const cachedRows = enabled ? queryClient.getQueryData<Sale[]>(["report-sales", rangeKey]) : undefined;
  const [loaded, setLoaded] = useState<{ key: string; rows: Sale[] } | null>(cachedRows ? { key: rangeKey, rows: cachedRows } : null);
  const [readState, setReadState] = useState<{ key: string; loading: boolean; error: string } | null>(null);
  const loadedRows = loaded?.key === rangeKey ? loaded.rows : cachedRows;

  useEffect(() => {
    let cancelled = false;
    if (!enabled) return;
    const releaseRead = retainReportRead(queryClient, rangeKey);
    const ids = storeKey ? (JSON.parse(storeKey) as string[]) : [""];
    const work = { running: true, queued: false };
    refreshState.current = work;
    setReadState({ key: rangeKey, loading: true, error: "" });

    void (async () => {
      try {
        const found = await queryClient.fetchQuery({
          queryKey: ["report-sales", rangeKey],
          meta: { tables: ["sales", "sale_items", "payment_transactions"] },
          ...PAGE_DATA_CACHE,
          retry: false,
          networkMode: offlineRead ? "always" : "online",
          // A change hint or reconciliation must recheck authority-backed rows;
          // navigating back to a fresh unchanged range can reuse its snapshot.
          staleTime: revision > completedRevision.current ? 0 : PAGE_DATA_CACHE.staleTime,
          queryFn: async ({ signal }) => {
            const found: Sale[] = [];
            if (managementReplica && storeKey) {
              let cursor: { ts: string; id: string } | null = null;
              for (;;) {
                if (signal.aborted) throw new Error("Report read cancelled");
                const page = await readManagementReport({ kind: "sales", storeIds: ids, from, to, zone: reportZone, limit: 500, cursor });
                if (!page) {
                  if (cursor) throw new Error("The management replica changed during this report. Reconnect and refresh.");
                  break; // No complete local replica: use the existing cloud read.
                }
                found.push(...(page.rows ?? []).map(rowToSale));
                if (!page.hasMore) return found;
                if (!page.cursor) throw new Error("The management sales report is incomplete. Please retry.");
                if (cursor?.ts === page.cursor.ts && cursor.id === page.cursor.id) throw new Error("The management report cursor did not advance.");
                cursor = page.cursor;
              }
            }
            return readReportGroups<Sale>(ids, !offlineRead && !isTerminalApp(), signal, async (group, check) => {
              const groupRows: Sale[] = [];
              const storeId = group[0]!;
              const grouped = group.length > 1;
              const branches = new Map(group.map(id => [id, [] as Sale[]]));
              let cursor: { ts: string; id: string } | null = null;
              for (;;) {
                check();
                const page: Awaited<ReturnType<typeof loadSalesPage>> = grouped ? await loadCloudReportSalesPage(group, cursor, {
                  from: new Date(start).toISOString(), to: new Date(end).toISOString(),
                }) : await loadSalesPage(storeId, cursor, 500, {
                  from: new Date(start).toISOString(), to: new Date(end).toISOString(), source,
                });
                check();
                for (const sale of page.rows) {
                  const at = Date.parse(sale.createdAt);
                  if (at >= start && at <= end && inPosDayRange(sale.createdAt, from, to, reportZone)) {
                    if (!storeId) groupRows.push(sale);
                    else branches.get(canonicalBranchId(sale.storeId))?.push(sale);
                  }
                }
                const oldest = page.rows.at(-1);
                if (!page.hasMore || (oldest && Date.parse(oldest.createdAt) < start)) break;
                if (!page.cursor || !oldest || (cursor && cursor.ts === page.cursor.ts && cursor.id === page.cursor.id)) {
                  throw new Error("Sales history is incomplete. Please retry the report.");
                }
                cursor = page.cursor;
              }
              // Preserve the original branch ordering for equal timestamps.
              for (const branchRows of branches.values()) for (const sale of branchRows) groupRows.push(sale);
              return groupRows;
            });
          },
        });
        if (!cancelled) {
          // Consume this refresh only after success. Keeping revision > 0 as a
          // permanent force flag made every later range revisit bypass cache.
          completedRevision.current = revision;
          setLoaded({ key: rangeKey, rows: found });
        }
      } catch (reason) {
        if (!cancelled)
          setReadState({ key: rangeKey, loading: false, error: (reason as Error).message || "Could not load the full report history" });
      } finally {
        if (!cancelled) {
          work.running = false;
          setReadState(current => current?.key === rangeKey && current.loading
            ? { ...current, loading: false } : current);
          if (work.queued) setRevision(value => value + 1);
        }
      }
    })();
    return () => {
      cancelled = true;
      releaseRead();
    };
  }, [from, to, start, end, storeKey, rangeKey, revision, enabled, reportZone, queryClient, source, managementReplica, offlineRead]);

  const sales = useMemo(() => {
    // Live committed state wins over an older page snapshot (for example a refund).
    const rows = loadedRows ?? [];
    return uniqueSales([...rows, ...seedRows]).sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt),
    );
  }, [seedRows, loadedRows]);

  const sameScope = loadedRows !== undefined;
  const currentRead = readState?.key === rangeKey ? readState : null;
  // Effects start after the first paint. An uncached scope has not answered
  // yet even before that effect runs; recent register seeds are not complete
  // historical totals. A failed current read stops loading and exposes its
  // own error, while a confirmed cached scope remains usable during refresh.
  const loading = currentRead?.loading ?? !sameScope;
  const error = currentRead?.error ?? "";
  return { refresh, sales: enabled ? sales : [], loading: enabled && loading && !sameScope, refreshing: enabled && loading && sameScope, error: enabled ? error : "" };
}
