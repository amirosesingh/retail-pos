import { MAX_ROWS, readAllPages, type PageResult, type PagedRead } from "./paged-read";
import { sessionEpoch } from "./session-epoch";

const groupSize = 80;

// Stay below both the URL limit for UUID filters and the 100-shop hourly
// contract. Inputs are already canonical and unique. Never drop the scope
// to shorten a URL. Each feed keeps just one group of pages in flight.
export function* homeShopGroups(ids: string[], size = groupSize) {
  const epoch = sessionEpoch();
  for (let i = 0; i < ids.length; i += size) {
    if (sessionEpoch() !== epoch) throw new Error("Your session changed. Open the report again.");
    yield ids.slice(i, i + size);
  }
  if (sessionEpoch() !== epoch) throw new Error("Your session changed. Open the report again.");
}

export async function readShopPages<T>(
  ids: string[] | null,
  build: (group: string[] | null, start: number, end: number, count: boolean) => PromiseLike<PageResult<T>>,
  options: { exactCount?: boolean; groupSize?: number } = {},
): Promise<PagedRead<T>> {
  if (ids?.length === 0) return { data: [], error: null, total: 0, capped: false };
  const size = Math.max(1, Math.min(groupSize, options.groupSize ?? groupSize));
  if (!ids || ids.length <= size)
    return readAllPages((start, end, count) => build(ids, start, end, count), { exactCount: options.exactCount });
  const rows: T[] = [];
  for (const group of homeShopGroups(ids, size)) {
    const result = await readAllPages((start, end, count) => build(group, start, end, count),
      { maxRows: MAX_ROWS - rows.length, exactCount: options.exactCount });
    if (result.error) return { ...result, data: null };
    if (result.capped || rows.length + (result.data?.length ?? 0) > MAX_ROWS)
      return { data: null, error: null, total: null, capped: true };
    if (result.total !== null && result.total !== result.data?.length)
      return { data: null, error: { message: "Shop totals changed during the read. Please retry." }, total: null, capped: false };
    for (const row of result.data ?? []) rows.push(row);
  }
  return { data: rows, error: null, total: rows.length, capped: false };
}
