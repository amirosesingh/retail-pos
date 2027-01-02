import { IdentifiedSelect } from "@/components/ui/identified-field";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Clock3, Info, ReceiptText } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogTrigger,
} from "@/components/ui/dialog";
import { money } from "@/lib/pos-store";
import { posCurrency } from "@/lib/currency";
import { useAuth } from "@/lib/pos-auth";
import { useVisibility } from "@/lib/ui-visibility";
import { effectiveTimeZone } from "@/lib/time-zone";
import { periodLabel } from "@/lib/home-trading";
import {
  displayTick,
  scopeBills,
  shopGroups,
  totalFigures,
  type BillSelection,
  type Branch,
  type Bucket,
  type Figures,
  type HomeReportOptions,
  type homeReadings,
} from "@/lib/home-explorer";
import { HomePlot, type Stroke } from "./HomePlot";
import { HomeBills } from "./HomeBills";
import "./home-trading.css";

type Report = ReturnType<typeof homeReadings>;
type Metric = keyof Figures;
type Props = {
  report: Report;
  shops: Branch[];
  options: HomeReportOptions;
  showProfit: boolean;
  kind: "bar" | "line";
  grain: "daily" | "monthly";
  toolbar: ReactNode;
  hourlyError?: string;
};
const labels = {
  net: "Net sales",
  profit: "Gross profit",
  collected: "Collected",
  bills: "Completed bills",
};
const describe = {
  net: "Net sales include receipt rounding and exclude tax. Profit uses only bills with confirmed costs.",
  collected:
    "Collected includes tax and receipt rounding. Refunded bills are excluded. Move over a date to see its figures or tap to keep it selected.",
  bills: "Completed bills by hour across the selected dates. Refunded bills are excluded.",
  profit: "Profit on fully costed bills after rounding and tax removal, grouped by trading hour.",
};
const amount = (key: Metric, value: number) =>
  key === "bills" ? value.toLocaleString() : money(value);
const billsText = (n: number) => n.toLocaleString() + (n === 1 ? " bill" : " bills");
const tone = (k: Metric) => (k === "profit" ? "var(--analytics-profit)" : "var(--primary)");
const all = (length: number) => Array.from({ length }, (_, i) => i);

