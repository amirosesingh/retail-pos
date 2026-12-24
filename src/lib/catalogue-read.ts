import { retryDataRead } from "./read-retry";
import { isCurrentEpoch, sessionEpoch } from "./session-epoch";
import { MAX_ROWS, PAGE, type PagedRead, type PageResult } from "./paged-read";

// PostgreSQL UUIDs sort in byte order. Split only after a counted first page
// establishes that the hosted catalogue is large enough to benefit.
const MIDPOINT = "80000000-0000-4000-8000-000000000000";
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Walk immutable product IDs. A count never substitutes for an end probe. */
export async function readCataloguePages<T extends { id?: unknown }>(
  read: (afterId: string, limit: number, throughId?: string) => PromiseLike<PageResult<T>>,
  report: (completed: number, total: number | null) => void,
  options: { pageSize?: number; maxRows?: number; parallelRanges?: boolean } = {},
): Promise<PagedRead<T>> {
  const size = options.pageSize ?? PAGE;
  const ceiling = options.maxRows ?? MAX_ROWS;
  const rows: T[] = [];
  const upper: T[] = [];
  let failure: PagedRead<T> | undefined;
  const invalid = (message: string): PagedRead<T> => ({ data: null, error: { message }, total: null, capped: false });

  async function walk(target: T[], afterId: string, throughId?: string): Promise<void> {
    while (!failure) {
      // At capacity, probe one more ID to distinguish an exact fit.
      const limit = Math.min(size, ceiling - rows.length - upper.length || 1);
      const result = await read(afterId, limit, throughId);
      if (failure) return;
      if (result.error) {
        failure = { data: null, error: result.error, total: null, capped: false };
        return;
      }
      const page = result.data;
      if (!Array.isArray(page) || page.length > limit) {
        failure = invalid("Product catalogue pagination returned an invalid page.");
        return;
      }
      const opening = !afterId;
      if (opening && result.count != null && result.count > ceiling) {
        failure = { data: null, error: null, total: result.count, capped: true };
        return;
      }
      // Providers may enforce smaller limits. Only an empty page ends a range.
      if (!page.length) return;
      for (const row of page) {
        const id = row?.id;
        if (typeof id !== "string" || id <= afterId || (throughId && id > throughId)) {
          failure = invalid("Product catalogue pagination returned an invalid ID cursor.");
          return;
        }
        afterId = id;
      }
      // A sibling page can consume capacity while this request is in flight.
      if (rows.length + upper.length + page.length > ceiling) {
        failure = { data: throughId || target === upper ? null : rows, error: null, total: null, capped: true };
        return;
      }
      target.push(...page);
      report(rows.length + upper.length, null);
      if (opening && options.parallelRanges && (result.count ?? 0) >= 1000 &&
          UUID.test(afterId) && afterId < MIDPOINT) {
        // Disjoint (cursor, midpoint] and (midpoint, +infinity). No offsets,
        // mutable sort keys, or additional counts. Never publish one half.
        await Promise.all([walk(rows, afterId, MIDPOINT), walk(upper, MIDPOINT)]);
        return;
      }
    }
  }
  try {
    await walk(rows, "");
  } catch (error) {
    failure = invalid("Product catalogue read interrupted.");
    throw error;
  }
  if (failure) return failure;
  const data = upper.length ? rows.concat(upper) : rows;
  return { data, error: null, total: data.length, capped: false };
}

// The opening read also counts the visible catalogue. Keep its cost and
// receiving lookups smaller while login is reading the other workspace data.
const OPENING_ROWS = 250;
const FOLLOWING_ROWS = 500;

type HostedPage<T> = PageResult<T> & { status?: number; error: { message: string; code?: string } | null };

export function readHostedCataloguePages<T extends { id?: unknown }>(
  read: (afterId: string, limit: number, count: boolean, throughId?: string) => PromiseLike<HostedPage<T>>,
  report: (completed: number, total: number | null) => void,
  hasSession: () => boolean,
  options: { parallelRanges?: boolean } = {},
): Promise<PagedRead<T>> {
  const epoch = sessionEpoch();
  let maxPage = FOLLOWING_ROWS;
  return readCataloguePages<T>(async (afterId, remaining, throughId) => {
    let limit = Math.min(remaining, afterId ? maxPage : OPENING_ROWS);
    let count = !afterId;
    let failure: Error | undefined;
    try {
      return await retryDataRead(async () => {
        const result = throughId ? await read(afterId, limit, count, throughId) : await read(afterId, limit, count);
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
  }, report, { pageSize: FOLLOWING_ROWS, parallelRanges: options.parallelRanges });
}
