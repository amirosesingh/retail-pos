import * as XLSX from "xlsx";

/** Format entry cells as Text before staff type identifiers with leading zeros. */
export function formatImportTemplate(sheet: XLSX.WorkSheet, prepareEntryRows = true) {
  const range = XLSX.utils.decode_range(sheet["!ref"]!);
  const end = prepareEntryRows ? Math.max(range.e.r, 1000) : range.e.r;
  const widths: XLSX.ColInfo[] = [];
  for (let c = 0; c <= range.e.c; c++) {
    const header = String(sheet[XLSX.utils.encode_cell({ r: 0, c })]?.v ?? "");
    const code = ["barcode", "sku", "code", "new_barcode", "new_sku", "branch_id", "revision"].includes(header.toLowerCase());
    widths.push({ wch: code ? 24 : header === "name" ? 32 : Math.max(16, header.length + 3) });
    if (code)
      for (let r = 1; r <= end; r++) {
        const address = XLSX.utils.encode_cell({ r, c });
        const cell = sheet[address] ?? { t: "z" };
        cell.z = "@";
        sheet[address] = cell;
      }
  }
  sheet["!cols"] = widths;
  const ref = XLSX.utils.encode_range({ s: range.s, e: { r: end, c: range.e.c } });
  sheet["!ref"] = ref;
  sheet["!autofilter"] = { ref };
}
