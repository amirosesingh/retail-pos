import type { Product } from "@/core/types/pos-types";
import { IMPORT_SOURCE_ROW, importSourceLine } from "./import-row-source";
import { readNumber } from "./product-import";

export const labels = {
  new_name: "Product name", new_barcode: "Primary barcode", new_sku: "SKU",
  price: "Selling price", category: "Category", product_group: "Group", sub_category: "Sub-category",
  brand: "Brand", unit: "Unit", reorder_level: "Reorder level", tax_rate_percent: "Tax rate (%)",
  ecom_price: "Web price", ecom_visible: "Visible online", cost: "Purchase cost",
};
export type Field = keyof typeof labels;
export const fields = Object.keys(labels) as Field[];
export type SheetScope = "shared" | "branch";
export type SheetAccess = { barcode: boolean; sku: boolean; name: boolean; allowed: Field[] };
export type SheetRow = {
  line: number; product: Product; values: Partial<Record<Field, string | number | boolean>>;
  cost?: number;
};
export type SheetIssue = { line: number; reason: string };
export const identityHeaders = (access: SheetAccess) =>
  [access.barcode && "barcode", access.name && "current_name", access.sku && "sku"].filter(Boolean) as string[];
const key = (s: string) => s.trim().toLowerCase().replace(/[ -]+/g, "_");
const canonical = (s: string) => s.trim().toLowerCase();
const byName = (s: string) => canonical(s).replace(/\s+/g, " ");
const aliases = new Map(Object.entries({ selling_price: "price", purchase_cost: "cost", cost_price: "cost",
  group: "product_group", subcategory: "sub_category", new_product_name: "new_name", current_product_name: "current_name" }));

function valueFor(field: Field, raw: unknown) {
  const text = String(raw).trim();
  if (field === "ecom_visible") {
    if (/^(yes|true|1)$/i.test(text)) return true;
    if (/^(no|false|0)$/i.test(text)) return false;
    throw Error("Enter Yes or No.");
  }
  if (["price","cost","ecom_price","tax_rate_percent","reorder_level"].includes(field)) {
    const n = readNumber(raw);
    if (n === null || n < 0 || n > 999999999.99 || n !== Math.round(n * 100) / 100 ||
        (n === 0 && ["price","cost","ecom_price"].includes(field)) ||
        (field === "tax_rate_percent" && n > 100) || (field === "reorder_level" && !Number.isInteger(n)))
      throw Error(field === "tax_rate_percent" ? "Enter 0–100." : field === "reorder_level" ?
        "Enter a non-negative whole number." : "Enter a positive amount with up to two decimals.");
    return n;
  }
  if (typeof raw === "boolean" || text.length > 255 || /[\r\n]/.test(text) || text.includes(String.fromCharCode(0))) throw Error("Check this text.");
  return text;
}

export function planCatalogueUpdate(records: Record<string, unknown>[], catalogue: Product[], access: SheetAccess, branch: string) {
  const names = new Map<string,Set<Product>>(), codes = new Map<string,Set<Product>>(), skus = new Map<string,Set<Product>>();
  const add = (map: Map<string,Set<Product>>, k: string, p: Product) => {
    if (!k) return;
    if (!map.has(k)) map.set(k,new Set());
    map.get(k)!.add(p);
  };
  for (const p of catalogue) {
    add(names,byName(p.name),p);
    add(skus,canonical(p.sku),p);
    for (const code of [p.barcode,...p.barcodes ?? [],...(p.variants ?? []).map(v=>v.code)]) if (code) add(codes,canonical(code),p);
  }
  const rows: SheetRow[] = [], issues: SheetIssue[] = [];
  const seen = new Map<string,number>(), proposed = new Map<string,number>();
  const identity = identityHeaders(access);
  let skipped = 0;
  for (const [index,record] of records.entries()) {
    const line = importSourceLine(record,index);
    try {
      const cells = new Map<string,unknown>();
      for (const [header,raw] of Object.entries(record)) {
        if (header === IMPORT_SOURCE_ROW || raw == null || !String(raw).trim()) continue;
        let k = key(header);
        k = aliases.get(k) ?? k;
        if (k === "name" || k === "product_name") k = "current_name";
        if (cells.has(k)) throw Error(header + ": duplicate field.");
        if (!identity.includes(k) && !access.allowed.includes(k as Field) && !["revision","branch_id"].includes(k))
          throw Error(header + ": unsupported or restricted column. Use the update template.");
        cells.set(k,raw);
      }
      const input = (k: string) => String(cells.get(k) ?? "").trim();
      if (input("branch_id") && input("branch_id") !== branch) throw Error("This sheet belongs to a different shop.");
      const matches: Set<Product>[] = [];
      if (input("barcode")) matches.push(codes.get(canonical(input("barcode"))) ?? new Set());
      if (input("sku")) matches.push(skus.get(canonical(input("sku"))) ?? new Set());
      if (input("current_name")) matches.push(names.get(byName(input("current_name"))) ?? new Set());
      if (!matches.length) throw Error("Enter a current barcode, SKU or product name.");
      const hits = [...matches[0]].filter(p=>matches.every(m=>m.has(p)));
      if (hits.length !== 1) throw Error(hits.length ? "Multiple products match. Add a current barcode or SKU." :
        "No match in this catalogue or the identifiers disagree.");
      const product = hits[0];
      const previous = seen.get(product.id);
      if (previous) throw Error("Same product as row " + previous + ". Keep one row per product.");
      seen.set(product.id,line);
      const row: SheetRow = {line,product,values:{}};
      for (const field of access.allowed) {
        if (!cells.has(field)) continue;
        try {
          const v = valueFor(field,cells.get(field));
          if (field === "cost") row.cost = Number(v);
          else row.values[field] = v;
          if (field === "new_barcode" || field === "new_sku") {
            const code = canonical(String(v));
            const other = proposed.get(code);
            if (other) throw Error("Code already entered on row " + other + ".");
            if ([...codes.get(code) ?? [],...skus.get(code) ?? []].some(p=>p.id !== product.id))
              throw Error("Code belongs to another item.");
            proposed.set(code,line);
          }
        } catch (e) { throw Error(field + ": " + (e as Error).message, {cause:e}); }
      }
      if (!Object.keys(row.values).length && !row.cost) { skipped++; continue; }
      if (!product.mergeRevision || (input("revision") && input("revision") !== product.mergeRevision.rowVersion))
        throw Error("Item changed. Refresh Inventory and download a fresh row.");
      rows.push(row);
    } catch (e) { issues.push({line,reason:(e as Error).message}); }
  }
  return {rows,issues,skipped};
}
