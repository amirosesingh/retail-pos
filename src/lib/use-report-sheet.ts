import { useAuth } from "@/lib/pos-auth";
import { usePos } from "@/lib/pos-store";
import { usePersonalAppearance } from "@/lib/personal-appearance";
import { reportSheet, type ReportFields } from "@/lib/report-columns";

export function useReportSheet() {
  const { isAdmin, user } = useAuth();
  const { state } = usePos();
  const { profile } = usePersonalAppearance();
  return <T>(id: string, rows: readonly T[], fields: ReportFields<T>) => reportSheet(id, rows, fields, {
    hidden: profile.tableViews[id] ?? [],
    rules: state.settings.visibility?.hidden ?? {},
    role: isAdmin ? "admin" : user?.metaRole ?? user?.role ?? null,
    userId: user?.staffId ?? null,
    permissions: user?.permissions,
  });
}
