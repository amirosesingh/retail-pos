"use strict";
// A read-only review is never an upload receipt, recovery decision or new
// synchronization checkpoint. Only Main sees the rows and snapshot cursors.
const { randomUUID, createHash } = require("node:crypto");
const { comparisonWhere, dateColumn } = require("../db/branch-scope.cjs");
const { toCloudRow } = require("./row-codec.cjs");
const { recordId } = require("./uuid-fields.cjs");
const { difference } = require("./recovery-transitions.cjs");
const { amountProjection } = require("./verifier.cjs");
const { readPage } = require("./page-policy.cjs");
const { assertIncoming } = require("./recovery-page.cjs");

const inspectable = new Set([
  "activity_events", "audit_logs", "authorization_log", "authorization_requests",
  "system_audit_logs", "offline_sync_audit_log", "item_activity_logs", "record_edits",
  "entity_status_history", "sku_audit", "drawer_events", "held_orders", "booking_payments",
  "bookings", "payment_transactions", "payment_types", "sale_items", "sales",
  "product_barcodes", "product_categories", "products", "promotions", "uom_units",
  "purchase_orders", "purchase_order_items", "suppliers", "stock_count_drafts",
  "stock_adjustments", "stock_delta_applied", "stock_transfer_items", "stock_transfers",
  "shift_cash_counts", "shift_close_events", "shift_reconciliations", "shift_variance_alerts",
  "shift_notifications", "shift_sessions", "coupon_events", "issued_vouchers", "coupon_campaigns",
]);
// Field names come from the trusted registry. Never return a full row, JSON,
// arbitrary text, contact information, credentials, another store's quantities or cost.
const figures = new Set([
  "quantity", "quantity_received", "quantity_approved", "quantity_dispatched", "quantity_verified",
  "amount", "total_amount", "subtotal_amount", "paid_amount", "tax_amount", "change_amount",
  "discount_amount", "discount_percent", "unit_price", "selling_price", "variance_total",
  "expected_cash", "counted_cash", "total_sales", "transactions", "row_version", "sort_order",
  "requested_amount", "approved_amount", "attempts", "refunded_qty",
]);
const flags = new Set(["is_return", "is_refunded", "is_active", "is_archived", "requires_reference", "is_foc"]);
const statuses = new Set(["pending","open","closed","active","completed","paid","unpaid",
  "partial","rejected","approved","cancelled","expired","failed","sent","void","posted","draft"]);
const dates = new Set(["created_at","updated_at","paid_at","opened_at","closed_at","acknowledged_at","occurred_at"]);
const iso = value => {
  if (!(value instanceof Date) && typeof value !== "string") return null;
  const stamp = new Date(value);
  return Number.isFinite(+stamp) ? stamp.toISOString() : null;
};
function display(field,value) {
  if (value == null) return "—";
  if (dates.has(field)) return iso(value) ?? "Protected";
  if (figures.has(field) && ["number","string"].includes(typeof value) && /^-?\d{1,38}(?:\.\d{1,24})?$/.test(String(value)))
    return String(value);
  if (flags.has(field) && typeof value === "boolean") return value ? "Yes" : "No";
  if (["status","state","delivery_status"].includes(field) && typeof value==="string" && statuses.has(value.toLowerCase())) return value;
  return "Protected";
}

const PAGE=500, MAX_KEYS=250000, TIMEOUT=300000;
const invalid=()=>{throw Object.assign(Error("Comparison unavailable."),{code:"ESYNC_COMPARE_UNAVAILABLE"});};
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
function identity(row, key) {
  const id=row?.[key.sqlServerColumn];
  if (typeof id!=="string" || !id || id.length>450 || (key.sqlServerType==="uniqueidentifier" && !uuid.test(id))) invalid();
  return recordId(id);
}
function brief(key,row,date,side,other=null,table=null) {
  const reference=uuid.test(key) ? key.slice(0,13) : createHash("sha256").update(key).digest("hex").slice(0,12);
  const fields=other ? difference(table,row,other) : [];
  if(other && !fields.length) return [];
  const differences=fields.map(field=>{
    const format=(source)=>{
      const value=display(field,source[field]);
      return table.cloudTable==="authorization_requests" && ["requested_amount","approved_amount"].includes(field) &&
        source.value_unit==="percent" && value!=="Protected" && value!=="—" ? value+"%" : value;
    };
    const pc=format(row),cloud=format(other);
    if(pc===cloud || pc==="Protected" || cloud==="Protected")return {field};
    return {field,pc,cloud};
  });
  return [{reference,at:date?iso(row[date]):null,side,differences}];
}

