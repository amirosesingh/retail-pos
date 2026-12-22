import { authenticatedExternalClientSnapshot } from "@/integrations/supabase/external-client";
import { isWebShell } from "@/platform-config/features";
import { sessionEpoch } from "@/lib/session-epoch";
import type { SheetRow, SheetScope } from "@/lib/catalogue-update";

export type CataloguePreview = {
  id: string; before: SheetRow["values"]; changes: SheetRow["values"]; effectivePrice: number | null;
};
export type SheetGroup = {
  branch: string; epoch: number; operation: string; plan: CataloguePreview[];
  request: {staff: string; scope: SheetScope; items: {line:number;id:string;revision:string;values:SheetRow["values"]}[]};
};

export function sheetGroups(rows: SheetRow[], branch: string, staff: string, scope: SheetScope, epoch: number) {
  const items = rows.filter(r=>Object.keys(r.values).length).map(r=>({
    line:r.line,id:r.product.id,revision:r.product.mergeRevision!.rowVersion,values:r.values,
  }));
  const groups: SheetGroup[] = [];
  for (let i=0;i<items.length;i+=100)
    groups.push({branch,epoch,operation:crypto.randomUUID(),plan:[],request:{staff,scope,items:items.slice(i,i+100)}});
  return groups;
}

export async function checkSheetGroup(group: SheetGroup, save: boolean, signal: AbortSignal) {
  const check = () => {
    if (signal.aborted || group.epoch !== sessionEpoch() || !isWebShell() || !navigator.onLine)
      throw Error("Reconnect and reopen this shop in Inventory.");
  };
  check();
  const client = await authenticatedExternalClientSnapshot();
  check();
  if (!client) throw Error("Sign in online to update the catalogue.");
  const { data, error } = await client.rpc("review_catalogue_sheet" as never, {
    p_branch:group.branch,p_request:group.request,p_operation:save ? group.operation : null,p_expected:save ? group.plan : null,
  } as never).abortSignal(signal);
  check();
  if (error) {
    if (error.code === "PGRST202") throw Error("The catalogue update needs the database upgrade.");
    if (error.code === "42501") throw Error("Check access to this shop and the selected fields.");
    if (error.code === "23505") throw Error("A code or price entry has changed. Refresh Inventory and check the file.");
    throw Error(error.code === "P0001" ? error.message : "Could not confirm this group. Check the connection and try again.");
  }
  const receipt = data as unknown as {plan: CataloguePreview[];operation?:string} | null;
  const expected = new Map(group.request.items.map(i=>[i.id,i.values]));
  if (!receipt || !Array.isArray(receipt.plan) || receipt.plan.length!==expected.size ||
      (save && receipt.operation!==group.operation) || !receipt.plan.every(p=>{
        const requested = expected.get(p.id);
        return requested && expected.delete(p.id) && p.before && p.changes &&
          Object.entries(p.changes).every(([k,v])=>Object.hasOwn(p.before,k) && requested[k as keyof typeof requested]===v);
      })) throw Error("Could not verify the catalogue response. Retry this review.");
  return {...group,plan:receipt.plan};
}
