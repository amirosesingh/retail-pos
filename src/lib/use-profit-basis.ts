import { useState } from "react";
import { DEFAULT_PROFIT_BASIS, type ProfitBasis } from "./profit-report";

export function useProfitBasis() {
  const [basis, setBasis] = useState<ProfitBasis>(DEFAULT_PROFIT_BASIS);
  return { basis, setBasis };
}
