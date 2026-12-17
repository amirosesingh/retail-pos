import { useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ThemedSelect } from "./ThemedSelect";
import { usePos, money, stockAt } from "@/lib/pos-store";
import { useAuth } from "@/lib/pos-auth";
import { createCatalogueVisibility } from "@/lib/branch-policy";
import { sameBranchId } from "@/lib/branch-id";
import {
  effectiveTimeZone,
  posDateTimeToIso,
  posDateTimeInput,
  shiftCalendarDay,
} from "@/lib/time-zone";
import { getPosCallerAuth } from "@/lib/pos-caller-auth";
import {
  addMissedBill,
  listMissedBillCashiers,
  readMissedBillOptions,
} from "@/lib/missed-bill-client";
import { missedBillInput, type MissedBillInput } from "@/lib/missed-bill-input";
import { matchesDailyReceipt } from "@/lib/missed-bill-reference";
import { invalidateMissedBillReports, pageDataScope } from "@/lib/page-data-cache";
import { withReadDeadline } from "@/lib/read-retry";

import {
  emptyTender,
  missedPayments,
  lineCents,
  type HistoricalLine,
} from "@/lib/missed-bill-payments";
import { MissedBillProducts } from "./MissedBillProducts";
import { MissedBillPayment } from "./MissedBillPayment";

export function AddMissedBillDialog({
  onSaved,
}: {
  onSaved: (result: {
    saleId: string;
    receiptNo: string;
    receiptJson?: string;
    storeId: string;
  }) => void;
}) {
  const { isAdmin, user } = useAuth();
  if (!isAdmin) return null;
  return <AdminEntry key={JSON.stringify(pageDataScope(user))} onSaved={onSaved} />;
}

