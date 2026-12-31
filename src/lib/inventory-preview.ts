import type { Product } from "@/core/types/pos-types";

type Page = readonly Product[];

/** References to the current read's pages only. No shared cache, network
 * reads or publication to checkout, reports, exports or inventory editors. */
export function createInventoryPreview(branch: string, current: () => boolean, signal: AbortSignal) {
  const pages: Page[] = [];
  const listeners = new Set<() => void>();
  let closed = false;
  const valid = () => !closed && !signal.aborted && current();
  const notify = () => listeners.forEach(listener => listener());
  const clear = () => {
    closed = true;
    signal.removeEventListener("abort", clear);
    pages.length = 0;
    notify();
    listeners.clear();
  };
  signal.addEventListener("abort", clear, { once: true });
  return {
    dispose: clear,
    append(page: Page) {
      if (!valid()) return;
      pages.push(page);
      notify();
    },
    view(branchId: string, visible: (product: Product, branch: string) => boolean) {
      const active = () => branchId === branch && valid();
      const items: Product[] = [];
      let cursor = 0;
      return {
        count: () => active() ? items.length : 0,
        rows: (start: number, limit: number) => active() ? items.slice(start, start + limit) : [],
        subscribe(change: () => void) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          // An operator can open Inventory late in the read. Drain the backlog
          // one window at a time and never re-filter previously accepted rows.
          function drain() {
            if (!active()) {
              clearTimeout(timer);
              items.length = 0;
              change();
              return;
            }
            if (timer !== undefined) return;
            if (cursor >= pages.length) return;
            for (const item of pages[cursor++]) if (visible(item, branch)) items.push(item);
            change();
            if (cursor < pages.length) timer = setTimeout(() => {
              timer = undefined;
              drain();
            }, 0);
          }
          listeners.add(drain);
          drain();
          return () => {
            clearTimeout(timer);
            listeners.delete(drain);
          };
        },
      };
    },
  };
}

export type InventoryPreview = Pick<ReturnType<typeof createInventoryPreview>, "view">;
