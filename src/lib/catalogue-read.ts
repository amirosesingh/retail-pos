import { retryDataRead } from "./read-retry";
import { isCurrentEpoch, sessionEpoch } from "./session-epoch";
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

// The opening read also counts the visible catalogue. Keep its cost and
// receiving lookups smaller while login is reading the other workspace data.
const OPENING_ROWS = 250;
const FOLLOWING_ROWS = 500;

type HostedPage<T> = PageResult<T> & { status?: number; error: { message: string; code?: string } | null };

export function readHostedCataloguePages<T extends { id?: unknown }>(
  read: (afterId: string, limit: number, count: boolean) => PromiseLike<HostedPage<T>>,
  report: (completed: number, total: number | null) => void,
  hasSession: () => boolean,
): Promise<PagedRead<T>> {
  const epoch = sessionEpoch();
  let maxPage = FOLLOWING_ROWS;
  return readCataloguePages<T>(async (afterId, remaining) => {
    let limit = Math.min(remaining, afterId ? maxPage : OPENING_ROWS);
    let count = !afterId;
    let failure: Error | undefined;
    try {
      return await retryDataRead(async () => {
        const result = await read(afterId, limit, count);
        if (result.error) {
          if (result.error.code === "57014") {
            // Retry this cursor, without repeating the optional full count.
            // The hard ceiling and the final empty-page probe still apply.
            limit = Math.min(limit, Math.max(50, Math.floor(limit / 2)));
            maxPage = Math.min(maxPage, limit);
            count = false;
          }
          failure = Object.assign(new Error(result.error.message), result.error, { status: result.status });
          throw failure;
        }
        if (result.data && result.data.length > limit)
          throw new Error("Product catalogue pagination returned an invalid page.");
        return result;
      }, () => isCurrentEpoch(epoch) && hasSession());
    } catch (error) {
      // Keep session changes and thrown exceptions out of the snapshot fallback.
      if (!failure || failure !== error || !isCurrentEpoch(epoch) || !hasSession()) throw error;
      return { data: null, error: failure };
    }
  }, report, { pageSize: FOLLOWING_ROWS });
}
