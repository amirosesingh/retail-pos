type ProjectionError = { message: string; code?: string } | null;
export const VERIFIED_RECEIVING_CATALOGUE = "verified_receiving_catalogue_store_ids";
export const INITIAL_COST = "initial_purchase_cost";
const OPTIONAL_COLUMNS = ["catalogue_store_ids", VERIFIED_RECEIVING_CATALOGUE, INITIAL_COST];

function missingProjection(error: ProjectionError): string | undefined {
  if (!error) return;
  const match = error.code === "42703"
    ? /^column\s+(?:(?:public\.)?products\.)?["']?(\w+)["']?\s+does not exist\b/i.exec(error.message)
    : error.code === "PGRST204"
      ? /^Could not find the '(\w+)' column of 'products' in the schema cache/i.exec(error.message)
      : null;
  const name = match?.[1]?.toLowerCase();
  return name && OPTIONAL_COLUMNS.includes(name) ? name : undefined;
}

/** Capability is local to this read, so switching databases or applying a migration cannot leave a stale global override. */
export function createProductProjectionReader(initialColumns: string) {
  let columns = initialColumns;
  return async <T extends { error: ProjectionError }>(read: (columns: string) => PromiseLike<T>): Promise<T> => {
    for (;;) {
      const requested = columns;
      const result = await read(requested);
      const missing = missingProjection(result.error);
      if (!missing || !requested.split(",").some(column => column.trim() === missing)) return result;
      // A concurrent reader can also discover a missing column. Only remove
      // fields from the current projection so its discovery survives our retry.
      columns = columns.split(",").filter(column => column.trim() !== missing).join(",");
    }
  };
}
