import { Input } from "@/components/ui/input";
import { r2 } from "@/core/types/pos-types";
import { type TicketDiscount } from "@/lib/authorization";
import { formatMoney } from "@/lib/currency";
import { net, type previewDecision } from "@/lib/approval-decision-preview";

export function ApprovalDiscountEditor({
  id,
  entries,
  draft,
  preview,
  onChange,
}: {
  id: string;
  entries: TicketDiscount[];
  draft: Record<number, string>;
  preview: ReturnType<typeof previewDecision>;
  onChange: (index: number, value: string) => void;
}) {
  const grid =
    "grid min-w-[30rem] grid-cols-[minmax(0,1fr)_5rem_6.25rem_6rem] items-center gap-2 px-3 py-2.5 text-right";
  return (
    <section className="space-y-3 text-sm" aria-label="Discounts on this bill">
      <div
        className="overflow-x-auto rounded-xl border tabular-nums"
        role="region"
        aria-label="Requested discounts"
        tabIndex={0}
      >
        <div className={grid + " bg-primary/5 text-xs text-muted-foreground"}>
          <span className="text-left">Bill</span>
          <span>Asked</span>
          <span>Grant</span>
          <span>Net</span>
        </div>
        {entries.map((entry, i) => {
          const bill = entry.index < 0;
          const grant = preview?.grants[i];
          const label = bill ? "Extra bill discount" : entry.name || "Item discount";
          return (
            <div className={grid + " border-t"} key={entry.index}>
              <label
                className="min-w-0 text-left font-semibold"
                htmlFor={`discount-${id}-${entry.index}`}
              >
                {label}
                <span className="block text-xs font-normal text-muted-foreground">
                  {bill ? "After item discounts" : entry.qty + " × " + formatMoney(entry.price)}
                </span>
                {!entry.requiresApproval && (
                  <span className="block text-xs font-normal text-muted-foreground">
                    Within cashier limit
                  </span>
                )}
              </label>
              <div className="font-semibold">
                {entry.type === "percent" ? entry.value + "%" : formatMoney(entry.value)}
                <span className="block text-xs font-normal text-muted-foreground">
                  {bill ? "Bill" : "Per unit"}
                </span>
              </div>
              <div className="flex items-center justify-end gap-1 text-primary">
                <Input
                  id={`discount-${id}-${entry.index}`}
                  className="h-10 min-w-0 border-primary text-right"
                  type="number"
                  min="0"
                  max={entry.value}
                  step="0.01"
                  required
                  value={draft[entry.index] ?? String(entry.value)}
                  onChange={(e) => onChange(entry.index, e.target.value)}
                />
                {entry.type === "percent" && "%"}
              </div>
              <div className="font-semibold">
                {!grant || !preview
                  ? "—"
                  : bill
                    ? "−" + formatMoney(preview.billSaving)
                    : formatMoney(net(grant))}
                {grant && !bill && entry.qty > 1 && (
                  <span className="block text-xs font-normal text-muted-foreground">
                    {formatMoney(r2(net(grant) / entry.qty))} each
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
      <p className="text-xs text-muted-foreground">
        Grant up to the requested value. Enter 0 to decline a discount.
      </p>
      {preview ? (
        <dl className="grid grid-cols-[1fr_auto] gap-y-2 rounded-xl bg-primary/5 p-4 text-sm [&_dd]:text-right [&_dd]:font-semibold [&_dt]:text-muted-foreground">
          {preview.totals && (
            <>
              <dt>Original bill</dt>
              <dd>{formatMoney(preview.totals.gross)}</dd>
              <dt>Discounts</dt>
              <dd>{formatMoney(preview.totals.saving)}</dd>
            </>
          )}
          <dt>Highest combined discount</dt>
          <dd>{preview.highest.toFixed(2)}%</dd>
          {preview.totals && (
            <>
              <dt className="border-t pt-2 text-base">Customer pays</dt>
              <dd className="border-t pt-2 text-base">{formatMoney(preview.totals.total)}</dd>
            </>
          )}
        </dl>
      ) : (
        <p role="alert" className="text-destructive">
          Enter a value between zero and the amount requested for each discount.
        </p>
      )}
    </section>
  );
}
