import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { Product, Store } from "@/core/types/pos-types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { saveSizeCount } from "@/core/api/report-visibility";
import type { VisibilityRules } from "@/lib/report-visibility";
import { recordId } from "@/lib/sale-identity";
import { canonicalStockMap } from "@/lib/branch-id";
import { sessionEpoch } from "@/lib/session-epoch";
import type { SizeChange } from "@/lib/size-stock";
import { reportVisibilityChanged } from "./use-report-visibility";

type Props = {
  staff: string;
  shop: Store;
  products: Product[];
  rules: VisibilityRules;
  back: () => void;
  close: () => void;
  setBusy: (message: string) => void;
};
export default function SizeStockEditor({
  staff,
  shop,
  products,
  rules,
  back,
  close,
  setBusy,
}: Props) {
  const [search, setSearch] = useState("");
  const [id, setId] = useState("");
  const [counts, setCounts] = useState<string[]>([]);
  const [which, setWhich] = useState<boolean[]>([]);
  const [review, setReview] = useState<SizeChange>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [epoch] = useState(sessionEpoch);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const branch = recordId(shop.id),
    rule = rules.get(branch);
  const active = (p: Product) =>
    rule?.sizes?.get(recordId(p.id))?.find((r) => !Number.isFinite(r.until));
  const term = search.trim().toLowerCase();
  const product = products.find((p) => p.id === id);
  const matches = products.filter(
    (p) =>
      !term ||
      [p.barcode, p.name, ...(p.variants ?? []).map((v) => v.code)].some((s) =>
        s.toLowerCase().includes(term),
      ),
  );
  const total = (p: Product) => canonicalStockMap(p.stockByStore)[branch] ?? 0;
  function choose(p: Product) {
    const variants = p.variants ?? [];
    setId(p.id);
    setCounts(variants.length ? [...Array(variants.length + 1)].map(() => "") : [String(total(p))]);
    setWhich([
      !variants.length || !term || p.barcode.toLowerCase() === term,
      ...variants.map((v) => v.code.toLowerCase() === term),
    ]);
    setError("");
    setReview(undefined);
  }
  async function save() {
    if (!review || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy("Saving size count…");
    setSaving(true);
    try {
      await saveSizeCount(review, shop.id, staff, epoch, controller.signal);
      if (controller.signal.aborted || epoch !== sessionEpoch()) return;
      window.dispatchEvent(new Event(reportVisibilityChanged));
      toast.success(
        review.sizeAction === "open"
          ? "Size count saved. Stock total unchanged."
          : "Size tracking ended. Earlier allocations kept.",
      );
      close();
    } catch (e) {
      if (!controller.signal.aborted) setError((e as Error).message);
    } finally {
      request.current = null;
      setSaving(false);
      setBusy("");
    }
  }
  if (!rule?.sizes) return <p role="alert">Update the online database before counting sizes.</p>;
  if (!product)
    return (
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <strong>Size stock · {shop.name}</strong>
          <Button variant="outline" size="sm" onClick={back}>
            Back
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">
          Select one product. Each shop has its own count. Scan a size barcode to preselect it.
        </p>
        <Input
          aria-label="Find product or size"
          placeholder="Product or size barcode"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <div className="max-h-[42dvh] overflow-y-auto divide-y rounded-xl border">
          {matches
            .sort((a, b) => Number(!!active(b)) - Number(!!active(a)))
            .slice(0, 50)
            .map((p) => (
              <button
                key={p.id}
                className="block w-full p-3 text-left hover:bg-muted [overflow-wrap:anywhere]"
                onClick={() => choose(p)}
              >
                <strong>{p.name}</strong>
                <span className="block text-sm text-muted-foreground">
                  {p.barcode} · {total(p)} units {active(p) ? "· Tracking" : ""}
                </span>
              </button>
            ))}
          {!matches.length && <p className="p-3 text-sm">No matching products</p>}
        </div>
        {matches.length > 50 && (
          <p className="text-xs">Showing 50 of {matches.length}. Refine the barcode or name.</p>
        )}
      </div>
    );
  const run = active(product);
  const codes = [{ code: "", label: "Main barcode" }, ...(product.variants ?? [])];
  const stock = total(product);
  const sum = counts.reduce((n, q) => n + Number(q), 0);
  const valid =
    counts.length === codes.length &&
    counts.every((q) => /^(0|[1-9][0-9]{0,8})$/.test(q)) &&
    sum === stock;
  const blocked = rule.has(recordId(product.id));
  const mismatch = run && (run.review || run.balances?.reduce((n, b) => n + b.onHand, 0) !== stock);
  return (
    <section className="space-y-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong className="break-words">
          {product.name} · {shop.name}
        </strong>
        {!review && (
          <Button variant="outline" size="sm" onClick={() => setId("")}>
            Change product
          </Button>
        )}
      </div>
      {run ? (
        <>
          <p>Stock by size · {stock} units on hand</p>
          {mismatch && (
            <p role="alert" className="text-destructive">
              Check the physical sizes. A movement needs review. End tracking and recount before
              relying on this breakdown.
            </p>
          )}
          {run.balances?.map((b) => (
            <div key={b.code} className="rounded-xl border p-3">
              <strong className="break-all">
                {b.code || product.barcode} · {codes.find((c) => c.code === b.code)?.label}
              </strong>
              <div>
                On hand {b.onHand} · Existing left {b.remaining} · Opening {b.opening}
              </div>
              <p className="text-xs">
                {b.separate ? "Sell existing stock first" : "Show all sales"}
              </p>
            </div>
          ))}
        </>
      ) : blocked ? (
        <p role="alert">Restore the whole-product rule before starting a size count.</p>
      ) : (
        <>
          <h3 className="font-semibold">Sell existing stock first</h3>
          <p>
            Count the units already here. Tick a barcode to separate its later deliveries in
            filtered sales after its existing units sell. Unticked sizes stay visible.
          </p>
          <p className="rounded-lg bg-muted p-2 text-xs">
            Save this count before receiving the next delivery. If 2 pairs are here now and you
            receive 5, selling 3 shows 2 in Exclude hidden and 1 in Hidden only. The receipt
            shows all 3 at the original selling price.
          </p>
          <div className="space-y-2">
            {codes.map((c, i) => (
              <div key={c.code} className="flex min-w-0 items-center gap-3 rounded-xl border p-3">
                <label className="flex min-w-0 flex-1 items-center gap-2">
                  <Checkbox
                    disabled={!!review}
                    checked={which[i] ?? false}
                    aria-label={"Sell existing first " + (c.code || product.barcode)}
                    onCheckedChange={(on) =>
                      setWhich(which.map((v, k) => (k === i ? on === true : v)))
                    }
                  />
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    {c.label || "Size"}
                    <strong className="block">{c.code || product.barcode}</strong>
                  </span>
                </label>
                <Input
                  className="w-24 shrink-0 text-right"
                  inputMode="numeric"
                  aria-label={"Count " + (c.code || product.barcode)}
                  value={counts[i] ?? ""}
                  disabled={!!review || codes.length === 1}
                  onChange={(e) => setCounts(counts.map((v, k) => (k === i ? e.target.value : v)))}
                />
              </div>
            ))}
          </div>
          <p role="status">
            {Number.isFinite(sum) ? sum : "—"} of {stock} units counted.{" "}
            {valid
              ? "Stock total stays unchanged."
              : "Enter every count, including zeros. The total must match."}
          </p>
        </>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {review && (
        <p className="rounded-xl bg-muted p-3">
          {review.sizeAction === "close"
            ? "End tracking now? Past sales keep their allocations."
            : "Start with this count now? Confirm all tills have uploaded their sales. Returns reverse newer units first."}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        {review ? (
          <>
            {!error && (
              <Button variant="outline" disabled={saving} onClick={() => setReview(undefined)}>
                Back
              </Button>
            )}
            <Button disabled={saving} onClick={save}>
              {error
                ? "Retry save"
                : review.sizeAction === "close"
                  ? "Confirm end"
                  : "Confirm count"}
            </Button>
          </>
        ) : (
          <Button
            disabled={!run && (!valid || blocked)}
            onClick={() =>
              setReview({
                operation: crypto.randomUUID(),
                product: product.id,
                ...(run
                  ? { sizeAction: "close", run: run.run }
                  : {
                      sizeAction: "open",
                      barcode: product.barcode,
                      counts: codes.map((c, i) => ({
                        code: c.code,
                        qty: Number(counts[i]),
                        separate: !!which[i],
                      })),
                    }),
              })
            }
          >
            {run ? "End tracking" : "Review count"}
          </Button>
        )}
      </div>
    </section>
  );
}
