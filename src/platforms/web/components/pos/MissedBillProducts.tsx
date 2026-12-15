import { useMemo, useState } from "react";
import { Plus, Search, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Product } from "@/core/types/pos-types";
import { money, stockAt } from "@/lib/pos-store";
import { normaliseCode, normaliseProductSearchText, productCodes } from "@/lib/product-lookup";
import { billCents, lineCents, type HistoricalLine } from "@/lib/missed-bill-payments";

const amount = (value: number) => (billCents(String(value)) == null ? "" : value.toFixed(2));
const fields = [
  ["unitPrice", "Unit price"],
  ["unitCost", "Unit cost"],
  ["discountAmount", "Line discount"],
  ["taxAmount", "Line tax"],
] as const;

export function MissedBillProducts({
  products,
  store,
  lines,
  onChange,
}: {
  products: Product[];
  store: string;
  lines: HistoricalLine[];
  onChange: (lines: HistoricalLine[]) => void;
}) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(8);
  const [hint, setHint] = useState("");
  // Historical entry keeps archived items in the authorized catalogue, independent of current stock.
  const matches = useMemo(() => {
    const code = normaliseCode(query),
      needle = normaliseProductSearchText(query);
    if (!needle) return { exact: [] as Product[], all: products };
    const exact: Product[] = [],
      partial: Product[] = [];
    for (const p of products) {
      const codes = productCodes(p);
      if (code && codes.includes(code)) exact.push(p);
      else if (
        normaliseProductSearchText(
          [
            p.name,
            ...codes,
            p.category,
            p.subCategory,
            p.group,
            ...(p.variants ?? []).map((v) => v.label),
          ].join(" "),
        ).includes(needle)
      )
        partial.push(p);
    }
    return { exact, all: [...exact, ...partial] };
  }, [products, query]);
  const patch = (id: string, changes: Partial<HistoricalLine>) =>
    onChange(lines.map((l) => (l.productId === id ? { ...l, ...changes } : l)));
  function add(p: Product) {
    const row = lines.find((l) => l.productId === p.id);
    if (row) {
      if (!/^[1-9]\d{0,5}$/.test(row.quantity) || +row.quantity >= 100000)
        return setHint("Check the existing quantity first.");
      patch(p.id, { quantity: String(+row.quantity + 1) });
    } else {
      if (lines.length >= 500)
        return setHint("A historical receipt can contain up to 500 different products.");
      onChange([
        ...lines,
        {
          productId: p.id,
          name: p.name,
          sku: p.sku,
          quantity: "1",
          unitPrice: amount(p.price),
          unitCost: amount(p.cost),
          discountAmount: "0",
          taxAmount: "0",
        },
      ]);
    }
    setHint(p.name + " added.");
  }
  return (
    <div className="grid min-w-0 gap-3 md:grid-cols-2">
      <section className="min-w-0 rounded-2xl border bg-card p-3">
        <h3 className="mb-3 flex justify-between font-semibold">
          Find products{" "}
          <span className="text-sm font-normal text-muted-foreground">
            {matches.all.length} products
          </span>
        </h3>
        <div className="relative">
          <Search className="absolute left-3 top-3 size-4 text-muted-foreground" />
          <Input
            aria-label="Search products"
            className="rounded-xl pl-9"
            placeholder="Product, barcode, SKU or category"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setLimit(8);
              setHint("");
            }}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              if (matches.exact.length === 1) {
                add(matches.exact[0]);
                e.currentTarget.select();
              } else setHint("Choose the matching item below.");
            }}
          />
        </div>
        <p role="status" className="mt-1 text-xs text-muted-foreground">
          {hint}
        </p>
        <div className="max-h-[34dvh] divide-y overflow-y-auto overscroll-contain md:max-h-[47dvh]">
          {matches.all.slice(0, limit).map((p) => (
            <button
              type="button"
              key={p.id}
              onClick={() => add(p)}
              className="flex w-full items-center justify-between gap-2 rounded-lg p-2 text-left text-sm hover:bg-muted"
            >
              <span className="min-w-0 break-words">
                <b>{p.name}</b>
                <span className="block text-xs text-muted-foreground">
                  {p.barcode} · {p.sku}
                </span>
                <span className="text-xs">
                  {stockAt(p, store)} in stock · {p.category} {p.subCategory}
                  {p.archived ? " · Archived" : ""}
                </span>
              </span>
              <span className="shrink-0 font-semibold">
                {money(p.price)}
                <Plus className="ml-auto mt-1 size-5 text-primary" />
              </span>
            </button>
          ))}
          {!matches.all.length && <p className="p-3 text-sm">No matching products in this shop.</p>}
          {matches.all.length > limit && (
            <Button type="button" variant="ghost" onClick={() => setLimit((n) => n + 12)}>
              Show more
            </Button>
          )}
        </div>
      </section>
      <section className="min-w-0 space-y-3 rounded-2xl border bg-card p-3">
        <h3 className="font-semibold">Bill items · {lines.length}</h3>
        <p className="text-xs text-muted-foreground">
          Unit price and unit cost are suggestions. Verify the original amounts. Line discount and
          line tax apply to the whole line.
        </p>
        {!lines.length && (
          <p className="py-6 text-center text-sm text-muted-foreground">
            Scan or choose the items on the original bill.
          </p>
        )}
        {lines.map((l) => (
          <article key={l.productId} className="space-y-2 border-t pt-2 text-sm">
            <div className="flex items-center justify-between gap-2">
              <b className="break-words">
                {l.name} · {l.sku}
              </b>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={"Remove " + l.name}
                onClick={() => onChange(lines.filter((row) => row !== l))}
              >
                <Trash2 className="size-4" />
              </Button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="text-xs">
                Quantity
                <Input
                  inputMode="numeric"
                  maxLength={6}
                  value={l.quantity}
                  onChange={(e) => patch(l.productId, { quantity: e.target.value })}
                />
              </label>
              <b className="self-end p-2 text-right">
                {lineCents(l) === null ? "Check amounts" : money(lineCents(l)! / 100)}
              </b>
              {fields.map(([k, title]) => (
                <label className="text-xs" key={k}>
                  {title}
                  <Input
                    inputMode="decimal"
                    maxLength={12}
                    value={l[k]}
                    onChange={(e) => patch(l.productId, { [k]: e.target.value })}
                  />
                </label>
              ))}
            </div>
          </article>
        ))}
      </section>
    </div>
  );
}
