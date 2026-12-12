import { importCellText } from "./import-cell-text";
import type { CellObject } from "xlsx";
import type { ImportMatch } from "./clearance-campaign";
import { CLEARANCE_ITEM_LIMIT, clearanceCount } from "./clearance-campaign";

import { selectImportWorksheet, type ChooseWorksheet } from "./import-worksheet-selection";

type Field = "SKU" | "Barcode" | "Product name";
type Identifier = { field: Field; address: string; value: string };
type ItemRow = { number: number; codes: Identifier[]; discount?: number };
export type ClearanceList = {
  rows: ItemRow[];
  errors: string[];
  sheetName?: string;
  extraColumns?: string[];
};
export const CLEARANCE_FILE_LIMIT = 5 * 1024 * 1024;
const maxRows = 10000;

function identifier(cell: CellObject, address: string, field: Field): string {
  if (cell.f || cell.F)
    throw new Error(address + ": paste the identifier as a value instead of a formula.");
  if (cell.t === "s")
    return importCellText(
      String(cell.v ?? ""),
      field === "Product name" ? "label" : "code",
      address,
    );
  if (
    cell.t === "n" &&
    typeof cell.v === "number" &&
    Number.isSafeInteger(cell.v) &&
    cell.v >= 0 &&
    cell.v < 1e15
  ) {
    const digits = String(cell.v);
    const format = String(cell.z || "General")
      .split(";")[0]!
      .trim();
    if (
      format === "General" ||
      format === "@" ||
      /^#,##0(?:\.0+)?$/.test(format) ||
      /^0(?:\.0+)?E[+-]0+$/i.test(format)
    )
      return digits;
    if (/^0{1,64}$/.test(format)) return digits.padStart(format.length, "0");
  }
  throw new Error(address + ": enter the exact SKU or barcode as text.");
}

