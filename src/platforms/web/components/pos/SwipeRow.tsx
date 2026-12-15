import { useEffect, useRef, type ReactNode } from "react";
import "./swipe-row.css";

/** Native scrolling for touch, trackpad and keyboard. The marker only indicates position. */
export function SwipeRow({
  children,
  label,
  className,
}: {
  children: ReactNode;
  label: string;
  className: string;
}) {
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
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(row);
    for (const child of row.children) observer?.observe(child);
    row.addEventListener("scroll", measure, { passive: true });
    return () => {
      observer?.disconnect();
      row.removeEventListener("scroll", measure);
    };
  }, [children]);
  return (
    <div className="pos-swipe">
      <div
        className={className + " pos-swipe-viewport"}
        ref={viewport}
        role="region"
        aria-label={label}
        tabIndex={0}
        onPointerDown={(e) => {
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
          e.currentTarget.scrollLeft = d.left + d.x - e.clientX;
        }}
        onPointerUp={(e) => {
          delete e.currentTarget.dataset.dragging;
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
