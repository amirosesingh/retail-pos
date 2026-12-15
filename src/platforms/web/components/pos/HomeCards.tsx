import { Children, isValidElement, useState, type ReactNode } from "react";
import { Pin, PinOff, SlidersHorizontal } from "lucide-react";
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
export function HomeCards({ label, children }: { label: string; children: ReactNode }) {
  const order = useOrder(label);
  const cards = Children.toArray(children)
    .flatMap((node, index) => {
      if (!isValidElement<{ label?: string; "aria-label"?: string }>(node)) return [];
      const title = node.props.label ?? node.props["aria-label"] ?? "Card " + (index + 1);
      return [{ node, title, id: String(node.key ?? title) }];
    })
    .sort((a, b) => order.rank(a.id) - order.rank(b.id));
  if (!cards.length) return null;
  const shown = cards.filter((card) => !order.hidden.includes(card.id));
  return (
    <section className="min-w-0 space-y-2" aria-label={label}>
      <div className="flex flex-wrap items-center justify-between gap-1">
        <h2 className="text-sm font-semibold">{label}</h2>
        <Dialog>
          <DialogTrigger asChild>
            <Button size="sm" variant="ghost" className="text-xs text-muted-foreground">
              <SlidersHorizontal className="size-4" />
              Choose cards
            </Button>
          </DialogTrigger>
          <DialogContent className="max-w-md overflow-y-auto rounded-2xl">
            <DialogHeader>
              <DialogTitle>{label}</DialogTitle>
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
      {shown.length ? (
        <div className="home-summary-row" tabIndex={0} role="region" aria-label={label + " cards"}>
          {shown.map((card) => card.node)}
        </div>
      ) : (
        <Button variant="outline" onClick={order.reset}>
          Show all cards
        </Button>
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
  return (
    <section className="min-w-0 space-y-1.5" aria-label="Locations">
      <div className="flex items-center justify-between gap-2">
        <Button
          size="sm"
          variant={!picked.length ? "default" : "outline"}
          aria-pressed={!picked.length}
          onClick={() => onChange([])}
        >
          All locations
        </Button>
        <span className="text-xs text-muted-foreground">
          {active.length} of {stores.length} shops
        </span>
      </div>
      <div className="flex min-w-0 snap-x gap-2 overflow-x-auto overscroll-x-contain pb-1">
        {choices.map(({ id, name, list, group }) => {
          const pressed = !!picked.length && list.every((s) => active.includes(s));
          return (
            <div
              key={id}
              className={
                "flex shrink-0 snap-start items-center rounded-xl border pr-1 " +
                (pressed ? "border-primary bg-primary/10" : "bg-card")
              }
            >
              <button
                type="button"
                className="max-w-60 truncate rounded-xl px-3 py-2 text-left text-sm"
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
                  {group ? list.length + " shops" : list[0]?.code}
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
    </section>
  );
}
