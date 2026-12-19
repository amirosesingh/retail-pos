import { useLayoutEffect, useRef, useSyncExternalStore } from "react";

const ease = "cubic-bezier(.25,.66,.28,1)";
const reduced = "(prefers-reduced-motion: reduce)";
const quiet = () => window.matchMedia?.(reduced)?.matches ?? false;
const translate = (x: number) => "translate3d(" + x + "px,0,0)";
const subscribe = (change: () => void) => {
  const media = window.matchMedia?.(reduced);
  media?.addEventListener?.("change", change);
  return () => media?.removeEventListener?.("change", change);
};

// Pass geometry only across the route change. Never cache page content or mount
// another report reader for animation.
type Motion = {
  path: string;
  dir: number;
  distance: number;
  from: number;
  duration: number;
  elapsed: number;
  ink: number;
  width: number;
  timer: number;
};
let motion: Motion | null = null;

// Start on the tap, even if the router still needs the destination chunk.
// The next nav resumes the same movement from the last painted time.
function slideTab(tabs: HTMLElement, target: number, move: Motion, leaving: boolean) {
  const ink = tabs.querySelector<HTMLElement>(".home-ink");
  const tab = tabs.children[target];
  const previous = tabs.children[move.from];
  if (!ink?.animate || !tab || !previous || tab === previous) return;
  const base = (leaving ? previous : tab).getBoundingClientRect();
  const end = tab.getBoundingClientRect();
  const transform = (left: number, width: number) =>
    translate(left - base.left) + " scaleX(" + width / Math.max(1, base.width) + ")";
  const options: KeyframeAnimationOptions = {
    easing: ease,
    duration: move.duration,
    delay: -move.elapsed,
    fill: leaving ? "both" : "backwards",
  };
  const line = ink.animate(
    [
      { transform: transform(move.ink, move.width) },
      { transform: transform(end.left, end.width) },
    ],
    options,
  );
  const colors = [{ color: "var(--muted-foreground)" }, { color: "var(--primary)" }];
  const on = tab.animate(colors, options);
  const off = previous.animate([...colors].reverse(), options);
  return () => {
    if (leaving) move.elapsed = Math.min(move.duration, Number(line.currentTime) || 0);
    for (const animation of [line, on, off]) animation.cancel();
  };
}

function clearMotion() {
  if (!motion) return;
  window.clearTimeout(motion.timer);
  motion = null;
  const root = document.documentElement;
  delete root.dataset.homeMotion;
  root.style.removeProperty("--home-duration");
  root.style.removeProperty("--home-drag");
}

