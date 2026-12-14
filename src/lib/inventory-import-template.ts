import * as XLSX from "xlsx";
import { formatImportTemplate } from "./import-template-format";
import { IMPORT_HEADERS } from "./product-import";

const TEMPLATE_ROWS = [
  ["8901234500011", "Colombian Whole Bean 1kg", 24, 14.5, "Coffee", "bag", 40, 2, 0],
  ["8901234500028", "Ceramic Pour-Over Dripper", 18.5, 9.25, "Merch", "each", 15, 1, 0],
  ["8901234500035", "Cold Brew Concentrate 500ml", 9.75, 4.4, "Drinks", "bottle", 60, 1, 0],
];

export function templateSheet(quantityRequired: boolean, prepareEntryRows: boolean) {
  const stockColumn = IMPORT_HEADERS.indexOf("stock_quantity");
  const sampleRows = quantityRequired
    ? TEMPLATE_ROWS
    : TEMPLATE_ROWS.map((row) => row.map((value, index) => (index === stockColumn ? 0 : value)));
  const ws = XLSX.utils.aoa_to_sheet([[...IMPORT_HEADERS], ...sampleRows]);
  formatImportTemplate(ws, prepareEntryRows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Products");
  const instructions = XLSX.utils.aoa_to_sheet([
    ["Field", "Required", "What to enter"],
    [
      "barcode",
      "Yes",
      "Enter the exact barcode or SKU. The entry cells are formatted as Text to preserve leading zeros.",
    ],
    ["name", "Yes", "Product name"],
    ["price", "Yes", "Selling price greater than zero"],
    ["cost", "No", "A blank cost becomes 0"],
    ["category", "No", "Product category"],
    ["unit", "No", "Unit of measure, for example pcs, bag, or kg"],
    [
      "stock_quantity",
      quantityRequired ? "Yes" : "No",
      quantityRequired
        ? "Enter a positive quantity to receive or transfer"
        : "Leave blank or zero. Receive opening stock through Purchases.",
    ],
    ["custom_points", "No", "Blank loyalty points become 0"],
    ["tax_rate_percent", "No", "0 to 100; blank uses enabled Tax Settings, otherwise 0"],
  ]);
  XLSX.utils.book_append_sheet(wb, instructions, "Instructions");
  return wb;
}

export function downloadInventoryTemplate() {
  XLSX.writeFile(templateSheet(false, true), "inventory-import-template.xlsx", {
    bookType: "xlsx",
  });
}
