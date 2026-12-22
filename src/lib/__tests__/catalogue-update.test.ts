import { expect,it } from "vitest";
import * as XLSX from "xlsx";
import { type Product } from "@/core/types/pos-types";
import { fields,planCatalogueUpdate } from "../catalogue-update";
import { catalogueWorkbook } from "../catalogue-update-workbook";
import { importWorksheetRows } from "../import-worksheet-rows";

const access={allowed:fields,sku:true,barcode:true,name:true};
const products = Array.from({length:2302},(_,i)=>({
  id:"product"+i,sku:"S"+i,barcode:String(i).padStart(7,"0"),name:i<2?"Runner":"Shoe "+i,archived:i<3,
  stockByStore:{A:i-1},cost:35.25,price:100,taxRate:0.06,category:"Shoes",reorderLevel:5,
  mergeRevision:{rowVersion:"7",sku:"S"+i},barcodes:["alias"+i],variants:[{code:"var"+i,label:"Red"}],
})) as Product[];
const plan=(records:Record<string,unknown>[])=>planCatalogueUpdate(records,products,access,"A");
function roundTrip(sheet: XLSX.WorkSheet) {
  const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,sheet,"Updates");
  const read=XLSX.read(XLSX.write(wb,{type:"array",bookType:"xlsx"}),{type:"array",cellNF:true,raw:true,dense:true});
  return importWorksheetRows(read.Sheets.Updates!);
}

it("round trips an entire shop including archived products, gaps, text identifiers and decimals",()=>{
  const wb=catalogueWorkbook(access,["new_name","price","cost"],products,"A");
  expect(wb.SheetNames).toEqual(["Updates","Current values","Instructions"]);
  const ws=wb.Sheets.Updates!;
  expect(ws.A2.z).toBe("@");
  ws.F2={t:"s",v:"White\nRunner"};
  ws.G3={t:"n",v:14.95};
  ws.H2303={t:"s",v:"18,75"};
  const result=plan(roundTrip(ws));
  expect(result.issues).toEqual([]);
  expect(result.skipped).toBe(2299);
  expect(result.rows.map(r=>[r.line,r.product.id,r.values,r.cost])).toEqual([
    [2,"product0",{new_name:"White Runner"},undefined],[3,"product1",{price:14.95},undefined],[2303,"product2301",{},18.75]]);
  expect(products[0]?.name).toBe("Runner");
},20000);
it("preserves new barcode masks, recognizes exact names and flags original row numbers",()=>{
  const ws=XLSX.utils.aoa_to_sheet([["current_name","new_barcode","tax_rate_percent"],[],["Shoe 2",123,6],[],["Runner","009",0]]);
  ws.B3.z="00000000";
  const result=plan(roundTrip(ws));
  expect(result.rows[0]?.values).toEqual({new_barcode:"00000123",tax_rate_percent:6});
  expect(result.issues[0]).toMatchObject({line:5,reason:expect.stringContaining("Multiple")});
});
it("never falls back to another product when identifiers conflict and does not create rows",()=>{
  const ok=plan([{barcode:"alias0",price:55},{current_name:" SHOE   2 ",unit:"pair"},{barcode:"var3",new_name:"Mint"}]);
  expect(ok.rows.map(r=>r.product.id)).toEqual(["product0","product2","product3"]);
  expect(plan([{sku:"S0",price:14},{barcode:"0000000",price:22}]).issues[0]?.line).toBe(3);
  for(const row of [{barcode:"missing",current_name:"Shoe 2"},{barcode:"0000000",sku:"S1"},{sku:"S1",revision:"6"},
    {sku:"S1",branch_id:"B"},{sku:"S1",stock_quantity:3},{sku:"S1",cost:0},{sku:"S1",new_sku:"alias3"},
    {sku:"S1",tax_rate_percent:101},{sku:"S1",ecom_visible:"maybe"},{sku:"S1",reorder_level:1.1}])
    expect(plan([{price:10,...row}]).issues).toHaveLength(1);
});
it("keeps protected data out of the workbook and rejects unauthorized fields",()=>{
  const limited={allowed:["price"] as typeof fields,barcode:true,name:true,sku:false};
  const wb=catalogueWorkbook(limited,fields,[products[0]],"A");
  expect(wb.Sheets.Updates!.A2.v).toBe("0000000");
  expect(JSON.stringify(wb.Sheets)).not.toContain("35.25");
  expect(planCatalogueUpdate([{barcode:"0000000",cost:10}],products,limited,"A").issues).toHaveLength(1);
  for(const [column,value,z] of [["new_sku",1e15,"0"],["ecom_price",0.5,"0%"]] as const) {
    const sheet=XLSX.utils.aoa_to_sheet([["sku",column],["S0",value]]);
    sheet.B2.z=z;
    expect(()=>roundTrip(sheet)).toThrow(/B2/);
  }
});
