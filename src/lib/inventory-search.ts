import { formatMoney } from "./currency";
import type { Product } from "@/core/types/pos-types";
import { normaliseProductSearchText as normalize } from "./product-lookup";
import { currentBranchStockColumnQuantity } from "./inventory-column-filter";
import { displayedStockQuantity } from "./stock-quantity-display";
import { inventoryUnitMargin, needsCostReview } from "./inventory-metrics";
import { unitProfit } from "./inventory-excel";
import { totalUnitCost, type TotalUnitCostSettings } from "./total-unit-cost";

export const allFields = "All columns";
export const comparisons = {
  contains: "Contains",
  exact: "Equals",
  starts: "Starts with",
  ends: "Ends with",
  excludes: "Does not contain",
  empty: "Is empty",
  auto: "Value or status",
  eq: "Equals",
  gt: "Greater than",
  lt: "Less than",
  between: "Between",
  zero: "Zero",
  negative: "Negative",
};
export type Comparison = keyof typeof comparisons;
export type Condition = { op: Comparison; value: string; end: string };
export type SearchState = { mode: "all" | "any"; terms: Record<string, Condition> };
export const emptySearch = (): SearchState => ({ mode: "all", terms: {} });
const amounts = new Set([
  "Price",
  "Purchase Cost",
  "Total Unit Cost",
  "Profit / unit",
  "Margin",
  "Other stores",
]);
export const numericField = (name: string) => amounts.has(name) || name.startsWith("Stock · ");
export function operations(name: string): Comparison[] {
  if (name === allFields) return ["contains"];
  if (!numericField(name)) return ["contains", "exact", "starts", "ends", "excludes", "empty"];
  return ["auto", "eq", "gt", "lt", "between", "zero", "negative", "empty"];
}
export const initialCondition = (name: string): Condition => ({
  op: operations(name)[0],
  value: "",
  end: "",
});
export const withoutValue = (op: Comparison) =>
  op === "empty" || op === "negative" || op === "zero";
export const activeCondition = (q: Condition) =>
  withoutValue(q.op) || !!q.value.trim() || (q.op === "between" && !!q.end.trim());
export function changeCondition(s: SearchState, field: string, q: Condition | null): SearchState {
  const terms = { ...s.terms };
  if (q === null) delete terms[field];
  else terms[field] = q;
  return { mode: Object.values(terms).filter(activeCondition).length < 2 ? "all" : s.mode, terms };
}
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
function amount(input: string) {
  const text = input.trim();
  return decimal.test(text) && Number.isFinite(Number(text)) ? Number(text) : null;
}
export function searchError(q: Condition) {
  if (!activeCondition(q)) return "";
  if (["eq", "lt", "gt", "between"].includes(q.op) && amount(q.value) === null)
    return "Enter a valid number.";
  if (q.op === "between") {
    if (amount(q.end) === null) return "Enter both ends of the range.";
    if (Number(q.end) < Number(q.value)) return "Maximum must be at least the minimum.";
  }
  return "";
}
export function describeCondition(q: Condition) {
  if (withoutValue(q.op)) return comparisons[q.op];
  if (q.op === "between") return [q.value || "…", q.end || "…"].join(" – ");
  const prefix = {
    auto: "",
    contains: "",
    exact: "= ",
    eq: "= ",
    gt: "> ",
    lt: "< ",
    starts: "Starts with ",
    ends: "Ends with ",
    excludes: "Excludes ",
  };
  return (prefix[q.op as keyof typeof prefix] ?? "") + q.value.trim();
}
export function allowedSearch(state: SearchState, labels: readonly string[]) {
  return {
    ...state,
    terms: Object.fromEntries(
      Object.entries(state.terms).filter(
        ([field]) => field === allFields || labels.includes(field),
      ),
    ),
  };
}
export const activeTerms = (state: SearchState) =>
  Object.entries(state.terms).filter(([, q]) => activeCondition(q));

type Context = {
  storeCode: string;
  sourceLabels?: readonly string[];
  settings?: TotalUnitCostSettings;
  quantity: (product: Product) => number;
  sources: (product: Product) => { quantity: number; names: string[] };
};
export const barcodeValues = (p: Product) =>
  [p.barcode, ...(p.barcodes ?? []), ...(p.variants ?? []).map((v) => v.code)].filter(Boolean);

