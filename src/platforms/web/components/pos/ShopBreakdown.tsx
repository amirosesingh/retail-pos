import { IdentifiedSelect } from "@/components/ui/identified-field";
import { useState } from "react";
import { ListFilter } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { money } from "@/lib/pos-store";
import type { ComparisonPoint, comparisonShopSeries } from "@/lib/shop-comparison";

/** Exact values from the same confirmed chart buckets, including zero-sales shops. */
export function ShopBreakdown({
  points,
  shops,
  measure,
  counts,
  period,
  onFocus,
}: {
  points: readonly ComparisonPoint[];
  shops: ReturnType<typeof comparisonShopSeries>;
  measure: string;
  counts: boolean;
  period?: { from: string; to: string };
  onFocus: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState("");
  if (shops.length < 2 || !points.length) return null;
  const point = points.find((row) => row.label === label) ?? points[points.length - 1]!;
  const format = (amount: number) => (counts ? amount.toLocaleString() : money(amount));
  const values = open
    ? shops
        .map((shop) => ({ ...shop, amount: Number(point[shop.key]) }))
        .sort((a, b) => b.amount - a.amount)
    : [];
  const total = values.reduce((sum, row) => sum + Math.round(row.amount * 100), 0) / 100;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button
          type="button"
          className="flex items-center gap-1 rounded-full border px-2 py-1 text-xs font-medium hover:bg-accent"
          aria-label={measure + " by shop"}
        >
          <ListFilter className="size-3.5" />
          {shops.length} shops
        </button>
      </DialogTrigger>
      <DialogContent className="max-w-md rounded-2xl">
        <DialogHeader>
          <DialogTitle>{measure} by shop</DialogTitle>
          <DialogDescription>
            {period && (period.from === period.to ? period.from : period.from + " – " + period.to)}{" "}
            · Choose a shop to focus the trend charts.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <IdentifiedSelect
            aria-label="Chart period"
            className="min-h-10 rounded-full border bg-card px-3 text-sm"
            value={point.label}
            onChange={(event) => setLabel(event.target.value)}
          >
            {open &&
              points.map((p) => (
                <option key={p.label} value={p.label}>
                  {p.label}
                </option>
              ))}
          </IdentifiedSelect>
          <b className="numeric text-sm">Total {format(total)}</b>
        </div>
        <div className="max-h-[min(50dvh,24rem)] divide-y overflow-y-auto overscroll-contain">
          {values.map((shop) => (
            <button
              key={shop.id}
              type="button"
              className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm hover:bg-accent focus-visible:bg-accent"
              onClick={() => {
                onFocus(shop.id);
                setOpen(false);
              }}
            >
              <span
                aria-hidden
                className="size-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: shop.color }}
              />
              <span className="min-w-0 flex-1 break-words">{shop.name}</span>
              <span className="numeric font-medium">{format(shop.amount)}</span>
            </button>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