export function HomeTradingPanel({
  report,
  shops,
  options,
  showProfit,
  kind,
  grain,
  toolbar,
  hourlyError,
}: Props) {
  const { period, receipts, loadReceipts, receiptError } = options;
  const { can, isAdmin } = useAuth();
  const { visibleRoute } = useVisibility();
  const allowBills =
    (isAdmin || can("can_view_sales_reports")) &&
    !!visibleRoute?.("/receipts") &&
    !!(receipts || loadReceipts);
  const [metric, choose] = useState<Metric>("collected");
  const [help, setHelp] = useState(false);
  const [day, pickDay] = useState<number | null>(null);
  const [hour, pickHour] = useState<number | null>(null);
  const [hover, preview] = useState<{ i: number; line?: number } | null>(null);
  const [cluster, compare] = useState(false);
  const [focus, setFocus] = useState<string | null>(null);
  const [hoursOpen, openHours] = useState(false);
  const [billView, setBillView] = useState<BillSelection | null>(null);
  const [slide, setSlide] = useState<{
    from: Metric;
    dir: number;
    offset: number;
    plot: ReactNode;
  } | null>(null);
  const livePlot = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!slide) return;
    const timeout = window.setTimeout(() => setSlide(null), 300);
    return () => window.clearTimeout(timeout);
  }, [slide]);
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const [gross, setGross] = useState(false);
  const grouped = useMemo(() => shopGroups(shops, true), [shops]);
  const branches = useMemo(() => shopGroups(shops, false), [shops]);
  const compareClusters = grouped.length > 1 && shops.some((s) => s.groupId);
  const groups = compareClusters && cluster ? grouped : branches;
  const focused = groups.find((g) => g.id === focus);
  const active = useMemo(() => focused?.indices ?? all(shops.length), [focused, shops.length]);
  const single = period.from === period.to && grain === "daily";
  const charts: Metric[] = ["collected"];
  if (!single || report.hourCosts) charts.push("net");
  charts.push("bills");
  if (showProfit && report.hourCosts) charts.push("profit");
  const key = charts.includes(metric) ? metric : "collected";
  const step = charts.indexOf(key);
  const byHour = key === "bills" || key === "profit";
  const hourly = byHour || single;
  const bucket: Bucket = hourly ? "hourly" : grain;
  const points = hourly ? report.hourly : report.days;
  const permitted = showProfit && (!hourly || report.hourCosts);
  const captions = useMemo(() => points.map((p) => displayTick(p.label, bucket)), [points, bucket]);
  const timeTotals = useMemo(
    () => report.hourly.map((p) => totalFigures(active.map((i) => p.values[i]!))),
    [active, report.hourly],
  );
  const peak = useMemo(() => {
    let i = -1;
    for (const [n, v] of timeTotals.entries())
      if (v.bills && (i < 0 || v[key] > timeTotals[i]![key])) i = n;
    return i;
  }, [timeTotals, key]);
  const selected = hourly ? hour : day;
  const index = selected ?? (byHour ? peak : points.length - 1);
  const reading = hover?.i ?? index;
  const comparison = hover?.i ?? selected ?? (byHour ? peak : -1);
  const values = points[comparison]?.values ?? report.totals;
  const lineGroups = focused ? [focused] : groups;
  const split = key === "net" && permitted && lineGroups.length > 1;
  const shownMetric = split && gross ? "profit" : key;
  const lines = useMemo(() => {
    const items: Stroke[] = [];
    for (const group of focused ? [focused] : groups) {
      const series = (m: Metric) =>
        points.map((row) => group.indices.reduce((sum, i) => sum + row.values[i]![m], 0));
      items.push({
        name: group.label,
        color: shops.length === 1 ? tone(shownMetric) : group.color,
        values: series(shownMetric),
        dash: cluster ? undefined : shops[group.indices[0]!]!.revenueDash,
      });
      if (key === "net" && permitted && !split)
        items.push({ name: "Gross profit", color: tone("profit"), values: series("profit") });
    }
    return items;
  }, [groups, focused, points, shops, cluster, shownMetric, key, permitted, split]);
  const hot =
    hover?.line !== undefined && lineGroups.length > 1 ? lineGroups[hover.line] : undefined;
  const readIds = hot?.indices ?? active;
  const readValues = points[reading]?.values ?? report.totals;
  const totals = totalFigures(readIds.map((i) => readValues[i]!));
  const title =
    key === "collected"
      ? hourly
        ? "Sales by hour"
        : grain === "monthly"
          ? "Monthly sales"
          : "Daily sales"
      : key === "net"
        ? permitted
          ? "Net sales & gross profit"
          : "Net sales"
        : key === "bills"
          ? "Bills by hour"
          : "Gross profit by hour";
  const stamp = reading < 0 ? "All hours" : (captions[reading] ?? "");
  const periodText = periodLabel(period);
  const measures: Metric[] = byHour
    ? permitted
      ? ["bills", "profit"]
      : ["bills"]
    : key === "net" && permitted
      ? ["net", "profit"]
      : [key];
  function selectPoint(i: number) {
    preview(null);
    if (hourly) pickHour(i);
    else pickDay(i < 0 ? null : i);
  }
  function dragGraph(offset: number) {
    const el = livePlot.current;
    if (!el || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const edge = !charts[step - Math.sign(offset)];
    el.style.transform = "translate3d(" + offset * (edge ? 0.12 : 0.8) + "px,0,0)";
  }
  function change(n: number, offset = 0) {
    const el = livePlot.current;
    const target = n ? charts[step + n] : null;
    const motion = !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (el) el.style.transform = "";
    if (!target) {
      if (offset && motion)
        el?.animate?.(
          [
            {
              transform:
                "translateX(" + offset * (charts[step - Math.sign(offset)] ? 0.8 : 0.12) + "px)",
            },
            { transform: "none" },
          ],
          { duration: 160, easing: "ease-out" },
        );
      return;
    }
    setSlide(motion ? { from: key, dir: n, offset: offset * 0.8, plot } : null);
    choose(target);
    preview(null);
    setHelp(false);
  }
  function toggle(id: string) {
    setFocus(focus === id ? null : id);
    preview(null);
  }
  function openBills(indices: number[], position: number) {
    const point = points[position];
    setBillView({
      ids: indices.map((i) => shops[i]!.id),
      day: hourly ? undefined : point?.label,
      hour: hourly && point ? Number(point.label) : undefined,
    });
    if (!receipts) loadReceipts?.();
  }
  const scoped = useMemo(
    () => (billView && receipts ? scopeBills(receipts, billView) : []),
    [billView, receipts],
  );
  const rows = groups.map((group) => ({
    ...group,
    ...totalFigures(group.indices.map((i) => values[i]!)),
  }));
  const count = totalFigures(active.map((i) => values[i]!)).bills;
  const full = totalFigures(active.map((i) => report.totals[i]!));
  if (!shops.length || !points.length) return null;
  const plot = (
    <HomePlot
      title={title}
      labels={captions}
      lines={lines}
      kind={kind}
      index={index}
      hourly={hourly}
      reading={
        stamp + ", " + measures.map((k) => labels[k] + " " + amount(k, totals[k])).join(", ")
      }
      onPick={selectPoint}
      onPreview={(i, line) => preview(i === null ? null : { i, line })}
      onSlide={change}
      onDrag={dragGraph}
    />
  );
  return (
    <section
      className="home-graph"
      aria-label="Trading graphs"
      onTouchStart={(e) => {
        const target = e.target as Element;
        const finger = e.touches[0];
        swipe.current =
          e.touches.length === 1 &&
          finger &&
          !target.closest(".hg-plot,button,select,table,[role=dialog]")
            ? { x: finger.clientX, y: finger.clientY }
            : null;
      }}
      onTouchCancel={() => {
        swipe.current = null;
      }}
      onTouchEnd={(e) => {
        const start = swipe.current;
        swipe.current = null;
        const finger = e.changedTouches[0];
        if (!start || !finger || e.touches.length) return;
        const dx = start.x - finger.clientX;
        if (Math.abs(dx) > 50 && Math.abs(dx) > 2 * Math.abs(start.y - finger.clientY))
          change(dx > 0 ? 1 : -1);
      }}
    >
      <header className="hg-line">
        <div className="hg-heading">
          <h2>{title}</h2>
          <button
            type="button"
            className="hg-info"
            aria-label="What does this graph show?"
            aria-expanded={help}
            onClick={() => setHelp(!help)}
          >
            <Info />
          </button>
        </div>
        <div className="hg-tools">{toolbar}</div>
      </header>
      {help && (
        <p className="hg-explanation">
          {key === "net" && !permitted
            ? "Net sales exclude tax and receipt rounding."
            : describe[key]}{" "}
          {hourly ? effectiveTimeZone() : ""}
        </p>
      )}
      {split && (
        <div className="hg-segment hg-switch" role="group" aria-label="Trend measure">
          <button type="button" aria-pressed={!gross} onClick={() => setGross(false)}>
            Net sales
          </button>
          <button type="button" aria-pressed={gross} onClick={() => setGross(true)}>
            Gross profit
          </button>
        </div>
      )}
      <div className="hg-reading" data-reading={key}>
        <time>{stamp}</time>
        {(hot || focused) && <span className="hg-name">{(hot ?? focused)?.label}</span>}
        {measures.map((m) => {
          const text = (
            <>
              <small>
                <i style={{ background: hot?.color ?? tone(m) }} />
                {labels[m]}
              </small>
              <b>{amount(m, totals[m])}</b>
            </>
          );
          return m === "bills" && allowBills && totals.bills ? (
            <button key={m} type="button" onClick={() => openBills(readIds, reading)}>
              {text}
            </button>
          ) : (
            <span key={m}>{text}</span>
          );
        })}
        {key === "collected" &&
          (allowBills && totals.bills ? (
            <button type="button" className="hg-count" onClick={() => openBills(readIds, reading)}>
              {billsText(totals.bills)}
            </button>
          ) : (
            <small>{billsText(totals.bills)}</small>
          ))}
      </div>
      <div className="hg-stage">
        <div
          className="hg-window"
          data-direction={slide?.dir}
          style={{ "--hg-drag": (slide?.offset ?? 0) + "px" } as React.CSSProperties}
        >
          {slide && slide.from !== key && (
            <div key={slide.from} className="hg-away" inert aria-hidden>
              {slide.plot}
            </div>
          )}
          <div key={key} className="hg-slide" ref={livePlot}>
            {plot}
          </div>
        </div>
        {step > 0 && (
          <button
            type="button"
            className="hg-arrow hg-prev"
            aria-label="Previous graph"
            onClick={() => change(-1)}
          >
            <ChevronLeft />
          </button>
        )}
        {step < charts.length - 1 && (
          <button
            type="button"
            className="hg-arrow hg-next"
            aria-label="Next graph"
            onClick={() => change(1)}
          >
            <ChevronRight />
          </button>
        )}
      </div>
      <div className="hg-line hg-caption">
        <span>
          {periodText} · {key === "bills" ? "Bills" : posCurrency()}
        </span>
        <div className="hg-markers" aria-hidden>
          {charts.map((m) => (
            <i key={m} data-active={m === key} />
          ))}
        </div>
      </div>
      {showProfit && !report.hourCosts && (
        <p role="status" className="hg-explanation">
          Hourly gross profit unavailable.{" "}
          {hourlyError ?? "Hourly cost and bill counts could not be confirmed."}
        </p>
      )}
      <div className="hg-breakdown">
        <div className="hg-line">
          {compareClusters ? (
            <div role="group" aria-label="Compare sales totals" className="hg-segment">
              <button
                type="button"
                aria-pressed={!cluster}
                onClick={() => {
                  compare(false);
                  setFocus(null);
                }}
              >
                By shop
              </button>
              <button
                type="button"
                aria-pressed={cluster}
                onClick={() => {
                  compare(true);
                  setFocus(null);
                }}
              >
                By cluster
              </button>
            </div>
          ) : (
            <b>{shops.length === 1 ? "Shop breakdown" : "By shop"}</b>
          )}
          {focused && (
            <button type="button" className="hg-link" onClick={() => setFocus(null)}>
              Show all
            </button>
          )}
          {byHour ? (
            <Dialog open={hoursOpen} onOpenChange={openHours}>
              <DialogTrigger asChild>
                <button type="button" className="hg-hours">
                  <Clock3 />
                  Explore hours
                  <ChevronRight />
                </button>
              </DialogTrigger>
              <DialogContent className="max-w-md overflow-y-auto rounded-2xl">
                <DialogHeader>
                  <DialogTitle>Explore hours</DialogTitle>
                  <DialogDescription>
                    {focused?.label ?? "Selected locations"} · {periodText} · {effectiveTimeZone()}
                  </DialogDescription>
                </DialogHeader>
                <div className="hg-hour-list">
                  <div>
                    <span>Hour</span>
                    <span>Bills</span>
                    {permitted && <span>Gross profit</span>}
                  </div>
                  {[full, ...timeTotals].map((row, i) => (
                    <button
                      type="button"
                      key={i}
                      aria-pressed={index === i - 1}
                      onClick={() => {
                        selectPoint(i - 1);
                        openHours(false);
                      }}
                    >
                      <span>{i === 0 ? "All hours" : captions[i - 1]}</span>
                      <span>{row.bills}</span>
                      {permitted && <span>{money(row.profit)}</span>}
                    </button>
                  ))}
                </div>
              </DialogContent>
            </Dialog>
          ) : (
            <IdentifiedSelect
              aria-label="Comparison period"
              value={comparison}
              onChange={(e) => selectPoint(Number(e.target.value))}
            >
              <option value={-1}>Full period</option>
              {captions
                .map((label, i) => (
                  <option key={i} value={i}>
                    {bucket === "daily" ? label + " " + points[i]!.label.slice(0, 4) : label}
                  </option>
                ))
                .reverse()}
            </IdentifiedSelect>
          )}
        </div>
        {byHour && (
          <div className="hg-hour">
            <span>
              {stamp} · {effectiveTimeZone()}
            </span>
            {comparison >= 0 && (
              <button type="button" className="hg-link" onClick={() => selectPoint(-1)}>
                All hours
              </button>
            )}
          </div>
        )}
        <div className="hg-table">
          <table
            aria-label={
              (comparison === -1 ? "Full period" : captions[comparison]) +
              (cluster ? " by cluster" : " by shop")
            }
          >
            <thead>
              <tr>
                <th>{cluster ? "Cluster" : "Shop"}</th>
                <th>{byHour ? "Bills" : key === "net" ? "Net sales" : "Collected"}</th>
                {permitted && <th>Gross profit</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} data-active={focused?.id === r.id || hot?.id === r.id}>
                  <th scope="row">
                    <button
                      type="button"
                      disabled={groups.length <= 1}
                      aria-pressed={r.id === focus}
                      className="hg-label"
                      onClick={() => toggle(r.id)}
                    >
                      <i style={{ background: r.color }} />
                      {r.label}
                    </button>
                    <small>
                      {cluster &&
                        r.indices.length + (r.indices.length === 1 ? " shop · " : " shops · ")}
                      {byHour ? (
                        report.hourCosts ? (
                          "Net " + money(r.net)
                        ) : (
                          "Collected " + money(r.collected)
                        )
                      ) : allowBills && r.bills ? (
                        <button
                          type="button"
                          className="hg-link"
                          onClick={() => openBills(r.indices, comparison)}
                        >
                          {billsText(r.bills)}
                        </button>
                      ) : (
                        billsText(r.bills)
                      )}
                    </small>
                  </th>
                  <td>
                    {byHour ? (
                      allowBills && r.bills ? (
                        <button
                          type="button"
                          className="hg-link"
                          onClick={() => openBills(r.indices, comparison)}
                        >
                          {r.bills}
                        </button>
                      ) : (
                        r.bills
                      )
                    ) : (
                      money(key === "net" ? r.net : r.collected)
                    )}
                  </td>
                  {permitted && (
                    <td
                      className={r.profit < 0 ? "hg-loss" : r.profit > 0 ? "hg-profit" : undefined}
                    >
                      {money(r.profit)}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {allowBills && count > 0 && (
          <div className="hg-actions">
            <button type="button" onClick={() => openBills(active, comparison)}>
              <ReceiptText />
              View {billsText(count)}
            </button>
          </div>
        )}
      </div>
      {allowBills && billView && (
        <HomeBills
          sales={scoped}
          label={billView.day ?? periodText}
          pending={!receipts}
          error={receiptError}
          initialHour={billView.hour}
          onDismiss={() => setBillView(null)}
        />
      )}
    </section>
  );
}
