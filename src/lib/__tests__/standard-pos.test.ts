import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { frequentRecentProducts } from "@/lib/standard-pos";
import type { Product, Sale } from "@/core/types/pos-types";

const product = (id: string, archived = false) =>
  ({
    id,
    name: id,
    sku: id,
    category: "General",
    price: 1,
    cost: 0,
    stockByStore: {},
    reorderLevel: 0,
    taxRate: 0,
    archived,
  }) as Product;

const sale = (storeId: string, ids: string[]) =>
  ({
    id: crypto.randomUUID(),
    receiptNo: "R-1",
    storeId,
    shiftId: "shift-1",
    lines: ids.map((productId) => ({
      productId,
      name: productId,
      price: 1,
      qty: 1,
      taxRate: 0,
      discount: 0,
    })),
    subtotal: ids.length,
    discount: 0,
    tax: 0,
    total: ids.length,
    paid: ids.length,
    change: 0,
    method: "cash",
    cashier: "Cashier",
    createdAt: new Date().toISOString(),
  }) as Sale;

describe("Standard POS recommendations", () => {
  it("ranks only recent products sold by the active branch", () => {
    const products = [product("a"), product("b"), product("c")];
    const result = frequentRecentProducts(
      products,
      [sale("branch-1", ["b", "b", "a"]), sale("branch-2", ["c", "c", "c"])],
      "branch-1",
    );
    expect(result.map((item) => item.id)).toEqual(["b", "a"]);
  });

  it("returns a bounded shelf and omits archived products", () => {
    const products = [product("a", true), product("b"), product("c")];
    const result = frequentRecentProducts(
      products,
      [sale("branch-1", ["a", "b", "c"])],
      "branch-1",
      1,
    );
    expect(result.map((item) => item.id)).toEqual(["b"]);
  });
});