// Prepare comparisons once per search. Only read the fields being searched.
export function compileInventorySearch(
  state: SearchState,
  labels: readonly string[],
  ctx: Context,
) {
  const available = new Set(labels);
  const stock = "Stock · " + ctx.storeCode;
  const terms = activeTerms(allowedSearch(state, labels));
  const crossesViews = terms.some(([field, q]) => {
    if ([allFields, "Product", "SKU", "Barcode"].includes(field)) return true;
    if (field !== stock) return false;
    return (
      withoutValue(q.op) ||
      currentBranchStockColumnQuantity({ [field]: q.value }, ctx.storeCode) !== null
    );
  });
  const error = terms.map(([, q]) => searchError(q)).find(Boolean);
  const checks = terms.map(([field, q]) => {
    const value = normalize(q.value),
      n = amount(q.value),
      upper = Number(q.end);
    const text = (v?: string | null) => {
      const word = normalize(v ?? "");
      switch (q.op) {
        case "empty":
          return !word;
        case "starts":
          return word.startsWith(value);
        case "ends":
          return word.endsWith(value);
        case "exact":
          return word === value;
        default:
          return word.includes(value);
      }
    };
    const number = (v: number | null) => {
      if (v === null || !Number.isFinite(v)) return q.op === "empty";
      switch (q.op) {
        case "empty":
          return false;
        case "negative":
          return v < 0;
        case "zero":
          return v === 0;
        case "gt":
          return n !== null && v > n;
        case "lt":
          return n !== null && v < n;
        case "between":
          return n !== null && v >= n && v <= upper;
        default:
          return n !== null && v === n;
      }
    };
    const status = (q.op === "auto" || field === allFields) && n === null;
    // Preserve searches pasted from a displayed money or percentage cell.
    // Plain numeric comparisons still use the underlying value.
    const formatted =
      status && /\d/.test(value) && (/[\p{Sc},%]/u.test(value) || /^[a-z]{3}\s+\d/i.test(value));
    const money = (v: number | null) =>
      formatted && v !== null && Number.isFinite(v) ? text(formatMoney(v)) : number(v);
    const match = (label: string, p: Product, price: number) => {
      switch (label) {
        case "Product":
          return text(p.name);
        case "SKU":
          return text(p.sku);
        case "Barcode": {
          const values = barcodeValues(p);
          return q.op === "empty" ? !values.length : values.some(text);
        }
        case "Category":
          return text(p.category);
        case "Sub-category":
          return text(p.subCategory);
        case "On web":
          return text(p.ecomVisible ? "Yes" : "No");
        case "Price":
          return money(price);
        case "Purchase Cost":
          return status && !formatted ? needsCostReview(p.cost) && text("Review") : money(p.cost);
        case "Total Unit Cost":
          return status && !formatted
            ? text(ctx.settings?.overrides?.[p.id] ? "Custom" : "Default")
            : money(totalUnitCost(p.cost, p.id, ctx.settings));
        case "Margin": {
          const margin = inventoryUnitMargin(p, ctx.settings, price);
          return formatted && margin !== null
            ? text(Math.round(margin) + "%")
            : number(margin === null ? null : Math.round(margin));
        }
        case "Profit / unit":
          return money(unitProfit(p, price, ctx.settings));
        case stock: {
          const qty = ctx.quantity(p);
          return status
            ? text(qty < 0 ? "Negative stock" : qty === 0 ? "Out of stock" : "In stock")
            : number(qty);
        }
        case "Other stores": {
          const { names, quantity } = ctx.sources(p);
          return status
            ? names.length
              ? names.some(text) || text(p.unit)
              : text("No available sources")
            : number(displayedStockQuantity(quantity));
        }
        default:
          return false;
      }
    };
    if (field !== allFields)
      return (p: Product, price: number) =>
        q.op === "excludes" ? !match(field, p, price) : match(field, p, price);
    // Scan identifiers as text, preserving leading zeroes. A padded identifier is not a price.
    const fields = labels.filter((label) => {
      if (!numericField(label)) return true;
      if (n !== null) return !/^0\d/.test(value);
      if (formatted && label !== "Other stores") return amounts.has(label);
      if (label === stock) return ["Negative stock", "Out of stock", "In stock"].some(text);
      if (label === "Total Unit Cost") return ["Custom", "Default"].some(text);
      if (label === "Purchase Cost") return text("Review");
      // Don't traverse other branches for ordinary product-name searches.
      return (
        label === "Other stores" && (text("No available sources") || ctx.sourceLabels?.some(text))
      );
    });
    return (p: Product, price: number) => {
      if (fields.some((label) => match(label, p, price))) return true;
      const variants = available.has("Product") ? p.variants?.map((v) => v.label).join(" ") : "";
      if ((available.has("Category") && text(p.group)) || text(variants)) return true;
      // Preserve compound searches across adjacent product fields.
      if (!value.includes(" ")) return false;
      return text(
        [
          available.has("Product") ? p.name : "",
          available.has("Barcode") ? p.barcode : "",
          available.has("SKU") ? p.sku : "",
          available.has("Barcode")
            ? barcodeValues(p)
                .slice(p.barcode ? 1 : 0)
                .join(" ")
            : "",
          variants,
          available.has("Category") ? p.category : "",
          available.has("Category") ? p.group : "",
          available.has("Sub-category") ? p.subCategory : "",
        ].join(" "),
      );
    };
  });
  return {
    crossesViews,
    error,
    matches: (product: Product, price: number) =>
      !error &&
      (!checks.length ||
        (state.mode === "any"
          ? checks.some((fn) => fn(product, price))
          : checks.every((fn) => fn(product, price)))),
  };
}
