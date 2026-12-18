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
  return (
    <section className="discount-editor space-y-3 text-sm" aria-label="Discounts on this bill">
      <div className="rounded-xl border tabular-nums" role="group" aria-label="Requested discounts">
        <div className="discount-grid bg-primary/5 text-xs text-muted-foreground">
          <span className="discount-item">Item or bill</span>
          <span>Requested</span>
          <span>Grant</span>
          <span>Net</span>
        </div>
        {entries.map((entry, i) => {
          const bill = entry.index < 0;
          const grant = preview?.grants[i];
          const label = bill ? "Extra bill discount" : entry.name || "Item discount";
          const fieldId = `discount-${id}-${entry.index}`;
          const value = draft[entry.index] ?? String(entry.value);
          const invalid = !value.trim() || !Number.isFinite(Number(value)) ||
            Number(value) < 0 || Number(value) > entry.value;
          return (
            <div className="discount-grid border-t" key={entry.index}>
              <label
                className="discount-item font-semibold"
                htmlFor={fieldId}
              >
                <span className="sr-only">Grant {entry.type === "percent" ? "percentage" : "amount"} for </span>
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
                  id={fieldId}
                  className="h-11 min-w-0 border-primary px-2 text-right text-base"
                  inputMode="decimal"
                  aria-invalid={invalid || undefined}
                  aria-describedby={invalid ? `${fieldId}-error` : undefined}
                  onFocus={(event) => event.currentTarget.select()}
                  type="number"
                  min="0"
                  max={entry.value}
                  step="0.01"
                  required
                  value={value}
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
              {invalid && <p className="col-span-full text-left text-xs text-destructive" id={`${fieldId}-error`}>
                Enter 0 to {entry.type === "percent" ? entry.value + "%" : formatMoney(entry.value)}.
              </p>}
            </div>
          );
        })}
      </div>
      <p className="text-xs text-muted-foreground">
        Grant up to the requested value. Enter 0 to decline a discount.
      </p>
      {preview ? (
        <dl className="grid grid-cols-[minmax(0,1fr)_minmax(0,auto)] gap-2 rounded-xl bg-primary/5 p-4 text-sm [&_dd]:text-right [&_dd]:font-semibold [&_dt]:text-muted-foreground">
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
