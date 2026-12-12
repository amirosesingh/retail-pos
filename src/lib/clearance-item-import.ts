import type { CellObject } from "xlsx";
import type { Product } from "@/core/types/pos-types";
import { CLEARANCE_ITEM_LIMIT } from "./clearance-campaign";
import { productBarcodes } from "./current-inventory-report";

type Field = "SKU" | "Barcode";
type Identifier = { field: Field; address: string; value: string };
type ItemRow = { number: number; codes: Identifier[] };
export type ClearanceList = { rows: ItemRow[]; errors: string[] };
export const CLEARANCE_FILE_LIMIT = 5 * 1024 * 1024;
const maxRows = 10000;

function identifier(cell: CellObject, address: string): string {
  if (cell.f || cell.F)
    throw new Error(address + ": paste the identifier as a value instead of a formula.");
  if (cell.t === "s") return String(cell.v ?? "").trim();
  if (
    cell.t === "n" &&
    typeof cell.v === "number" &&
    Number.isSafeInteger(cell.v) &&
    cell.v >= 0 &&
    cell.v < 1e15
  ) {
    const digits = String(cell.v);
    const format = String(cell.z || "General");
    if (format === "General" || format === "@") return digits;
    if (/^0{1,64}$/.test(format)) return digits.padStart(format.length, "0");
  }
  throw new Error(address + ": enter the exact SKU or barcode as text.");
}

export async function readClearanceList(buffer: ArrayBuffer): Promise<ClearanceList> {
  const bytes = new Uint8Array(buffer);
  if (bytes.length > CLEARANCE_FILE_LIMIT || bytes[0] !== 0x50 || bytes[1] !== 0x4b)
    throw new Error("Choose an Excel .xlsx workbook up to 5 MB.");
  const XLSX = await import("xlsx");
  const options = { type: "array", cellNF: true, sheetStubs: true } as const;
  const names = XLSX.read(bytes, { ...options, bookSheets: true }).SheetNames;
  const sheetName = names.find((name) => name.trim().toLowerCase() === "items") ?? names[0];
  if (!sheetName) throw new Error("The workbook has no item sheet.");
  const sheet = XLSX.read(bytes, { ...options, sheets: sheetName, sheetRows: maxRows + 2 }).Sheets[
    sheetName
  ];
  const ref = sheet?.["!fullref"] || sheet?.["!ref"];
  if (!sheet || !ref) throw new Error("The item sheet is empty.");
  const columns = new Map<number, Field>();
  const byRow = new Map<number, ItemRow>();
  const errors: string[] = [];
  const invalidRows = new Set<number>();
  const addresses = Object.keys(sheet).filter((key) => /^[A-Z]+\d+$/.test(key));
  for (const address of addresses) {
    const { r, c } = XLSX.utils.decode_cell(address);
    if (r !== 0) continue;
    const label = String(sheet[address].v ?? "")
      .trim()
      .toLowerCase();
    if (label !== "sku" && label !== "barcode") continue;
    const field = label === "sku" ? "SKU" : "Barcode";
    if (sheet[address].f || [...columns.values()].includes(field))
      throw new Error(address + ": use one plain header for " + field + ".");
    columns.set(c, field);
  }
  if (!columns.size)
    throw new Error(
      "Use SKU or Barcode as a header in row 1 of the Items sheet or first worksheet.",
    );
  if (XLSX.utils.decode_range(ref).e.r > maxRows)
    throw new Error("Use up to 10,000 worksheet rows below the header.");
  for (const address of addresses) {
    const { r, c } = XLSX.utils.decode_cell(address);
    const cell: CellObject = sheet[address];
    if (!r || (!cell.f && !cell.F && (cell.v == null || String(cell.v).trim() === ""))) continue;
    let row = byRow.get(r);
    if (!row) {
      row = { number: r + 1, codes: [] };
      byRow.set(r, row);
    }
    const field = columns.get(c);
    if (!field) continue;
    try {
      row.codes.push({ field, address, value: identifier(cell, address) });
    } catch (error) {
      invalidRows.add(row.number);
      errors.push((error as Error).message);
    }
  }
  if (!byRow.size) throw new Error("Enter at least one SKU or barcode below the header.");
  const rows = [...byRow.values()].sort((a, b) => a.number - b.number);
  for (const row of rows) {
    if (!row.codes.length && !invalidRows.has(row.number))
      errors.push("Row " + row.number + ": enter a SKU or barcode.");
  }
  return { rows, errors };
}

export function reviewClearanceList(
  list: ClearanceList,
  eligible: readonly Product[],
  selected: readonly string[],
) {
  const lookup = { SKU: new Map<string, Set<Product>>(), Barcode: new Map<string, Set<Product>>() };
  function index(field: Field, value: string | undefined, product: Product) {
    const key = value?.trim().toLowerCase();
    if (!key) return;
    const products = lookup[field].get(key) ?? new Set<Product>();
    products.add(product);
    lookup[field].set(key, products);
  }
  for (const product of eligible) {
    index("SKU", product.sku, product);
    for (const barcode of productBarcodes(product)) index("Barcode", barcode, product);
  }
  const errors = [...list.errors];
  const existing = new Set(selected.map((id) => id.toLowerCase()));
  const additions = new Map<string, Product>();
  let skipped = 0;
  for (const row of list.rows) {
    let match: Product | undefined;
    for (const code of row.codes) {
      const candidates = lookup[code.field].get(code.value.toLowerCase());
      if (candidates?.size !== 1) {
        errors.push(
          code.address +
            ": " +
            code.field +
            " “" +
            code.value +
            "” " +
            (candidates?.size ? "matches multiple items." : "was not found in this location."),
        );
        match = undefined;
        break;
      }
      const product = [...candidates][0];
      if (match && match.id !== product.id) {
        errors.push("Row " + row.number + ": SKU and barcode identify different items.");
        match = undefined;
        break;
      }
      match = product;
    }
    if (!match) continue;
    const id = match.id.toLowerCase();
    if (existing.has(id) || additions.has(id)) skipped++;
    else additions.set(id, match);
  }
  if (existing.size + additions.size > CLEARANCE_ITEM_LIMIT)
    errors.push("A clearance campaign can contain up to " + CLEARANCE_ITEM_LIMIT + " items.");
  return { additions: [...additions.values()], skipped, errors };
}
