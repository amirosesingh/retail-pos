import { useAuth } from "@/lib/pos-auth";
import { useVisibility } from "@/lib/ui-visibility";

/** A general inventory cost grant alone does not grant transfer valuation access. */
export function useStockTableCosts() {
  const { isAdmin, can } = useAuth();
  const { visible } = useVisibility();
  return isAdmin && can("can_view_cost_margin") && visible("inventory.costColumns");
}
