import { retryDataRead } from "./read-retry";
import { isCurrentEpoch, sessionEpoch } from "./session-epoch";
import { MAX_ROWS, PAGE, type PagedRead, type PageResult } from "./paged-read";

// PostgreSQL UUIDs sort in byte order. Split only after a counted first page
// establishes that the hosted catalogue is large enough to benefit.
const MIDPOINT = "80000000-0000-4000-8000-000000000000";
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Walk immutable product IDs. A count never substitutes for an end probe. */
type PageOptions = { pageSize?: number; maxRows?: number; parallelRanges?: boolean };
type CursorRead<T> = (afterId: string, limit: number, throughId?: string) => PromiseLike<PageResult<T>>;
type Progress = (completed: number, total: number | null) => void;

export function readCataloguePages<T extends { id?: unknown }>(
  read: CursorRead<T>, report: Progress, options: PageOptions = {},
): Promise<PagedRead<T>> {
  return collectPages(read, report, options, page => page);
}

async function collectPages<T extends { id?: unknown }, R>(
  read: CursorRead<T>, report: Progress, options: PageOptions, project: (page: T[]) => R[],
): Promise<PagedRead<R>> {
  const size = options.pageSize ?? PAGE;
  const ceiling = options.maxRows ?? MAX_ROWS;
  const rows: R[] = [];
  const upper: R[] = [];
  let failure: PagedRead<R> | undefined;
  const invalid = (message: string): PagedRead<R> => ({ data: null, error: { message }, total: null, capped: false });

  async function walk(target: R[], afterId: string, throughId?: string): Promise<void> {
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
      // Convert a validated window once. The full workspace still waits for
      // both end probes and keeps the original cursor order across ranges.
      const converted = project(page);
      if (converted.length !== page.length) throw new Error("Incomplete product page.");
      target.push(...converted);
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

/** The SQL bridge supplies one atomic snapshot. Let the renderer handle input
 * between slices without exposing a half-verified terminal snapshot. */
export async function convertLocalCatalogue<T, R>(rows: readonly T[], convert: (row: T) => R): Promise<R[]> {
  const epoch = sessionEpoch();
  const converted: R[] = [];
  let start = performance.now();
  for (let i = 0; i < rows.length; i++) {
    if (i && i % 64 === 0 && (i % 2048 === 0 || performance.now() - start >= 8)) {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      if (!isCurrentEpoch(epoch)) throw new DOMException("Local catalogue superseded.", "AbortError");
      start = performance.now();
    }
    converted.push(convert(rows[i]));
  }
  return converted;
}

type HostedPage<T> = PageResult<T> & { status?: number; error: { message: string; code?: string } | null };

type HostedRead<T> = (afterId: string, limit: number, count: boolean, throughId?: string) => PromiseLike<HostedPage<T>>;

export function readHostedCataloguePages<T extends { id?: unknown }>(
  read: HostedRead<T>, report: Progress, hasSession: () => boolean, options: { parallelRanges?: boolean } = {},
): Promise<PagedRead<T>> {
  return projectHostedCataloguePages(read, report, hasSession, page => page, options);
}

export function projectHostedCataloguePages<T extends { id?: unknown }, R>(
  read: HostedRead<T>, report: Progress, hasSession: () => boolean,
  project: (page: T[]) => R[], options: { parallelRanges?: boolean } = {},
): Promise<PagedRead<R>> {
  const epoch = sessionEpoch();
  let maxPage = FOLLOWING_ROWS;
  return collectPages<T, R>(async (afterId, remaining, throughId) => {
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
            // A timeout on the optional count alone is not evidence that the
            // ordinary uncounted pages need to use smaller limits.
            if (!count) maxPage = Math.min(maxPage, limit);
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
  }, report, { pageSize: FOLLOWING_ROWS, parallelRanges: options.parallelRanges }, page => {
    if (!isCurrentEpoch(epoch) || !hasSession()) throw new DOMException("Catalogue read superseded.", "AbortError");
    return project(page);
  });
}
