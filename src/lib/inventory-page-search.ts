export function matchesInventorySearch(query: string, ...values: (string | undefined)[]) {
  if (!query.trim()) return true;
  const text = values.join(" ").toLowerCase();
  return query.trim().toLowerCase().split(/\s+/).every(term => text.includes(term));
}
