import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Download } from "lucide-react";
import { methodLabel, paymentsLabel } from "@/core/types/pos-types";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  dailyViews,
  soldProducts,
  type DailyBill,
  type DailyView,
  type SelectedDay,
} from "@/lib/daily-sales-visibility";
import { useAuth } from "@/lib/pos-auth";
import { money } from "@/lib/pos-store";
import { sessionEpoch } from "@/lib/session-epoch";
import { formatDate, formatDateTime } from "@/lib/time-zone";
import { useReportSheet } from "@/lib/use-report-sheet";
import { ReportReceiptLink } from "./ReportReceiptLink";
import { downloadReport, ReportTable as Table } from "./report-kit";
import { TablePagination, usePagination } from "./TablePagination";

export type DailyDetail = { kind: "bills"; day: string } | { kind: "items" };

export function DailySelector({
  mode,
  change,
}: {
  mode: DailyView;
  change: (view: DailyView) => void;
}) {
  return (
    <div role="group" aria-label="Product visibility" className="day-presets">
      {(Object.keys(dailyViews) as DailyView[]).map((key) => (
        <button key={key} type="button" aria-pressed={key === mode} onClick={() => change(key)}>
          {dailyViews[key]}
        </button>
      ))}
    </div>
  );
}

type ExportProps = { scope: object | null; name: string };
export function DailyExport({
  name,
  scope,
  rows,
  label,
}: ExportProps & { rows: () => (number | string)[][]; label: string }) {
  const active = useRef<object | null>(null);
  const { can } = useAuth();
  const allowed = can("can_export_reports");
  useLayoutEffect(() => {
    active.current = allowed ? scope : null;
    return () => {
      active.current = null;
    };
  }, [scope, allowed]);
  if (!allowed) return null;
  const download = () => {
    if (!scope || active.current !== scope) return;
    const epoch = sessionEpoch();
    downloadReport(name, rows(), () => active.current === scope && epoch === sessionEpoch());
  };
  return (
    <Button variant="outline" disabled={!scope} onClick={download}>
      <Download className="size-4" /> {label}
    </Button>
  );
}

type DialogProps = {
  detail: DailyDetail;
  close: () => void;
  selector: ReactNode;
  mode: DailyView;
  warning: ReactNode;
  totals?: SelectedDay["shown"];
  days: SelectedDay[];
  zone: string;
  range: string;
  exportScope: object | null;
  exportName: string;
};
export function DailyDialog({
  detail,
  close,
  selector,
  mode,
  warning,
  totals,
  days,
  zone,
  range,
  exportScope,
  exportName,
}: DialogProps) {
  const [tools, setTools] = useState<HTMLDivElement | null>(null);
  const daily = detail.kind === "bills";
  const day = daily ? days.find((d) => d.day === detail.day) : undefined;
  const shown = daily ? day?.shown : totals;
  const filtered = mode !== "all";
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto rounded-2xl sm:max-w-5xl">
        <DialogHeader className="pr-8 text-left">
          <div className="rp-inline-head">
            <DialogTitle>
              {daily ? "Bills" : "Items sold"} · {daily ? formatDate(detail.day) : range}
            </DialogTitle>
            <div ref={setTools} className="rp-view-slot" />
          </div>
          <DialogDescription>
            {shown && (
              <>
                {shown.count} {shown.count === 1 ? "bill" : "bills"} · {money(shown.amount)} shown ·{" "}
                {filtered && <>{money(shown.before)} before filter · </>}
              </>
            )}
            {dailyViews[mode]} · {zone}
          </DialogDescription>
        </DialogHeader>
        {selector}
        {warning ||
          (daily ? (
            day ? (
              <Bills
                key={mode}
                group={day}
                filtered={filtered}
                zone={zone}
                tools={tools}
                name={"daily-bills-" + day.day + "-" + exportName}
                scope={exportScope}
              />
            ) : (
              <p>No bills for this day.</p>
            )
          ) : (
            <Items
              key={mode}
              days={days}
              tools={tools}
              name={"items-sold-" + exportName}
              scope={exportScope}
            />
          ))}
      </DialogContent>
    </Dialog>
  );
}

