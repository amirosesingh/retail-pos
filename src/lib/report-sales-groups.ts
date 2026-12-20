// Keep the PostgREST filter small even when a management account has hundreds
// of branches. Legacy IDs retain their existing single-branch equality read.
const groupLimit = 32;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function canGroupReportStores(ids: readonly string[]) {
  return ids.length > 1 && ids.length <= groupLimit && ids.every(id => uuid.test(id));
}
export function reportSalesGroups(ids: string[], web: boolean): string[][] {
  if (!web || !ids.every(id => uuid.test(id))) return ids.map(id => [id]);
  const groups: string[][] = [];
  for (let i = 0; i < ids.length; i += groupLimit) groups.push(ids.slice(i, i + groupLimit));
  return groups;
}