export function useHomeMotion(path: string, index: number, count: number) {
  const nav = useRef<HTMLElement>(null);
  const dragged = useRef(0);
  const stopTab = useRef<(() => void) | undefined>(undefined);
  const allowMotion = useSyncExternalStore(
    subscribe,
    () => !quiet(),
    () => false,
  );
  function begin(to: string, target: number) {
    const tabs = nav.current;
    const ink = tabs?.querySelector<HTMLElement>(".home-ink");
    const pane = tabs?.parentElement?.querySelector<HTMLElement>(".home-panel");
    if (!tabs || !pane || !ink || quiet() || index === target) return;
    // A second tap should continue from the moving line, not the old tab edge.
    const rect = ink.getBoundingClientRect();
    stopTab.current?.();
    clearMotion();
    const root = document.documentElement;
    const distance = dragged.current;
    const duration = Math.round(360 - 110 * Math.min(1, Math.abs(distance) / (pane.clientWidth + 18)));
    motion = {
      path: to,
      dir: Math.sign(target - index),
      distance,
      from: index,
      duration,
      elapsed: 0,
      ink: rect.left,
      width: rect.width,
      timer: window.setTimeout(() => {
        stopTab.current?.();
        clearMotion();
      }, 2600),
    };
    stopTab.current = slideTab(tabs, target, motion, true);
    root.dataset.homeMotion = target > index ? "next" : "previous";
    root.style.setProperty("--home-drag", distance + "px");
    root.style.setProperty("--home-duration", duration + "ms");
    pane.style.transform = "";
  }

  useLayoutEffect(() => {
    const tabs = nav.current;
    const page = tabs?.closest<HTMLElement>(".home-overview");
    const pane = page?.querySelector<HTMLElement>(".home-panel");
    if (!tabs || !page || !pane || index < 0) return;
    const active = tabs.children[index] as HTMLElement;
    const left = active.getBoundingClientRect().left - tabs.getBoundingClientRect().left;
    if (left < 0 || left + active.offsetWidth > tabs.clientWidth)
      tabs.scrollLeft += left - (tabs.clientWidth - active.offsetWidth) / 2;
    if (motion && (motion.path !== path || !allowMotion)) clearMotion();
    if (motion) {
      const m = motion;
      window.clearTimeout(m.timer);
      m.timer = window.setTimeout(clearMotion, 650);
      if (tabs.getBoundingClientRect().top < 0)
        tabs.scrollIntoView({ block: "start", behavior: "instant" });
      active.focus({ preventScroll: true });
      stopTab.current = slideTab(tabs, index, m, false);
      // Older WebViews do not expose the browser's same-document transition API.
      if (typeof document.startViewTransition !== "function" && pane.animate) {
        const options = { duration: m.duration, easing: ease };
        pane.animate(
          [
            { transform: translate(m.dir * (pane.clientWidth + 18) + m.distance) },
            { transform: translate(0) },
          ],
          options,
        );
      }
    }
    let gesture: {
      id: number;
      x: number;
      y: number;
      t: number;
      active: boolean;
      dx: number;
      width: number;
    } | null = null;
    let suppress = false;
    function down(e: PointerEvent) {
      suppress = false;
      if (!e.isPrimary || e.button !== 0 || !(e.target instanceof Element)) return;
      if (
        e.target.closest(
          ".pos-swipe,.home-graph,.hg-more,input,select,textarea,table,[role=dialog],[role=slider],.recharts-wrapper,[contenteditable]",
        )
      )
        return;
      if (
        e.target.closest("nav")
          ? tabs!.scrollWidth > tabs!.clientWidth + 1
          : e.target.closest("button,a,summary,[role=region].dashboard-swipe-row")
      )
        return;
      for (let node: Element | null = e.target; node && node !== page; node = node.parentElement) {
        if (
          node.scrollWidth > node.clientWidth + 1 &&
          /auto|scroll/.test(getComputedStyle(node).overflowX)
        )
          return;
      }
      gesture = {
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        t: e.timeStamp,
        active: false,
        dx: 0,
        width: pane!.clientWidth,
      };
    }
    function move(e: PointerEvent) {
      if (!gesture || gesture.id !== e.pointerId) return;
      const dx = e.clientX - gesture.x,
        dy = e.clientY - gesture.y;
      if (!gesture.active) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 9) return;
        if (Math.abs(dx) < 1.4 * Math.abs(dy)) {
          gesture = null;
          return;
        }
        suppress = true;
        gesture.active = true;
        page!.setPointerCapture(e.pointerId);
        page!.classList.add("home-dragging");
      }
      const limit =
        gesture.width * (tabs!.children[index - Math.sign(dx)]?.tagName === "A" ? 0.36 : 0.06);
      gesture.dx = Math.sign(dx) * Math.min(limit, Math.abs(dx) * 0.8);
      if (allowMotion) pane!.style.transform = translate(gesture.dx);
      e.preventDefault();
    }
    function end(e: PointerEvent) {
      // Touch starts with implicit capture on the child under the finger.
      // Its loss bubbles when the page takes over. Only finish on our own loss.
      if (e.type === "lostpointercapture" && e.target !== page) return;
      if (!gesture || gesture.id !== e.pointerId) return;
      const g = gesture;
      gesture = null;
      if (!g.active) return;
      page!.classList.remove("home-dragging");
      if (page!.hasPointerCapture(g.id)) page!.releasePointerCapture(g.id);
      pane!.style.transform = "";
      const dx = e.clientX - g.x,
        next = tabs!.children[index - Math.sign(dx)];
      const threshold = e.timeStamp - g.t < 260 ? 35 : Math.min(94, g.width * 0.2);
      if (
        e.type === "pointerup" &&
        next instanceof HTMLAnchorElement &&
        Math.abs(dx) >= threshold
      ) {
        dragged.current = g.dx;
        next.click();
        dragged.current = 0;
      } else if (allowMotion)
        pane!.animate?.([{ transform: translate(g.dx) }, { transform: translate(0) }], {
          duration: 160,
          easing: ease,
        });
    }
    function click(e: MouseEvent) {
      if (suppress && e.detail) {
        suppress = false;
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    }
    const listeners = {
      pointerdown: down,
      pointermove: move,
      pointerup: end,
      pointercancel: end,
      lostpointercapture: end,
    };
    const controller = new AbortController();
    for (const [type, listener] of Object.entries(listeners))
      page.addEventListener(type, listener as EventListener, { signal: controller.signal });
    page.addEventListener("click", click, { capture: true, signal: controller.signal });
    return () => {
      controller.abort();
      stopTab.current?.();
      stopTab.current = undefined;
      page.classList.remove("home-dragging");
      pane.style.transform = "";
    };
  }, [path, index, count, allowMotion]);
  return { nav, begin, allowMotion };
}
