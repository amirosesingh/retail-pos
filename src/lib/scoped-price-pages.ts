import { MAX_ROWS, type PageResult } from "./paged-read";

type PriceRecord = { scope: unknown; scope_id: unknown; key: unknown };

/** Each reader has its own high-water mark. A smaller price list can
 * still make progress after a much larger catalogue finishes. */
export function workspacePageProgress(report: (rows: number) => void) {
  let total = 0;
  const channel = () => {
    let high = 0;
    return (rows: number) => {
      if (!Number.isSafeInteger(rows) || rows <= high) return;
      total += rows - high;
      high = rows;
      report(total);
    };
  };
  return { products: channel(), prices: channel() };
}

/** PostgREST may serve fewer rows than requested. A partial price list
 * would silently substitute catalogue prices for valid shop prices. */
export async function readPricePages<T extends PriceRecord>(
  read: (from: number, to: number) => PromiseLike<PageResult<T>>,
  progress?: (rows: number) => void,
): Promise<PageResult<T>> {
  const rows: T[] = [];
  const seen = new Set<string>();
  let expected: number | undefined;
  const incomplete = () => ({ data: null, error: new Error("The selling price list changed or is incomplete. Please retry.") });
  for (;;) {
    // Overlap one boundary row. If an insert and delete cancel out in
    // the count but shift the offset, the previous last row must still
    // occupy this exact position or we cannot trust the next window.
    const overlap = rows.length ? 1 : 0;
    const from = rows.length - overlap;
    const page = await read(from, from + 999);
    if (page.error) return { data: null, error: page.error };
    if (page.count == null || !Number.isSafeInteger(page.count) || page.count < 0 ||
        page.count > MAX_ROWS || !page.data || page.data.length > 1000) return incomplete();
    expected ??= page.count;
    if (expected !== page.count || from + page.data.length > expected ||
        (page.data.length <= overlap && rows.length !== expected)) return incomplete();
    if (overlap && JSON.stringify(rows.at(-1)) !== JSON.stringify(page.data[0])) return incomplete();
    for (const row of page.data.slice(overlap)) {
      const id = JSON.stringify([row.scope, row.scope_id, row.key]);
      if (seen.has(id)) return incomplete();
      seen.add(id);
      rows.push(row);
    }
    if (page.data.length > overlap) progress?.(rows.length);
    if (rows.length === expected) return { data: rows, error: null, count: expected };
  }
}
