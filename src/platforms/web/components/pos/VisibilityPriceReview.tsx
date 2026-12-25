import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Search, Sheet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { reviewVisibilityPrices } from "@/core/api/report-visibility";
import type { CataloguePreview } from "@/core/api/catalogue-update";
import type { SheetScope } from "@/lib/catalogue-update";
import { money } from "@/lib/pos-store";
import {
  filterPriceDifferences,
  type PriceDifference,
  type VisibilityBatch,
} from "@/lib/report-visibility";
import { sessionEpoch } from "@/lib/session-epoch";

type Props = {
  workbook: { name: string; differences: PriceDifference[] };
  batches: VisibilityBatch[];
  epoch: number;
  shop: string;
  locations: string;
  period: string;
  reason: string;
  save: (batches: VisibilityBatch[]) => Promise<void>;
  close: () => void;
  attempted: boolean;
  done: number;
  busy: string;
  errors: string[];
  unavailable: string;
  retry?: () => void;
};

const PriceRow = memo(function PriceRow({
  row,
  excel,
  change,
  reviewing,
  checked,
  disabled,
}: {
  row: PriceDifference;
  excel: boolean;
  change: (id: string, excel: boolean) => void;
  reviewing: boolean;
  checked?: CataloguePreview;
  disabled: boolean;
}) {
  function choice(useExcel: boolean) {
    const price = money(useExcel ? row.excel : row.current);
    const label =
      (useExcel ? "Use Excel price " : "Keep current price ") +
      price +
      " for " +
      row.name +
      " barcode " +
      row.barcode;
    const active = excel === useExcel;
    return (
      <td className="px-0.5 py-1 sm:px-1.5">
        <label
          className={
            "flex min-h-11 cursor-pointer items-center justify-center gap-1 rounded-lg px-0.5 py-1.5 font-medium hover:bg-muted has-focus-visible:ring-2 sm:min-h-9 sm:gap-2.5 " +
            (active
              ? useExcel
                ? "bg-emerald-500/10 font-semibold text-emerald-800 dark:text-emerald-300"
                : "bg-primary/10 font-semibold text-primary"
              : "")
          }
        >
          <input
            type="radio"
            name={"price-" + row.id}
            value={useExcel ? "excel" : "current"}
            className={"size-4 shrink-0 " + (useExcel ? "accent-emerald-700" : "accent-primary")}
            checked={active}
            aria-label={label}
            disabled={disabled}
            onChange={() => change(row.id, useExcel)}
          />
          <span className="min-w-0 text-right [overflow-wrap:anywhere]">{price}</span>
        </label>
      </td>
    );
  }
  return (
    <tr className="border-b last:border-0 hover:bg-muted/30 focus-within:bg-muted/30">
      <td className="py-2 pr-1 pl-2 text-left font-semibold [overflow-wrap:anywhere] sm:px-5">
        {row.name}
        <span className="mt-0.5 block text-[11px] font-normal text-muted-foreground sm:hidden">
          {row.barcode}
        </span>
      </td>
      <td className="hidden px-2 text-left text-muted-foreground [overflow-wrap:anywhere] sm:table-cell">
        {row.barcode}
      </td>
      {reviewing ? (
        <>
          <td className="px-1 py-2">
            <span
              className={
                excel
                  ? "font-medium text-emerald-800 dark:text-emerald-300"
                  : "text-muted-foreground"
              }
            >
              {excel ? "Excel" : "Current"}
            </span>
          </td>
          <td className="p-1 font-semibold [overflow-wrap:anywhere]">
            {excel
              ? checked
                ? money(Number(checked.before.price)) + " → " + money(row.excel)
                : "—"
              : money(row.current)}
            {checked && checked.effectivePrice !== null && checked.effectivePrice !== row.excel && (
              <span className="block text-xs font-normal text-muted-foreground">
                This shop keeps {money(checked.effectivePrice)}
              </span>
            )}
          </td>
        </>
      ) : (
        <>
          {choice(false)}
          {choice(true)}
        </>
      )}
    </tr>
  );
});

