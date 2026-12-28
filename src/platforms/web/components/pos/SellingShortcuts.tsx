import { Link } from "@tanstack/react-router";
import { ChevronDown, LayoutGrid } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { openCustomerDisplay } from "@/lib/customer-display";
import { useAuth } from "@/lib/pos-auth";
import { useVisibility } from "@/lib/ui-visibility";
import { navGroups } from "./nav-config";

type Placement = "workspace" | "lookup" | "actions";

export function SellingShortcuts({ placement = "workspace" }: { placement?: Placement }) {
  const { can, isAdmin } = useAuth();
  const { visible, visibleRoute } = useVisibility();
  const items = (navGroups.find((group) => group.id === "register")?.items ?? []).filter(
    (item) =>
      item.to !== "/" &&
      (placement === "workspace" ||
        (placement === "lookup" && item.to === "/receipts") ||
        (placement === "actions" && item.to === "/display" && visible("register.customerDisplay"))) &&
      visibleRoute(item.to) &&
      (!item.flag || can(item.flag)) &&
      (!item.adminOnly || !!item.flag || isAdmin),
  );
  if (!items.length) return null;
  if (placement === "actions") {
    const display = items[0];
    // Open the second screen without navigating away from an active ticket.
    return (
      <DropdownMenuItem onSelect={() => { openCustomerDisplay(); }}>
        <display.icon aria-hidden="true" /> {display.label}
      </DropdownMenuItem>
    );
  }
  if (placement === "lookup") {
    return (
      <div className="selling-register-links">
        {items.map(item => (
          <Tooltip key={item.to}>
            <TooltipTrigger asChild>
              <Link to={item.to} aria-label={item.label}>
                <item.icon aria-hidden="true" />
              </Link>
            </TooltipTrigger>
            <TooltipContent side="bottom">{item.label}</TooltipContent>
          </Tooltip>
        ))}
      </div>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="selling-tool-trigger">
          <LayoutGrid aria-hidden="true" className="size-4" />
          Selling tools
          <ChevronDown aria-hidden="true" className="size-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={8} collisionPadding={10}
        aria-label="Selling tools" className="selling-tools-menu">
        {items.map(item => (
          <DropdownMenuItem key={item.to} asChild>
            <Link to={item.to} aria-label={item.label}>
              <span className="rounded-xl bg-primary/10 p-2 text-primary">
                <item.icon aria-hidden="true" className="size-5" />
              </span>
              <span className="min-w-0">
                <span className="block font-semibold">{item.label}</span>
                <span className="block text-xs text-muted-foreground">{item.blurb}</span>
              </span>
            </Link>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