export async function readClearanceList(
  buffer: ArrayBuffer,
  choose?: ChooseWorksheet,
): Promise<ClearanceList> {
  const bytes = new Uint8Array(buffer);
  if (bytes.length > CLEARANCE_FILE_LIMIT || bytes[0] !== 0x50 || bytes[1] !== 0x4b)
    throw new Error("Choose an Excel .xlsx workbook up to 5 MB.");
  const XLSX = await import("xlsx");
  const options = { type: "array", cellNF: true, sheetStubs: true } as const;
  const names = XLSX.read(bytes, { ...options, bookSheets: true }).SheetNames;
  const sheetName = await selectImportWorksheet(names, choose);
  const sheet = XLSX.read(bytes, { ...options, sheets: sheetName, sheetRows: maxRows + 2 }).Sheets[
    sheetName
  ];
  const ref = sheet?.["!fullref"] || sheet?.["!ref"];
  if (!sheet || !ref) throw new Error("The item sheet is empty.");
  const columns = new Map<number, Field | "Discount">();
  const extraHeaders = new Map<number, string>();
  const extraColumns = new Set<string>();
  const otherCells = new Map<number, string>();
  let discountCol: number | undefined;
  const byRow = new Map<number, ItemRow>();
  const errors: string[] = [];
  const invalidRows = new Set<number>();
  const addresses = Object.keys(sheet).filter(
    (key) =>
      /^[A-Z]+\d+$/.test(key) &&
      (sheet[key].f ||
        sheet[key].F ||
        (sheet[key].v != null && String(sheet[key].v).trim() !== "")),
  );
  const firstRow = addresses.reduce(
    (first, address) => Math.min(first, XLSX.utils.decode_cell(address).r),
    Infinity,
  );
  for (const address of addresses) {
    const { r, c } = XLSX.utils.decode_cell(address);
    if (r !== firstRow) continue;
    const label = String(sheet[address].v ?? "")
      .trim()
      .replace(/[_\s]+/g, " ")
      .toLowerCase();
    const field =
      label === "sku"
        ? "SKU"
        : ["barcode", "bar code"].includes(label)
          ? "Barcode"
          : ["product name", "item name", "name"].includes(label)
            ? "Product name"
            : [
                  "discount",
                  "discount %",
                  "discount (%)",
                  "discount%",
                  "maximum discount (%)",
                  "discount percentage",
                  "discount percent",
                  "max %",
                ].includes(label)
              ? "Discount"
              : null;
    if (!field) {
      extraHeaders.set(c, String(sheet[address].v ?? "").trim());
      continue;
    }
    if (field === "Discount") discountCol = c;
    if (sheet[address].f || sheet[address].F || [...columns.values()].includes(field))
      throw new Error(address + ": use one plain header for " + field + ".");
    columns.set(c, field);
  }
  if (![...columns.values()].some((f) => f !== "Discount"))
    throw new Error(
      "Use Barcode or Product name as a header on the first populated row of the selected worksheet.",
    );
  if ([...columns.values()].includes("Product name") && discountCol === undefined)
    throw new Error("Add the Discount column to the item sheet.");
  if (XLSX.utils.decode_range(ref).e.r > maxRows)
    throw new Error("Use up to 10,000 worksheet rows below the header.");
  for (const address of addresses) {
    const { r, c } = XLSX.utils.decode_cell(address);
    const cell: CellObject = sheet[address];
    if (r === firstRow || (!cell.f && !cell.F && (cell.v == null || String(cell.v).trim() === "")))
      continue;
    const field = columns.get(c);
    if (!field) {
      const extra = extraHeaders.get(c);
      if (!extra) errors.push(address + ": this cell contains data but its column has no header.");
      else extraColumns.add(extra);
      if (!otherCells.has(r)) otherCells.set(r, address);
      continue;
    }
    let row = byRow.get(r);
    if (!row) {
      row = { number: r + 1, codes: [] };
      byRow.set(r, row);
    }
    try {
      if (field === "Discount") {
        if (cell.f || cell.F) throw new Error(address + ": paste the discount as a value.");
        const text = importCellText(String(cell.v), "number", address);
        const format = String(cell.z || "General")
          .split(";")[0]!
          .trim()
          .replace(/^\[(?:Black|Blue|Cyan|Green|Magenta|Red|White|Yellow|Color\d+)\]/i, "")
          .replace(/\s/g, "");
        const n =
          cell.t === "n" && /^(General|@|(?:#,##)?[0#]+(?:\.[0#]+)?%?)$/i.test(format)
            ? Number(cell.v) * (format.endsWith("%") ? 100 : 1)
            : cell.t === "s" && /^\d+(?:[.,]\d{1,2})?\s*%?$/.test(text)
              ? Number(text.replace("%", "").replace(",", ".").trim())
              : NaN;
        const rounded = Math.round(n * 100) / 100;
        if (!Number.isFinite(n) || rounded < 0.01 || rounded > 100 || Math.abs(rounded - n) > 1e-10)
          throw new Error(
            address + ": enter a discount from 0.01% to 100% with up to two decimals.",
          );
        row.discount = rounded;
      } else row.codes.push({ field, address, value: identifier(cell, address, field) });
    } catch (error) {
      invalidRows.add(row.number);
      errors.push((error as Error).message);
    }
  }
  for (const [r, address] of otherCells) {
    if (!byRow.has(r))
      errors.push(address + ": this row contains data but has no item in the import columns.");
  }
  if (!byRow.size && !errors.length) throw new Error("Enter at least one item below the header.");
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
  return { rows, errors, sheetName, extraColumns: [...extraColumns] };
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
export type ImportedItem = {
  id: string;
  name: string;
  barcode?: string;
  sku?: string;
  archived?: boolean;
  discount?: number;
};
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
      archived: match.archived,
      barcode: row.codes.find((c) => c.field === "Barcode")?.value ?? match.barcode,
      sku: match.sku ?? row.codes.find((c) => c.field === "SKU")?.value,
      discount: row.discount,
    });
  }
  const additions = [...items.values()].filter(
    (item) =>
      !existing.has(item.id) || (item.discount !== undefined && item.discount !== limits[item.id]),
  );
  skipped += items.size - additions.length;
  const count = new Set([...existing, ...items.keys()]).size;
  if (count > CLEARANCE_ITEM_LIMIT) {
    const excess = count - CLEARANCE_ITEM_LIMIT;
    errors.push(
      clearanceCount(count) +
        " unique items would exceed the " +
        clearanceCount(CLEARANCE_ITEM_LIMIT) +
        " item limit. Remove " +
        clearanceCount(excess) +
        (excess === 1 ? " item" : " items") +
        " or use another campaign. No items were added.",
    );
  }
  return { additions, skipped, errors };
}