export default function VisibilityPriceReview({
  workbook,
  batches,
  epoch,
  shop,
  locations,
  period,
  reason,
  save,
  close,
  attempted,
  done,
  busy,
  errors,
  unavailable,
  retry,
}: Props) {
  const [picked, setPicked] = useState(new Set<string>());
  const [search, setSearch] = useState("");
  const [scope, setScope] = useState<SheetScope>("branch");
  const [reviewing, setReviewing] = useState(false);
  const [confirmed, setConfirmed] = useState<VisibilityBatch[]>();
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState("");
  const active = useRef<AbortController | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const previous = useRef({ term: "", top: 0 });
  const { differences } = workbook;
  const shown = useMemo(() => filterPriceDifferences(differences, search), [differences, search]);
  const prices = useMemo(
    () => new Map(confirmed?.flatMap((b) => b.pricing?.plan.map((p) => [p.id, p] as const) ?? [])),
    [confirmed],
  );
  const extra = useMemo(() => {
    const listed = new Set(differences.map((d) => d.id));
    return batches.flatMap((b) => b.items.filter((i) => !listed.has(i.id)));
  }, [batches, differences]);
  const locked = checking || !!busy || attempted;
  const change = useCallback(
    (id: string, excel: boolean) =>
      setPicked((current) => {
        const next = new Set(current);
        if (excel) next.add(id);
        else next.delete(id);
        return next;
      }),
    [],
  );
  function chooseAll(excel: boolean) {
    const next = new Set(picked);
    for (const row of shown) {
      if (excel) next.add(row.id);
      else next.delete(row.id);
    }
    setPicked(next);
  }
  useEffect(() => () => active.current?.abort(), []);
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = reviewing ? 0 : previous.current.top;
  }, [reviewing]);
  async function review(next: SheetScope) {
    if (active.current || locked || unavailable || epoch !== sessionEpoch()) return;
    if (!reviewing) previous.current = { term: search, top: scroll.current?.scrollTop ?? 0 };
    setSearch("");
    setScope(next);
    setReviewing(true);
    setChecking(true);
    setProblem("");
    setConfirmed(undefined);
    const controller = (active.current = new AbortController());
    try {
      const result = await reviewVisibilityPrices(
        batches,
        differences,
        picked,
        next,
        epoch,
        controller.signal,
      );
      if (!controller.signal.aborted && epoch === sessionEpoch()) setConfirmed(result);
    } catch (e) {
      if (!controller.signal.aborted) setProblem((e as Error).message);
    } finally {
      active.current = null;
      setChecking(false);
    }
  }
  function back() {
    setProblem("");
    setSearch(previous.current.term);
    setReviewing(false);
    setConfirmed(undefined);
  }
  const filter = !!search.trim();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent className="flex max-h-[96dvh] w-[calc(100vw-1rem)] max-w-[1070px]! flex-col gap-0 overflow-y-auto p-0! [&>*]:shrink-0">
        <div className="flex min-w-0 items-center justify-between gap-2 p-3 pr-12 sm:px-5 sm:py-4 sm:pr-14">
          <div className="min-w-0">
            <DialogTitle className="text-xl sm:text-2xl">
              {reviewing ? "Import review" : "Review selling prices"}
            </DialogTitle>
            <DialogDescription className="mt-1 text-xs sm:text-sm">
              {reviewing
                ? "Check the prices and report settings before saving."
                : "Only prices that differ from Excel are shown."}
            </DialogDescription>
          </div>
          <span className="hidden max-w-[36%] items-center gap-2 rounded-lg border px-3 py-2 text-sm sm:flex">
            <Sheet className="size-4 shrink-0 text-emerald-600" />
            <span className="truncate">{workbook.name}</span>
          </span>
        </div>
        {reviewing && (
          <div className="mb-3 space-y-1.5 px-3 text-xs [overflow-wrap:anywhere] sm:px-5 sm:text-sm">
            {!!picked.size && (
              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor="visibility-price-scope" className="font-semibold">
                  Apply Excel prices to
                </label>
                <select
                  id="visibility-price-scope"
                  className="max-w-full rounded-lg border bg-background px-2 py-2"
                  value={scope}
                  disabled={locked || !!unavailable}
                  onChange={(e) => void review(e.target.value as SheetScope)}
                >
                  <option value="branch">{shop} only</option>
                  <option value="shared">Shared catalogue</option>
                </select>
                <span className="text-muted-foreground">
                  {scope === "shared"
                    ? "Shop overrides stay in place."
                    : "Other shops keep their prices."}{" "}
                  Prices apply immediately.
                </span>
              </div>
            )}
            <p>
              Hide in filtered sales · {locations} · {period} {reason}
            </p>
            {extra.length > 0 && (
              <details>
                <summary className="cursor-pointer font-medium">
                  {extra.length} other products ·{" "}
                  {extra.filter((r) => r.price !== undefined).length} new at zero stock
                </summary>
                <div className="max-h-28 overflow-y-auto">
                  {extra.map((row) => (
                    <p key={row.id}>
                      Row {row.line} · {row.barcode} · {row.name} ·{" "}
                      {row.price === undefined ? "Keep price" : "New " + money(Number(row.price))}
                    </p>
                  ))}
                </div>
              </details>
            )}
            {confirmed && confirmed.length > 1 && (
              <p>Each confirmed batch stays saved. Up to 100 products per batch.</p>
            )}
          </div>
        )}
        {differences.length > 1 && (
          <div className="flex flex-wrap items-center gap-2 px-3 pb-3 sm:px-5">
            <label className="relative min-w-0 flex-1 sm:max-w-xs">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                type="search"
                aria-label="Search by name or barcode"
                placeholder="Name or barcode"
                value={search}
                className="h-10 pl-9 placeholder:text-xs"
                onChange={(e) => {
                  setSearch(e.target.value);
                  if (scroll.current) scroll.current.scrollTop = 0;
                }}
              />
            </label>
            <span aria-live="polite" className="mr-auto text-xs text-muted-foreground sm:text-sm">
              {filter
                ? shown.length + " of " + differences.length
                : differences.length + " products"}
            </span>
            {!reviewing && (
              <div className="flex w-full gap-2 sm:w-auto">
                <Button
                  className="flex-1 px-1 text-xs whitespace-normal sm:px-3 sm:text-sm"
                  variant="outline"
                  disabled={locked || !shown.length}
                  onClick={() => chooseAll(false)}
                >
                  {filter ? "Keep current (" + shown.length + ")" : "Keep current for all"}
                </Button>
                <Button
                  className="flex-1 px-1 text-xs whitespace-normal text-primary sm:px-3 sm:text-sm"
                  variant="outline"
                  disabled={locked || !shown.length}
                  onClick={() => chooseAll(true)}
                >
                  {filter ? "Use Excel (" + shown.length + ")" : "Use Excel for all"}
                </Button>
              </div>
            )}
          </div>
        )}
        <div
          className="min-h-0 max-h-[min(54dvh,42rem)] shrink! scroll-pt-10 overflow-auto overscroll-contain border-y"
          style={{minHeight:shown.length>1?"9rem":"6rem"}}
          ref={scroll}
          tabIndex={0}
          role="region"
          aria-label="Product prices"
        >
          <table
            className="w-full table-fixed text-center text-xs tabular-nums sm:text-sm"
            aria-label="Selling price comparison"
          >
            <colgroup>
              <col className="w-[40%] sm:w-[36%]" />
              <col className="hidden sm:table-column sm:w-[22%]" />
              <col />
              <col />
            </colgroup>
            <thead className="sticky top-0 z-10 bg-muted text-muted-foreground">
              <tr className="h-10">
                <th scope="col" className="pl-2 text-left sm:pl-5">
                  Product
                </th>
                <th scope="col" className="hidden px-2 text-left sm:table-cell">
                  Barcode
                </th>
                <th scope="col">{reviewing ? "Source" : "Current price"}</th>
                <th scope="col">{reviewing ? "Selling price" : "Excel price"}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((row) => (
                <PriceRow
                  key={row.id}
                  row={row}
                  excel={picked.has(row.id)}
                  change={change}
                  reviewing={reviewing}
                  checked={prices.get(row.id)}
                  disabled={locked}
                />
              ))}
            </tbody>
          </table>
          {!shown.length && (
            <p className="p-5 text-center text-sm text-muted-foreground">
              No matching products. Try another name or barcode.
            </p>
          )}
        </div>
        {(problem || !!errors.length || unavailable) && (
          <div role="alert" className="max-h-28 overflow-y-auto px-3 pt-2 text-sm text-destructive">
            {unavailable || problem || errors.join(" ")}
            {retry && (
              <Button size="sm" variant="outline" onClick={retry}>
                Retry
              </Button>
            )}
          </div>
        )}
        {confirmed?.length === 0 && (
          <p role="status" className="px-3 pt-2 text-sm">
            No changes needed at the selected locations.
          </p>
        )}
        {(checking || attempted) && (
          <p role="status" className="px-3 pt-2 text-sm">
            {checking
              ? "Checking selected prices…"
              : busy + " " + done + " of " + confirmed?.length + " batches confirmed"}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 p-3 sm:px-5 sm:py-4">
          <div className="min-w-0 flex-1 text-xs sm:text-sm" aria-live="polite">
            <b>
              {differences.length - picked.size} current · {picked.size} Excel
            </b>
            <p className="mt-0.5 text-[11px] text-muted-foreground sm:text-xs">
              Earlier receipts keep their original prices.
            </p>
          </div>
          {!reviewing ? (
            <Button disabled={locked || !!unavailable} onClick={() => void review(scope)}>
              Review choices
            </Button>
          ) : (
            <div className="flex w-full flex-wrap justify-end gap-2 sm:w-auto">
              {!attempted && (
                <Button variant="outline" onClick={back} disabled={locked}>
                  Back to choices
                </Button>
              )}
              <Button
                disabled={!confirmed?.length || !!unavailable || !!busy || checking}
                onClick={() => confirmed && void save(confirmed)}
              >
                {attempted ? "Retry save" : "Save import"}
              </Button>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
