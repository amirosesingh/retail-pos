import { MAX_ROWS, type PageResult } from "./paged-read";

type PriceRecord = { scope: unknown; scope_id: unknown; key: unknown };

/** PostgREST may serve fewer rows than requested. A partial price list
 * would silently substitute catalogue prices for valid shop prices. */
export async function readPricePages<T extends PriceRecord>(
  read: (from: number, to: number) => PromiseLike<PageResult<T>>,
): Promise<PageResult<T>> {
  const rows: T[] = [];
  const seen = new Set<string>();
  let expected: number | undefined;
  const incomplete = () => ({ data: null, error: new Error("The selling price list changed or is incomplete. Please retry.") });
  for (;;) {
    const page = await read(rows.length, rows.length + 999);
    if (page.error) return { data: null, error: page.error };
    if (page.count == null || !Number.isSafeInteger(page.count) || page.count < 0 ||
        page.count > MAX_ROWS || !page.data || page.data.length > 1000) return incomplete();
    expected ??= page.count;
    if (expected !== page.count || rows.length + page.data.length > expected ||
        (!page.data.length && rows.length !== expected)) return incomplete();
    for (const row of page.data) {
      const id = JSON.stringify([row.scope, row.scope_id, row.key]);
      if (seen.has(id)) return incomplete();
      seen.add(id);
      rows.push(row);
    }
    if (rows.length === expected) return { data: rows, error: null, count: expected };
  }
}
