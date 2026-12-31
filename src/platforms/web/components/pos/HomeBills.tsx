import { LoadingSkeleton } from "@/components/shared/LoadingSkeleton";
import { useReportDownload } from "@/platforms/web/components/pos/use-report-download";
import { useMemo, useState } from "react";
import { Clock3, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogHeader,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { useAuth } from "@/lib/pos-auth";
import { useVisibility } from "@/lib/ui-visibility";
import { money } from "@/lib/pos-store";
import { effectiveTimeZone, formatDateTime, posHour } from "@/lib/time-zone";
import { receiptsForHours } from "@/lib/home-trading";
import type { Sale } from "@/core/types/pos-types";
import { ReportReceiptLink } from "@/platforms/web/components/pos/ReportReceiptLink";

const hourText = (h: number) => String(h).padStart(2, "0") + ":00";
export function HomeBills({
  sales,
  label,
  trigger = "Explore bills",
  inline = false,
  onDismiss,
  initialHour,
  pending,
  error,
}: {
  sales: Sale[];
  label: string;
  trigger?: string;
  inline?: boolean;
  onDismiss?: () => void;
  initialHour?: number;
  pending?: boolean;
  error?: string;
}) {
  const { can, isAdmin } = useAuth();
  const { visibleRoute } = useVisibility();
  const [hours, setHours] = useState<number[]>(() =>
    initialHour === undefined ? [] : [initialHour],
  );
  const [limit, show] = useState(40);
  const [opened, setOpened] = useState(!!onDismiss);
  const available = useMemo(
    () =>
      opened
        ? Array.from(
            new Set(sales.filter((s) => !s.refunded).map((s) => posHour(s.createdAt))),
          ).sort((a, b) => a - b)
        : [],
    [sales, opened],
  );
  const rows = useMemo(
    () =>
      opened
        ? receiptsForHours(sales, hours).sort(
            (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
          )
        : [],
    [opened, sales, hours],
  );
  const downloadReport = useReportDownload(
    [opened, hours, label, isAdmin, visibleRoute?.("/receipts"), can("can_view_sales_reports"), pending, !!error],
    rows,
  );
  if (
    !(isAdmin || can("can_view_sales_reports")) ||
    !visibleRoute?.("/receipts") ||
    (!onDismiss && !sales.length)
  )
    return inline ? <>{trigger}</> : null;
  const exportBills = () =>
    downloadReport("trading-bills", [
      [
        "Receipt",
        "Branch",
        "Date and time (" + effectiveTimeZone() + ")",
        "Cashier",
        "Payment",
        "Collected",
      ],
      ...rows.map((s) => [
        s.receiptNo,
        s.storeName || s.storeId,
        formatDateTime(s.createdAt),
        s.cashier,
        s.method,
        s.total,
      ]),
    ]);
  return (
    <Dialog
      open={opened}
      onOpenChange={(open) => {
        if (!open) onDismiss?.();
        setOpened(open);
        if (!open) {
          setHours([]);
          show(40);
        }
      }}
    >
      {!onDismiss && (
        <DialogTrigger asChild>
          <Button
            size="sm"
            variant={inline ? "ghost" : "outline"}
            aria-label={inline ? "Explore " + trigger + " bills by hour" : trigger}
            className={inline ? "h-auto p-0 text-xl font-semibold text-primary" : "rounded-xl"}
          >
            <Clock3 className="size-4" />
            {trigger}
          </Button>
        </DialogTrigger>
      )}
      <DialogContent className="max-w-3xl overflow-y-auto rounded-2xl">
        <DialogHeader>
          <DialogTitle>Bills by hour</DialogTitle>
          <DialogDescription>
            {label} · {effectiveTimeZone()} · Completed receipts only
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <p role="alert">{error}</p>
        ) : pending ? (
          <LoadingSkeleton label="Loading confirmed bills…" rows={2} />
        ) : (
          <>
            <div className="flex flex-wrap gap-1.5">
              <Button
                size="sm"
                variant={hours.length ? "outline" : "default"}
                aria-pressed={!hours.length}
                onClick={() => {
                  setHours([]);
                  show(40);
                }}
              >
                All hours
              </Button>
              {available.map((h) => (
                <Button
                  key={h}
                  size="sm"
                  variant={hours.includes(h) ? "default" : "outline"}
                  aria-pressed={hours.includes(h)}
                  onClick={() => {
                    setHours((prev) =>
                      prev.includes(h) ? prev.filter((n) => n !== h) : [...prev, h],
                    );
                    show(40);
                  }}
                >
                  {hourText(h)}
                </Button>
              ))}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p role="status" className="text-sm font-semibold">
                {rows.length} {rows.length === 1 ? "bill" : "bills"} ·{" "}
                {money(rows.reduce((sum, s) => sum + s.total, 0))} collected
              </p>
              {can("can_export_reports") && (
                <Button disabled={!rows.length} size="sm" onClick={exportBills}>
                  <Download />
                  Export {rows.length} {rows.length === 1 ? "bill" : "bills"}
                </Button>
              )}
            </div>
            <div className="max-h-[48dvh] overflow-auto rounded-xl border">
              <table className="w-full whitespace-nowrap text-left text-sm">
                <thead className="sticky top-0 bg-muted">
                  <tr>
                    {["Bill", "Shop", "Time", "Cashier", "Payment", "Collected"].map((name) => (
                      <th key={name} className="p-3">
                        {name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, limit).map((s) => (
                    <tr key={s.id} className="border-t">
                      <td className="p-3">
                        <ReportReceiptLink sale={s} />
                      </td>
                      <td className="p-3">{s.storeName || s.storeId}</td>
                      <td className="p-3">{formatDateTime(s.createdAt)}</td>
                      <td className="p-3">{s.cashier}</td>
                      <td className="p-3">{s.method}</td>
                      <td className="p-3 text-right tabular-nums">{money(s.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {limit < rows.length && (
                <Button variant="ghost" className="w-full" onClick={() => show((n) => n + 40)}>
                  More bills
                </Button>
              )}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
