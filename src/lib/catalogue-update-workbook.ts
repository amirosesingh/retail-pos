import * as XLSX from "xlsx";
import type { Product } from "@/core/types/pos-types";
import { formatImportTemplate } from "./import-template-format";
import { identityHeaders, labels, type Field, type SheetAccess } from "./catalogue-update";

export function catalogueWorkbook(access: SheetAccess, selected: Field[], products: Product[] = [], branch = "") {
  const ids = identityHeaders(access);
  const fields = access.allowed.filter(f=>selected.includes(f));
  if (!ids.length || !fields.length) throw Error("Select at least one update column.");
  const headers = [...ids,...(products.length ? ["branch_id","revision"] : []),...fields];
  const data = products.map(p=>{
    if (!p.mergeRevision || !branch) throw Error("Refresh Inventory to get current product revisions.");
    const row: Record<string,string> = { barcode:p.barcode,sku:p.mergeRevision.sku ?? "",current_name:p.name,
      revision:p.mergeRevision.rowVersion,branch_id:branch };
    return headers.map(h=>row[h] ?? "");
  });
  const wb = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([headers,...data]);
  formatImportTemplate(sheet);
  XLSX.utils.book_append_sheet(wb,sheet,"Updates");
  if (products.length) {
    const current = products.map(p=>{
      const values: Record<Field,unknown> = {
        new_name:p.name,new_barcode:p.barcode,new_sku:p.sku,price:p.price,cost:p.cost,brand:p.brand,
        category:p.category,product_group:p.group,sub_category:p.subCategory,unit:p.unit,reorder_level:p.reorderLevel,
        tax_rate_percent:Number((p.taxRate*100).toFixed(6)), ecom_price:p.ecomPrice,ecom_visible:p.ecomVisible,
      };
      return fields.map(f=>values[f] ?? "");
    });
    const ref = XLSX.utils.aoa_to_sheet([["Reference only · Current shop values · Edit Updates instead"],
      ["Row in Updates",...ids,...fields.map(f=>labels[f])],...current.map((r,i)=>[i+2,...data[i].slice(0,ids.length),...r])]);
    ref["!cols"]=[{wch:20},...ids.map(h=>({wch:h==="current_name"?36:22})),...fields.map(f=>({wch:f==="new_name"?36:21}))];
    XLSX.utils.book_append_sheet(wb,ref,"Current values");
  }
  const notes = XLSX.utils.aoa_to_sheet([
    ["Catalogue updates","One existing product per row"],
    ["Match", "Use an exact current barcode, SKU or unique current name. If supplied together, all must match."],
    ["Do not edit identifiers","Use new_name, new_barcode or new_sku to change them. Keep branch_id and revision on downloaded rows."],
    ["Optional fields","Blank cells keep their saved values. Leave unused rows alone. Never enter stock quantities."],
    ["Price scope","Choose shared or current shop when uploading. Other product details are shared."],
    ["Prices and costs","Use positive amounts with up to two decimals. Purchase costs are reviewed and saved separately."],
    ["Tax and reorder","Enter 6 for 6% tax. Reorder level is a non-negative whole number."],
    ["Online visibility","Enter Yes or No. Keep code cells formatted as Text, including leading zeros."],
    ["Upload","Select Updates. Correct all flagged rows before applying. Keep a copy of your original file."],
    ...fields.map(f=>[f,labels[f]]),
  ]);
  notes["!cols"]=[{wch:26},{wch:115}];
  XLSX.utils.book_append_sheet(wb,notes,"Instructions");
  return wb;
}
