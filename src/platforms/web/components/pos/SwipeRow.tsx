import { useEffect, useRef, type ReactNode } from "react";
import "./swipe-row.css";

/** Native scrolling for touch, trackpad and keyboard. The marker only indicates position. */
export function SwipeRow({
  children,
  label,
  className,
  snap = false,
  fitCards,
}: {
  children: ReactNode;
  label: string;
  className: string;
  snap?: boolean;
  fitCards?: "summary" | "locations";
}) {
  const glide = useRef(0);
  const velocity = useRef({ at: 0, x: 0, speed: 0 });
  function stop(row: HTMLDivElement) {
    if (glide.current) cancelAnimationFrame(glide.current);
    glide.current = 0;
    delete row.dataset.dragging;
  }
  useEffect(
    () => () => {
      if (glide.current) cancelAnimationFrame(glide.current);
    },
    [],
  );
  function settle(row: HTMLDivElement, now: number) {
    const d = drag.current;
    if (!snap || !d?.moved || !row.children.length) {
      stop(row);
      return;
    }
    const edge = row.scrollWidth - row.clientWidth;
    const origin = row.children[0]!.getBoundingClientRect().left;
    const stops = Array.from(row.children, (el) =>
      Math.min(edge, el.getBoundingClientRect().left - origin),
    );
    const step = stops[1] || edge;
    const start = row.scrollLeft,
      travel = start - d.left;
    const v = velocity.current;
    const aim =
      start + (now - v.at < 90 ? Math.max(-step * 0.38, Math.min(step * 0.38, v.speed * 95)) : 0);
    let dest = stops.reduce((a, b) => (Math.abs(a - aim) <= Math.abs(b - aim) ? a : b));
    if (Math.abs(dest - d.left) < 2 && Math.abs(travel) > Math.min(step * 0.26, 48))
      dest =
        travel > 0
          ? (stops.find((x) => x > d.left + 2) ?? edge)
          : (stops.reverse().find((x) => x < d.left - 2) ?? 0);
    const t = performance.now();
    const duration = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
      ? 0
      : Math.min(255, 125 + Math.abs(start - dest) * 0.28);
    function frame(time: number) {
      const progress = duration ? Math.max(0, Math.min(1, (time - t) / duration)) : 1;
      row.scrollLeft = start + (dest - start) * (1 - (1 - progress) ** 3);
      if (progress < 1) glide.current = requestAnimationFrame(frame);
      else stop(row);
    }
    frame(t);
  }
  const viewport = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; left: number; moved: boolean } | null>(null);
  useEffect(() => {
    const row = viewport.current,
      bar = track.current;
    if (!row || !bar) return;
    function measure() {
      if (!row || !bar) return;
      const max = row.scrollWidth - row.clientWidth;
      bar.hidden = max <= 1;
      if (max <= 1) return;
      const ratio = Math.max(0.14, row.clientWidth / row.scrollWidth);
      const at = Math.min(1, Math.abs(row.scrollLeft) / max);
      bar.style.setProperty("--size", ratio * 100 + "%");
      bar.style.setProperty("--start", at * (1 - ratio) * 100 + "%");
    }
    // Leave a sliver of the next card when there is more to swipe. Base the
    // layout on the available rail width, including when the sidebar resizes.
    const layout = () => {
      const w = row.clientWidth, count = row.children.length;
      if (fitCards && w && count) {
        const gap = parseFloat(getComputedStyle(row).columnGap) || 0;
        const places = fitCards === "locations";
        const min = places ? 218 : w < 520 ? 158 : 182;
        const slots = Math.max(1, Math.floor((w + gap) / (min + gap)));
        const shown = Math.min(slots, count);
        const hint = count > slots ? Math.min(26, Math.max(19, w - slots * 158 - gap * (slots - 1))) : 0;
        const width = places && count > 1 && w < 490
          ? Math.min(w - 26, Math.max(208, Math.round(w * .57)))
          : Math.floor((w - gap * (shown - 1) - hint) / shown);
        const basis = Math.min(w, count === 1 ? 340 : w, Math.max(138, width)) + "px";
        if (row.style.getPropertyValue("--home-basis") !== basis) row.style.setProperty("--home-basis", basis);
      }
      measure();
    };
    layout();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(layout);
    observer?.observe(row);
    for (const child of row.children) observer?.observe(child);
    row.addEventListener("scroll", measure, { passive: true });
    return () => {
      observer?.disconnect();
      row.removeEventListener("scroll", measure);
    };
  }, [children, fitCards]);
  return (
    <div className="pos-swipe">
      <div
        className={className + " pos-swipe-viewport"}
        ref={viewport}
        role="region"
        aria-label={label}
        tabIndex={0}
        onWheel={(e) => {
          if (glide.current) stop(e.currentTarget);
        }}
        onPointerDown={(e) => {
          stop(e.currentTarget);
          velocity.current = { at: e.timeStamp, x: e.clientX, speed: 0 };
          drag.current = null;
          if (
            e.pointerType === "mouse" &&
            e.button === 0 &&
            e.currentTarget.scrollWidth > e.currentTarget.clientWidth &&
            !(e.target as Element).closest("input,textarea,select,[contenteditable]")
          ) {
            // A drag inside a wider time range belongs to that range, not the outer chart rail.
            e.stopPropagation();
            drag.current = {
              id: e.pointerId,
              x: e.clientX,
              left: e.currentTarget.scrollLeft,
              moved: false,
            };
          }
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d || d.id !== e.pointerId || !e.buttons) return;
          if (!d.moved && Math.abs(e.clientX - d.x) < 6) return;
          if (!d.moved) {
            d.moved = true;
            e.currentTarget.setPointerCapture(e.pointerId);
            e.currentTarget.dataset.dragging = "true";
          }
          const v = velocity.current;
          velocity.current = {
            at: e.timeStamp,
            x: e.clientX,
            speed: (v.x - e.clientX) / Math.max(1, e.timeStamp - v.at),
          };
          e.currentTarget.scrollLeft = d.left + d.x - e.clientX;
        }}
        onPointerUp={(e) => {
          settle(e.currentTarget, e.timeStamp);
        }}
        onPointerCancel={(e) => {
          delete e.currentTarget.dataset.dragging;
          drag.current = null;
        }}
        onClickCapture={(e) => {
          if (drag.current?.moved && e.detail > 0) {
            e.preventDefault();
            e.stopPropagation();
          }
          drag.current = null;
        }}
      >
        {children}
      </div>
      <div ref={track} className="pos-swipe-track" aria-hidden="true" hidden />
    </div>
  );
}
