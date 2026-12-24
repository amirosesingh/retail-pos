export type ClearanceTerm = {
  index: number;
  sku: string;
  base: number;
  limit: number;
  campaign: string;
  revision: string;
  chosen?: number;
};
export type ClearanceBreach = { index: number; limit: number; percent: number };
export function clearanceBreaches(
  snapshot: unknown,
  terms: ClearanceTerm[],
): ClearanceBreach[] | null;
export function clearanceApprovalPercent(
  snapshot: unknown,
  serializedTerms: unknown,
  requestedAmount?: unknown,
): number | null;