function AdminEntry({ onSaved }: Parameters<typeof AddMissedBillDialog>[0]) {
  const queryClient = useQueryClient();
  const { state, currentStore } = usePos();
  const { isAdmin, user } = useAuth();
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState("");
  const [cashier, setCashier] = useState("");
  const [shift, setShift] = useState("none");
  const [reference, setReference] = useState("");
  const [reason, setReason] = useState("");
  const [stock, setStock] = useState("");
  const [stockReason, setStockReason] = useState("");
  const [step, setStep] = useState(0);
  const [lines, setLines] = useState<HistoricalLine[]>([]);
  const [tender, setTender] = useState(emptyTender());
  const [reviewed, setReviewed] = useState(false);
  const [confirmedMatch, setConfirmedMatch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [locked, setLocked] = useState(false);
  const inFlight = useRef(false);
  const clientKey = useRef(crypto.randomUUID());
  const submitted = useRef<MissedBillInput | null>(null);
  const branchAtOpen = useRef(currentStore.id);
  const branchChanged = !sameBranchId(branchAtOpen.current, currentStore.id);
  const cashiers = useQuery({
    queryKey: ["missed-bill-cashiers", ...pageDataScope(user), currentStore.id],
    enabled: open && isAdmin && Boolean(currentStore.id) && !branchChanged,
    staleTime: 0,
    gcTime: 300_000,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: ({ signal }) =>
      withReadDeadline(async () => {
        const result = await listMissedBillCashiers({
          data: { ...(await getPosCallerAuth()), storeId: currentStore.id },
          signal,
        });
        if (!result.ok) throw new Error(result.error);
        return result.rows;
      }, 20_000),
  });
  const catalogue = useMemo(() => {
    if (!open || branchChanged) return [];
    const visible = createCatalogueVisibility(state.settings, state.stores, state.transfers);
    return state.products.filter((p) => visible(p, currentStore.id));
  }, [
    open,
    branchChanged,
    state.settings,
    state.stores,
    state.transfers,
    state.products,
    currentStore.id,
  ]);
  const productsById = useMemo(() => new Map(catalogue.map((p) => [p.id, p])), [catalogue]);
  const totals = lines.map(lineCents);
  const total = totals.reduce<number>((sum, t) => sum + (t ?? 0), 0);
  const day = step === 2 ? date.slice(0, 10) : "";
  const reviewItems = day
    ? lines.map(({ productId, quantity }) => ({ productId, quantity: Number(quantity) }))
    : [];
  const settings = useQuery({
    queryKey: [
      "missed-bill-options",
      ...pageDataScope(user),
      currentStore.id,
      day,
      day ? total : 0,
      reviewItems,
    ],
    enabled: open && isAdmin && !branchChanged && !locked && !!currentStore.id,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: ({ signal }) =>
      withReadDeadline(async () => {
        const result = await readMissedBillOptions({
          signal,
          data: {
            ...(await getPosCallerAuth()),
            storeId: currentStore.id,
            ...(day
              ? {
                  day: {
                    start: posDateTimeToIso(day + "T00:00"),
                    end: posDateTimeToIso(shiftCalendarDay(day, 1) + "T00:00"),
                    amount: total / 100,
                    items: reviewItems,
                  },
                }
              : {}),
          },
        });
        if (!result.ok) throw new Error(result.error);
        if (day && result.options.reviewKey === undefined)
          throw new Error("Update the app to review matching receipts before saving.");
        return result.options;
      }, 20_000),
  });
  const matchKey = settings.data?.reviewKey;
  const needsConfirmation = !!matchKey && confirmedMatch !== matchKey;
  const settlement = missedPayments(total, tender, settings.data);
  const cashierName = cashiers.data?.find((person) => person.userId === cashier)?.name;
  const disabled = busy || locked || branchChanged;
  const waiting =
    !settings.isSuccess || settings.isFetching || !cashiers.isSuccess || cashiers.isFetching;
  const reset = () => {
    setDate("");
    setCashier("");
    setShift("none");
    setReference("");
    setReason("");
    setStock("");
    setStockReason("");
    setLines([]);
    setStep(0);
    setTender(emptyTender());
    setConfirmedMatch("");
    setReviewed(false);
    setError("");
    setLocked(false);
    submitted.current = null;
    clientKey.current = crypto.randomUUID();
  };
  const changeStep = (next: number) => {
    setError("");
    setReviewed(false);
    setConfirmedMatch("");
    setStep(next);
  };
  const save = async () => {
    if (inFlight.current || !isAdmin) return;
    if (branchChanged) {
      setError("Return to the branch where this entry was started before saving.");
      return;
    }
    if (!navigator.onLine) {
      setError(
        "An online connection is required. Your form is retained; no offline transaction was queued.",
      );
      return;
    }
    try {
      setError("");
      const retrying = Boolean(submitted.current);
      if (!submitted.current) {
        if (waiting)
          throw new Error("Verify the cashier, payment settings and receipt history first.");
        if (!settings.data?.dailyNumbers)
          throw new Error(
            "The branch needs the daily receipt update before you can record a missed bill.",
          );
        const occurredAt = posDateTimeToIso(date);
        if (Date.parse(occurredAt) > Date.now())
          throw new Error("The original sale cannot be in the future.");
        if (!cashierName) throw new Error("Choose the original cashier.");
        if (!lines.length || lines.some((l) => !productsById.has(l.productId)))
          throw new Error("Check the items in this shop’s catalogue.");
        if (totals.includes(null) || total <= 0 || total > 10_000_000_000)
          throw new Error(
            "Check the item quantities, original prices, costs, discounts and taxes.",
          );
        if (step === 0) return changeStep(1);
        if (settlement.error) throw new Error(settlement.error);
        if (step === 1) return changeStep(2);
        if (!stock || stockReason.trim().length < 3 || reason.trim().length < 3)
          throw new Error(
            "Choose how stock was handled and explain both the adjustment and the late entry.",
          );
        if (needsConfirmation)
          throw new Error("Confirm this is a separate sale from the matching receipts.");
        if (!reviewed)
          throw new Error("Confirm the original details and prior payment.");
        const input = missedBillInput.safeParse({
          checkoutVersion: 3,
          ...(matchKey ? { separateSaleKey: confirmedMatch } : {}),
          receiptDay: date.slice(0, 10).replaceAll("-", ""),
          receiptZone: effectiveTimeZone(),
          storeId: currentStore.id,
          clientKey: clientKey.current,
          originalReference: reference,
          occurredAt,
          cashierId: cashier,
          originalShiftId: shift === "none" ? null : shift,
          reason,
          stockHandling: stock,
          stockReason,
          items: lines.map((line) => ({
            productId: line.productId,
            quantity: Number(line.quantity),
            unitPrice: Number(line.unitPrice),
            unitCost: Number(line.unitCost),
            discountAmount: Number(line.discountAmount),
            taxAmount: Number(line.taxAmount),
          })),
          payments: settlement.payments,
        });
        if (!input.success)
          throw new Error(input.error.issues[0]?.message ?? "Check the historical bill fields.");
        submitted.current = input.data;
        setLocked(true);
      }
      inFlight.current = true;
      setBusy(true);
      const entry = submitted.current;
      const result = await withReadDeadline(
        async () => addMissedBill({ data: { ...entry, ...(await getPosCallerAuth()) } }),
        45_000,
      );
      if (!result.ok) {
        if (!retrying && "canEdit" in result && result.canEdit) {
          submitted.current = null;
          setLocked(false);
          setReviewed(false);
          setConfirmedMatch("");
          void settings.refetch();
        }
        throw new Error(result.error);
      }
      if (
        result.saleId !== entry.clientKey ||
        !matchesDailyReceipt(result.receiptNo, entry.receiptDay, currentStore.code) ||
        !result.receiptJson
      )
        throw new Error("Could not verify this receipt. Check history and retry this same entry.");
      setOpen(false);
      reset();
      toast.success(`Missed bill ${result.receiptNo} recorded. No new payment was collected.`);
      try {
        void invalidateMissedBillReports(queryClient);
        onSaved({ ...result, storeId: entry.storeId });
      } catch {
        toast.warning("Bill recorded. Reload receipt history to see it.");
      }
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Could not save. Retry the same entry after reconnecting.",
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  return (
    <>
      <Button
        variant="outline"
        onClick={() => {
          if (!submitted.current) {
            if (!sameBranchId(branchAtOpen.current, currentStore.id)) reset();
            branchAtOpen.current = currentStore.id;
          }
          setOpen(true);
        }}
      >
        <Plus className="size-4" />
        Add missed bill
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!busy) setOpen(next);
        }}
      >
        <DialogContent className="flex h-[100dvh] max-h-[100dvh] w-screen max-w-none flex-col gap-3 overflow-hidden p-3 sm:h-auto sm:max-h-[94dvh] sm:max-w-5xl sm:p-5">
          <DialogHeader>
            <DialogTitle>Add missed bill · {currentStore.name}</DialogTitle>
          </DialogHeader>
          <div className="flex gap-1 border-b" aria-label="Missed bill steps">
            {["Sale & items", "Payment", "Review"].map((name, i) => (
              <button
                type="button"
                key={name}
                aria-current={i === step ? "step" : undefined}
                disabled={disabled || i >= step}
                onClick={() => changeStep(i)}
                className={
                  "flex-1 border-b-2 py-2 text-xs font-semibold sm:text-sm " +
                  (step === i
                    ? "border-primary text-primary"
                    : "border-transparent text-muted-foreground")
                }
              >
                {i + 1}. {name}
              </button>
            ))}
          </div>
          {branchChanged && (
            <p role="alert">Branch changed. Return to the original branch before continuing.</p>
          )}
          {!branchChanged && (
            <div
              className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-1 pb-2 sm:flex-auto"
              key={step}
            >
              <p className="text-xs text-muted-foreground">
                Online entry for a payment already received. This does not charge the customer or
                open the drawer.
              </p>
              {!locked && (settings.isError || settings.fetchStatus === "paused") && (
                <div role="alert" className="text-sm text-destructive">
                  {settings.error?.message ?? "Connect online to verify this branch."}
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      void settings.refetch();
                      void cashiers.refetch();
                    }}
                  >
                    Retry connection
                  </Button>
                </div>
              )}
              <fieldset disabled={disabled} className="min-w-0 space-y-3">
                <section hidden={step !== 0} className="space-y-3">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Label className="space-y-1">
                      Original date/time ({effectiveTimeZone()})
                      <Input
                        type="datetime-local"
                        value={date}
                        onChange={(e) => {
                          setDate(e.target.value);
                          setShift("none");
                        }}
                      />
                    </Label>
                    <div className="space-y-1">
                      <Label>Original cashier</Label>
                      <ThemedSelect
                        value={cashier}
                        onChange={setCashier}
                        placeholder={
                          cashiers.isFetching
                            ? "Loading original cashiers…"
                            : "Select original cashier"
                        }
                        ariaLabel="Original cashier"
                        options={(cashiers.data ?? []).map((person) => ({
                          value: person.userId,
                          label: `${person.name} · ${person.userId}`,
                        }))}
                        disabled={busy || locked || branchChanged || cashiers.isFetching}
                      />
                      {cashiers.isError && (
                        <div role="alert" className="text-xs text-destructive">
                          {cashiers.error.message}{" "}
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={cashiers.isFetching}
                            onClick={() => void cashiers.refetch()}
                          >
                            Retry cashiers
                          </Button>
                        </div>
                      )}
                      {cashiers.fetchStatus === "paused" && (
                        <p role="status" className="text-xs text-muted-foreground">
                          Connect online to load the original cashier accounts.
                        </p>
                      )}
                      {cashiers.isSuccess && cashiers.data.length === 0 && (
                        <p role="status" className="text-xs text-muted-foreground">
                          No active cashiers are assigned to this branch or all branches.
                        </p>
                      )}
                    </div>
                    <Label className="space-y-1">
                      Original paper/reference number (if available)
                      <Input
                        value={reference}
                        maxLength={128}
                        onChange={(e) => setReference(e.target.value)}
                      />
                    </Label>
                    <div className="space-y-1">
                      <Label>Original shift reference</Label>
                      <ThemedSelect
                        value={shift}
                        onChange={setShift}
                        ariaLabel="Original shift reference"
                        options={[
                          { value: "none", label: "Unknown / no shift reference" },
                          ...state.shifts
                            .filter((s) => sameBranchId(s.storeId, currentStore.id))
                            .map((s) => ({ value: s.id, label: `${s.openedAt} · ${s.status}` })),
                        ]}
                        disabled={busy || locked || branchChanged}
                      />
                    </div>
                  </div>
                  <MissedBillProducts
                    products={catalogue}
                    store={currentStore.id}
                    lines={lines}
                    onChange={setLines}
                  />
                </section>
                {step !== 0 && (
                  <div className="grid min-w-0 gap-3 md:grid-cols-2">
                    {step === 1 && settings.data && (
                      <MissedBillPayment
                        settings={settings.data}
                        value={tender}
                        onChange={setTender}
                        total={total}
                        disabled={disabled}
                      />
                    )}
                    <section className="min-w-0 space-y-2 rounded-2xl border bg-card p-4 text-sm">
                      <h3 className="font-semibold">Original sale · {date.replace("T", " ")}</h3>
                      <p className="text-xs text-muted-foreground">
                        Receipt · {currentStore.code.toUpperCase().replace(/[^A-Z0-9]/g, "")}-MB01-
                        {date.slice(0, 10).replaceAll("-", "")}-… · Number assigned on save
                      </p>
                      <p>
                        Original cashier · {cashierName} ({cashier})
                      </p>
                      <p className="rounded-xl bg-muted p-2">
                        Entered by · {user?.name} ({user?.staffId})
                      </p>
                      {lines.map((l) => (
                        <div key={l.productId} className="flex justify-between gap-3 border-t pt-2">
                          <span className="min-w-0 break-words">
                            {l.quantity} × {l.name}
                            <small className="block text-muted-foreground">
                              {l.sku} · {money(+l.unitPrice)} each · Cost {money(+l.unitCost)}
                            </small>
                          </span>
                          <b>{money((lineCents(l) ?? 0) / 100)}</b>
                        </div>
                      ))}
                      {step === 2 && (
                        <>
                          {(submitted.current?.payments ?? settlement.payments).map((p) => (
                            <div key={p.method} className="border-t pt-2">
                              <div className="flex justify-between">
                                <span>
                                  {settings.data?.methods.find((m) => m.code === p.method)?.name ??
                                    p.method}
                                </span>
                                <b>{money(p.amount)}</b>
                              </div>
                              {p.cashTendered !== undefined && (
                                <p>
                                  Cash handed over {money(p.cashTendered)} · Change{" "}
                                  {money(p.cashTendered - p.amount)}
                                </p>
                              )}
                              {p.bankName && (
                                <p>{[p.bankName, p.cardType].filter(Boolean).join(" · ")}</p>
                              )}
                              {p.reference && <p>Reference · {p.reference}</p>}
                            </div>
                          ))}
                          {matchKey && settings.data && (
                            <div className="space-y-2 rounded-xl border border-amber-500 p-3">
                              <p role="status" className="font-medium">Possible duplicate sale</p>
                              <p>The same items, quantities and total appear on these receipts for this day.</p>
                              <ul className="space-y-1 break-words text-xs">
                                {settings.data.matches.map((m) => (
                                  <li key={m.billNumber}>
                                    {m.billNumber} · {posDateTimeInput(m.time).slice(11)} · {m.method ?? "Unknown payment"}
                                  </li>
                                ))}
                              </ul>
                              {(settings.data.matchCount ?? 0) > 6 && (
                                <p>Showing the latest 6 of {settings.data.matchCount} matches. Check Bill Search &amp; History for the others.</p>
                              )}
                              <label className="flex items-start gap-2">
                                <Checkbox
                                  checked={confirmedMatch === matchKey}
                                  disabled={disabled || waiting}
                                  onCheckedChange={(checked) => setConfirmedMatch(checked === true ? matchKey : "")}
                                  aria-label="I confirm this is a separate sale"
                                  className="mt-1"
                                />
                                I checked the matching receipts. This is a separate sale.
                              </label>
                            </div>
                          )}
                          {settlement.error && !locked && !waiting && (
                            <p role="alert">{settlement.error} Go back to Payment.</p>
                          )}
                        </>
                      )}
                    </section>
                  </div>
                )}
                <section hidden={step !== 2} className="space-y-3">
                  <p className="text-xs text-muted-foreground">
                    The original shift is an audit reference only. Today's drawer and issued shift
                    reports stay unchanged.
                  </p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <Label>Stock handling (required)</Label>
                      <ThemedSelect
                        value={stock}
                        onChange={(choice) => {
                          setStock(choice);
                          setStockReason("");
                          setReviewed(false);
                        }}
                        placeholder="Choose stock handling"
                        ariaLabel="Stock handling"
                        options={[
                          { value: "deduct", label: "Deduct stock once — not yet recorded" },
                          {
                            value: "already_corrected",
                            label: "Stock already corrected — do not deduct",
                          },
                        ]}
                        disabled={busy || locked || branchChanged}
                      />
                    </div>
                    <Label className="space-y-1">
                      Stock explanation / adjustment reference
                      <Textarea
                        value={stockReason}
                        maxLength={500}
                        onChange={(e) => {
                          setStockReason(e.target.value);
                          setReviewed(false);
                        }}
                      />
                    </Label>
                  </div>
                  {!locked &&
                    stock &&
                    lines.map((l) => {
                      const product = productsById.get(l.productId);
                      if (!product) return null;
                      const before = stockAt(product, currentStore.id);
                      return (
                        <p className="text-xs text-muted-foreground" key={l.productId}>
                          {l.sku} · Current estimate {before}{" "}
                          {stock === "deduct" ? "→ " + (before - Number(l.quantity)) : "unchanged"}
                        </p>
                      );
                    })}
                  <Label className="block space-y-1">
                    Reason for late entry
                    <Textarea
                      value={reason}
                      maxLength={500}
                      onChange={(e) => {
                        setReason(e.target.value);
                        setReviewed(false);
                      }}
                    />
                  </Label>
                  <label className="flex items-start gap-2 text-sm">
                    <Checkbox
                      checked={reviewed}
                      onCheckedChange={(checked) => setReviewed(checked === true)}
                      disabled={disabled || waiting || !!settlement.error}
                      className="mt-1"
                      aria-label="Historical details and prior payment verified"
                    />
                    I verified the customer already paid,
                    received the goods, and these are the original sale details.
                  </label>
                </section>
              </fieldset>
            </div>
          )}
          {error && (
            <p role="alert" className="break-words text-sm text-destructive">
              {error}
            </p>
          )}
          {locked && !busy && (
            <p role="status" className="text-xs text-muted-foreground">
              Save is unconfirmed. Check Bill Search &amp; History for an MB01 receipt on{" "}
              {date.slice(0, 10)}. Keep this form open and retry the same entry to prevent a second
              stock deduction or payment.
            </p>
          )}
          <footer className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
            <Button
              variant="outline"
              disabled={busy}
              onClick={() =>
                step && !locked && !branchChanged ? changeStep(step - 1) : setOpen(false)
              }
            >
              {step && !locked && !branchChanged ? "Back" : "Close"}
            </Button>
            <span className="text-right text-xs tabular-nums">
              Bill total
              <b className="block text-base">{totals.includes(null) ? "—" : money(total / 100)}</b>
            </span>
            <Button
              className="rounded-xl"
              disabled={
                busy ||
                branchChanged ||
                (!locked && (waiting || (step === 2 && (!reviewed || needsConfirmation || !!settlement.error))))
              }
              onClick={() => void save()}
            >
              {busy
                ? "Saving…"
                : locked
                  ? "Retry same entry"
                  : waiting
                    ? "Verifying…"
                    : ["Payment", "Review bill", "Save missed bill"][step]}
            </Button>
          </footer>
        </DialogContent>
      </Dialog>
    </>
  );
}
