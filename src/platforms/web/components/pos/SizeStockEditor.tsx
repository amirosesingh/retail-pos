import { useLayoutEffect, useRef, useState } from "react";
import { Pencil, X } from "lucide-react";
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
  archiveIntakeError,
  scanQuantityBarcode,
  reviewQuantities,
  barcodes,
  fixedProgress,
  intakeUnits,
  stageQuantity,
  verifyQuantityList,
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
  importExcel?: () => void;
  close: () => void;
  setBusy: (message: string) => void;
  initial: {
    product?: Product;
    plan?: QuantityReview[];
    done?: number;
  };
  onAttempt: (plan: QuantityReview[], done: number) => QuantityAttempt;
  onConfirmed: (attempt: QuantityAttempt) => boolean;
  checkHistory: () => void;
  create: boolean;
};
const emptyEntries = (p: Product) => barcodes(p).map(() => ({ count: "", hidden: "" }));

export default function SizeStockEditor({
  admin,
  staff,
  shop,
  products,
  rules,
  initial,
  importExcel,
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
  const [focusIndex, setFocusIndex] = useState(0);
  const [entries, setEntries] = useState<ReturnType<typeof emptyEntries>>([]);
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

  const [basket, setBasket] = useState<QuantityReview[]>([]);
  const [editingNew, setEditingNew] = useState<string>();
  const inList = basket.some(({ change }) => change.product === recordId(id));
  const totalUnits = basket.reduce((sum, row) => sum + intakeUnits(row), 0);

  function choose(p: Product, index = 0) {
    const previous = basket.find(({ change }) => change.product === recordId(p.id));
    setId(p.id);
    setEnding(false);
    setEntries(
      barcodes(p).map(({ code }) => {
        const c = previous?.change.counts?.find((c) => c.code === code);
        return { count: c ? String(c.qty) : "", hidden: c?.units ? String(c.units) : "" };
      }),
    );
    setFocusIndex(index);
    setError("");
  }

  function editRow(row: QuantityReview) {
    if (row.change.price !== undefined) {
      if (!create) return setError("Check product creation permission.");
      setEditingNew(row.change.product);
      setDraft({
        barcode: row.change.barcode!,
        name: row.name,
        price: row.change.price,
        units: String(intakeUnits(row)),
      });
      setError("");
      return;
    }
    const p = products.find((p) => recordId(p.id) === row.change.product);
    if (!p) return setError("Product unavailable. Remove it from the list and refresh Inventory.");
    choose(
      p,
      Math.max(
        0,
        barcodes(p).findIndex((b) => row.change.counts?.some((c) => c.code === b.code && c.units)),
      ),
    );
  }

  function showList() {
    setId("");
    setDraft(undefined);
    setEditingNew(undefined);
    setSearch("");
    list.setPage(1);
    setError("");
  }

  function reviewList(rows: QuantityReview[]) {
    setError("");
    review.setPage(1);
    setPlan(verifyQuantityList(rows, products, branch, rules, create));
  }

  function stage(row: QuantityReview, more: boolean) {
    const rows = stageQuantity(basket, row);
    if (!more) reviewList(rows);
    setBasket(rows);
    showList();
  }

  function prepareNew(more: boolean) {
    if (!draft || !create) return;
    try {
      const [row] = reviewQuantities(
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
      if (!row?.change.price)
        throw Error("Barcode already exists. Choose the product from the list.");
      if (editingNew) row.change.product = editingNew;
      stage(row, more);
    } catch (e) {
      setError((e as Error).message);
    }
  }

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
  const restores = plan.filter(({ change }) => change.restoreArchived).length;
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
        {plan.length > 1 && (
          <p className="font-medium">
            {plan.length} products · {plan.reduce((sum, row) => sum + intakeUnits(row), 0)} units
            <span className="block text-xs font-normal text-muted-foreground">
              One confirmation saves each product in order. Retry continues from the first
              unconfirmed product.
            </span>
          </p>
        )}
        {restores > 0 && (
          <p className="rounded-lg bg-muted p-2 font-medium">
            {restores} archived {restores === 1 ? "product" : "products"} will return to the active
            catalogue. Existing prices stay the same.
          </p>
        )}
        <div className="max-h-[38dvh] divide-y overflow-y-auto rounded-xl border">
          {review.pageItems.map(({ name, change }, i) => (
            <div key={change.operation} className="p-3 [overflow-wrap:anywhere]">
              <strong>{name}</strong>
              {i + review.from <= done && " · Saved"}
              {change.restoreArchived && <p>Restore archived product · {change.barcode}</p>}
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
            {done} of {plan.length} confirmed. {error} Retry uses the original request. Check
            History before entering stock again.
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
                    : restores
                      ? "Restore and confirm intake"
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
              autoFocus={editingNew ? field === "units" : field === "barcode"}
              onFocus={(e) => {
                if (field === "units") e.currentTarget.select();
              }}
              onKeyDown={(e) => {
                if (field === "units" && e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  prepareNew(true);
                }
              }}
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
          <Button variant="ghost" onClick={showList}>
            Back
          </Button>
          <Button variant="outline" onClick={() => prepareNew(true)}>
            {editingNew ? "Update list" : "Add & scan next"}
          </Button>
          <Button onClick={() => prepareNew(false)}>Review intake</Button>
        </div>
      </section>
    );
  if (!product)
    return (
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <strong>Hidden quantity</strong>
          {!basket.length && (
            <div className="flex gap-2">
              {importExcel && (
                <Button variant="outline" size="sm" onClick={importExcel}>
                  Import Excel
                </Button>
              )}
              <Button variant="outline" size="sm" onClick={back}>
                Back
              </Button>
            </div>
          )}
        </div>
        <p className="text-sm">
          {basket.length
            ? "Scan another barcode or edit the list. Nothing is saved until confirmation."
            : "Scan, enter a quantity and press Enter for the next item. Regular units sell first."}
        </p>
        <Input
          aria-label="Find product or size"
          autoFocus
          placeholder="Scan barcode or search by name"
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing || !e.currentTarget.value.trim())
              return;
            e.preventDefault();
            try {
              const added = basket.find(
                ({ change }) =>
                  change.price !== undefined &&
                  change.barcode?.trim().toLowerCase() ===
                    e.currentTarget.value.trim().toLowerCase(),
              );
              if (added) return editRow(added);
              const match = scanQuantityBarcode(products, e.currentTarget.value);
              choose(match.product, match.index);
            } catch (err) {
              setError((err as Error).message);
            }
          }}
          value={search}
          onChange={(e) => {
            setError("");
            setSearch(e.target.value);
            list.setPage(1);
          }}
        />
        {error && <p role="alert">{error}</p>}
        {basket.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <strong className="text-sm" role="status">
                {basket.length} {basket.length === 1 ? "product" : "products"} · {totalUnits}{" "}
                {totalUnits === 1 ? "unit" : "units"}
              </strong>
              <Button
                size="sm"
                onClick={() => {
                  try {
                    reviewList(basket);
                  } catch (e) {
                    setError((e as Error).message);
                  }
                }}
              >
                Review intake
              </Button>
            </div>
            <div className="max-h-[31dvh] overflow-y-auto rounded-xl border">
              <table
                className="w-full table-fixed text-left text-sm"
                aria-label="Additional stock list"
              >
                <thead className="sticky top-0 bg-muted text-xs text-muted-foreground">
                  <tr>
                    <th className="p-2 font-medium">Product / barcode</th>
                    <th className="w-12 text-center font-medium">Qty</th>
                    <th className="w-20">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {basket.map((row) => (
                    <tr key={row.change.product}>
                      <td className="p-2 [overflow-wrap:anywhere]">
                        <span className="font-medium">{row.name}</span>
                        {row.change.restoreArchived && (
                          <span className="text-xs text-muted-foreground"> · Restore</span>
                        )}
                        {row.change.price !== undefined && (
                          <span className="text-xs text-muted-foreground"> · New</span>
                        )}
                        {row.change.counts
                          ?.filter((c) => c.units)
                          .map((c) => (
                            <span className="block text-xs text-muted-foreground" key={c.code}>
                              {c.code || row.change.barcode}
                              {row.change.counts!.length > 1 && " × " + c.units}
                            </span>
                          ))}
                      </td>
                      <td className="text-center font-medium tabular-nums [overflow-wrap:anywhere]">
                        {intakeUnits(row)}
                      </td>
                      <td>
                        <div className="flex justify-end">
                          <Button
                            size="icon"
                            variant="ghost"
                            className="size-9"
                            aria-label={"Edit " + row.name}
                            title="Edit quantity"
                            onClick={() => editRow(row)}
                          >
                            <Pencil className="size-4" />
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            className="size-9"
                            aria-label={"Remove " + row.name + " from list"}
                            title="Remove from list"
                            onClick={() => {
                              setBasket(basket.filter((item) => item !== row));
                              setError("");
                            }}
                          >
                            <X className="size-4" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
        {create && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => setDraft({ barcode: search.trim(), name: "", price: "", units: "" })}
          >
            New product
          </Button>
        )}
        {(!basket.length || term) && (
          <>
            <div className="max-h-[32dvh] divide-y overflow-y-auto rounded-xl border">
              {list.pageItems.map((p) => (
                <button
                  key={p.id}
                  className="block w-full p-3 text-left hover:bg-muted [overflow-wrap:anywhere]"
                  onClick={() =>
                    choose(
                      p,
                      Math.max(
                        0,
                        barcodes(p).findIndex((b) => b.barcode?.toLowerCase() === term),
                      ),
                    )
                  }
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
          </>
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
  const blocked = rule.has(recordId(product.id))
    ? "Restore the whole-product rule before entering a quantity."
    : ending && product.archived
      ? "Check the archived product in Inventory."
      : archiveIntakeError(product, rule.restoreIntake);
  const unitsLeft = balances?.reduce((n, b) => n + (b.left ?? 0), 0) ?? 0;
  const unavailable = !legacy && (mismatch || blocked || (ending && !run));
  const goBack = () => {
    if (initial.product) {
      back();
      return;
    }
    showList();
  };
  const amount = entries.reduce((n, e) => n + Number(e.hidden), 0);
  function prepare(more = false) {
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
      } else {
        const row = reviewQuantity(
          product,
          branch,
          rules,
          entries.map((e) => ({ ...e, hidden: e.hidden || "0" })),
        );
        stage(row, more);
      }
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
          {blocked || "Quantity changed or needs review. Reopen History to check."}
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
          {basket.length > 0 && (
            <p className="text-xs text-muted-foreground">
              {basket.length} in list · {totalUnits} units{inList && " · Editing this product"}
            </p>
          )}
          {product.archived && (
            <p>Archived · Confirming these units will restore this product at its current price.</p>
          )}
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
                    autoFocus={i === focusIndex}
                    onFocus={(e) => e.currentTarget.select()}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing && amount > 0) {
                        e.preventDefault();
                        prepare(true);
                      }
                    }}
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
        <div className="flex flex-wrap justify-end gap-2">
          {!ending && !legacy && (
            <Button variant="outline" disabled={!amount} onClick={() => prepare(true)}>
              {inList ? "Update list" : "Add & scan next"}
            </Button>
          )}
          <Button
            disabled={!legacy && (ending ? !unitsLeft || !reason.trim() : !amount)}
            onClick={() => prepare()}
          >
            {legacy ? "End earlier rule" : ending ? "Review stock-out" : "Review intake"}
          </Button>
        </div>
      )}
    </section>
  );
}
