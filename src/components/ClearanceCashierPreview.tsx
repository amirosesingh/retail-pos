import { useMemo, useState } from "react";
import { clearanceBreaches } from "../../electron/shared/clearance-approval.mjs";
import type { ClearanceEdit } from "@/lib/clearance-campaign";
import { itemSalePrice } from "@/lib/item-sales";
import { r2 } from "@/core/types/pos-types";
import { Input } from "./ui/input";
import type { ClearanceTableItem } from "./ClearanceItemTable";

type Props = { items: ClearanceTableItem[]; value: ClearanceEdit["value"] };

export function ClearanceCashierPreview({ items, value }: Props) {
  const [product, setProduct] = useState("");
  const [manual, setManual] = useState("0");
  const [coupon, setCoupon] = useState("0");
  const [query, setQuery] = useState("");
  const shortlist = useMemo(() => {
    if (items.length <= 50) return items;
    const needle = query.trim().toLowerCase();
    if (!needle) return items.slice(0, 50);
    // An exact scan must win even if many names or codes contain the same digits.
    const exact: ClearanceTableItem[] = [];
    const partial: ClearanceTableItem[] = [];
    for (const p of items) {
      const codes = [p.barcode?.toLowerCase(), p.sku?.toLowerCase()];
      if (codes.includes(needle)) exact.push(p);
      else if (
        partial.length < 50 &&
        (p.name.toLowerCase().includes(needle) || codes.some((code) => code?.includes(needle)))
      )
        partial.push(p);
    }
    return [...exact, ...partial].slice(0, 50);
  }, [items, query]);
  const item = shortlist.find((p) => p.id === product) ?? shortlist[0];
  const limit =
    value.mode === "item_limits" ? value.itemLimits?.[item?.id.toLowerCase()] : value.percent;
  const fixed = value.mode === "fixed";
  const chosen = fixed ? limit : Number(manual);
  const validRate = (rate: number | undefined): rate is number =>
    rate !== undefined &&
    Number.isFinite(rate) &&
    rate >= 0 &&
    rate <= 100 &&
    Math.abs(Math.round(rate * 100) - rate * 100) < 1e-8;
  const valid =
    item &&
    validRate(limit) &&
    limit > 0 &&
    validRate(chosen) &&
    (fixed || manual !== "") &&
    coupon !== "" &&
    validRate(Number(coupon));
  // Use a $100 example so each percentage point corresponds to one currency unit.
  const price = valid ? itemSalePrice(100, chosen) : 0;
  const net = r2(Math.max(0, price - Number(coupon)));
  const result = valid
    ? clearanceBreaches(
        {
          subtotal: price,
          discount: r2(price - net),
          lines: [{ sku: item.id, unitPrice: price, qty: 1, lineTotal: price }],
        },
        [
          {
            index: 0,
            sku: item.id,
            base: 100,
            limit,
            campaign: "preview",
            revision: value.revision,
            ...(chosen > limit ? { chosen } : {}),
          },
        ],
      )
    : null;

  return (
    <section className="campaign-card space-y-3" aria-label="Cashier preview">
      <div>
        <h2>Cashier preview</h2>
        <p className="text-sm text-muted-foreground">
          Try this offer on a $100 item. The coupon uses the original price.
        </p>
      </div>
      {items.length > 50 && (
        <label className="block">
          Find a preview item · first 50 matches
          <Input
            type="search"
            placeholder="Name, barcode or SKU"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setProduct("");
            }}
          />
        </label>
      )}
      {!item ? (
        <p className="text-sm">
          {items.length ? "No matching preview item." : "Add an item to check its approval limit."}
        </p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-[2fr_1fr_1fr]">
            <label className="col-span-2 min-w-0 sm:col-span-1">
              Cart item
              <select
                aria-label="Cart item"
                value={item.id}
                onChange={(event) => setProduct(event.target.value)}
              >
                {shortlist.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · {p.barcode || p.sku || p.id}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {fixed ? "Fixed discount (%)" : "Cashier discount (%)"}
              <Input
                type="number"
                min="0"
                max="100"
                step="0.01"
                disabled={fixed}
                value={fixed ? (limit ?? "") : manual}
                onChange={(e) => setManual(e.target.value)}
              />
            </label>
            <label>
              Coupon (%)
              <Input
                type="number"
                min="0"
                max="100"
                step="0.01"
                value={coupon}
                onChange={(e) => setCoupon(e.target.value)}
              />
            </label>
          </div>
          <p
            role="status"
            className={result?.length ? "campaign-result campaign-warning" : "campaign-result"}
          >
            {result === null ? (
              "Enter a valid limit and percentages with up to two decimal places."
            ) : (
              <>
                {item.name} · {fixed ? "Fixed" : "Up to"} {limit}% · {r2(100 - net)}% total discount
                ·{" "}
                <strong>
                  {result.length ? "Manager approval required" : "No clearance approval required"}
                </strong>
              </>
            )}
          </p>
        </>
      )}
    </section>
  );
}
