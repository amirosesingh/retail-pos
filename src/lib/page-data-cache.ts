import type { QueryClient } from "@tanstack/react-query";
import { sessionEpoch } from "./session-epoch";
import { effectiveDatabaseMode } from "@/core/local-db/db-mode";
import { supabaseConfig } from "./external-supabase-config";

/** Memory-only report cache. Authorization checks must not use this policy. */
export const PAGE_DATA_CACHE = {
  staleTime: 300_000,
  gcTime: 300_000,
  // Change hints invalidate inactive reports too; reopening must then re-read.
  refetchOnMount: true,
} as const;

/** A verified late sale changes past periods. Re-read when the view is next opened. */
export function invalidateMissedBillReports(client: QueryClient) {
  return client.invalidateQueries({
    predicate: ({ queryKey }) =>
      ["report-sales", "analytics-board", "all-shops-lifetime", "home-monthly-graph"].includes(String(queryKey[0])),
    refetchType: "none",
  });
}

export function pageDataScope(user: {
  staffId?: string; role?: string; permissions?: unknown;
} | null | undefined): readonly unknown[] {
  let database: string | null = null;
  try { database = supabaseConfig().url; } catch { /* Unconfigured native setup. */ }
  return [sessionEpoch(), effectiveDatabaseMode(), database, user?.staffId ?? null,
    user?.role ?? null, JSON.stringify(user?.permissions ?? {})];
}
