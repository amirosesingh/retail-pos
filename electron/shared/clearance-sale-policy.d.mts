import type { ClearanceTerm } from "./clearance-approval.mjs";
import type { ClearanceBill } from "./clearance-receipt.mjs";
export function assessClearanceSale(
  sale: unknown,
  items: unknown[],
  context: unknown,
  choices?: { index: number; campaignId: string; revision: string; percent: number }[],
  now?: number,
  roundingVersion?: 1 | 2,
): { bill?: ClearanceBill; terms: ClearanceTerm[]; required: number };
