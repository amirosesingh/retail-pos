import type { Sale } from "@/core/types/pos-types";
import { sameBranchId } from "./branch-id";
import { sameRecordId, uniqueSales } from "./sale-identity";

export function saleHintId(table: string, row: Record<string, unknown>): string | null {
  const key = table === "sales" ? row.id
    : table === "sale_items" || table === "payment_transactions" ? row.sale_id : null;
  return typeof key === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(key)
    ? key.toLowerCase() : null;
}

/** A hint is never proof of a bill. Use the same canonical graph and branch
 * checks as bill history. Unknown hints, removals and date changes need the
 * complete recent window because an older bill may now enter it. */
export async function recentSalesAfterHint(
  hints: (string | null)[], branch: string, before: Sale[],
  exact: (id: string) => Promise<Sale[]>, full: () => Promise<Sale[]>, current: () => boolean,
) {
  const check = () => { if (!current()) throw new Error("Receipt refresh superseded."); };
  check();
  const id = hints[0];
  if (branch && id && hints.every(key => key === id) && saleHintId("sales", { id })) {
    const rows = await exact(id);
    check();
    if (rows.length > 1 || rows.some(row => !sameRecordId(row.id,id) || !sameBranchId(row.storeId,branch)))
      throw new Error("The receipt did not match the requested sale and branch.");
    const existing = before.find(sale => sameRecordId(sale.id,id));
    if (rows.length === 1 && (!existing || (existing.createdAt === rows[0].createdAt &&
        sameBranchId(existing.storeId,branch)))) return { targeted: true, rows };
  }
  const rows = await full();
  check();
  if (rows.some(row => !sameBranchId(row.storeId,branch)))
    throw new Error("The receipt list did not match the requested branch.");
  return { targeted: false, rows };
}

export function verifiedReceiptWindow(previous: Sale[], rows: Sale[], targeted: boolean): Sale[] {
  if (!targeted) return rows;
  return uniqueSales([...previous, ...rows])
    .sort((a,b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
    .slice(0, 500);
}
