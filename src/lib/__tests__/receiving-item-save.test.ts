import { describe, expect, it, vi } from "vitest";
import type { Product } from "@/core/types/pos-types";
import { createReceivingItemSave } from "../receiving-item-save";

const product: Product = {
  id: "new-product",
  name: "New receiving item",
  barcode: "000124",
  sku: "000124",
  category: "Default",
  price: 10,
  cost: 5,
  stockByStore: { receiving: 0 },
  reorderLevel: 10,
  taxRate: 0,
};

function pendingAllocation() {
  let release!: (sku: string) => void;
  const wait = new Promise<string>((resolve) => { release = resolve; });
  return { release, wait };
}

describe("new product on a receiving invoice", () => {
  it("allocates once and adds a single line after a double click", async () => {
    const writer = createReceivingItemSave();
    const allocation = pendingAllocation();
    const options = {
      product,
      assertCurrent: vi.fn(),
      allocateSku: vi.fn(() => allocation.wait),
      storeProduct: vi.fn(async () => {}),
      addToInvoice: vi.fn(),
      onPending: vi.fn(),
    };

    const initial = writer.save(options);
    expect(writer.isPending()).toBe(true);
    await writer.save(options);
    allocation.release("SKU-0042");
    await initial;
    await writer.save(options);

    expect(options.allocateSku).toHaveBeenCalledTimes(1);
    expect(options.storeProduct).toHaveBeenCalledExactlyOnceWith({ ...product, sku: "SKU-0042" });
    expect(options.addToInvoice).toHaveBeenCalledExactlyOnceWith({ ...product, sku: "SKU-0042" });
    expect(options.onPending.mock.calls).toEqual([[true], [false]]);
    expect(writer.isPending()).toBe(false);
  });

  it("reuses the reserved SKU and product ID after an uncertain save", async () => {
    const writer = createReceivingItemSave();
    const options = {
      product,
      assertCurrent: vi.fn(),
      allocateSku: vi.fn(async () => "SKU-0078"),
      storeProduct: vi.fn().mockRejectedValueOnce(new Error("Reply lost")).mockResolvedValueOnce(undefined),
      addToInvoice: vi.fn(),
      onPending: vi.fn(),
    };

    await expect(writer.save(options)).rejects.toThrow("Reply lost");
    expect(writer.isPending()).toBe(false);
    expect(options.addToInvoice).not.toHaveBeenCalled();
    await writer.save(options);

    const sameProduct = { ...product, sku: "SKU-0078" };
    expect(options.allocateSku).toHaveBeenCalledTimes(1);
    expect(options.storeProduct.mock.calls).toEqual([[sameProduct], [sameProduct]]);
    expect(options.addToInvoice).toHaveBeenCalledExactlyOnceWith(sameProduct);
  });

  it("keeps the manual SKU and does not write after the branch changes during allocation", async () => {
    const writer = createReceivingItemSave();
    let active = true;
    const options = {
      product,
      assertCurrent: () => { if (!active) throw new Error("Branch changed"); },
      storeProduct: vi.fn(async () => {}),
      addToInvoice: vi.fn(),
      onPending: vi.fn(),
    };
    const unrelated = { ...options, product: { ...product, id: "separate-modal" } };

    await writer.save(options);
    expect(options.addToInvoice).toHaveBeenCalledExactlyOnceWith(product);
    options.storeProduct.mockClear();

    const allocation = pendingAllocation();
    const attempt = writer.save({ ...unrelated, allocateSku: () => allocation.wait });
    active = false;
    allocation.release("SKU-0091");
    await expect(attempt).rejects.toThrow("Branch changed");
    expect(options.storeProduct).not.toHaveBeenCalled();
    expect(options.addToInvoice).toHaveBeenCalledTimes(1);
  });
});
