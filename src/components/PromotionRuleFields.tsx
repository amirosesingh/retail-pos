import { SlidersHorizontal } from "lucide-react";
import { useAuth } from "@/lib/pos-auth";
import { usePos } from "@/lib/pos-store";
import { usePersonalAppearance } from "@/lib/personal-appearance";
import { tableColumnHidden } from "@/lib/table-column-policy";
import { Button } from "./ui/button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuCheckboxItem,
  DropdownMenuLabel,
} from "./ui/dropdown-menu";

// Keep the original display settings and staff permissions when switching from
// table columns to a list. Name and actions were always fixed.
const tableId = "routes/promotions.native#1";
const fields = { type: 1, configuration: 2, dates: 3, status: 4 } as const;
const labels = {
  type: "Type",
  configuration: "Offer details",
  dates: "Dates",
  status: "Status and switch",
};

export function usePromotionRuleFields() {
  const { state } = usePos();
  const { user, isAdmin } = useAuth();
  const { profile, editable, update } = usePersonalAppearance();
  const personal = profile.tableViews[tableId] ?? [];
  const role = isAdmin ? "admin" : (user?.metaRole ?? user?.role ?? null);
  const allowed = (column: number) =>
    !tableColumnHidden(
      state.settings.visibility?.hidden ?? {},
      tableId,
      column,
      role,
      user?.staffId ?? null,
      user?.permissions,
    );
  const visible = (column: number) => allowed(column) && !personal.includes(column);
  const options = (Object.keys(fields) as (keyof typeof fields)[]).filter((key) =>
    allowed(fields[key]),
  );
  const controls =
    editable && options.length > 0 ? (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Choose visible rule details"
            title="Choose visible rule details"
          >
            <SlidersHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuLabel>Show in each rule</DropdownMenuLabel>
          {options.map((key) => {
            const column = fields[key];
            return (
              <DropdownMenuCheckboxItem
                key={key}
                checked={visible(column)}
                onSelect={(event) => event.preventDefault()}
                onCheckedChange={(checked) =>
                  update({
                    tableViews: {
                      ...profile.tableViews,
                      [tableId]: checked
                        ? personal.filter((value) => value !== column)
                        : [...personal, column],
                    },
                  })
                }
              >
                {labels[key]}
              </DropdownMenuCheckboxItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>
    ) : null;
  return {
    controls,
    type: visible(fields.type),
    configuration: visible(fields.configuration),
    dates: visible(fields.dates),
    status: visible(fields.status),
  };
}
