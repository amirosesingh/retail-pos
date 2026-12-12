import type { CellObject } from "xlsx";
import type { ImportMatch } from "./clearance-campaign";
import { CLEARANCE_ITEM_LIMIT } from "./clearance-campaign";

type Field = "SKU" | "Barcode" | "Product name";
type Identifier = { field: Field; address: string; value: string };
type ItemRow = { number: number; codes: Identifier[]; discount?: number };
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
    if (format === "General" || format === "@" || /^0(?:\.0+)?E[+-]0+$/i.test(format))
      return digits;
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
  const columns = new Map<number, Field | "Discount">();
  let discountCol: number | undefined;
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
    const field =
      label === "sku"
        ? "SKU"
        : label === "barcode"
          ? "Barcode"
          : ["product name", "name"].includes(label)
            ? "Product name"
            : [
                  "discount",
                  "discount %",
                  "discount (%)",
                  "discount%",
                  "maximum discount (%)",
                ].includes(label)
              ? "Discount"
              : null;
    if (!field) continue;
    if (field === "Discount") discountCol = c;
    if (sheet[address].f || [...columns.values()].includes(field))
      throw new Error(address + ": use one plain header for " + field + ".");
    columns.set(c, field);
  }
  if (![...columns.values()].some((f) => f !== "Discount"))
    throw new Error("Use Barcode or Product name as a header in row 1 of the Items sheet.");
  if ([...columns.values()].includes("Product name") && discountCol === undefined)
    throw new Error("Add the Discount column to the item sheet.");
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
      if (field === "Discount") {
        if (cell.f || cell.F) throw new Error(address + ": paste the discount as a value.");
        const text = String(cell.v).trim();
        const n =
          cell.t === "n" && /^(General|@|[0#]+(?:\.[0#]+)?%?)$/.test(String(cell.z || "General"))
            ? Number(cell.v) * (String(cell.z).includes("%") ? 100 : 1)
            : cell.t === "s" && /^\d+(?:\.\d{1,2})?\s*%?$/.test(text)
              ? Number(text.replace("%", "").trim())
              : NaN;
        const rounded = Math.round(n * 100) / 100;
        if (!Number.isFinite(n) || rounded < 0.01 || rounded > 100 || Math.abs(rounded - n) > 1e-10)
          throw new Error(
            address + ": enter a discount from 0.01% to 100% with up to two decimals.",
          );
        row.discount = rounded;
      } else row.codes.push({ field, address, value: identifier(cell, address) });
    } catch (error) {
      invalidRows.add(row.number);
      errors.push((error as Error).message);
    }
  }
  if (!byRow.size) throw new Error("Enter at least one item below the header.");
  const rows = [...byRow.values()].sort((a, b) => a.number - b.number);
  for (const row of rows) {
    if (discountCol !== undefined && row.discount === undefined && !invalidRows.has(row.number))
      errors.push(
        XLSX.utils.encode_cell({ r: row.number - 1, c: discountCol }) +
          ": enter the item discount.",
      );
    if (!row.codes.length && !invalidRows.has(row.number))
      errors.push(
        "Row " + row.number + ": enter a barcode or product name (legacy SKU also accepted).",
      );
  }
  return { rows, errors };
}

export function clearanceProbes(list: ClearanceList) {
  return list.rows.map((row) => {
    const probe: { barcode?: string; name?: string; sku?: string } = {};
    for (const code of row.codes)
      probe[code.field === "SKU" ? "sku" : code.field === "Barcode" ? "barcode" : "name"] =
        code.value;
    return probe;
  });
}
export type ImportedItem = { id: string; name: string; barcode?: string; discount?: number };
export function reviewClearanceList(
  list: ClearanceList,
  matches: ImportMatch[],
  selected: readonly string[],
  limits: Record<string, number> = {},
) {
  if (matches.length !== list.rows.length)
    throw new Error("The catalogue lookup was incomplete. Retry import.");
  const errors = [...list.errors],
    items = new Map<string, ImportedItem>(),
    existing = new Set(selected.map((id) => id.toLowerCase()));
  let skipped = 0;
  for (const [index, row] of list.rows.entries()) {
    const match = matches[index];
    if (match.status !== "matched") {
      const reason =
        match.status === "ambiguous"
          ? "matches multiple catalogue items"
          : match.status === "mismatch"
            ? "barcode, SKU or product name identify different items"
            : "was not found in this location";
      errors.push(
        "Row " +
          row.number +
          " (" +
          row.codes.map((c) => c.address + " " + c.value).join(", ") +
          "): " +
          reason +
          ".",
      );
      continue;
    }
    const id = match.id.toLowerCase(),
      previous = items.get(id);
    if (previous && previous.discount !== row.discount) {
      errors.push("Row " + row.number + ": conflicting discounts for " + match.name + ".");
      continue;
    }
    if (previous) {
      skipped++;
      continue;
    }
    items.set(id, {
      id,
      name: match.name,
      barcode: row.codes.find((c) => c.field === "Barcode")?.value,
      discount: row.discount,
    });
  }
  const additions = [...items.values()].filter(
    (item) =>
      !existing.has(item.id) || (item.discount !== undefined && item.discount !== limits[item.id]),
  );
  skipped += items.size - additions.length;
  if (new Set([...existing, ...items.keys()]).size > CLEARANCE_ITEM_LIMIT)
    errors.push("A clearance campaign can contain up to " + CLEARANCE_ITEM_LIMIT + " items.");
  return { additions, skipped, errors };
}
