import { hasCompanyStock } from "@/lib/product-lifecycle";
import type { Product } from "@/core/types/pos-types";
import { normaliseCode, normaliseProductSearchText, productCodes } from "@/lib/product-lookup";

export type ProductSearchField = "all" | "barcode" | "name" | "category" | "code";

/** Local to one visible catalogue and eligibility policy. Never share across registers. */
export function createSellingLookup(products: Product[], includeAutoZeroStock = false) {
  type Entry = { product: Product; name: string; codes: string[]; text: string };
  let rows: Entry[] | undefined;
  let indexedField: ProductSearchField | undefined;
  function search(query: string, field: ProductSearchField = "all"): Product[] {
    const exact = normaliseCode(query);
    const needle = normaliseProductSearchText(query);
    if (!needle) return products.filter(p => sellingProductEligible(p, includeAutoZeroStock));
    // Build on first use, not on startup or when the add dialog is closed.
    // Retain only the selected field's text, even after switching filters.
    if (!rows || indexedField !== field) {
      const next: Entry[] = [];
      for (const product of products) {
        if (!sellingProductEligible(product, includeAutoZeroStock)) continue;
        const codes = productCodes(product);
        const name = normaliseProductSearchText(product.name);
        const category = [product.category, product.subCategory, product.group].filter(Boolean).join(" ").toLowerCase();
        const fields = field === "barcode" ? codes
          : field === "name" ? [name]
          : field === "category" ? [category]
          : field === "code" ? [normaliseCode(product.sku), product.id.toLowerCase()]
          : [name, ...codes, category, ...(product.variants ?? []).map(v => v.label?.toLowerCase() ?? "")];
        next.push({ product, name, codes, text: normaliseProductSearchText(fields.join(" ")) });
      }
      rows = next;
      indexedField = field;
    }
    const exactCodes: Product[] = [], names: Product[] = [], prefixes: Product[] = [], other: Product[] = [];
    const rankCodes = field === "all" || field === "barcode" || field === "code";
    for (const row of rows) {
      if (!row.text.includes(needle)) continue;
      if (rankCodes && row.codes.includes(exact)) exactCodes.push(row.product);
      else if (row.name === needle) names.push(row.product);
      else if (row.name.startsWith(needle)) prefixes.push(row.product);
      else other.push(row.product);
    }
    return exactCodes.concat(names, prefixes, other);
  }
  let owners: Map<string, Product | Product[]> | undefined;
  function scan(code: string) {
    const key = normaliseCode(code);
    if (!key) return [];
    if (!owners) {
      const index = new Map<string, Product | Product[]>();
      for (const product of products) {
        if (!sellingProductEligible(product, includeAutoZeroStock)) continue;
        for (const value of new Set(productCodes(product))) {
          const previous = index.get(value);
          if (!previous) index.set(value, product);
          else if (Array.isArray(previous)) previous.push(product);
          else index.set(value, [previous, product]);
        }
      }
      owners = index;
    }
    const matches = owners.get(key);
    return !matches ? [] : Array.isArray(matches) ? matches.slice() : [matches];
  }
  return { search, scan };
}

/** Search the entire supplied branch catalogue before the UI paginates it. */
export function searchSellingProducts(products: Product[], query: string, field: ProductSearchField = "all", includeAutoZeroStock = false): Product[] {
  return createSellingLookup(products, includeAutoZeroStock).search(query, field);
}

/** Never choose an arbitrary item when a barcode/SKU has multiple owners. */
export function sellingCodeMatches(products: Product[], code: string, includeAutoZeroStock = false): Product[] {
  const needle = normaliseCode(code);
  if (!needle) return [];
  return products.filter(product => sellingProductEligible(product, includeAutoZeroStock) && productCodes(product).includes(needle));
}

export function sellingProductEligible(product: Product, includeAutoZeroStock = false): boolean {
  return !product.archived || (includeAutoZeroStock && !hasCompanyStock(product));
}
