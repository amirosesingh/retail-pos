/** ResizeObserver delivers before paint. Defer changes to the dimensions
 * being observed so they cannot trigger a second delivery in that cycle. */
export function observeLayout(elements: Element[], update: () => void) {
  if (typeof ResizeObserver === "undefined") return () => {};
  let frame: number | null = null;
  let disposed = false;
  const observer = new ResizeObserver(() => {
    if (disposed || frame !== null) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      if (!disposed) update();
    });
  });
  for (const element of elements) observer.observe(element);
  return () => {
    disposed = true;
    observer.disconnect();
    if (frame !== null) cancelAnimationFrame(frame);
  };
}
