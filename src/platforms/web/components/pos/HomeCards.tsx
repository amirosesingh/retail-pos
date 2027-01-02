import { IdentifiedInput } from "@/components/ui/identified-field";
import { Children, isValidElement, useState, type ReactNode } from "react";
import {
  Pin,
  PinOff,
  SlidersHorizontal,
  PanelTopClose,
  PanelTopOpen,
  Wallet,
  ReceiptText,
  Boxes,
  Package,
  Layers,
  BadgePercent,
  TrendingUp,
  Store as ShopIcon,
  ChartLine,
  Percent,
  ShoppingBasket,
  CalendarDays,
  CalendarRange,
  ChevronDown,
  ShoppingCart,
  Banknote,
  TriangleAlert,
} from "lucide-react";
import { SwipeRow } from "./SwipeRow";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogTrigger,
} from "@/components/ui/dialog";
import { useAuth } from "@/lib/pos-auth";
import { pageDataScope } from "@/lib/page-data-cache";
import { homeStores, storeGroups } from "@/lib/home-trading";
import type { Store } from "@/core/types/pos-types";

function useOrder(name: string) {
  const { user } = useAuth();
  const key = JSON.stringify(["home-options", pageDataScope(user), name]);
  const [draft, set] = useState<{ key: string; hidden: string[]; pins: string[] } | null>(null);
  const current = () => {
    if (draft?.key === key) return draft;
    try {
      const saved = JSON.parse(sessionStorage.getItem(key) ?? "null");
      if (Array.isArray(saved?.hidden) && Array.isArray(saved?.pins))
        return { key, pins: saved.pins as string[], hidden: saved.hidden as string[] };
    } catch {
      /* A blocked browser store still permits in-memory choices. */
    }
    return { key, hidden: [] as string[], pins: [] as string[] };
  };
  const { pins, hidden } = current();
  function save(pins: string[], hidden: string[]) {
    const next = { key, pins, hidden };
    set(next);
    try {
      sessionStorage.setItem(key, JSON.stringify({ pins, hidden }));
    } catch {
      /* Keep the current view usable. */
    }
  }
  const toggle = (list: string[], id: string) =>
    list.includes(id) ? list.filter((i) => i !== id) : [id, ...list];
  return {
    hidden,
    pins,
    pin: (id: string) =>
      save(
        toggle(pins, id),
        hidden.filter((i) => i !== id),
      ),
    hide: (id: string) => save(pins, toggle(hidden, id)),
    reset: () => save([], []),
    rank: (id: string) => (pins.includes(id) ? pins.indexOf(id) : pins.length),
  };
}
function tileIcon(title: string) {
  if (/profit|retail value/i.test(title)) return TrendingUp;
  if (/total unit cost/i.test(title)) return Banknote;
  if (/purchase cost/i.test(title)) return ShoppingCart;
  if (/stock alerts/i.test(title)) return TriangleAlert;
  if (/on-hand/i.test(title)) return Layers;
  if (/margin/i.test(title)) return Percent;
  if (/catalogue|products/i.test(title)) return Boxes;
  if (/inventory|units|alerts/i.test(title)) return Layers;
  if (/cost|cogs/i.test(title)) return Package;
  if (/bills|refunds/i.test(title)) return ReceiptText;
  if (/avg \/ day/i.test(title)) return CalendarDays;
  if (/avg \/ month/i.test(title)) return CalendarRange;
  if (/avg|average|basket/i.test(title)) return ShoppingBasket;
  if (/net sales|net revenue/i.test(title)) return ChartLine;
  if (/given away/i.test(title)) return BadgePercent;
  return Wallet;
}
const captions: Record<string, string> = {
  "Revenue summary": "Today’s sales",
  "Selected-period shop totals": "Sales summary",
  "Business totals": "Business summary",
  "Shop summaries": "Sales by shop",
  "Cluster collections": "Sales by cluster",
};
export function HomeCards({
  label,
  children,
  location = false,
  description,
  detail,
  onDetail,
}: {
  label: string;
  children: ReactNode;
  location?: boolean;
  description?: string;
  detail?: (id: string) => ReactNode;
  onDetail?: (id: string) => void;
}) {
  const [expanded, expand] = useState<string | null>(null);
  const order = useOrder(label);
  const folded = order.hidden.includes("$summary");
  const heading = label === "Current stock by shop" ? "Inventory position" : (captions[label] ?? label);
  const cards = Children.toArray(children)
    .flatMap((node, index) => {
      if (
        !isValidElement<{
          label?: string;
          "aria-label"?: string;
          "data-home-id"?: string;
          info?: ReactNode;
        }>(node)
      )
        return [];
      const title = node.props.label ?? node.props["aria-label"] ?? "Card " + (index + 1);
      const item = node.props["data-home-id"] ?? title;
      const extra = node.props["data-home-id"] && detail ? true : detail?.(item);
      return [{ node, title, id: String(node.key ?? title), item, info: node.props.info, extra }];
    })
    .sort((a, b) => {
      const pinned = order.rank(a.id) - order.rank(b.id);
      if (pinned || !label.startsWith("Stock · ")) return pinned;
      const stockOrder = ["Products and categories", "On-hand units", "Total unit cost value",
        "Retail value", "Purchase cost value", "Stock alerts", "Potential profit"];
      return stockOrder.indexOf(a.title) - stockOrder.indexOf(b.title);
    });
  if (!cards.length) return null;
  const shown = cards.filter((card) => !order.hidden.includes(card.id));
  const chosen = !folded && shown.find((card) => card.id === expanded && (card.info || card.extra));
  return (
    <section className="home-summary min-w-0" aria-label={label}>
      <div className="flex items-center gap-1">
        <div className="mr-auto min-w-0">
          <h2 className="home-section-heading">{heading}</h2>
          {description && <p className="text-xs text-muted-foreground">{description}</p>}
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="rounded-full px-2 text-xs text-muted-foreground"
          aria-label={(folded ? "Show summary" : "Hide summary") + " · " + heading}
          aria-expanded={!folded}
          onClick={() => order.hide("$summary")}
        >
          {folded ? <PanelTopOpen /> : <PanelTopClose />}
          <span className="hidden sm:inline">{folded ? "Show summary" : "Hide summary"}</span>
        </Button>
        <Dialog>
          <DialogTrigger asChild>
            <Button
              size="icon"
              variant="ghost"
              title={"Choose cards · " + heading}
              className="size-9 rounded-full text-muted-foreground"
            >
              <SlidersHorizontal className="size-4" />
              <span className="sr-only">Choose cards</span>
            </Button>
          </DialogTrigger>
          <DialogContent className="max-w-md overflow-y-auto rounded-2xl">
            <DialogHeader>
              <DialogTitle>Choose cards · {heading}</DialogTitle>
              <DialogDescription>
                Choose visible cards and pin the most important ones first on this device.
              </DialogDescription>
            </DialogHeader>
            <div className="divide-y">
              {cards.map(({ id, title }) => (
                <div key={id} className="flex items-center gap-3">
                  <label className="flex min-h-11 flex-1 items-center gap-2 text-sm">
                    <Switch
                      aria-label={title}
                      checked={!order.hidden.includes(id)}
                      onCheckedChange={() => order.hide(id)}
                    />
                    {title}
                  </label>
                  <PinButton
                    name={title}
                    pinned={order.pins.includes(id)}
                    onClick={() => order.pin(id)}
                  />
                </div>
              ))}
            </div>
            <Button variant="outline" onClick={order.reset}>
              Restore all cards
            </Button>
          </DialogContent>
        </Dialog>
      </div>
      {folded ? null : shown.length ? (
        <SwipeRow snap fitCards={location ? "locations" : "summary"} className="home-summary-row" label={label + " cards"}>
          {shown.map(({ node, id, title, item, info, extra }) => {
            const Icon = label === "Cluster collections" ? Layers : location ? ShopIcon : tileIcon(title);
            return (
              <div
                className="home-tile"
                data-trading-card={(!label.startsWith("Stock · ") && label !== "Shop summaries" && label !== "Current stock by shop") || undefined}
                data-location={location || undefined}
                data-tone={
                  location
                    ? "shop"
                    : /on-hand|stock alerts/i.test(title)
                      ? "stock"
                    : /profit|margin|retail value/i.test(title)
                      ? "profit"
                      : /collected/i.test(title)
                        ? "primary"
                        : "plain"
                }
                key={id}
              >
                <Icon aria-hidden="true" className="home-tile-icon" />
                {node}
                {(info || extra) && (
                  <button
                    type="button"
                    className="home-detail-toggle"
                    aria-label={"Details · " + title}
                    aria-expanded={id === expanded}
                    onClick={() => {
                      if (id !== expanded && extra) onDetail?.(item);
                      expand(id === expanded ? null : id);
                    }}
                  />
                )}
                {location && (
                  <div className="home-pin">
                    <PinButton
                      name={title}
                      pinned={order.pins.includes(id)}
                      onClick={() => order.pin(id)}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </SwipeRow>
      ) : (
        <Button variant="outline" onClick={order.reset}>
          Show all cards
        </Button>
      )}
      {chosen && (
        <section className="home-card-detail" aria-label={chosen.title + " details"}>
          <div className="flex items-center justify-between gap-3">
            <h3 className="min-w-0 break-words text-sm font-semibold">{chosen.title}</h3>
            <Button variant="ghost" className="rounded-full" size="sm" onClick={() => expand(null)}>
              Close details
            </Button>
          </div>
          {chosen.info}
          {chosen.extra === true ? detail?.(chosen.item) : chosen.extra}
        </section>
      )}
    </section>
  );
}
function PinButton({
  name,
  pinned,
  onClick,
}: {
  name: string;
  pinned: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      size="icon"
      variant="ghost"
      className="size-9 shrink-0 rounded-full"
      aria-label={(pinned ? "Unpin " : "Pin ") + name}
      aria-pressed={pinned}
      onClick={onClick}
    >
      {pinned ? <PinOff className="size-4 text-primary" /> : <Pin className="size-4" />}
    </Button>
  );
}
export function HomeLocations({
  stores,
  picked,
  onChange,
}: {
  stores: Store[];
  picked: string[];
  onChange: (ids: string[]) => void;
}) {
  const order = useOrder("Locations");
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(false);
  if (stores.length < 2 && !picked.length) return null;
  const groups = storeGroups(stores);
  const active = homeStores(stores, picked);
  const choices = [
    ...groups.map((group) => ({
      id: "group-" + group.id,
      name: group.label,
      list: group.stores,
      group: true,
    })),
    ...stores.map((store) => ({
      id: "shop-" + store.id,
      name: store.name,
      list: [store],
      group: false,
    })),
  ].sort((a, b) => order.rank(a.id) - order.rank(b.id));
  const matching = choices.filter((c) =>
    [c.name, ...c.list.map((s) => s.code)]
      .join(" ")
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  );
  const label = !picked.length
    ? "All shops"
    : active.length === 1
      ? active[0]!.name
      : active.length + " shops";
  const count = active.length + " of " + stores.length + " shops";
  return (
    <section
      className="home-locations flex min-w-0 max-w-full flex-wrap items-center gap-2"
      aria-label="Locations"
    >
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setSearch("");
        }}
      >
        <DialogTrigger asChild>
          <Button
            variant="outline"
            size="sm"
            className="min-w-0 max-w-full rounded-full"
            aria-label={"Shops and clusters · " + label}
            title={
              (!picked.length ? "All authorized company shops across clusters" : label) +
              " · " +
              count
            }
          >
            <ShopIcon className="size-4" />
            <span className="truncate">{label}</span>
            <ChevronDown className="size-4" />
          </Button>
        </DialogTrigger>
        <DialogContent className="max-h-[92dvh] max-w-2xl gap-3 overflow-y-auto rounded-2xl">
          <DialogHeader>
            <DialogTitle>Shops and clusters</DialogTitle>
            <DialogDescription>
              Select a cluster or combine individual shops. Pin a location to show it first.
            </DialogDescription>
          </DialogHeader>
          <div className="flex items-center justify-between gap-2">
            <Button
              size="sm"
              variant={!picked.length ? "default" : "outline"}
              className="rounded-full"
              aria-pressed={!picked.length}
              onClick={() => onChange([])}
            >
              All locations
            </Button>
            <span role="status" className="text-xs text-muted-foreground">
              {count}
            </span>
          </div>
          <IdentifiedInput
            className="my-2 h-10 w-full rounded-xl border bg-card px-3 text-sm"
            value={search}
            placeholder="Find shop or cluster"
            aria-label="Find shop or cluster"
            onChange={(e) => setSearch(e.target.value)}
          />
          <div className="grid max-h-60 gap-2 overflow-y-auto sm:grid-cols-2">
            {!matching.length && (
              <p
                className="col-span-full py-4 text-center text-sm text-muted-foreground"
                role="status"
              >
                No shops or clusters match this search.
              </p>
            )}
            {matching.map(({ id, name, list, group }) => {
              const pressed = !!picked.length && list.every((s) => active.includes(s));
              return (
                <div
                  key={id}
                  className={
                    "flex min-w-0 justify-between items-center rounded-xl border pr-1 " +
                    (pressed ? "border-primary bg-primary/10" : "bg-card")
                  }
                >
                  <button
                    type="button"
                    className="min-w-0 flex-1 break-words whitespace-normal rounded-xl px-3 py-2 text-left text-sm"
                    aria-pressed={pressed}
                    onClick={() => {
                      const next = group
                        ? pressed && active.length === list.length
                          ? []
                          : list
                        : pressed
                          ? active.filter((s) => !list.includes(s))
                          : picked.length
                            ? [...active, ...list]
                            : list;
                      onChange(next.map((s) => s.id));
                    }}
                  >
                    {name}
                    <span className="block text-xs text-muted-foreground">
                      {group
                        ? list.length + (list.length === 1 ? " shop" : " shops")
                        : list[0]?.code}
                    </span>
                  </button>
                  <PinButton
                    name={name}
                    pinned={order.pins.includes(id)}
                    onClick={() => order.pin(id)}
                  />
                </div>
              );
            })}
          </div>
          <div className="flex justify-end">
            <Button size="sm" className="rounded-full" onClick={() => setOpen(false)}>
              Done
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      {!!picked.length && (
        <Button
          size="sm"
          variant="ghost"
          className="rounded-full text-xs text-primary"
          onClick={() => onChange([])}
        >
          Show all shops
        </Button>
      )}
      <span className="sr-only">{!picked.length ? "All locations" : count}</span>
    </section>
  );
}
