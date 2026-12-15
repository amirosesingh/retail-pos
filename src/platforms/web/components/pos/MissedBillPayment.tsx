import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { money } from "@/lib/pos-store";
import type { MissedBillOptions } from "@/lib/missed-bill-input";
import {
  billCents,
  emptyTender,
  missedPayments,
  type LateTender,
} from "@/lib/missed-bill-payments";
import { ThemedSelect } from "./ThemedSelect";

export function MissedBillPayment({
  settings,
  total,
  value,
  onChange,
  disabled,
}: {
  settings: MissedBillOptions;
  total: number;
  value: LateTender;
  onChange: (next: LateTender) => void;
  disabled: boolean;
}) {
  const pay = missedPayments(total, value, settings);
  const split = value.method === "split";
  const noMachine = !settings.machines.length;
  const machine = settings.machines.find((m) => m.id === value.accountId);
  const choices = settings.methods.filter((t) => t.code !== "card" || !noMachine);
  return (
    <section className="space-y-4 rounded-2xl border bg-card p-4">
      <h3 className="font-semibold">How did the customer pay?</h3>
      <p className="text-sm text-muted-foreground">
        Enter amounts already received. This does not charge the customer.
      </p>
      <div className="flex flex-wrap gap-2">
        {[
          ...settings.methods,
          ...(choices.length > 1 ? [{ code: "split" as const, name: "Split" }] : []),
        ].map((t) => (
          <Button
            type="button"
            key={t.code}
            aria-pressed={value.method === t.code}
            disabled={disabled || (t.code === "card" && noMachine)}
            variant={value.method === t.code ? "default" : "outline"}
            className="flex-1 rounded-xl"
            onClick={() => {
              if (value.method === t.code) return;
              onChange({
                ...emptyTender(t.code),
                accountId: settings.machines.length === 1 ? settings.machines[0].id : "",
              });
            }}
          >
            {t.name}
          </Button>
        ))}
      </div>
      {noMachine && settings.methods.some((t) => t.code === "card") && (
        <p className="text-sm text-muted-foreground">
          To record a card, configure a machine for this shop in Payment accounts.
        </p>
      )}
      {!choices.length && (
        <p role="alert">No supported payment method is available for this branch.</p>
      )}
      {choices
        .filter((t) => split || value.method === t.code)
        .map((t) => {
          const code = t.code;
          const active = !split || (billCents(value.paid[code] ?? "") ?? 0) > 0;
          const label = code === "cash" ? "Cash handed over" : t.name + " received";
          const setAmount = (amount: string) =>
            onChange({ ...value, paid: { ...value.paid, [code]: amount } });
          return (
            <div key={code} className="space-y-2">
              <label className="grid gap-1 text-sm">
                {label}
                <span className="flex gap-2">
                  <Input
                    aria-label={label}
                    inputMode="decimal"
                    maxLength={12}
                    value={value.paid[code] ?? ""}
                    placeholder="0.00"
                    onChange={(e) => setAmount(e.target.value)}
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    aria-label={"Use balance for " + t.name}
                    onClick={() => {
                      const other = Object.entries(value.paid).reduce(
                        (n, [k, v]) => n + (k === code ? 0 : (billCents(v) ?? 0)),
                        0,
                      );
                      setAmount((Math.max(0, total - other) / 100).toFixed(2));
                    }}
                  >
                    {split ? "Balance" : "Exact"}
                  </Button>
                </span>
              </label>
              {active && code === "card" && (
                <>
                  <div className="space-y-1 text-sm">
                    Bank / card machine
                    <ThemedSelect
                      ariaLabel="Bank / card machine"
                      disabled={disabled}
                      placeholder="Select a machine"
                      options={settings.machines.map((m) => ({
                        value: m.id,
                        label: [m.name, m.bankName].filter(Boolean).join(" · "),
                      }))}
                      value={value.accountId}
                      onChange={(id) => onChange({ ...value, accountId: id, cardType: "" })}
                    />
                  </div>
                  {!!machine?.acceptedCards.length && (
                    <div className="flex flex-wrap gap-2" role="group" aria-label="Card type">
                      <span className="w-full text-sm">Card type</span>
                      {machine.acceptedCards.map((name) => (
                        <Button
                          type="button"
                          key={name}
                          className="rounded-xl"
                          aria-pressed={value.cardType === name}
                          variant={value.cardType === name ? "default" : "outline"}
                          onClick={() => onChange({ ...value, cardType: name })}
                        >
                          {name}
                        </Button>
                      ))}
                    </div>
                  )}
                </>
              )}
              {active && t.requiresReference && (
                <label className="grid gap-1 text-sm">
                  {t.name} slip / reference
                  <Input
                    maxLength={128}
                    value={value.references[code] ?? ""}
                    onChange={(e) =>
                      onChange({
                        ...value,
                        references: { ...value.references, [code]: e.target.value },
                      })
                    }
                  />
                </label>
              )}
            </div>
          );
        })}
      <div className="space-y-2 text-sm tabular-nums" role="status">
        {pay.kept > 0 && (
          <>
            <p className="flex justify-between">
              Change given <b>{money(pay.change / 100)}</b>
            </p>
            <p className="flex justify-between">
              Cash kept <b>{money(pay.kept / 100)}</b>
            </p>
          </>
        )}
        {value.method && (
          <p className="rounded-xl bg-muted p-3">
            {pay.remaining
              ? "Remaining " + money(pay.remaining / 100)
              : pay.error || "Payment matches the bill · " + money(total / 100)}
          </p>
        )}
      </div>
    </section>
  );
}