function createComparisonReader(service) {
  let active=null, busy=false, expiry;
  async function read(name,token=null){
    if(busy)invalid();
    const table=service.registry.tables.find(t=>t.cloudTable===name && t.sqlServerTable===name);
    if(!table || typeof name!=="string")invalid();
    const capture=service.capture(true);
    const {branchId}=capture.context;
    if(!branchId || capture.approval?.branchId!==branchId)invalid();
    service.assertCurrent(capture);
    if(!inspectable.has(name) || table.direction!=="bidirectional") return {restricted:true};
    const keys=table.columns.filter(c=>c.primaryKey), key=keys[0];
    if(keys.length!==1 || key.sqlServerColumn!==key.cloudColumn ||
      !["uniqueidentifier","nvarchar(450)"].includes(key.sqlServerType))invalid();
    if(token!==null && (!active || token!==active.token || name!==active.name || Date.now()>active.until))invalid();
    const run=token===null ? {name,capture,assertBranch:service.cloud.captureSyncScope(branchId),
      seen:new Set(),cursors:new Set(),cursor:null,phase:"cloud",after:null,limit:PAGE} : active;
    clearTimeout(expiry);
    busy=true;
    active=null; // One-use continuation. A failed check requires a fresh scan.
    try {
      const check=()=>{service.assertCurrent(run.capture);run.assertBranch();};
      check();
      const date=dateColumn(table);
      const col="["+key.sqlServerColumn+"]";
      const dualOwner=["store_id","branch_id"].every(field=>table.columns.some(c=>c.sqlServerColumn===field));
      const where=comparisonWhere(service.registry,table,{historyDays:7300})+
        (dualOwner?" AND (source.[branch_id] IS NULL OR source.[branch_id]=@branch)":"");
      const lookup=async(text,values)=>service.atomic(run.capture,async(tx,scope)=>{
        check();
        if(scope.branchId!==branchId || scope.terminalId!==capture.context.terminalId)invalid();
        const result=await service.query(tx,text,{...values,branch:branchId,terminal:scope.terminalId});
        check();
        if(!Array.isArray(result.recordset) || result.recordset.length>PAGE)invalid();
        return result.recordset;
      });
      const phase=run.phase;
      let items,checked;
      if(phase==="cloud"){
        const {batch,limit}=await readPage(size=>{
          check();
          return service.cloud.bootstrapPage({table:name,branchId,historyDays:7300,cursor:run.cursor,limit:size});
        },run.limit,{table:name});
        check();
        const rows=batch?.rows, next=batch?.cursor??null;
        if(!Array.isArray(rows)||rows.length>limit||run.seen.size+rows.length>MAX_KEYS ||
            (next!==null && (!rows.length||typeof next!=="string"||!next||next.length>512||run.cursors.has(next))))invalid();
        assertIncoming(table,rows,branchId);
        const ids=rows.map(row=>{
          const id=identity(row,key);
          if(run.seen.has(id) || (row.branch_id && recordId(row.branch_id)!==recordId(branchId)))invalid();
          run.seen.add(id);
          return id;
        });
        // Match only records visible through the existing local read scope.
        // Never present an absent parent or scoped-out row as an editable conflict.
        const locals=await lookup("SELECT "+amountProjection(table,"source")+" FROM dbo.["+name+
          "] source WHERE ("+where+") AND source."+col+" IN (SELECT CONVERT("+key.sqlServerType+
          ",[value]) FROM OPENJSON(@ids));",{ids:JSON.stringify(ids)});
        const byId=new Map(locals.map(row=>[identity(row,key),toCloudRow(table,row)]));
        if(byId.size!==locals.length || [...byId.keys()].some(id=>!ids.includes(id)))invalid();
        items=rows.flatMap((row,i)=>{
          const saved=byId.get(ids[i]);
          if(!saved)return brief(ids[i],row,date,"cloud");
          if(saved.branch_id && recordId(saved.branch_id)!==recordId(branchId))invalid();
          return brief(ids[i],saved,date,"both",row,table);
        });
        checked=rows.length;
        run.cursor=next;
        run.limit=limit;
        if(next)run.cursors.add(next);
        else run.phase="pc";
      } else {
        // Stream only scoped local keys after the final cloud page. No
        // business values or row payloads survive between pages.
        const local=await lookup("SELECT TOP (@limit) source."+col+(date?",source.["+date+"]":"")+
          " FROM dbo.["+name+"] source WHERE ("+where+")"+(run.after===null?"":" AND source."+col+">@after")+
          " ORDER BY source."+col+";",{limit:PAGE,...(run.after===null?{}:{after:run.after})});
        checked=local.length;
        run.localCount=(run.localCount??0)+checked;
        if(run.localCount>MAX_KEYS)invalid();
        items=local.flatMap(row=>{
          const id=identity(row,key);
          return run.seen.has(id)?[]:brief(id,row,date,"pc");
        });
        if(checked<PAGE)run.phase="done";
        else {
          const after=identity(local.at(-1),key);
          if(run.after===after)invalid();
          run.after=after;
        }
      }
      check();
      if(run.phase!=="done"){
        run.token=randomUUID();
        run.until=Date.now()+TIMEOUT;
        active=run;
        expiry=setTimeout(()=>{if(active===run)active=null;},TIMEOUT);
        expiry.unref?.();
      }
      return {table:name,items,phase,checked,next:active?.token??null};
    } finally {busy=false;}
  }
  return read;
}
module.exports={createComparisonReader};
