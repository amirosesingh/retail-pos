import { catalogColumnPositions, tableColumnHidden } from "./table-column-policy";

type Cell = string | number;
export type ReportFields<T> = Record<string, false | ((row: T) => Cell)>;
export type ReportView = {
  hidden: readonly number[];
  rules: Record<string, string[]>;
  role: string | null;
  userId: string | null;
  permissions?: Record<string, unknown>;
};

/** Use the same stable catalogue positions as the table, even when Tax is absent.
 * Only data cells are listed. Never read a hidden value or serialize button columns. */
export function reportSheet<T>(id: string, records: readonly T[], fields: ReportFields<T>, view: ReportView): Cell[][] {
  const columns = Object.entries(fields).filter((column): column is [string, (row: T) => Cell] => column[1] !== false);
  const positions = catalogColumnPositions(id, columns.map(([label]) => label));
  const shown = columns.filter((_, index) => {
    const position = positions[index]!;
    return index === 0 || (!view.hidden.includes(position) &&
      !tableColumnHidden(view.rules, id, position, view.role, view.userId, view.permissions));
  });
  if (!shown.length) return [];
  return [shown.map(([label]) => label), ...records.map(row => shown.map(([, value]) => value(row)))];
}

/** Quote every CSV field and neutralize formula-like text without changing numbers. */
export function reportCsv(rows: Cell[][]) {
  return rows.map(row => row.map(value => {
    const safe = typeof value === "string" && /^\s*[=+\-@]/.test(value) ? "'" + value : String(value);
    return '"' + safe.replaceAll('"', '""') + '"';
  }).join(",")).join("\r\n");
}