describe("Standard POS presentation", () => {
  it("uses product lookup plus one larger current-sale workspace", () => {
    const register = readFileSync("src/routes/index.tsx", "utf8");
    expect(register).toContain("Product lookup stays deliberately smaller than the sale");
    expect(register).toContain("Current sale owns the remaining width");
    expect(register).toContain('label="Resize product lookup"');
    expect(register).not.toContain('label="Resize the register actions column"');
  });

  it("keeps frequent actions visible and secondary actions grouped", () => {
    const register = readFileSync("src/routes/index.tsx", "utf8");
    for (const label of ["HeldBillsButton", "Add voucher", "Receipt", "More actions"]) {
      expect(register).toContain(label);
    }
  });

  it("identifies the selected cart item directly below the discount heading", () => {
    const register = readFileSync("src/routes/index.tsx", "utf8");
    const pad = readFileSync("src/platforms/web/components/pos/DiscountPad.tsx", "utf8");
    const offer = readFileSync("src/platforms/web/components/pos/ClearanceCartOffer.tsx", "utf8");
    expect(register).toContain('title={padTarget === "bill" ? "Bill discount" : "Discount"}');
    expect(register).toContain('itemName={typeof padTarget === "number" ? lines[padTarget]?.name : undefined}');
    expect(offer).toContain("itemName={line.name}");
    const header = pad.slice(pad.indexOf("<DialogHeader"), pad.indexOf("</DialogHeader>"));
    expect(header).toMatch(/<DialogTitle[^>]*>\{title\}<\/DialogTitle>[\s\S]*<DialogDescription[^>]*>\s*\{itemName\}/);
  });

  it("keeps last-bill print actions in More actions and out of the payment footer", () => {
    const source = readFileSync("src/routes/index.tsx", "utf8");
    const menu = source.slice(source.indexOf('className="selling-actions-menu'), source.indexOf("{slot_cartLines}"));
    const copies = menu.slice(menu.indexOf("Last bill"), menu.indexOf("Void cart"));
    expect(menu).toContain('lastSale && lastSale.storeId === currentStore.id && can("can_reprint_bill")');
    expect(copies).toContain("lastSale.receiptNo");
    for (const label of ["Reprint", "Gift", "Kitchen"]) {
      expect(copies).toContain("/> " + label);
      expect(source).not.toContain('label="' + label + '"');
    }
    expect(copies.match(/disabled=\{tillLocked\}/g)).toHaveLength(3);
    expect(copies).toContain("TICKET_ACTIONS.reprinted");
    expect(copies).toContain('printSaleReceipt(lastSale, null, "gift")');
    expect(copies).toContain('printSaleReceipt(lastSale, null, "kitchen")');
    expect(source).not.toContain("atom_reprintDeck");
    expect(source).toContain('can("can_send_whatsapp_bill")');
  });

  it("keeps one hold dialog, coupon and payment controls together, with receipt in More actions", () => {
    const register = readFileSync("src/routes/index.tsx", "utf8");
    const toolbar = register.slice(register.indexOf('className="selling-bill-tools'), register.indexOf("{slot_cartLines}"));
    const quick = toolbar.slice(0, toolbar.indexOf("<DropdownMenu "));
    expect(quick).toContain("{slot_memberSearch}");
    expect(quick).not.toContain("Hold order");
    expect(quick).not.toContain("Apply coupon");
    expect(quick).not.toContain("Held bills");
    expect(quick).not.toContain("setReceiptPreview");
    expect(toolbar).toContain('aria-label="More actions"');
    expect(toolbar).toContain('.selling-actions-menu[data-state="open"]');
    const menu = toolbar.slice(toolbar.indexOf("<DropdownMenuContent"));
    for (const action of ["Receipt", "Split bill", "Price override", "Open cash drawer", "Void cart"]) {
      expect(menu).toContain(action);
    }
    expect(menu).toContain('visible("register.splitBill")');
    expect(menu).not.toContain("Apply coupon");
    expect(menu).toContain('requirePermission("can_open_drawer")');
    const footer = register.slice(register.indexOf("  const showCharge = "), register.indexOf("  const registerActionHandlers:"));
    expect(footer).toContain('visible("register.holdOrder") && can("can_hold_cart")');
    expect(footer).toContain('visibleRoute("/holds") && can("can_view_held_orders")');
    expect(footer).toContain("showCharge && receiptToggle");
    expect(footer).toContain('visible("register.coupon")');
    expect(footer).toContain("disabled={tillLocked}");
    expect(footer).toContain("onClick={() => setCouponOpen(true)}");
    expect(footer).toContain("<span>Add voucher</span>");
    expect(footer.indexOf("Add voucher")).toBeLessThan(footer.indexOf("aria-label={billDiscountLabel}"));
    expect(footer.indexOf("showCharge && receiptToggle")).toBeLessThan(footer.indexOf("<HeldBillsButton"));
    expect(footer.indexOf("<HeldBillsButton")).toBeLessThan(footer.indexOf("Charge ${money(balanceDue)}"));
    expect(register).toContain("if (!isVoucherCode(couponCode)) return void applyCoupon()");
    expect(register).toContain("void applyVoucher(couponCode)");
    expect(footer.indexOf("{atom_balanceDue}")).toBeLessThan(footer.indexOf('className="selling-charge"'));
    expect(footer).toContain('canReopen={can("can_reopen_held_order")}');
    expect(footer).toContain("onHold={() => holdOrder()}");
    expect(footer).toContain("onReopen={resumeHeld}");
    expect(footer).toContain("showBillTools &&");
    expect(footer).toContain('discountAllowed ? setPadTarget("bill") : void unlockDiscounts()');
    expect(footer).toContain("showCharge || showBillTools");
    expect(footer).not.toContain('to="/holds"');
    const popup = readFileSync("src/platforms/web/components/pos/HeldBillsButton.tsx", "utf8");
    expect(popup).toContain("Hold current bill");
    expect(popup).toContain("canReopen && (!hasCart || canHold)");
    expect(popup).toContain("onReopen(order.id)");
    const header = register.slice(register.indexOf("  const slot_billHeader ="), register.indexOf("  const slot_scanBar ="));
    expect(header).toContain("lines.length > 0 &&");
    expect(header).toContain('aria-label="Clear current bill"');
    expect(header).toContain('onClick={() => void clearCart("clear")}');
    expect(header).not.toContain("/> Clear");
  });

  it("moves the same exchange and booking controls between the member row and its menu", () => {
    const source = readFileSync("src/routes/index.tsx", "utf8");
    const actions = source.slice(source.indexOf("  const billShortcuts ="), source.indexOf("  const slot_billHeader ="));
    const header = source.slice(source.indexOf("  const slot_billHeader ="), source.indexOf("  const slot_scanBar ="));
    const row = source.slice(source.indexOf('className="selling-bill-tools'), source.indexOf("{slot_cartLines}"));
    expect(actions).toContain('visible("register.exchange")');
    expect(actions).toContain("beginExchange()");
    expect(actions).toContain("count: activeBookingCount");
    expect(actions).toContain("disabled: tillLocked");
    expect(actions).toContain("setBookingHubOpen(true)");
    expect(header).not.toMatch(/Manage Booking|beginExchange/);
    expect(row).toMatch(/slot_memberSearch[\s\S]+\{inlineBillTools && billShortcuts\}[\s\S]+DropdownMenuTrigger/);
    expect(row).toMatch(/DropdownMenuContent[\s\S]+\{!inlineBillTools && billShortcuts\}/);
  });

  it("keeps scanning available while product search opens on demand below it", () => {
    const register = readFileSync("src/routes/index.tsx", "utf8");
    const lookup = register.slice(register.indexOf("  const slot_scanBar ="), register.indexOf("  const slot_memberSearch"));
    expect(register).toContain("const [productSearchOpen, setProductSearchOpen] = useState(false)");
    expect(lookup).toMatch(/selling-scan-row[\s\S]*<ScanBar onScan=\{scanCode\} inlineAdd[\s\S]*aria-expanded=\{productSearchOpen\}/);
    expect(lookup).toContain('aria-label={productSearchOpen ? "Close search" : "Search"}');
    expect(lookup).toMatch(/size="icon"[\s\S]+<Search aria-hidden/);
    expect(lookup).toMatch(/\{slot_scanBar\}[\s\S]*productSearchOpen &&[\s\S]*autoFocus[\s\S]*aria-label="Search products"/);
    expect(lookup).toContain('event.key === "Escape"');
    expect(lookup).toContain("Browse all / Advanced search");
    expect(register).toContain('"cart.barcode": focusBarcode');
    expect(register).toContain('"product.search": () => setCatalogOpen(true)');
  });

  it("keeps only history with Back to workspace and opens the customer screen from More actions", () => {
    const register = readFileSync("src/routes/index.tsx", "utf8");
    const lookup = register.slice(register.indexOf("  const slot_standardProductLookup"), register.indexOf("  const slot_memberSearch"));
    expect(lookup).toMatch(/workspaceBackButton[\s\S]*<SellingShortcuts placement="lookup"[\s\S]*Product lookup/);
    expect(lookup).not.toContain('placement="actions"');
    const menu = register.slice(register.indexOf('className="selling-bill-tools'), register.indexOf("{slot_cartLines}"));
    expect(menu).toContain('<SellingShortcuts placement="actions"');
    expect(lookup).toMatch(/addLine\(product.id\)[\s\S]*Add to cart/);
  });
});
