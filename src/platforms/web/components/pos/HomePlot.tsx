import { useId, useLayoutEffect, useRef, useState } from "react";
import { compactChartNumber } from "@/lib/analytics-design";

export type Stroke = { name: string; color: string; values: number[]; dash?: string };
type Props = {
  lines: Stroke[];
  labels: string[];
  title: string;
  index: number;
  kind: "line" | "bar";
  reading: string;
  hourly: boolean;
  onPreview: (index: number | null, series?: number) => void;
  onPick: (index: number) => void;
  onSlide: (direction: number, offset?: number) => void;
  onDrag: (offset: number) => void;
};

/** Keep the preview’s monotone curve through the actual points, including losses. */
function smooth(values: number[], x: (i: number) => number, y: (v: number) => number) {
  const py = values.map(y);
  const tangent = (i: number) => {
    if (i === 0) return (py[1] ?? py[0]!) - py[0]!;
    if (i === py.length - 1) return py[i]! - py[i - 1]!;
    const a = py[i]! - py[i - 1]!,
      b = py[i + 1]! - py[i]!;
    return a * b > 0 ? (2 * a * b) / (a + b) : 0;
  };
  let path = "M" + x(0) + " " + py[0];
  for (let i = 1; i < py.length; i++) {
    const d = (x(i) - x(i - 1)) / 3;
    path +=
      " C" +
      (x(i - 1) + d) +
      " " +
      (py[i - 1]! + tangent(i - 1) / 3) +
      " " +
      (x(i) - d) +
      " " +
      (py[i]! - tangent(i) / 3) +
      " " +
      x(i) +
      " " +
      py[i];
  }
  return path;
}

