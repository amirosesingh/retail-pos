/**
 * Calculator-style discount entry: five-step percentage presets plus a
 * keypad for a custom percentage or cash amount.
 */
import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, Delete, Percent, DollarSign } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { DiscountType } from "@/core/types/pos-types";

const PRESETS = [5, 10, 15, 20, 25, 30, 35, 40, 45, 50];
const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0"];

export function DiscountPad({
  open,
  onOpenChange,
  title = "Apply discount",
  itemName,
  value,
  type,
  max,
  percentOnly = false,
  onApply,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: string;
  itemName?: string;
  value: number;
  type: DiscountType;
  /** Most money this discount may take off, so a total never goes negative. */
  max?: number;
  percentOnly?: boolean;
  onApply: (value: number, type: DiscountType) => void;
  children?: React.ReactNode;
}) {
  const [entry, setEntry] = useState(value ? String(value) : "");
  const [mode, setMode] = useState<DiscountType>(value ? type : "percent");
  const [custom, setCustom] = useState(false);
  const keypadId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const expanded = mode === "amount" || custom;

  useEffect(() => {
    if (!open) return;
    setEntry(value ? String(value) : "");
    setMode(value ? type : "percent");
    setCustom(false);
  }, [open, value, type]);

  const numeric = Number(entry || 0);
  const ceiling = typeof max === "number" && Number.isFinite(max) ? max : null;
  const problem =
    entry.trim() === ""
      ? null
      : !Number.isFinite(numeric) || numeric < 0
        ? "Enter a number of zero or more."
        : mode === "percent" && numeric > 100
          ? "A percentage cannot go above 100."
          : mode === "amount" && ceiling !== null && numeric > ceiling
            ? `That is more than the ${ceiling.toFixed(2)} this discount can come off.`
            : null;
  const invalid = problem !== null;
  function apply(next: number, kind: DiscountType) {
    onApply(next, kind);
    onOpenChange(false);
  }

  const push = (k: string) =>
    setEntry((e) => (k === "." && e.includes(".") ? e : (e + k).replace(/^0(?=\d)/, "")));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[90dvh] max-w-sm gap-3 overflow-y-auto rounded-2xl"
        onOpenAutoFocus={event => {
          // Enter must not silently accept the first preset on opening.
          event.preventDefault();
          heading.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle ref={heading} tabIndex={-1} className="pr-6 outline-none">{title}</DialogTitle>
          {itemName && (
            <DialogDescription className="font-medium leading-snug [overflow-wrap:anywhere]">
              {itemName}
            </DialogDescription>
          )}
        </DialogHeader>

        {!percentOnly && <div className="flex gap-1 rounded-xl bg-muted p-1">
          {(
            [
              { t: "percent" as const, label: "Percent", icon: Percent },
              { t: "amount" as const, label: "Amount", icon: DollarSign },
            ]
          ).map((o) => (
            <button
              key={o.t}
              type="button"
              aria-pressed={mode === o.t}
              onClick={() => {
                if (mode === o.t) return;
                setMode(o.t);
                setEntry("");
                setCustom(false);
              }}
              className={`flex min-h-10 flex-1 items-center justify-center gap-1 rounded-lg text-sm ${
                mode === o.t
                  ? "bg-card font-medium text-primary shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <o.icon className="size-3.5" /> {o.label}
            </button>
          ))}
        </div>}

        {mode === "percent" && (
          <div className="grid grid-cols-5 gap-1.5" role="group" aria-label="Apply a percentage">
            {PRESETS.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => apply(p, "percent")}
                className={`min-h-11 rounded-xl border text-sm font-medium transition-colors ${
                  value === p && type === "percent"
                    ? "border-primary bg-primary/15 text-primary"
                    : "border-border hover:border-primary hover:bg-primary/5"
                }`}
              >
                {p}%
              </button>
            ))}
          </div>
        )}

        {mode === "percent" && (
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              className="h-10 min-w-0 flex-1 justify-between rounded-lg px-2"
              aria-controls={keypadId}
              aria-expanded={custom}
              onClick={() => setCustom(current => !current)}
            >
              {value && type === "percent" && !PRESETS.includes(value) ? `Custom · ${value}%` : "Custom percentage"}
              <ChevronDown className={`size-4 motion-safe:transition-transform ${custom ? "rotate-180" : ""}`} />
            </Button>
            {value > 0 && <Button variant="ghost" onClick={() => apply(0, mode)}>Clear</Button>}
          </div>
        )}
        <div
          id={keypadId}
          inert={!expanded}
          aria-hidden={!expanded}
          className={`grid motion-safe:transition-[grid-template-rows] motion-safe:duration-200 ${expanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}
        >
          <div className="min-h-0 space-y-2 overflow-hidden">
            <div className="flex items-center rounded-xl border bg-muted/40 px-3 py-2 focus-within:border-primary">
              <input
                aria-label={mode === "percent" ? "Discount percentage" : "Discount amount"}
                aria-invalid={invalid}
                inputMode="none"
                autoComplete="off"
                placeholder="0"
                value={entry}
                onChange={event => {
                  if (/^\d*\.?\d*$/.test(event.target.value)) setEntry(event.target.value);
                }}
                onKeyDown={event => {
                  if (event.key === "Enter" && !invalid && entry) {
                    event.preventDefault();
                    apply(numeric, mode);
                  }
                }}
                className="numeric min-w-0 flex-1 bg-transparent text-right text-2xl font-semibold outline-none"
              />
              {mode === "percent" && <span className="ml-1 text-muted-foreground">%</span>}
            </div>
            {problem && <p role="alert" className="text-xs text-destructive">{problem}</p>}
            <div className="grid grid-cols-3 gap-1.5">
              {KEYS.map((k) => (
                <Button key={k} variant="outline" className="h-11 rounded-xl text-base" onClick={() => push(k)}>
                  {k}
                </Button>
              ))}
              <Button
                variant="outline"
                className="h-11 rounded-xl"
                onClick={() => setEntry((e) => e.slice(0, -1))}
                aria-label="Backspace"
              >
                <Delete className="size-4" />
              </Button>
            </div>
            <div className="flex gap-2">
              {mode === "amount" && <Button variant="outline" onClick={() => apply(0, mode)}>Clear</Button>}
              <Button className="flex-1" disabled={invalid || !entry} onClick={() => apply(numeric, mode)}>
                Apply
              </Button>
            </div>
          </div>
        </div>
        {children}
      </DialogContent>
    </Dialog>
  );
}
