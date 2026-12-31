import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  CalendarDays,
  Download,
  History,
  PackagePlus,
  Tags,
  Undo2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { Product, Store } from "@/core/types/pos-types";
import { checkVisibilityCreation, saveRules } from "@/core/api/report-visibility";
import { requestBackgroundRefresh } from "@/lib/background-refresh";
import { sessionEpoch } from "@/lib/session-epoch";
import { quantityRetry } from "@/lib/quantity-retry";
import {
  effectiveTimeZone,
  formatDateTime,
  posDateTimeToIso,
  posDateTimeInput,
} from "@/lib/time-zone";
import { recordId } from "@/lib/sale-identity";
import {
  existingRow,
  hiddenAt,
  reviewHiddenRows,
  visibilityBatches,
  visibilityHeaders,
  type PriceDifference,
  type VisibilityBatch,
  type VisibilityRow,
} from "@/lib/report-visibility";
import { useImportWorksheet } from "./use-import-worksheet";
import { parseProductImportFile } from "./product-import-file";
import { TablePagination, usePagination } from "./TablePagination";
import { reportVisibilityChanged, useReportVisibility } from "./use-report-visibility";
import SizeStockEditor, { QuantityHistory } from "./SizeStockEditor";
import {
  quantityHeaders,
  quantitySheet,
  reviewQuantities,
  type QuantityReview,
} from "@/lib/fixed-report-quantity";
import VisibilityPriceReview from "./VisibilityPriceReview";

type Tab = "select" | "excel" | "restore" | "periods";
type Props = {
  admin: boolean;
  countSizes?: boolean;
  staff: string;
  shop: Store;
  cluster: Store[];
  products: Product[];
  create: boolean;
  canReviewPrices?: boolean;
  showSku: boolean;
  close: () => void;
};

function VisibilityChoice({
  icon: Icon,
  title,
  children,
  onClick,
}: {
  icon: typeof Tags;
  title: string;
  children: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={title}
      onClick={onClick}
      className="group flex flex-col items-start gap-2 rounded-2xl border bg-background p-4 text-left shadow-sm transition-colors hover:border-primary/60 hover:bg-primary/5 focus-visible:ring-2 focus-visible:ring-primary sm:gap-4 sm:p-6"
    >
      <span className="flex w-full items-center justify-between">
        <span className="grid size-10 place-items-center rounded-xl bg-primary/10 text-primary sm:size-12">
          <Icon className="size-6" />
        </span>
        <ArrowRight className="size-5 text-muted-foreground group-hover:text-primary" />
      </span>
      <span className="text-lg font-semibold">{title}</span>
      <span className="text-sm leading-relaxed text-muted-foreground">{children}</span>
    </button>
  );
}

async function template(intake = false) {
  const [xlsx, { formatImportTemplate }] = await Promise.all([
    import("xlsx"),
    import("@/lib/import-template-format"),
  ]);
  const book = xlsx.utils.book_new();
  const sheet = xlsx.utils.aoa_to_sheet([intake ? quantityHeaders : visibilityHeaders]);
  formatImportTemplate(sheet);
  xlsx.utils.book_append_sheet(book, sheet, intake ? "Additional stock" : "Hidden products");
  xlsx.writeFile(book, intake ? "Additional-stock.xlsx" : "Hidden-products.xlsx");
}

