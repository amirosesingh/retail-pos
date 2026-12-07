import type { Product } from "@/core/types/pos-types";

type ReceivingItemSave = {
  product: Product;
  assertCurrent: () => void;
  allocateSku?: () => Promise<string>;
  storeProduct: (product: Product) => Promise<unknown>;
  addToInvoice: (product: Product) => void;
  onPending: (pending: boolean) => void;
};

export function createReceivingItemSave() {
  let attempt: { id: string; sku?: string; pending: boolean; committed: boolean } | undefined;
  return {
    isPending: () => attempt?.pending === true,
    async save({ product, assertCurrent, allocateSku, storeProduct, addToInvoice, onPending }: ReceivingItemSave) {
      if (attempt?.pending || (attempt?.id === product.id && attempt.committed)) return;
      assertCurrent();
      if (attempt?.id !== product.id) {
        attempt = { id: product.id, pending: false, committed: false };
      }
      const current = attempt;
      current.pending = true;
      onPending(true);
      try {
        // A failed or uncertain write retries with the same product ID and reserved SKU.
        const sku = current.sku ?? (allocateSku ? (current.sku = await allocateSku()) : product.sku);
        assertCurrent();
        const saved = { ...product, sku };
        await storeProduct(saved);
        assertCurrent();
        current.committed = true;
        addToInvoice(saved);
      } finally {
        current.pending = false;
        onPending(false);
      }
    },
  };
}
