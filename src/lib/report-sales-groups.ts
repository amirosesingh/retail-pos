// sales.store_id is text. Only literal, URL-safe IDs use PostgREST's list
// syntax. Keep unusual legacy values on the original equality path.
const groupLimit = 32;
const simple = (id: string) => typeof id === "string" && /^[A-Za-z0-9_-]{1,36}$/.test(id);
export function canGroupReportStores(ids: readonly string[]) {
  return ids.length > 1 && ids.length <= groupLimit && ids.every(simple);
}

export function reportSalesGroups(ids: string[], web: boolean): string[][] {
  if (!web) return ids.map(id => [id]);
  const groups: string[][] = [];
  let batch: string[] = [];
  for (const id of ids) {
    if (!simple(id)) {
      groups.push([id]);
      batch = [];
      continue;
    }
    if (!batch.length || batch.length === groupLimit) {
      batch = [];
      groups.push(batch);
    }
    batch.push(id);
  }
  return groups;
}

/** Keep SQL/IPC sequential. Web reads at most two groups concurrently.
 * Finish each cursor chain independently and preserve the caller's order. */
export async function readReportGroups<T>(
  ids: string[], web: boolean, signal: AbortSignal,
  read: (group: string[], check: () => void) => Promise<T[]>,
): Promise<T[]> {
  const groups = reportSalesGroups(ids, web);
  const results: T[][] = [];
  let stopped = false;
  const check = () => {
    if (stopped || signal.aborted) throw new Error("Report read cancelled");
  };
  const width = web ? 2 : 1;
  try {
    for (let i = 0; i < groups.length; i += width) {
      const pages = await Promise.all(groups.slice(i, i + width).map(async group => {
        check();
        const rows = await read(group, check);
        check();
        return rows;
      }));
      results.push(...pages);
    }
    return results.flat();
  } finally { stopped = true; }
}
