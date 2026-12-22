import type { Product, Promotion, Store } from "@/core/types/pos-types";
import { r2 } from "@/core/types/pos-types";
import { canonicalBranchId, canonicalStockMap, sameBranchId } from "./branch-id";
import { companyStoreScope } from "./company-store-scope";
import { inventoryUnitMargin, needsCostReview } from "./inventory-metrics";
import { itemSalePrice, upToOffer } from "./item-sales";
import { catalogColumnPositions, tableColumnHidden } from "./table-column-policy";
import { totalUnitCost, type TotalUnitCostSettings } from "./total-unit-cost";

export const inventoryTableId = "routes/inventory#1";
const order = ["Product", "SKU", "Barcode", "Category", "Sub-category", "Purchase Cost",
  "Total Unit Cost", "Price", "Margin", "Profit / unit", "On web", "Stock ·", "Other stores"] as const;
type Column = typeof order[number];
const positions = catalogColumnPositions(inventoryTableId, order);
// Resolve the preview's secondary columns by the same stable identifiers as saved views.
export const inventoryDefaultHidden = catalogColumnPositions(inventoryTableId,
  ["Category", "Sub-category", "Purchase Cost", "On web"]);
const financial = new Set<Column>(["Purchase Cost", "Total Unit Cost", "Profit / unit", "Margin"]);

interface Visibility {
  showMoney: boolean;
  canEcom: boolean;
  personalHidden: readonly number[];
  rules: Record<string, string[]>;
  role: string | null;
  staffId: string | null;
  permissions?: Record<string, unknown>;
}

export function visibleInventoryColumns(view: Visibility) {
  return order.filter((key, index) => {
    if ((financial.has(key) && !view.showMoney) || (key === "On web" && !view.canEcom)) return false;
    const position = positions[index];
    return !view.personalHidden.includes(position) &&
      !tableColumnHidden(view.rules, inventoryTableId, position, view.role, view.staffId, view.permissions);
  });
}

export const inventoryHeading = (key: Column, code: string) => key === "Stock ·" ? key + " " + code : key;

export function unitProfit(p: Product, price: number, settings?: TotalUnitCostSettings) {
  const cost = totalUnitCost(p.cost, p.id, settings);
  return cost === null || needsCostReview(p.cost) || !Number.isFinite(price) ? null : r2(price - cost);
}

export type InventoryExport = Visibility & {
  currentStore: Pick<Store, "id" | "code">;
  stores: readonly Store[];
  visible: (product: Product, branch: string) => boolean;
  settings?: TotalUnitCostSettings;
  offers: ReadonlyMap<string, Promotion>;
};

/** Keep the workbook restricted to the same columns and eligible stock sources as the table. */
export function inventoryMatrix(products: readonly Product[], context: InventoryExport) {
  const keys = visibleInventoryColumns(context);
  if (!keys.length) throw new Error("Select at least one column in View before exporting.");
  const { currentStore, settings, offers } = context;
  const sources = keys.includes("Other stores") ? companyStoreScope(context.stores, currentStore.id)
    .filter(store => !sameBranchId(store.id, currentStore.id) && store.active !== false) : [];
  const quantities = keys.includes("Stock ·") || sources.length > 0;
  const header = keys.map(key => inventoryHeading(key, currentStore.code));
  const data = products.map(p => {
    const offer = offers.get(p.id);
    const price = offer && !upToOffer(offer) ? itemSalePrice(p.price, offer.value!) : p.price;
    const stock = quantities ? canonicalStockMap(p.stockByStore) : {};
    return keys.map(key => {
      switch (key) {
        case "Product": return p.name;
        case "SKU": return String(p.sku ?? "");
        case "Barcode": return String(p.barcode ?? "");
        case "Category": return p.category;
        case "Sub-category": return p.subCategory ?? "";
        case "Purchase Cost": return Number.isFinite(p.cost) ? p.cost : null;
        case "Total Unit Cost": return totalUnitCost(p.cost, p.id, settings);
        case "Price": return price;
        case "Margin": {
          const percent = inventoryUnitMargin(p, settings, price);
          return percent === null ? null : percent / 100;
        }
        case "Profit / unit": return unitProfit(p, price, settings);
        case "On web": return p.ecomVisible ? "Yes" : "No";
        case "Stock ·": return stock[canonicalBranchId(currentStore.id)] ?? 0;
        case "Other stores": return sources.reduce((sum, store) => {
          const qty = stock[canonicalBranchId(store.id)] ?? 0;
          return qty > 0 && context.visible(p, store.id) ? sum + qty : sum;
        }, 0);
      }
    });
  });
  return { keys, header, data };
}

export async function inventoryWorkbook(products: readonly Product[], context: InventoryExport) {
  const XLSX = await import("xlsx");
  const { keys, header, data } = inventoryMatrix(products, context);
  const book = XLSX.utils.book_new();
  // Split at the Excel row limit, including the header on every sheet.
  const capacity = 1_048_575;
  for (let offset = 0; offset < data.length; offset += capacity) {
    const slice = data.slice(offset, offset + capacity);
    const sheet = XLSX.utils.aoa_to_sheet([header, ...slice]);
    sheet["!cols"] = header.map(name => ({ wch: name === "Product" ? 38 : Math.max(18, name.length + 3) }));
    const margin = keys.indexOf("Margin");
    if (margin >= 0) {
      for (let r = 1; r <= slice.length; r++) {
        const cell = sheet[XLSX.utils.encode_cell({ r, c: margin })];
        if (cell) {
          // A small loss must stay visible in an exported review. Preserve
          // the numeric cell and adjust only its percentage display.
          const percent = Math.abs(cell.v * 100);
          const decimals = percent > 0 && percent < 1 ? Math.min(12, 1 - Math.floor(Math.log10(percent))) : 0;
          cell.z = decimals ? `0.${"0".repeat(decimals)}%` : "0%";
        }
      }
    }
    XLSX.utils.book_append_sheet(book, sheet, offset ? "Products " + (1 + offset / capacity) : "Products");
  }
  return { XLSX, book };
}
