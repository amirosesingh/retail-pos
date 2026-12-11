export function roundConfiguredTotal(
  total: number,
  unit: number,
  direction: string,
): { total: number; adjustment: number };
export function settleRoundedTotal(
  total: number,
  raw: unknown,
  method: unknown,
): { total: number; adjustment: number };
