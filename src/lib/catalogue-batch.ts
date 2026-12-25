import type { PageResult } from "./paged-read";
import { INITIAL_COST, VERIFIED_RECEIVING_CATALOGUE } from "./product-projection";

type QueryError = { code?: string; message: string };
type PageRead<T> = (after: string, limit: number, count: boolean, through?: string) => PromiseLike<T>;
type BatchResponse = { data: unknown; error: QueryError | null; status?: number };
type CataloguePage<T> = PageResult<T> & { error: QueryError | null; status?: number };

function hasProjection(row: unknown): boolean {
  if (!row || typeof row !== "object") return false;
  const data = row as Record<string, unknown>;
  const stores = data[VERIFIED_RECEIVING_CATALOGUE];
  const cost = data[INITIAL_COST];
  return typeof data.id === "string" && Array.isArray(stores) &&
    stores.every(id => typeof id === "string") &&
    (cost === null || (typeof cost === "object" && !Array.isArray(cost)));
}

/** Choose one projection per catalogue. Never switch readers after accepting a
 * page, or translate an interrupted or unauthorized read into a missing RPC. */
export function createCataloguePageReader<T>(
  batch: PageRead<BatchResponse> | null,
  original: PageRead<CataloguePage<T>>,
): PageRead<CataloguePage<T>> {
  let accepted = false;
  return async (after, limit, count, through) => {
    if (!batch) return original(after, limit, count, through);
    const { data, error, status } = await batch(after, limit, count, through);
    if (error) {
      if (!after && !accepted && error.code === "PGRST202" &&
          /\bpublic\.pos_catalogue_page\b/i.test(error.message)) {
        batch = null;
        return original(after, limit, count, through);
      }
      return { error, status, data: null };
    }
    const page = data as { rows?: unknown; count?: unknown } | null;
    const total = page?.count;
    if (!Array.isArray(page?.rows) || page.rows.length > limit || !page.rows.every(hasProjection) ||
        (count ? typeof total !== "number" || !Number.isSafeInteger(total) || total < page.rows.length ||
          (total > 0 && !page.rows.length) : total !== null)) {
      throw new Error("Product catalogue returned an invalid batch.");
    }
    accepted = true;
    return { data: page.rows as T[], count: typeof total === "number" ? total : null, error: null, status };
  };
}
