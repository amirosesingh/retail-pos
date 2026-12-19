import { MAX_ROWS, PAGE, type PagedRead, type PageResult } from "./paged-read";

/** Walk immutable product IDs. An optional first-page count can reject
 * oversize catalogues early but never proves a subsequent page is complete. */
export async function readCataloguePages<T extends { id?: unknown }>(
  read: (afterId: string, limit: number) => PromiseLike<PageResult<T>>,
  report: (completed: number, total: number | null) => void,
  options: { pageSize?: number; maxRows?: number } = {},
): Promise<PagedRead<T>> {
  const size = options.pageSize ?? PAGE;
  const ceiling = options.maxRows ?? MAX_ROWS;
  const rows: T[] = [];
  let afterId = "";
  for (;;) {
    // At the ceiling, one additional ID distinguishes an exact fit from truncation.
    const limit = Math.min(size, ceiling - rows.length || 1);
    const result = await read(afterId, limit);
    if (result.error) return { data: null, error: result.error, total: null, capped: false };
    const page = result.data;
    if (!Array.isArray(page) || page.length > limit)
      return { data: null, error: { message: "Product catalogue pagination returned an invalid page." }, total: null, capped: false };
    if (!afterId && result.count != null && result.count > ceiling)
      return { data: null, error: null, total: result.count, capped: true };
    if (!page.length)
      return { data: rows, error: null, total: rows.length, capped: false };

    for (const row of page) {
      const id = row?.id;
      if (typeof id !== "string" || id <= afterId)
        return { data: null, error: { message: "Product catalogue pagination returned an invalid ID cursor." }, total: null, capped: false };
      afterId = id;
    }
    if (rows.length === ceiling)
      return { data: rows, error: null, total: null, capped: true };

    // The provider can enforce a smaller limit than requested. Only a
    // successful empty page after the last ID establishes the end.
    rows.push(...page);
    report(rows.length, null);
  }
}