export function HomePlot({
  lines,
  labels,
  title,
  index,
  kind,
  reading,
  hourly,
  onPreview,
  onPick,
  onSlide,
  onDrag,
}: Props) {
  const clip = useId().replaceAll(":", "");
  const row = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; axis: boolean; left: number; moved: boolean } | null>(
    null,
  );
  const [width, resize] = useState(0);
  const [offset, scroll] = useState(0);
  const [hover, inspect] = useState<number | null>(null);
  const [hot, highlight] = useState<number | null>(null);
  const count = labels.length,
    bar = kind === "bar",
    left = 44,
    right = 24,
    top = 10;
  const height = width < 400 ? 116 : 132,
    bottom = height - 28;
  const space = Math.max(1, width - left - right);
  const extent = bar
    ? Math.max(space, count * (lines.length === 1 ? 6 : lines.length * 7 + 3))
    : space;
  const step = extent / Math.max(1, count - (bar ? 0 : 1));
  const wide = extent > space + 1;
  const x = (i: number) => left + step * (i + (bar || count === 1 ? 0.5 : 0)) - offset;
  const groupWidth = Math.min(step * 0.84, lines.length * 30);
  const barWidth = groupWidth / lines.length;
  let low = 0,
    high = 0;
  for (const line of lines)
    for (const value of line.values) {
      low = Math.min(low, value);
      high = Math.max(high, value);
    }
  const raw = Math.max(1, (high - low) / 4);
  const factor = 10 ** Math.floor(Math.log10(raw));
  const unit = ([1, 1.5, 2, 2.5, 3, 4, 5, 7.5, 10].find((k) => k * factor >= raw) ?? 10) * factor;
  const base = Math.floor(low / unit) * unit,
    ticks = Math.max(4, Math.ceil((high - base) / unit));
  const y = (value: number) => bottom - ((value - base) / (unit * ticks)) * (bottom - top);
  useLayoutEffect(() => {
    const el = row.current;
    if (!el) return;
    const measure = () => resize(el.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  // Keep the chosen date visible even if layout for an off-screen graph is deferred.
  useLayoutEffect(() => {
    const position = index * step;
    scroll((previous) => {
      if (!wide) return 0;
      if (index < 0) return Math.min(previous, extent - space);
      if (position < previous || position + step > previous + space)
        return Math.max(0, Math.min(extent - space, position - (space - step) / 2));
      return Math.min(previous, extent - space);
    });
  }, [index, wide, step, space, extent]);
  useLayoutEffect(() => {
    const el = row.current;
    if (!wide || !el) return;
    function wheel(event: WheelEvent) {
      const distance = event.deltaX || (event.shiftKey ? event.deltaY : 0);
      if (!distance || event.ctrlKey) return;
      event.preventDefault();
      scroll((left) => Math.max(0, Math.min(extent - space, left + distance)));
    }
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [wide, extent, space]);
  function point(client: number) {
    const at = client - (row.current?.getBoundingClientRect().left ?? 0);
    const i = Math.max(0, Math.min(count - 1, Math.round((at - x(0)) / step)));
    const j = bar ? Math.floor((at - x(i) + groupWidth / 2) / barWidth) : undefined;
    return { i, j: j !== undefined && j >= 0 && j < lines.length ? j : undefined };
  }
  function preview(client: number) {
    const { i, j } = point(client);
    inspect(i);
    highlight(j ?? null);
    onPreview(i, j);
  }
  function clear() {
    inspect(null);
    highlight(null);
    onPreview(null);
  }
  function pick(i: number) {
    clear();
    onPick(Math.max(hourly ? -1 : 0, Math.min(count - 1, i)));
  }
  const current = hover ?? index;
  const tx = Math.max(33, Math.min(width - 33, x(current)));
  const stride = Math.max(1, Math.ceil((hourly ? 40 : 55) / step));
  const first = Math.max(0, Math.floor(offset / step) - 1),
    end = Math.min(count, Math.ceil((offset + space) / step) + 1);
  const visible = Array.from({ length: end - first }, (_, i) => first + i);
  return (
    <div
      ref={row}
      role="slider"
      tabIndex={0}
      aria-label={title}
      aria-valuetext={reading}
      aria-valuemin={hourly ? 0 : 1}
      aria-valuemax={count}
      aria-valuenow={current + 1}
      className="hg-plot"
      onKeyDown={(event) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        pick(
          event.key === "Home"
            ? hourly
              ? -1
              : 0
            : event.key === "End"
              ? count - 1
              : current + (event.key === "ArrowLeft" ? -1 : 1),
        );
      }}
      onPointerDown={(e) => {
        if (e.button !== 0 || !e.isPrimary) return;
        const axis = e.clientY - e.currentTarget.getBoundingClientRect().top >= bottom;
        drag.current = {
          x: e.clientX,
          y: e.clientY,
          axis,
          left: offset,
          moved: false,
        };
        e.currentTarget.setPointerCapture(e.pointerId);
        if (axis) preview(e.clientX);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) {
          if (e.pointerType !== "touch" && !e.buttons) preview(e.clientX);
          return;
        }
        if (d.axis) {
          preview(e.clientX);
          return;
        }
        const dx = d.x - e.clientX;
        if (Math.abs(dx) > 5) d.moved = true;
        if (d.moved) {
          clear();
          if (wide) {
            const next = Math.max(0, Math.min(extent - space, d.left + dx));
            scroll(next);
            onDrag(next - d.left - dx);
          } else onDrag(-dx);
        }
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        drag.current = null;
        if (!d) return;
        const dx = d.x - e.clientX;
        if (d.axis || !d.moved) pick(point(e.clientX).i);
        else {
          // Pan dense shop groups first. Only a swipe beyond the edge turns
          // the graph. Labels retain independent date/hour scrubbing.
          const travel = wide ? Math.max(0, Math.min(extent - space, d.left + dx)) - d.left : 0;
          const rest = dx - travel;
          const flip = Math.abs(rest) > 45 && Math.abs(rest) > Math.abs(d.y - e.clientY) * 1.5;
          onSlide(flip ? (rest > 0 ? 1 : -1) : 0, -rest);
        }
      }}
      onPointerCancel={() => {
        onDrag(0);
        drag.current = null;
        clear();
      }}
      onLostPointerCapture={() => {
        if (drag.current) {
          onDrag(0);
          drag.current = null;
          clear();
        }
      }}
      onPointerLeave={() => {
        if (!drag.current) clear();
      }}
    >
      <div>
        <svg aria-hidden width={width} height={height} className="hg-svg">
          <defs>
            <clipPath id={clip}>
              <rect x={left - 5} y={0} width={space + 10} height={height} />
            </clipPath>
          </defs>
          {Array.from({ length: ticks + 1 }, (_, i) => {
            const v = base + i * unit;
            return (
              <g key={i}>
                <path
                  d={`M${left} ${y(v)}H${width - right}`}
                  stroke="var(--border)"
                  strokeDasharray={v ? "3 4" : "none"}
                />
                <text textAnchor="end" x={left - 6} y={y(v) + 4}>
                  {compactChartNumber(v)}
                </text>
              </g>
            );
          })}
          <g clipPath={`url(#${clip})`}>
            {lines.map((line, j) => {
              if (bar)
                return (
                  <g key={line.name} data-shop={line.name}>
                    {visible.map((i) => {
                      const v = line.values[i]!,
                        h = Math.abs(y(v) - y(0));
                      return (
                        <rect
                          key={i}
                          data-index={i}
                          x={x(i) - groupWidth / 2 + j * barWidth + 0.5}
                          y={Math.min(y(0), y(v))}
                          width={Math.max(0.5, barWidth - 1)}
                          height={h}
                          rx={Math.min(6, barWidth / 2, h / 2)}
                          fill={line.color}
                          opacity={
                            i === current
                              ? hot === null || hot === j
                                ? 1
                                : 0.52
                              : lines.length === 1
                                ? 0.47
                                : 0.78
                          }
                        />
                      );
                    })}
                  </g>
                );
              const path = smooth(line.values, x, y);
              return (
                <g key={line.name} data-shop={line.name}>
                  {!j && lines.length <= 2 && count > 1 && (
                    <path
                      d={path + ` L${x(count - 1)} ${y(0)} H${x(0)}Z`}
                      fill={line.color}
                      fillOpacity={0.065}
                    />
                  )}
                  <path
                    d={path}
                    stroke={line.color}
                    fill="none"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2.3}
                    strokeDasharray={line.dash}
                  />
                  {((step >= 15 && lines.length <= 3) || count === 1) &&
                    visible.map((i) => (
                      <circle
                        key={i}
                        cx={x(i)}
                        cy={y(line.values[i]!)}
                        r={2.3}
                        fill="var(--card)"
                        stroke={line.color}
                        strokeWidth={1.5}
                      />
                    ))}
                </g>
              );
            })}
            {current >= 0 && (
              <g>
                <path
                  d={`M${x(current)} ${top} V${bottom}`}
                  stroke="var(--muted-foreground)"
                  opacity={0.65}
                  strokeDasharray="2 4"
                />
                {lines.length <= 3 &&
                  lines.map((line, j) => {
                    const cx = x(current) + (bar ? (j - (lines.length - 1) / 2) * barWidth : 0),
                      cy = y(line.values[current]!);
                    return (
                      <g key={j}>
                        <circle
                          cx={cx}
                          cy={cy}
                          r={hover === null ? 6.5 : 9}
                          fill={line.color}
                          opacity={0.17}
                        />
                        <circle
                          cx={cx}
                          cy={cy}
                          r={4}
                          fill={line.color}
                          stroke="var(--card)"
                          strokeWidth={1.8}
                        />
                      </g>
                    );
                  })}
              </g>
            )}
          </g>
          {visible.map(
            (i) =>
              x(i) >= left - 1 &&
              x(i) <= width - right + 1 &&
              (i === count - 1 || (i % stride === 0 && count - 1 - i >= stride)) &&
              (hover === null || Math.abs(x(i) - tx) > 52) && (
                <text key={i} x={x(i)} y={height - 7} textAnchor="middle">
                  {labels[i]}
                </text>
              ),
          )}
          {hover !== null && (
            <g>
              <rect
                x={tx - 31}
                y={height - 23}
                width={62}
                height={22}
                rx={11}
                fill="var(--foreground)"
              />
              <text className="hg-chip" x={tx} y={height - 8} textAnchor="middle">
                {labels[hover]}
              </text>
            </g>
          )}
        </svg>
      </div>
    </div>
  );
}
