import { useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { Product, Store } from "@/core/types/pos-types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { saveSizeCount } from "@/core/api/report-visibility";
import type { VisibilityRules } from "@/lib/report-visibility";
import { recordId } from "@/lib/sale-identity";
import { sessionEpoch } from "@/lib/session-epoch";
import type { QuantityAttempt } from "@/lib/quantity-retry";
import { formatDateTime } from "@/lib/time-zone";
import type { SizePeriod } from "@/lib/size-stock";
import {
  reviewQuantities,
  barcodes,
  fixedProgress,
  onHand,
  reviewQuantity,
  type QuantityReview,
} from "@/lib/fixed-report-quantity";
import { requestBackgroundRefresh } from "@/lib/background-refresh";
import { reportVisibilityChanged } from "./use-report-visibility";
import { TablePagination, usePagination } from "./TablePagination";

export function QuantityHistory({
  product,
  branch,
  periods,
  open,
}: {
  product: Product;
  branch: string;
  periods: SizePeriod[];
  open?: () => void;
}) {
  return (
    <>
      {[...periods].reverse().map((period) => {
        const ended = Number.isFinite(period.until);
        const mismatch =
          period.review ||
          period.balances?.reduce((s, b) => s + b.onHand, 0) !== onHand(product, branch);
        return (
          <div
            className="mt-1 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/60 p-2"
            key={period.run}
          >
            <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
              <p className="text-xs text-muted-foreground">
                Added {formatDateTime(period.from)}
                {period.recountedAt && " · Recounted " + formatDateTime(period.recountedAt)}
                {ended && " · Ended " + formatDateTime(period.until)}
              </p>
              {ended &&
                period.balances?.map((b) => {
                  const progress = fixedProgress(b);
                  if (!progress?.selected) return null;
                  const removed = b.entries?.reduce((n, e) => n + Math.max(0, -e.units), 0);
                  return (
                    <div key={b.code}>
                      {b.code || product.barcode} · {progress.selected} added · {progress.sold} sold
                      {progress.returned > 0 && " · " + progress.returned + " returned"}
                      {!!b.adjustment && " · " + b.adjustment + " count correction"}
                      {removed === progress.left ? (
                        <> · {removed} removed · 0 left</>
                      ) : (
                        <span role="alert"> · Check the stock-out record</span>
                      )}
                      {b.entries
                        ?.filter((e) => e.units > 0)
                        .map((e, i, additions) =>
                          additions.length > 1 ? (
                            <div key={i} className="text-xs text-muted-foreground">
                              {formatDateTime(e.at)} · +{e.units}
                            </div>
                          ) : null,
                        )}
                    </div>
                  );
                })}
              {!ended &&
                (mismatch ? (
                  <p role="alert">Check the stock count before using this balance.</p>
                ) : (
                  period.balances?.map((b) => {
                    if (!b.separate) return null;
                    const progress = fixedProgress(b);
                    return (
                      <div key={b.code} className="text-sm">
                        {period.balances!.length > 1 && <span>{b.code || product.barcode} · </span>}
                        {progress ? (
                          <>
                            <strong>{progress.left} left</strong> of {progress.selected} added
                            {progress.sold > 0 && " · " + progress.sold + " sold"}
                            {progress.returned > 0 && " · " + progress.returned + " returned"}
                            {!!b.adjustment && " · " + b.adjustment + " count correction"}
                            {b.entries &&
                              b.entries.length > 1 &&
                              b.entries.map((e, i) => (
                                <div key={i} className="text-xs text-muted-foreground">
                                  {formatDateTime(e.at)} · +{e.units}
                                </div>
                              ))}
                          </>
                        ) : (
                          <>Earlier delivery rule · {b.remaining} regular left</>
                        )}
                      </div>
                    );
                  })
                ))}
            </div>
            {!ended && open && (
              <Button size="sm" variant="outline" onClick={open}>
                Review
              </Button>
            )}
          </div>
        );
      })}
    </>
  );
}

function RecountForm({
  product,
  run,
  stock,
  review,
}: {
  product: Product;
  run: SizePeriod;
  stock: number;
  review: (plan: QuantityReview[]) => void;
}) {
  const [reason, setReason] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const codes = barcodes(product);
  const balances = run.balances ?? [];
  if (
    !run.stockVersion ||
    stock < 0 ||
    !Number.isSafeInteger(stock) ||
    codes.length !== balances.length ||
    balances.some(
      (b) => b.fixed === undefined || b.left === undefined || !codes.some((c) => c.code === b.code),
    )
  )
    return (
      <p role="alert">
        Check the product barcodes and Inventory count before reviewing this split.
      </p>
    );
  function field(i: number, name: string, label: string, barcode: string) {
    const k = name + i;
    return (
      <label className="min-w-24 flex-1">
        {label}
        <Input
          inputMode="numeric"
          aria-label={label + " " + barcode}
          value={values[k] ?? ""}
          onChange={(e) => {
            setValues({ ...values, [k]: e.target.value });
            setError("");
          }}
        />
      </label>
    );
  }
  function prepare() {
    const counts = balances.map((b, i) => {
      const parse = (key: string) =>
        /^(0|[1-9][0-9]{0,8})$/.test(values[key + i] ?? "") ? Number(values[key + i]) : NaN;
      return {
        code: b.code,
        beforeQty: b.onHand,
        beforeUnits: b.left!,
        qty: parse("all"),
        units: b.fixed ? parse("separate") : 0,
      };
    });
    if (
      counts.some(
        (c, i) =>
          !Number.isSafeInteger(c.qty) ||
          !Number.isSafeInteger(c.units) ||
          c.units > c.qty ||
          c.units > c.beforeUnits - (balances[i]!.adjustment ?? 0),
      )
    )
      return setError(
        "Enter whole counts for each barcode. Separate units cannot exceed the counted stock or the unsold intake.",
      );
    if (counts.reduce((sum, c) => sum + c.qty, 0) !== stock)
      return setError(
        "The counted total must equal " +
          stock +
          " on hand. Correct physical stock in Inventory first.",
      );
    if (!reason.trim()) return setError("Enter the reason for the recount.");
    review([
      {
        name: product.name,
        change: {
          operation: crypto.randomUUID(),
          product: recordId(product.id),
          run: run.run,
          sizeAction: "recount",
          stockVersion: run.stockVersion,
          barcode: product.barcode,
          name: product.name,
          counts,
          reason: reason.trim(),
        },
      },
    ]);
  }
  return (
    <div className="space-y-3">
      <strong>Confirm the stock split</strong>
      <p>
        Count all units first, then enter how many of them are separate. Only regular units can
        transfer. Keep this under review if you’re unsure.
      </p>
      {balances.map((b, i) => {
        const barcode = b.code || product.barcode;
        return (
          <div key={b.code} className="space-y-2 rounded-xl border p-3">
            <p>
              {barcode} · Last recorded {b.onHand} total, {b.left} separate
            </p>
            <div className="flex flex-wrap gap-2">
              {field(i, "all", "Total counted", barcode)}
              {!!b.fixed && field(i, "separate", "Separate counted", barcode)}
            </div>
          </div>
        );
      })}
      <label className="block">
        Reason for recount
        <Input
          value={reason}
          maxLength={250}
          onChange={(e) => {
            setReason(e.target.value);
            setError("");
          }}
        />
      </label>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end">
        <Button disabled={!reason.trim()} onClick={prepare}>
          Review count
        </Button>
      </div>
    </div>
  );
}

type Props = {
  admin: boolean;
  staff: string;
  shop: Store;
  products: Product[];
  rules: VisibilityRules;
  back: () => void;
  close: () => void;
  setBusy: (message: string) => void;
  initial: { product?: Product; plan?: QuantityReview[]; done?: number };
  onAttempt: (plan: QuantityReview[], done: number) => QuantityAttempt;
  onConfirmed: (attempt: QuantityAttempt) => boolean;
  checkHistory: () => void;
  create: boolean;
};
export default function SizeStockEditor({
  admin,
  staff,
  shop,
  products,
  rules,
  initial,
  back,
  close,
  setBusy,
  onAttempt,
  onConfirmed,
  checkHistory,
  create,
}: Props) {
  const [search, setSearch] = useState("");
  const [id, setId] = useState(initial.product?.id ?? "");
  const [entries, setEntries] = useState<{ count: string; hidden: string }[]>([]);
  const [plan, setPlan] = useState<QuantityReview[]>(initial.plan ?? []);
  const review = usePagination(plan, 10);
  const [error, setError] = useState(initial.done === undefined ? "" : "Confirmation interrupted.");
  const [saving, setSaving] = useState(false);
  const [attempted, setAttempted] = useState(initial.done !== undefined);
  const [done, setDone] = useState(initial.done ?? 0);
  const [epoch] = useState(sessionEpoch);
  const request = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => request.current?.abort(), []);
  const branch = recordId(shop.id),
    rule = rules.get(branch);
  const active = (p: Product) =>
    rule?.sizes?.get(recordId(p.id))?.find((r) => !Number.isFinite(r.until));
  const term = search.trim().toLowerCase();
  const product = products.find((p) => p.id === id);
  const run = product && active(product);
  const matches = products.filter(
    (p) =>
      !term ||
      [p.barcode, p.name, ...(p.variants ?? []).map((v) => v.code)].some((s) =>
        s?.toLowerCase().includes(term),
      ),
  );
  const list = usePagination(matches, 10);
  const recounting = plan[0]?.change.sizeAction === "recount";
  const stop = plan[0]?.change.sizeAction === "close";
  const removing = plan[0]?.change.sizeAction === "stockOut";
  const [reason, setReason] = useState("");
  const [draft, setDraft] = useState<{
    barcode: string;
    name: string;
    price: string;
    units: string;
  }>();
  const [ending, setEnding] = useState(!!initial.product);

  async function save() {
    if (!plan.length || request.current || !rule?.stockIntake || sessionEpoch() !== epoch) return;
    const controller = new AbortController();
    request.current = controller;
    setAttempted(true);
    setSaving(true);
    setError("");
    try {
      for (let i = done; i < plan.length; i++) {
        const attempt = onAttempt(plan, i);
        setBusy("Saving product " + (i + 1) + " of " + plan.length + "…");
        await saveSizeCount(plan[i]!.change, shop.id, staff, epoch, controller.signal);
        if (controller.signal.aborted || epoch !== sessionEpoch()) return;
        if (i === plan.length - 1 && !onConfirmed(attempt))
          throw Error("Reopen Inventory to check the pending stock save.");
        setDone(i + 1);
      }
      requestBackgroundRefresh();
      window.dispatchEvent(new Event(reportVisibilityChanged));
      toast.success(
        recounting
          ? "Count confirmed. Stock and earlier bills are unchanged."
          : removing
            ? "Stock-out confirmed. Previous sales kept."
            : stop
              ? "Selection ended. Earlier sales kept."
              : "Saved. See History for the quantity left.",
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
  if (!rule?.stockIntake || !rule.sizes || epoch !== sessionEpoch())
    return (
      <div role="alert">
        Reconnect and verify quantity access.{" "}
        <Button variant="outline" onClick={back}>
          Back
        </Button>
      </div>
    );
  if (plan.length)
    return (
      <section className="space-y-3 text-sm">
        <strong>
          {recounting
            ? "Confirm stock split · " + shop.name
            : stop
              ? "End this selection?"
              : removing
                ? "Confirm stock-out"
                : "Review additional stock"}
        </strong>
        <p>
          {recounting
            ? "Only the split changes. The stock total and earlier receipts stay the same. Earlier gaps stay flagged. Reason · " +
              plan[0]!.change.reason
            : stop
              ? "All remaining units will be regular. Past sales keep their original split."
              : removing
                ? "Only the unsold hidden units will leave Inventory. Reason · " +
                  plan[0]!.change.reason
                : "These are extra units. Confirm all tills have synced and these units have not already been received. Regular units sell first."}
        </p>
        <div className="max-h-[38dvh] divide-y overflow-y-auto rounded-xl border">
          {review.pageItems.map(({ name, change }, i) => (
            <div key={change.operation} className="p-3 [overflow-wrap:anywhere]">
              <strong>{name}</strong>
              {i + review.from <= done && " · Saved"}
              {change.price && <p>New product · Selling price {change.price}</p>}
              {change.counts
                ?.filter((c) => recounting || c.units > 0)
                .map((c) =>
                  recounting ? (
                    <p key={c.code}>
                      {c.code || change.barcode} · {c.qty} total · {c.qty - c.units} regular ·{" "}
                      {c.units} separate
                    </p>
                  ) : (
                    <p key={c.code}>
                      {c.code || change.barcode} · {c.qty} on hand → {removing ? "remove" : "add"}{" "}
                      {c.units} → {c.qty + (removing ? -c.units : c.units)} on hand
                    </p>
                  ),
                )}
            </div>
          ))}
        </div>
        {review.total > 10 && (
          <TablePagination
            {...review}
            label="products"
            onPage={review.setPage}
            onPageSize={review.setPageSize}
          />
        )}
        {error && (
          <p className="text-destructive" role="alert">
            {done} of {plan.length} confirmed. {error} Retry uses the original request.
            Check History before entering stock again.
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          {error && (
            <Button variant="outline" disabled={saving} onClick={checkHistory}>
              Check History
            </Button>
          )}
          {!attempted && (
            <Button variant="outline" onClick={() => (initial.plan ? back() : setPlan([]))}>
              Back
            </Button>
          )}
          <Button disabled={saving} onClick={save}>
            {error
              ? "Retry save"
              : recounting
                ? "Confirm count"
                : removing
                  ? "Confirm stock-out"
                  : stop
                    ? "Confirm end"
                    : "Confirm intake"}
          </Button>
        </div>
      </section>
    );
  if (draft && create)
    return (
      <section className="grid gap-3 text-sm">
        <strong>New product · Additional stock</strong>
        {(["barcode", "name", "price", "units"] as const).map((field, i) => (
          <label key={field}>
            {["Barcode", "Product name", "Selling price", "Hidden quantity"][i]}
            <Input
              value={draft[field]}
              inputMode={field === "units" ? "numeric" : field === "price" ? "decimal" : "text"}
              onChange={(e) => {
                setDraft({ ...draft, [field]: e.target.value });
                setError("");
              }}
            />
          </label>
        ))}
        {error && <p role="alert">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            variant="outline"
            onClick={() => {
              setDraft(undefined);
              setError("");
            }}
          >
            Back
          </Button>
          <Button
            onClick={() => {
              try {
                const result = reviewQuantities(
                  [
                    {
                      Barcode: draft.barcode,
                      "Product name": draft.name,
                      "Selling price": draft.price,
                      "Hidden quantity": draft.units,
                    },
                  ],
                  products,
                  branch,
                  rules,
                  create,
                );
                if (!result[0]?.change.price)
                  throw Error("Barcode already exists. Choose the product from the list.");
                setPlan(result);
              } catch (e) {
                setError((e as Error).message);
              }
            }}
          >
            Review intake
          </Button>
        </div>
      </section>
    );
  if (!product)
    return (
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <strong>Hidden quantity</strong>
          <Button variant="outline" size="sm" onClick={back}>
            Back
          </Button>
        </div>
        <p className="text-sm">
          Add extra units without a purchase order. Use History to review or remove unsold units.
        </p>
        <Input
          aria-label="Find product or size"
          placeholder="Name or barcode"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            list.setPage(1);
          }}
        />
        {create && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => setDraft({ barcode: search.trim(), name: "", price: "", units: "" })}
          >
            New product
          </Button>
        )}
        <div className="max-h-[38dvh] divide-y overflow-y-auto rounded-xl border">
          {list.pageItems.map((p) => (
            <button
              key={p.id}
              className="block w-full p-3 text-left hover:bg-muted [overflow-wrap:anywhere]"
              onClick={() => {
                setId(p.id);
                setEnding(false);
                setEntries(barcodes(p).map(() => ({ count: "", hidden: "" })));
                setError("");
              }}
            >
              <strong>{p.name}</strong>
              <span className="block text-sm text-muted-foreground">
                {p.barcode} · {onHand(p, branch)} on hand
              </span>
            </button>
          ))}
          {!matches.length && <p className="p-3 text-sm">No matching products</p>}
        </div>
        {list.total > 10 && (
          <TablePagination
            {...list}
            label="products"
            onPage={list.setPage}
            onPageSize={list.setPageSize}
          />
        )}
      </section>
    );
  const codes = barcodes(product),
    stock = onHand(product, branch);
  const balances = run?.balances;
  const legacy = run && balances?.every((b) => b.fixed === undefined);
  const mismatch =
    !!run &&
    (run.review || !balances?.length || balances.reduce((n, b) => n + b.onHand, 0) !== stock);
  const needsSplit = codes.length > 1 && !run && stock !== 0;
  const blocked = rule.has(recordId(product.id)) || product.archived;
  const unitsLeft = balances?.reduce((n, b) => n + (b.left ?? 0), 0) ?? 0;
  const unavailable = !legacy && (mismatch || blocked || (ending && !run));
  const goBack = () => {
    if (initial.product) {
      back();
      return;
    }
    setId("");
    setError("");
  };
  const amount = entries.reduce((n, e) => n + Number(e.hidden), 0);
  function prepare() {
    if (!product || unavailable) return;
    try {
      setError("");
      if (run && (ending || legacy)) {
        const change = {
          operation: crypto.randomUUID(),
          product: recordId(product.id),
          run: run.run,
          barcode: product.barcode,
          name: product.name,
        };
        if (legacy) setPlan([{ name: product.name, change: { ...change, sizeAction: "close" } }]);
        else
          setPlan([
            {
              name: product.name,
              change: {
                ...change,
                sizeAction: "stockOut",
                reason: reason.trim(),
                counts: balances!.map((b) => ({ code: b.code, qty: b.onHand, units: b.left! })),
              },
            },
          ]);
      } else
        setPlan([
          reviewQuantity(
            product,
            branch,
            rules,
            entries.map((e) => ({ ...e, hidden: e.hidden || "0" })),
          ),
        ]);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <section className="space-y-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong className="[overflow-wrap:anywhere]">
          {product.name} · {stock} on hand
        </strong>
        <Button size="sm" variant="outline" onClick={goBack}>
          Back
        </Button>
      </div>
      {ending && run && mismatch && !legacy ? (
        admin ? (
          <RecountForm key={run.run} run={run} product={product} stock={stock} review={setPlan} />
        ) : (
          <p role="alert">An administrator must confirm this stock split.</p>
        )
      ) : unavailable ? (
        <p role="alert">
          {blocked
            ? "Check the active product and restore any whole-product rule first."
            : "Quantity changed or needs review. Reopen History to check."}
        </p>
      ) : legacy ? (
        <p>
          Existing rule for later deliveries. Ending this rule keeps stock and earlier allocations
          unchanged.
        </p>
      ) : ending ? (
        <>
          {unitsLeft > 0 ? (
            <>
              <p>
                Remove {unitsLeft} unsold hidden units from this shop. {stock - unitsLeft} will
                remain. Confirm only if the units physically left.
              </p>
              <label className="block">
                Stock-out reason
                <Input
                  aria-label="Stock-out reason"
                  maxLength={250}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </label>
            </>
          ) : (
            <p>No separate units remain. No stock-out is needed.</p>
          )}
        </>
      ) : (
        <>
          {needsSplit && (
            <p>
              Enter the current units for each barcode once. Together they must equal {stock}. Enter
              extra units separately.
            </p>
          )}
          {codes.map(({ code, barcode, label }, i) => (
            <div key={code} className="min-w-0 rounded-xl border p-3">
              <p className="mb-2 [overflow-wrap:anywhere]">
                {barcode} {label}
              </p>
              <div className="flex flex-wrap gap-2">
                {needsSplit && (
                  <label className="min-w-28 flex-1">
                    Already here
                    <Input
                      aria-label={"Count " + barcode}
                      inputMode="numeric"
                      value={entries[i]?.count ?? ""}
                      onChange={(e) => {
                        setEntries(
                          entries.map((v, j) => (j === i ? { ...v, count: e.target.value } : v)),
                        );
                        setError("");
                      }}
                    />
                  </label>
                )}
                <label className="min-w-28 flex-1">
                  Hidden quantity
                  <Input
                    aria-label={
                      codes.length === 1 ? "Hidden quantity" : "Hidden quantity " + barcode
                    }
                    inputMode="numeric"
                    placeholder="0"
                    value={entries[i]?.hidden ?? ""}
                    onChange={(e) => {
                      setEntries(
                        entries.map((v, j) => (j === i ? { ...v, hidden: e.target.value } : v)),
                      );
                      setError("");
                    }}
                  />
                </label>
              </div>
            </div>
          ))}
          {Number.isSafeInteger(amount) && amount > 0 && (
            <p role="status">
              {stock} on hand + {amount} extra = {stock + amount} total
            </p>
          )}
        </>
      )}
      {error && (
        <p className="text-destructive" role="alert">
          {error}
        </p>
      )}
      {!unavailable && (
        <div className="flex justify-end">
          <Button
            disabled={!legacy && (ending ? !unitsLeft || !reason.trim() : !amount)}
            onClick={prepare}
          >
            {legacy ? "End earlier rule" : ending ? "Review stock-out" : "Review intake"}
          </Button>
        </div>
      )}
    </section>
  );
}
