import { Link } from "@tanstack/react-router";
import { openCustomerDisplay } from "@/lib/customer-display";
import { useAuth } from "@/lib/pos-auth";
import { useVisibility } from "@/lib/ui-visibility";
import { navGroups } from "./nav-config";

export function SellingShortcuts({ checkout = false }: { checkout?: boolean }) {
  const { can, isAdmin } = useAuth();
  const { visible, visibleRoute } = useVisibility();
  const items = (navGroups.find((group) => group.id === "register")?.items ?? []).filter(
    (item) =>
      item.to !== "/" &&
      (!checkout || item.to === "/receipts" || (item.to === "/display" && visible("register.customerDisplay"))) &&
      visibleRoute(item.to) &&
      (!item.flag || can(item.flag)) &&
      (!item.adminOnly || !!item.flag || isAdmin),
  );
  if (!items.length) return null;
  return (
    <nav
      aria-label="Selling tools"
      className="selling-shortcuts min-w-0 shrink-0 border-b border-border bg-background px-3 py-2"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1">
      {items.map((item) => (
        <Link
          key={item.to}
          to={item.to}
          onClick={checkout && item.to === "/display" ? event => {
            // Keep the current bill mounted while the second screen is open.
            event.preventDefault();
            openCustomerDisplay();
          } : undefined}
          className="inline-flex whitespace-nowrap items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <item.icon className="size-4" aria-hidden="true" />
          {item.label}
        </Link>
      ))}
      </div>
    </nav>
  );
}