type TableProps = ExportProps & { tools: HTMLDivElement | null };
function Bills({
  group,
  filtered,
  zone,
  tools,
  name,
  scope,
}: TableProps & { group: SelectedDay; filtered: boolean; zone: string }) {
  const sheet = useReportSheet();
  const pager = usePagination(group.bills, 25);
  const id = "routes/reports.daily#3";
  const fields = {
    Receipt: ({ sale }: DailyBill) => sale.receiptNo,
    "Sale time": ({ sale }: DailyBill) => formatDateTime(sale.createdAt, { timeZone: zone }),
    Cashier: ({ sale }: DailyBill) => sale.cashier,
    Payment: ({ sale }: DailyBill) =>
      sale.payments?.length ? paymentsLabel(sale.payments) : methodLabel(sale.method),
    Status: ({ sale }: DailyBill) => (sale.refunded ? "Refunded" : "Completed"),
    Total: ({ amount }: DailyBill) => amount,
  };
  // A subset has no payment method of its own. Do not apportion the actual tenders.
  const headings = Object.keys(fields).filter((h) => !filtered || h !== "Payment");
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          {filtered
            ? "Amounts include matching items only. Open a receipt to see the complete original bill."
            : "Totals exclude refunded bills."}
        </p>
        <DailyExport
          label="Export bills"
          name={name}
          scope={group.bills.length ? scope : null}
          rows={() => sheet(id, group.bills, { ...fields, Payment: !filtered && fields.Payment })}
        />
      </div>
      <Table tableId={id} controlsTarget={tools} aria-label="Bills" clientDataControls={false}>
        <TableHeader>
          <TableRow>
            {headings.map((h) => (
              <TableHead key={h}>{h}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {pager.pageItems.map((row) => (
            <TableRow key={row.sale.id}>
              <TableCell>
                <ReportReceiptLink sale={row.sale} />
              </TableCell>
              <TableCell>{fields["Sale time"](row)}</TableCell>
              <TableCell>{fields.Cashier(row)}</TableCell>
              {!filtered && <TableCell>{fields.Payment(row)}</TableCell>}
              <TableCell>{fields.Status(row)}</TableCell>
              <TableCell className="numeric">{money(row.amount)}</TableCell>
            </TableRow>
          ))}
          {!group.bills.length && (
            <TableRow>
              <TableCell colSpan={headings.length}>No matching bills for this day.</TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
      {pager.pageCount > 1 && (
        <TablePagination
          {...pager}
          onPage={pager.setPage}
          onPageSize={pager.setPageSize}
          label="bills"
        />
      )}
    </>
  );
}

function Items({ days, tools, scope, name }: TableProps & { days: SelectedDay[] }) {
  const items = useMemo(() => soldProducts(days), [days]);
  const sheet = useReportSheet();
  const pager = usePagination(items ?? [], 25);
  const id = "routes/reports.daily#4";
  if (!items)
    return (
      <p role="alert">
        Some bills have incomplete amounts. Item totals and export are unavailable.
      </p>
    );
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          Net units and sales after discounts, tax and rounding. Refunded bills are excluded.
        </p>
        <DailyExport
          label="Export items"
          name={name}
          scope={items.length ? scope : null}
          rows={() =>
            sheet(id, items, {
              Product: (r) => r.name,
              "Net units": (r) => r.units,
              "Sales amount": (r) => r.amount,
            })
          }
        />
      </div>
      <Table tableId={id} controlsTarget={tools} aria-label="Items sold" clientDataControls={false}>
        <TableHeader>
          <TableRow>
            <TableHead>Product</TableHead>
            <TableHead>Net units</TableHead>
            <TableHead>Sales amount</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {pager.pageItems.map((row) => (
            <TableRow key={row.product}>
              <TableCell>{row.name}</TableCell>
              <TableCell className="numeric">{row.units}</TableCell>
              <TableCell className="numeric">{money(row.amount)}</TableCell>
            </TableRow>
          ))}
          {!items.length && (
            <TableRow>
              <TableCell colSpan={3}>No matching items sold in this period.</TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
      {pager.pageCount > 1 && (
        <TablePagination
          {...pager}
          onPage={pager.setPage}
          onPageSize={pager.setPageSize}
          label="products"
        />
      )}
    </>
  );
}
