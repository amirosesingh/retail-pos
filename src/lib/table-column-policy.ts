/** UI column choices. Sensitive fields still require their existing server permission checks. */
import { TABLE_CATALOG } from "./table-catalog";

export const PAYMENTS_BY_BILL = "platforms/web/components/pos/PaymentsReport#2";

export const tableColumnKey = (tableId: string, column: number) => `table:${tableId}:${column}`;

/** Keep saved column choices tied to the catalog when permission-gated columns are absent. */
export function catalogColumnPositions(tableId: string, labels: readonly string[]): number[] {
  const catalog = TABLE_CATALOG.find(row => row.id === tableId)?.columns;
  if (!catalog) return labels.map((_, index) => index);
  let previous = -1;
  return labels.map((label, visibleIndex) => {
    const actual = label.trim().toLowerCase();
    if (!actual && visibleIndex === 0 && /^column 1$/i.test(catalog[0] ?? "")) {
      previous = 0;
      return 0;
    }
    // These reports lay out columns independently of the saved, append-only settings keys.
    if (tableId === "routes/inventory#1" || tableId === PAYMENTS_BY_BILL || tableId === "routes/reports.daily#1") {
      const index = catalog.findIndex(candidate => candidate.toLowerCase() === actual ||
        (candidate === "Stock ·" && actual.startsWith("stock ·")));
      if (index >= 0) return index;
    }
    const position = catalog.findIndex((candidate, index) => index > previous && (
      candidate.trim().toLowerCase() === actual ||
      (candidate.trim().length > 2 && actual.startsWith(candidate.trim().toLowerCase()))
    ));
    if (position < 0) return catalog.length + visibleIndex;
    previous = position;
    return position;
  });
}

export function tableColumnHidden(
  rules: Record<string, string[]>, tableId: string, column: number,
  role: string | null, userId: string | null,
  permissions: Record<string, unknown> = {},
): boolean {
  // Bank and status used to be part of Tenders and Bill. Respect existing display restrictions.
  if (tableId === PAYMENTS_BY_BILL && (column === 6 || column === 7)) {
    const original = column === 6 ? 4 : 1;
    if (tableColumnHidden(rules, tableId, original, role, userId, permissions)) return true;
  }
  const scopes = rules[tableColumnKey(tableId, column)] ?? [];
  if (scopes.includes("all")) return true;
  const own = permissions[`display:${tableColumnKey(tableId, column)}`];
  if (typeof own === "boolean") return !own;
  return (!!role && scopes.includes(`role:${role}`)) ||
    (!!userId && scopes.includes(`user:${userId}`));
}

export function withTableColumnRule(
  rules: Record<string, string[]>, tableId: string, column: number,
  scope: string, hide: boolean,
): Record<string, string[]> {
  const key = tableColumnKey(tableId, column);
  const next = new Set(rules[key] ?? []);
  if (hide) next.add(scope);
  else next.delete(scope);
  const result = { ...rules };
  if (next.size) result[key] = [...next];
  else delete result[key];
  return result;
}
