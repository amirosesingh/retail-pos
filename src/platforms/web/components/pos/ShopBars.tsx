import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, XAxis, YAxis } from "recharts";
import { compactChartNumber } from "@/lib/analytics-design";
import type { ComparisonPoint, comparisonShopSeries } from "@/lib/shop-comparison";
import { money } from "@/lib/pos-store";
import { SwipeRow } from "./SwipeRow";
import { TradingTooltip } from "./TradingChartLayout";

/** Group shops side by side. Keep one Y scale and mount only nearby periods. */
export function ShopBars({
  data,
  series,
  counts,
  hourly,
}: {
  data: ComparisonPoint[];
  series: ReturnType<typeof comparisonShopSeries>;
  counts: boolean;
  hourly: boolean;
}) {
  const track = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [visible, setVisible] = useState(0);
  const groupWidth = Math.max(hourly ? 54 : 90, series.length * 15 + 16);
  const pageWidth = Math.max(width, groupWidth + 68);
  const capacity = Math.max(1, Math.floor((pageWidth - 68) / groupWidth));
  const pages = Math.ceil(data.length / capacity);
  const firstLabel = data[0]?.label;
  const lastLabel = data[data.length - 1]?.label;
  const domain = useMemo(() => {
    let min = 0,
      max = 0;
    for (const point of data)
      for (const shop of series) {
        const value = Number(point[shop.key]);
        if (Number.isFinite(value)) {
          min = Math.min(min, value);
          max = Math.max(max, value);
        }
      }
    return [min, max === min ? 1 : max] as [number, number];
  }, [data, series]);

  useLayoutEffect(() => {
    const row = track.current?.parentElement;
    if (!row) return;
    const measure = () => setWidth(row.clientWidth);
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(row);
    return () => observer?.disconnect();
  }, []);
  useLayoutEffect(() => {
    const row = track.current?.parentElement;
    if (!row || !width) return;
    const onScroll = () => setVisible(Math.round(row.scrollLeft / pageWidth));
    row.scrollLeft = hourly ? 0 : Math.max(0, (pages - 1) * pageWidth);
    onScroll();
    row.addEventListener("scroll", onScroll, { passive: true });
    return () => row.removeEventListener("scroll", onScroll);
  }, [width, pages, pageWidth, hourly, firstLabel, lastLabel]);

  const start = Math.max(0, Math.min(visible, pages - 1) - 1);
  const end = Math.min(pages, start + 3);
  return (
    <div className="h-full [&>.pos-swipe]:h-full">
      <SwipeRow
        label={hourly ? "Shop bars by hour" : "Shop bars by period"}
        className="h-[calc(100%-0.5rem)] overflow-x-auto overflow-y-hidden overscroll-x-contain"
      >
        <div ref={track} className="relative h-full" style={{ width: pages * pageWidth }}>
          {width > 0 &&
            Array.from({ length: end - start }, (_, i) => {
              const index = start + i;
              const from = hourly ? index * capacity : data.length - (pages - index) * capacity;
              const slice = data.slice(Math.max(0, from), from + capacity);
              return (
                <div
                  key={index}
                  className="absolute top-0 h-full"
                  style={{ left: index * pageWidth, width: pageWidth }}
                  data-shop-bars={index}
                >
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={slice} barCategoryGap="12%" barGap={2}>
                      <CartesianGrid
                        strokeDasharray="3 3"
                        vertical={false}
                        stroke="var(--border)"
                      />
                      <XAxis dataKey="label" fontSize={11} interval={0} />
                      <YAxis
                        domain={domain}
                        width={58}
                        fontSize={11}
                        allowDecimals={!counts}
                        tickFormatter={compactChartNumber}
                      />
                      <TradingTooltip
                        shared={series.length <= 4}
                        formatter={(value, name, item) => {
                          const amount = counts ? Number(value ?? 0).toLocaleString() : money(Number(value ?? 0));
                          return series.length > 4 && item.payload?.label
                            ? [amount, String(name) + " · " + item.payload.label]
                            : amount;
                        }}
                      />
                      {series.map((shop) => (
                        <Bar
                          key={shop.id}
                          dataKey={shop.key}
                          name={shop.name}
                          fill={shop.color}
                          radius={4}
                          maxBarSize={28}
                          isAnimationActive={false}
                        />
                      ))}
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              );
            })}
        </div>
      </SwipeRow>
    </div>
  );
}
