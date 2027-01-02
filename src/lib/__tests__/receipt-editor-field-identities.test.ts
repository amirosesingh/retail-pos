// @vitest-environment happy-dom
import { act, createElement as h, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReceiptSettings } from "@/core/types/pos-types";
import type { ReceiptDocumentKind } from "@/lib/receipt-documents";
import type { SettingsContextValue } from "@/platforms/web/components/pos/settings/SettingsFrame";
import { defaultReceiptSettings } from "@/lib/pos-seed";
import { SettingsCtx } from "@/platforms/web/components/pos/settings/settings-context";
import { ReceiptDocumentControls } from "@/platforms/web/components/pos/settings/ReceiptDocumentControls";
import { ReceiptSectionEditor } from "@/platforms/web/components/pos/settings/ReceiptSectionEditor";

vi.mock("@tanstack/react-router", () => ({Link:({children}:{children:ReactNode})=>h("a",null,children)}));
vi.mock("@/lib/pos-store", () => ({usePos:()=>({settingsScopeLoading:false})}));
let host:HTMLDivElement;let root:Root;
const patches:Partial<ReceiptSettings>[]=[];
const preview:ReceiptDocumentKind[]=[];
const initial=():ReceiptSettings=>({...structuredClone(defaultReceiptSettings),documentSections:{sale:{extra:[{id:"fixture-extra",after:"items",text:"Fixture note",enabled:true,font:{family:"mono"}}]}}});
function Draft({children}:{children:ReactNode}) {
  const [receipt,setReceipt]=useState(initial);
  const [previewDocument,setPreview]=useState<ReceiptDocumentKind>("booking");
  const value={receipt,previewDocument,setPreviewDocument:(next:ReceiptDocumentKind)=>{preview.push(next);setPreview(next);},setGlobal:(patch:Partial<ReceiptSettings>)=>{patches.push(patch);setReceipt(old=>({...old,...patch}));}} as unknown as SettingsContextValue;
  return h(SettingsCtx.Provider,{value},children);
}
beforeEach(()=>{vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);patches.length=0;preview.length=0;host=document.body.appendChild(document.createElement("div"));root=createRoot(host);});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});
const select=(label:string)=>host.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
const id=(field:HTMLSelectElement)=>{expect(field).toBeTruthy();expect(field.id).not.toBe("");expect(field.name).toBe("");return field.id;};
async function choose(field:HTMLSelectElement,value:string){await act(async()=>{field.value=value;field.dispatchEvent(new Event("change",{bubbles:true}));});}
function button(name:string){return [...host.querySelectorAll<HTMLButtonElement>("button")].find(x=>x.textContent?.trim()===name)!;}

it("keeps the document selector ID and switches only the preview document",async()=>{
  await act(async()=>root.render(h(Draft,null,h(ReceiptDocumentControls,{area:"booking"}))));
  const doc=[...host.querySelectorAll<HTMLSelectElement>("select")].find(field=>field.parentElement?.textContent?.includes("Receipt / slip type"))!;
  const current=id(doc);expect(doc.value).toBe("booking");const section=id(select("Printed section"));expect(section).not.toBe(current);
  await choose(doc,"racket-staff");expect(doc.value).toBe("racket-staff");expect(id(doc)).toBe(current);expect(preview).toEqual(["racket-staff"]);
  expect([...select("Printed section").options].map(x=>x.value)).toEqual(["header","job","liability","footer"]);expect(patches).toEqual([]);
});

it("keeps real section, anchor and font selectors identified and scopes draft changes to that section",async()=>{
  await act(async()=>root.render(h(Draft,null,h(ReceiptSectionEditor,{document:"sale"}))));
  const section=select("Printed section"),sectionId=id(section);
  await choose(section,"extra:fixture-extra");expect(id(section)).toBe(sectionId);
  const anchor=select("Print extra section after"),anchorId=id(anchor);expect(anchor.value).toBe("items");
  await choose(anchor,"totals");expect(id(anchor)).toBe(anchorId);expect(patches.at(-1)?.documentSections?.sale?.extra).toEqual([{id:"fixture-extra",after:"totals",text:"Fixture note",enabled:true,font:{family:"mono"}}]);
  await act(async()=>button("Font & size").click());
  const family=select("Section font family"),font=select("Section font"),familyId=id(family),fontId=id(font);
  expect(new Set([sectionId,anchorId,familyId,fontId]).size).toBe(4);
  await choose(family,"sans");await choose(font,"arial");expect(id(family)).toBe(familyId);expect(id(font)).toBe(fontId);expect(id(section)).toBe(sectionId);
  expect(patches.at(-1)?.documentSections?.sale?.extra).toEqual([{id:"fixture-extra",after:"totals",text:"Fixture note",enabled:true,font:{family:"arial"}}]);
  expect(Object.keys(patches.at(-1)?.documentSections??{})).toEqual(["sale"]);expect(preview).toEqual([]);
});