export default function ReportVisibilityDialog({
  admin,
  countSizes,
  staff,
  shop,
  cluster,
  products,
  create,
  canReviewPrices = false,
  showSku,
  close,
}: Props) {
  const [mode, setMode] = useState<"whole" | "quantity">();
  const [datesOpen, setDatesOpen] = useState(false);
  const [scope, setScope] = useState<"branch" | "cluster">("branch");
  const [retryState] = useState(() => quantityRetry(staff, shop.id));
  const [pending, setPending] = useState(retryState.read);
  const [checkingHistory, setCheckingHistory] = useState(false);
  const [checked, setChecked] = useState(false);
  const [sizeMode, setSizeMode] = useState<{ product?: Product; plan?: QuantityReview[] }>();
  const sizing = countSizes && scope === "branch" && !checkingHistory && !!(pending || sizeMode);
  const attemptedQuantity = useRef(false);
  const [tab, setTab] = useState<Tab>("select");
  const [selected, setSelected] = useState(new Set<string>());
  const [search, setSearch] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [reason, setReason] = useState("");
  const [correction, setCorrection] = useState<{
    product: Product;
    operation: string;
    from: number;
    until: number;
  }>();
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState("");
  const [plan, setPlan] = useState<VisibilityBatch[]>([]);
  const [workbook, setWorkbook] = useState<{ name: string; differences: PriceDifference[] }>();
  const [done, setDone] = useState(0);
  const [attempted, setAttempted] = useState(false);
  const [epoch] = useState(sessionEpoch);
  const active = useRef<AbortController | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const { chooseWorksheet, worksheetDialog } = useImportWorksheet(true);
  const locations = useMemo(() => (scope === "cluster" ? cluster : [shop]), [scope, cluster, shop]);
  const branches = useMemo(() => locations.map((s) => s.id), [locations]);
  const { rules, error, retry } = useReportVisibility(staff, branches, "manage");
  const canIntake =
    !!countSizes && scope === "branch" && !!rules?.get(recordId(shop.id))?.stockIntake;
  const blocked =
    pending &&
    (!canIntake ||
      !retryState.current() ||
      pending.plan.some(
        ({ change }) =>
          (change.price !== undefined && !create) ||
          (change.restoreArchived && !rules?.get(recordId(shop.id))?.restoreIntake) ||
          (change.sizeAction === "recount" && !admin),
      ));
  const choosing = !mode && !pending;
  const quantityExcel = mode === "quantity" && tab === "excel";
  const review = plan.length > 0;
  const hidden = tab !== "restore";
  const catalogue = useMemo(
    () =>
      rules
        ? products.map((p) => ({
            product: p,
            locations: hiddenAt(rules, branches, p.id).length,
          }))
        : [],
    [rules, branches, products],
  );
  const matching = useMemo(() => {
    const q = search.trim().toLowerCase();
    return catalogue.filter(
      ({ product: p, locations: n }) =>
        (tab === "periods"
          ? (admin && rules?.get(recordId(shop.id))?.periods?.has(recordId(p.id))) ||
            (canIntake && rules?.get(recordId(shop.id))?.sizes?.has(recordId(p.id)))
          : hidden
            ? n < branches.length
            : n > 0) &&
        (!q ||
          [
            p.name,
            p.barcode,
            showSku ? p.sku : "",
            ...(p.barcodes ?? []),
            ...(p.variants?.map((v) => v.code) ?? []),
          ].some((v) => v?.toLowerCase().includes(q))),
    );
  }, [catalogue, branches, hidden, search, showSku, tab, rules, shop.id, admin, canIntake]);
  const choices = usePagination(matching, 10);
  const lines = useMemo(() => plan.flatMap((b) => b.items), [plan]);
  const preview = usePagination(lines, 10);
  const newCount = lines.filter((row) => row.price !== undefined).length;
  const selectedRows = catalogue
    .filter(({ product: p }) => selected.has(p.id))
    .map(({ product: p }, i) => existingRow(p, i + 1));
  useEffect(() => () => active.current?.abort(), []);
  function reset(next: Tab) {
    setCorrection(undefined);
    setDatesOpen(false);
    if (tab === "periods" || next === "periods" || (tab === "restore") !== (next === "restore")) {
      setStart("");
      setEnd("");
      setReason("");
    }
    setTab(next);
    setSelected(new Set());
    setSearch("");
    setErrors([]);
    setPlan([]);
    setWorkbook(undefined);
    setDone(0);
    setAttempted(false);
    choices.setPage(1);
    preview.setPage(1);
  }
  function openMode(next?: typeof mode, nextTab: Tab = "select") {
    if (busy || pending || attempted || (next === "quantity" && !canIntake)) return;
    setScope("branch");
    setStart("");
    setEnd("");
    setReason("");
    setMode(next);
    reset(nextTab);
    setSizeMode(next === "quantity" && nextTab === "select" ? {} : undefined);
  }
  function dismiss() {
    if (busy) return;
    if (attempted || attemptedQuantity.current) {
      requestBackgroundRefresh();
      window.dispatchEvent(new Event(reportVisibilityChanged));
    }
    close();
  }
  function reviewRows(rows: VisibilityRow[], prices?: typeof workbook) {
    if (!rules || epoch !== sessionEpoch()) return;
    let from: string | undefined, until: string | undefined;
    try {
      const conflict = rows.find((row) =>
        branches.some((id) =>
          rules
            .get(recordId(id))
            ?.sizes?.get(recordId(row.id))
            ?.some((p) => !Number.isFinite(p.until)),
        ),
      );
      if (conflict)
        throw Error(
          `Review the stock rule in History for ${conflict.barcode} before applying a whole-product rule.`,
        );
      if (tab === "periods" && (!admin || !correction || !start || !reason.trim()))
        throw Error("Select one period, a start and a reason for this correction.");
      const instant = (input: string, original?: number) =>
        original !== undefined && Number.isFinite(original) && posDateTimeInput(original) === input
          ? new Date(original).toISOString()
          : posDateTimeToIso(input);
      if (hidden && start) from = instant(start, correction?.from);
      if (hidden && end) until = instant(end, correction?.until);
      if (until && Date.parse(until) <= (from ? Date.parse(from) : Date.now()))
        throw Error("Choose an end after the start.");
    } catch (e) {
      if (hidden && (start || end || correction)) setDatesOpen(true);
      setErrors([(e as Error).message]);
      return;
    }
    const batches = visibilityBatches(
      rows,
      rules,
      {
        correct: correction?.operation,
        previousEnd:
          correction && Number.isFinite(correction.until)
            ? new Date(correction.until).toISOString()
            : undefined,
        from,
        until,
        reason: reason.trim() || undefined,
        branch: shop.id,
        staff,
        branches,
        scope,
        hidden,
        cluster: scope === "cluster" ? shop.groupId?.trim() : undefined,
      },
      prices && new Set(prices.differences.map((d) => d.id)),
    );
    setWorkbook(prices);
    setPlan(batches);
    setErrors(batches.length ? [] : ["No changes needed at the selected locations."]);
    preview.setPage(1);
  }
  async function upload(input: File) {
    if (active.current) return;
    const controller = (active.current = new AbortController());
    setErrors([]);
    setBusy("Reading Excel…");
    try {
      const data = await parseProductImportFile(input, undefined, chooseWorksheet);
      if (controller.signal.aborted || epoch !== sessionEpoch()) return;
      if (quantitySheet(data) !== quantityExcel)
        throw Error(
          quantityExcel
            ? "Use the Additional stock template with a Hidden quantity column."
            : "Open Add hidden quantity to import additional stock.",
        );
      if (quantityExcel) {
        if (!canIntake || !rules)
          throw Error("Select a single shop with permission to receive stock.");
        if (start || end || reason.trim())
          throw Error("Clear date and reason filters first. Stock intake is recorded now.");
        const plan = reviewQuantities(data, products, shop.id, rules, create);
        setSizeMode({ plan });
        return;
      }
      const result = reviewHiddenRows(data, products, create, canReviewPrices);
      if (result.errors.length) setErrors(result.errors);
      else {
        if (result.rows.some((row) => row.price !== undefined)) await checkVisibilityCreation();
        if (!controller.signal.aborted)
          reviewRows(
            result.rows,
            result.differences.length
              ? { name: input.name, differences: result.differences }
              : undefined,
          );
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError") setErrors([(e as Error).message]);
    } finally {
      active.current = null;
      setBusy("");
    }
  }
  async function save(batches: VisibilityBatch[]) {
    if (active.current || !rules || !batches.length) return;
    const controller = (active.current = new AbortController());
    setAttempted(true);
    setErrors([]);
    try {
      for (let index = done; index < batches.length; index++) {
        setBusy("Saving batch " + (index + 1) + " of " + batches.length + "…");
        await saveRules(batches[index]!, epoch, controller.signal);
        setDone(index + 1);
      }
      if (controller.signal.aborted || epoch !== sessionEpoch()) return;
      window.dispatchEvent(new Event(reportVisibilityChanged));
      const priceCount = batches.reduce((n, b) => n + (b.pricing?.items.length ?? 0), 0);
      if (newCount || priceCount) requestBackgroundRefresh();
      const productCount = batches.reduce((n, b) => n + b.items.length, 0);
      toast.success(
        productCount +
          (productCount === 1 ? " product " : " products ") +
          (correction
            ? "updated in report history"
            : hidden
              ? "saved in filtered sales"
              : "restored to filtered sales") +
          (newCount ? " · " + newCount + " created at zero stock" : "") +
          (priceCount ? " · " + priceCount + " prices updated" : ""),
      );
      close();
    } catch (e) {
      setErrors([
        (e as Error).message,
        "Retry uses the same batch. If details changed, close and reopen to review saved products.",
      ]);
    } finally {
      active.current = null;
      setBusy("");
    }
  }
  const period =
    (start ? start.replace("T", " ") : "From now") +
    " → " +
    (end ? end.replace("T", " ") : "Until restored");
  const periodButton = hidden && (tab !== "periods" || correction) && !quantityExcel && (
    <Button
      type="button"
      size="icon"
      variant={datesOpen || start || end ? "secondary" : "outline"}
      disabled={!!busy}
      title={period}
      aria-label="Report dates"
      aria-expanded={datesOpen}
      aria-controls="visibility-dates"
      className="shrink-0 md:w-auto md:px-3"
      onClick={() => setDatesOpen(!datesOpen)}
    >
      <CalendarDays />
      <span className="hidden text-xs md:inline">{period}</span>
    </Button>
  );
  const periodEditor = (tab !== "periods" || correction) && !quantityExcel && (
    <div className="space-y-2 text-sm">
      {hidden && (
        <p
          className={
            correction || reason.trim()
              ? "text-xs text-muted-foreground"
              : "text-xs text-muted-foreground md:hidden"
          }
        >
          {correction && (
            <strong className="text-foreground">Correct dates · {correction.product.name} </strong>
          )}
          <span className="md:hidden">{period} </span>
          {reason.trim() && "Reason added"}
        </p>
      )}
      {hidden && (
        <fieldset
          id="visibility-dates"
          hidden={!datesOpen}
          disabled={!!busy}
          className="min-w-0 rounded-xl border bg-muted/30 p-3"
        >
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <label className="min-w-0">
              From {correction ? "(required)" : "(blank for now)"}
              <Input
                type="datetime-local"
                aria-label="Start time"
                className="mt-1 min-w-0 max-w-full bg-background"
                value={start}
                onChange={(e) => {
                  setStart(e.target.value);
                  setErrors([]);
                }}
              />
            </label>
            <label className="min-w-0">
              Until (blank for manual restore)
              <Input
                type="datetime-local"
                aria-label="End time"
                className="mt-1 min-w-0 max-w-full bg-background"
                value={end}
                onChange={(e) => {
                  setEnd(e.target.value);
                  setErrors([]);
                }}
              />
            </label>
            <label className="min-w-0 sm:col-span-2">
              Reason {correction ? "(required)" : "(optional)"}
              <Input
                maxLength={240}
                className="mt-1 bg-background"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
            <div className="flex flex-wrap items-center justify-between gap-2 sm:col-span-2">
              <span className="text-xs text-muted-foreground">
                Sale time · {effectiveTimeZone()}
              </span>
              <div className="flex gap-2">
                {!correction && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setStart("");
                      setEnd("");
                      setErrors([]);
                    }}
                  >
                    Reset dates
                  </Button>
                )}
                <Button size="sm" variant="outline" onClick={() => setDatesOpen(false)}>
                  Done
                </Button>
              </div>
            </div>
          </div>
        </fieldset>
      )}
      {!hidden && (
        <Input
          disabled={!!busy}
          maxLength={240}
          value={reason}
          aria-label="Restore reason"
          placeholder="Reason for restoring (optional)"
          onChange={(e) => setReason(e.target.value)}
        />
      )}
    </div>
  );
  if (epoch !== sessionEpoch() || (workbook && !canReviewPrices)) return null;
  if (workbook && review) {
    return (
      <VisibilityPriceReview
        workbook={workbook}
        batches={plan}
        epoch={epoch}
        shop={shop.name}
        locations={locations.map((s) => s.name).join(" · ")}
        period={
          (start || "From confirmation") +
          " → " +
          (end || "Until restored") +
          " · " +
          effectiveTimeZone()
        }
        reason={reason}
        save={save}
        attempted={attempted}
        done={done}
        busy={busy}
        errors={errors}
        unavailable={error || (!rules ? "Checking saved visibility…" : "")}
        retry={error ? retry : undefined}
        close={dismiss}
      />
    );
  }
  return (
    <>
      <Dialog
        open
        onOpenChange={(value) => {
          if (!value) dismiss();
        }}
      >
        <DialogContent className="visibility-panel flex flex-col gap-3 overflow-hidden p-4 sm:p-6">
          <DialogHeader className="shrink-0 space-y-1">
            <DialogTitle>Manage report visibility</DialogTitle>
            <DialogDescription>
              {choosing
                ? shop.name
                : sizing || quantityExcel
                  ? shop.name + " · Stock changes are recorded when confirmed."
                  : "Filters apply to management reports. Full sales and receipts stay intact."}
            </DialogDescription>
          </DialogHeader>
          <div
            key={choosing ? "choose" : sizing ? "stock" : review ? "review" : tab}
            className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain p-1 [&>*]:shrink-0"
          >
            {!choosing && !sizing && !pending && (
              <div className="flex items-center gap-2">
                {!review && (
                  <Button
                    variant="outline"
                    size="icon"
                    title="Back to options"
                    aria-label="Back to options"
                    disabled={!!busy}
                    onClick={() => openMode()}
                  >
                    <ArrowLeft />
                  </Button>
                )}
                {quantityExcel ? (
                  <strong>Add hidden quantity · Excel</strong>
                ) : (
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                    <label className="text-sm font-medium" htmlFor="report-scope">
                      Apply to
                    </label>
                    <select
                      id="report-scope"
                      className="h-10 min-w-0 max-w-full flex-1 rounded-xl border bg-background px-2 text-sm"
                      disabled={!!busy || review || sizing || !!pending}
                      value={scope}
                      onChange={(e) => {
                        setScope(e.target.value as typeof scope);
                        reset(tab === "periods" ? "select" : tab);
                      }}
                    >
                      <option value="branch">{shop.name} only</option>
                      {cluster.length > 1 && (
                        <option value="cluster">
                          Current cluster · {cluster.length} locations
                        </option>
                      )}
                    </select>
                  </div>
                )}
              </div>
            )}
            {scope === "cluster" && (
              <p className="text-sm text-muted-foreground">
                {locations.map((s) => s.name).join(" · ")}
              </p>
            )}
            {error ? (
              <div role="alert" className="text-sm">
                {error}{" "}
                <Button variant="outline" size="sm" onClick={retry}>
                  Retry
                </Button>
              </div>
            ) : !rules ? (
              <p role="status">Checking saved visibility…</p>
            ) : blocked ? (
              <p role="alert">Check your stock permissions and shop before resuming this save.</p>
            ) : choosing ? (
              <section className="mx-auto my-auto w-full max-w-3xl space-y-5 py-3 sm:space-y-7">
                <div className="space-y-1 text-center">
                  <h3 className="text-xl font-semibold tracking-tight sm:text-2xl">
                    What would you like to do?
                  </h3>
                  <p className="text-sm text-muted-foreground">
                    Full sales, receipts and stock records stay complete.
                  </p>
                </div>
                <div
                  className={canIntake ? "grid gap-3 sm:grid-cols-2 sm:gap-5" : "mx-auto max-w-sm"}
                >
                  <VisibilityChoice
                    icon={Tags}
                    title="Hide whole products"
                    onClick={() => openMode("whole")}
                  >
                    Choose products and a date range. Filtered sales exclude all units sold in that
                    period. Stock stays the same.
                  </VisibilityChoice>
                  {canIntake && (
                    <VisibilityChoice
                      icon={PackagePlus}
                      title="Add hidden quantity"
                      onClick={() => openMode("quantity")}
                    >
                      Scan or import extra units. Regular units sell first. Filtered sales exclude
                      only the extra units.
                    </VisibilityChoice>
                  )}
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  {(admin || canIntake) && (
                    <Button size="sm" variant="ghost" onClick={() => openMode("whole", "periods")}>
                      <History />
                      History
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" onClick={() => openMode("whole", "restore")}>
                    <Undo2 />
                    Restore products
                  </Button>
                </div>
              </section>
            ) : (quantityExcel || sizing) && !canIntake ? (
              <p role="alert">Stock intake is unavailable for this shop.</p>
            ) : sizing ? (
              <SizeStockEditor
                admin={admin}
                staff={staff}
                shop={shop}
                products={products}
                rules={rules}
                initial={pending ?? sizeMode!}
                create={create}
                onAttempt={(rows, index) => {
                  const attempt = retryState.checkpoint(rows, index);
                  attemptedQuantity.current = true;
                  setPending(attempt);
                  return attempt;
                }}
                onConfirmed={retryState.finish}
                checkHistory={() => {
                  reset("periods");
                  setCheckingHistory(true);
                  setChecked(false);
                  requestBackgroundRefresh();
                  retry();
                }}
                importExcel={
                  mode === "quantity" && !pending ? () => openMode("quantity", "excel") : undefined
                }
                back={() => (tab === "select" ? openMode() : setSizeMode(undefined))}
                close={close}
                setBusy={setBusy}
              />
            ) : review ? (
              <div className="min-w-0 space-y-2">
                <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
                  {hidden
                    ? (start || "From confirmation") + " → " + (end || "Until restored")
                    : "End now or cancel a scheduled start. Earlier periods are preserved."}{" "}
                  · {effectiveTimeZone()}
                  {reason.trim() && <span className="block">{reason}</span>}
                </p>
                <p className="text-sm font-medium">
                  {correction ? "Correct dates for" : hidden ? "Hide from" : "Restore to"} Filtered
                  sales · {lines.length} {lines.length === 1 ? "product" : "products"}
                </p>
                {newCount > 0 && (
                  <p className="rounded-xl bg-muted p-3 text-sm">
                    Create {newCount} new {newCount === 1 ? "product" : "products"} at zero stock in{" "}
                    {shop.name}’s catalogue. Receive stock through Purchasing.
                  </p>
                )}
                {plan.length > 1 && (
                  <p className="text-sm text-muted-foreground">
                    Saves in {plan.length} batches of up to 100. Each confirmed batch stays saved.
                  </p>
                )}
                <div className="max-h-[32dvh] divide-y overflow-y-auto rounded-xl border">
                  {preview.pageItems.map((row) => (
                    <div
                      key={row.id}
                      className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm"
                    >
                      <div className="min-w-0 flex-1 basis-36 [overflow-wrap:anywhere]">
                        <strong>{row.name}</strong>
                        <span className="block text-xs text-muted-foreground">
                          {tab === "excel" ? "Row " + row.line + " · " : ""}
                          {row.barcode}
                        </span>
                      </div>
                      <span>
                        {row.price !== undefined
                          ? "New · " + Number(row.price).toFixed(2)
                          : "Existing"}
                      </span>
                    </div>
                  ))}
                </div>
                {preview.total > 10 && (
                  <TablePagination
                    {...preview}
                    label="products"
                    onPage={preview.setPage}
                    onPageSize={preview.setPageSize}
                  />
                )}
              </div>
            ) : (
              <>
                {pending ? (
                  <div className="space-y-2 rounded-xl border p-3 text-sm">
                    <strong>
                      History · {pending.done} of {pending.plan.length} confirmed
                    </strong>
                    <p className="[overflow-wrap:anywhere]">
                      Check {pending.plan[pending.done]!.name} before ending this retry. Ending it
                      leaves saved stock in place and skips any unsent rows.
                    </p>
                    <label className="flex items-center gap-2">
                      <Checkbox
                        checked={checked}
                        onCheckedChange={(value) => setChecked(value === true)}
                      />
                      I checked the stock history
                    </label>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" onClick={() => setCheckingHistory(false)}>
                        Resume review
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!checked}
                        onClick={() => {
                          if (checked && retryState.finish(pending)) dismiss();
                        }}
                      >
                        End retry
                      </Button>
                    </div>
                  </div>
                ) : quantityExcel ? (
                  <Button
                    variant="outline"
                    size="sm"
                    className="self-start"
                    disabled={!!busy}
                    onClick={() => openMode("quantity")}
                  >
                    <ArrowLeft /> Scan products
                  </Button>
                ) : (
                  <div className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1 sm:flex sm:flex-wrap">
                    {(["select", "excel", "restore", "periods"] as const)
                      .filter(
                        (t) => t !== "periods" || ((admin || canIntake) && scope === "branch"),
                      )
                      .map((t) => (
                        <Button
                          key={t}
                          className="min-w-0 flex-1 whitespace-normal"
                          size="sm"
                          disabled={!!busy}
                          variant={t === tab ? "secondary" : "ghost"}
                          aria-pressed={tab === t}
                          onClick={() => {
                            if (tab !== t) reset(t);
                          }}
                        >
                          {t === "select"
                            ? "Select products"
                            : t === "excel"
                              ? "Import Excel"
                              : t === "periods"
                                ? "History"
                                : "Restore (" +
                                  catalogue.filter((p) => p.locations > 0).length +
                                  ")"}
                        </Button>
                      ))}
                  </div>
                )}
                {tab === "excel" ? (
                  <>
                    {quantityExcel ? (
                      <div className="rounded-xl bg-muted p-3 text-sm">
                        <strong>Enter a barcode and hidden quantity for each product.</strong>
                        <p>
                          For a first split by size, count existing units by barcode.
                          {create && " For a new product, include the name and selling price."}
                        </p>
                      </div>
                    ) : (
                      <div className="rounded-xl bg-muted p-3 text-sm">
                        <strong>Review existing matches and new products before saving.</strong>
                        <p>
                          {canReviewPrices
                            ? "Use just the barcode to keep an existing price. Include a selling price to review differences."
                            : "Use just the barcode for existing products. Their prices stay unchanged."}{" "}
                          {create
                            ? "For a new barcode, add the product name and regular selling price. Confirming creates it at zero stock and applies the rule."
                            : "Add new products in web Inventory first."}
                        </p>
                      </div>
                    )}
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!!busy}
                        onClick={() =>
                          void template(quantityExcel).catch(() =>
                            setErrors(["Could not download the template."]),
                          )
                        }
                      >
                        <Download />
                        {quantityExcel ? "Quantity template" : "Download template"}
                      </Button>
                      {periodButton}
                      <Button size="sm" disabled={!!busy} onClick={() => file.current?.click()}>
                        <Upload />
                        Upload Excel
                      </Button>
                      <input
                        hidden
                        aria-label={
                          quantityExcel ? "Additional stock workbook" : "Hidden products workbook"
                        }
                        ref={file}
                        type="file"
                        accept=".xlsx,.xls"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          e.target.value = "";
                          if (f) void upload(f);
                        }}
                      />
                    </div>
                    {periodEditor}
                  </>
                ) : (
                  <>
                    <div className="flex items-center gap-2">
                      <Input
                        className="min-w-0 flex-1"
                        aria-label="Find products"
                        value={search}
                        placeholder={
                          showSku ? "Search name, SKU or barcode" : "Search name or barcode"
                        }
                        onChange={(e) => {
                          setSearch(e.target.value);
                          if (errors.length) setErrors([]);
                          choices.setPage(1);
                        }}
                      />
                      {periodButton}
                    </div>
                    {periodEditor}
                    {tab !== "periods" && (
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        <strong>{selected.size} selected</strong>
                        <Button
                          variant="link"
                          size="sm"
                          disabled={!matching.length}
                          onClick={() =>
                            setSelected(
                              new Set([...selected, ...matching.map((r) => r.product.id)]),
                            )
                          }
                        >
                          Select all {matching.length} {matching.length === 1 ? "match" : "matches"}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={!selected.size}
                          onClick={() => setSelected(new Set())}
                        >
                          Clear
                        </Button>
                      </div>
                    )}
                    <div className="max-h-[32dvh] divide-y overflow-y-auto rounded-xl border">
                      {choices.pageItems.map(({ product: p, locations: n }) =>
                        tab === "periods" ? (
                          <div key={p.id} className="p-2 text-sm">
                            <strong>{p.name}</strong> · {p.barcode}
                            {canIntake && (
                              <QuantityHistory
                                product={p}
                                branch={shop.id}
                                periods={
                                  rules.get(recordId(shop.id))?.sizes?.get(recordId(p.id)) ?? []
                                }
                                open={pending ? undefined : () => setSizeMode({ product: p })}
                              />
                            )}
                            {!pending &&
                              admin &&
                              rules
                                .get(recordId(shop.id))
                                ?.periods?.get(recordId(p.id))
                                ?.map((range) => (
                                  <button
                                    type="button"
                                    key={range.operation}
                                    className="block w-full rounded-lg p-2 text-left text-xs hover:bg-muted aria-pressed:bg-muted"
                                    aria-pressed={
                                      correction?.operation === range.operation &&
                                      correction.product.id === p.id
                                    }
                                    onClick={() => {
                                      setCorrection({ product: p, ...range });
                                      setDatesOpen(true);
                                      setStart(
                                        Number.isFinite(range.from)
                                          ? posDateTimeInput(range.from)
                                          : "",
                                      );
                                      setEnd(
                                        Number.isFinite(range.until)
                                          ? posDateTimeInput(range.until)
                                          : "",
                                      );
                                      setReason("");
                                      setErrors([]);
                                    }}
                                  >
                                    {Number.isFinite(range.from)
                                      ? formatDateTime(range.from)
                                      : "All earlier dates"}{" "}
                                    →{" "}
                                    {Number.isFinite(range.until)
                                      ? formatDateTime(range.until)
                                      : "Until restored"}{" "}
                                    · Edit dates
                                  </button>
                                ))}
                          </div>
                        ) : (
                          <label
                            key={p.id}
                            className="flex cursor-pointer items-center gap-3 p-3 text-sm hover:bg-muted"
                          >
                            <Checkbox
                              aria-label={p.name}
                              checked={selected.has(p.id)}
                              onCheckedChange={(checked) => {
                                const next = new Set(selected);
                                if (checked === true) next.add(p.id);
                                else next.delete(p.id);
                                setSelected(next);
                              }}
                            />
                            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                              {p.name}
                              <span className="block text-xs text-muted-foreground">
                                {[p.barcode, showSku && p.sku].filter(Boolean).join(" · ")}
                              </span>
                              {!hidden &&
                                locations.map((store) => {
                                  const b = rules.get(recordId(store.id));
                                  const id = recordId(p.id);
                                  if (!b?.has(id)) return null;
                                  const range = b.periods?.get(id)?.at(-1);
                                  return (
                                    <span
                                      key={store.id}
                                      className="block text-xs text-muted-foreground"
                                    >
                                      {store.name} ·{" "}
                                      {range && Number.isFinite(range.from)
                                        ? formatDateTime(range.from)
                                        : "All earlier dates"}{" "}
                                      →{" "}
                                      {range && Number.isFinite(range.until)
                                        ? formatDateTime(range.until)
                                        : "Until restored"}
                                    </span>
                                  );
                                })}
                            </span>
                            {n > 0 && (
                              <span className="text-xs text-muted-foreground">
                                {scope === "cluster" ? "Hidden in " + n : "Hidden"}
                              </span>
                            )}
                          </label>
                        ),
                      )}
                      {!matching.length && (
                        <p className="p-4 text-sm text-muted-foreground">No matching products.</p>
                      )}
                    </div>
                    {choices.total > 10 && (
                      <TablePagination
                        {...choices}
                        label="products"
                        onPage={choices.setPage}
                        onPageSize={choices.setPageSize}
                      />
                    )}
                  </>
                )}
              </>
            )}
          </div>
          {errors.length > 0 && (
            <div
              role="alert"
              className="max-h-[min(8rem,18dvh)] shrink-0 overflow-y-auto rounded-lg bg-destructive/5 px-3 py-2 text-sm text-destructive"
            >
              {errors.map((e, i) => (
                <p key={i}>{e}</p>
              ))}
            </div>
          )}
          {(busy || attempted) && (
            <span role="status" className="text-sm">
              {busy} {attempted && done + " of " + plan.length + " batches confirmed"}
            </span>
          )}
          {!choosing && (
            <DialogFooter className="shrink-0 flex-row flex-wrap justify-end gap-2 border-t pt-3">
              <Button disabled={!!busy} variant="ghost" onClick={dismiss}>
                {attempted || pending ? "Close" : "Cancel"}
              </Button>
              {review && !attempted && (
                <Button disabled={!!busy} variant="outline" onClick={() => setPlan([])}>
                  Back
                </Button>
              )}
              {sizing || pending ? null : review ? (
                <Button disabled={!rules || !!busy} onClick={() => void save(plan)}>
                  {attempted
                    ? "Retry save"
                    : correction
                      ? "Confirm correction"
                      : hidden
                        ? "Confirm and hide"
                        : "Confirm and restore"}
                </Button>
              ) : tab === "periods" ? (
                admin &&
                correction && (
                  <Button
                    disabled={!correction || !rules || !!busy}
                    onClick={() => correction && reviewRows([existingRow(correction.product, 1)])}
                  >
                    Review correction
                  </Button>
                )
              ) : (
                tab !== "excel" &&
                selectedRows.length > 0 && (
                  <Button
                    disabled={!rules || !selectedRows.length || !!busy}
                    onClick={() => reviewRows(selectedRows)}
                  >
                    Review {selectedRows.length}{" "}
                    {selectedRows.length === 1 ? "product" : "products"}
                  </Button>
                )
              )}
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>
      {worksheetDialog}
    </>
  );
}
