'use strict';
// Actual React/Radix presentation + real export helper. Only synthetic report
// transport/context; no profile, credential, database or external network.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {pathToFileURL}=require('node:url'),{chromium}=require('@playwright/test');
async function main(){
 const refreshPreviewFixture=process.argv.includes('--refresh-preview-fixture');
 const checkPreview=process.argv.includes('--check-preview');
 const preview=process.argv.includes('--preview')||refreshPreviewFixture||checkPreview,requestedPort=process.argv.find(arg=>arg.startsWith('--port='));
 const port=preview&&!checkPreview?(requestedPort?Number(requestedPort.slice(7)):4180):0;
 if(preview&&!checkPreview&&(!Number.isInteger(port)||port<1024||port>65535))throw new Error('Use a loopback preview port between 1024 and 65535.');
 const root=process.cwd(),name=checkPreview?'stock-report-route-test':preview?'advanced-stock-report-preview':'stock-report-ui';
 const directory=path.join(root,'.tmp',name);fs.mkdirSync(directory,{recursive:true});
 const pagePath='/.tmp/'+name+'/index.html';
 fs.writeFileSync(path.join(directory,'index.html'),`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${preview?'Stock Report · Local Beta preview':'Stock Report test'}</title><div id="root"></div><script type="module" src="/.tmp/${name}/main.tsx"></script></html>`);
 fs.writeFileSync(path.join(directory,'fixture.ts'),`import{useMemo,useSyncExternalStore}from'react';
export{formatDateTime,posDayKey,inPosDayRange}from'../../src/lib/time-zone';
${preview?"import{stockDateTimeInput,stockEndOfDay}from'@/lib/stock-history-selection';":""}
const preview=${preview};
export let model={branch:'a',name:preview?'Bandar flagship':'Fixture A',open:true,mount:true,inventory:true,export:true,shifts:true,zone:'Asia/Brunei',epoch:1,kind:'complete',liveQuantity:7,inventoryReady:true,inventoryPhase:'ready',movementKind:'complete',activity:preview,pagedActivity:false,failActivityContinuation:false};
const listeners=new Set();export const calls=[],movementCalls=[],activityCalls=[],balanceCalls=[],enrollmentCalls=[],exports=[],pending=[],commits=[];let defer=false,deferMovement=false,deferActivity=false,deferWorksheet=false;
export const set=next=>{model={...model,...next};listeners.forEach(fn=>fn());};export const watch=()=>useSyncExternalStore(fn=>{listeners.add(fn);return()=>listeners.delete(fn);},()=>model);
export const useAuth=()=>{const m=watch(),canSwitchStores=preview||m.verification;return{ready:true,isAdmin:preview||Boolean(m.enrollmentCase),canSwitchStores,terminalStoreId:canSwitchStores?null:m.branch,authUserId:'synthetic-report-user',user:{staffId:'fixture-'+m.epoch,name:'Demo manager'},permissions:{},can:key=>key==='can_view_inventory'?m.inventory:key==='can_export_reports'?m.export:key==='can_shift_closing_history_view'?m.shifts:key==='can_manage_sync_backup'?m.verification:(preview||m.costMargin)&&key==='can_view_cost_margin'};};
const stores=[{id:'a',name:preview?'Bandar flagship':'Fixture A',groupId:'cluster-a',locationType:'store',active:true},
 {id:'b',name:preview?'Central warehouse':'Fixture B',groupId:preview?'cluster-a':'cluster-b',locationType:'central_warehouse',active:true}];
const settings={integrations:{timeZone:'Asia/Brunei'},inventory:{costColumns:true},receipt:{companyName:'Retail POS Demo'}},transfers=[];
export const stockAt=(product,branch)=>product.stockByStore[branch]??0;
export const money=value=>new Intl.NumberFormat('en-BN',{style:'currency',currency:'BND'}).format(value);
const createdAt='2026-10-01T00:00:00.000Z';
const sample=(id,name,sku,barcode,category,subCategory,brand,cost,price,a,b,extra={})=>({id,name,sku,barcode,category,subCategory,brand,cost,price,
 createdAt,ownerStoreId:'a',reorderLevel:4,variants:[],archived:false,stockByStore:{a,b},...extra});
const samples=[
 sample('20000000-0000-4000-8000-000000000001','Canvas Court Sneaker','FW-024-BLK','9556601000248','Footwear','Sneakers','Harbor',24,59,38,17),
 sample('20000000-0000-4000-8000-000000000002','Ribbed Crew Socks','AC-116-CRM','9556601000248','Accessories','Socks','Kindred',3.2,12,0,28),
 sample('20000000-0000-4000-8000-000000000003','Everyday Cotton Tee','AP-032-NVY','9556601000323','Apparel','T-shirts','Fieldwork',11,29,24,13),
 sample('20000000-0000-4000-8000-000000000004','Transit Crossbody Bag','AC-091-OLV','9556601000910','Accessories','Bags','Harbor',19,45,3,8),
 sample('20000000-0000-4000-8000-000000000005','Weekend Runner','FW-108-CHL','9556601001085','Footwear','Running','Fieldwork',31,79,19,11),
 sample('20000000-0000-4000-8000-000000000006','Linen Camp Shirt','AP-209-SND','9556601002099','Apparel','Shirts','Kindred',16.5,49,12,5),
 sample('20000000-0000-4000-8000-000000000007','Daily Canvas Tote','AC-038-NAT','9556601000385','Accessories','Bags','Harbor',8,25,7,10),
 sample('20000000-0000-4000-8000-000000000008','Classic Slide Sandal','FW-154-INK','9556601001542','Footwear','Sandals','Harbor',14,39,4,3),
 sample('20000000-0000-4000-8000-000000000009','Oxford Pocket Shirt','AP-044-WHT','9556601000446','Apparel','Shirts','Fieldwork',22,55,2,9),
];
const previewMovements=[
 {id:'70000000-0000-4000-8000-000000000001',branchId:'a',productId:samples[0].id,occurredAt:'2026-11-05T02:00:00.0000000Z',kind:'receiving',delta:12,reference:'RECEIVE-12'},
 {id:'70000000-0000-4000-8000-000000000002',branchId:'a',productId:samples[1].id,occurredAt:'2026-11-05T06:00:00.0000000Z',kind:'stock',delta:-4,reference:'ADJUST-1'},
 {id:'70000000-0000-4000-8000-000000000003',branchId:'a',productId:samples[0].id,occurredAt:'2026-11-06T03:00:00.0000000Z',kind:'sale',delta:-5,reference:'SALE-1'},
 {id:'70000000-0000-4000-8000-000000000004',branchId:'a',productId:samples[2].id,occurredAt:'2026-11-06T07:00:00.0000000Z',kind:'sale',delta:-4,reference:'SALE-2'},
 {id:'70000000-0000-4000-8000-000000000005',branchId:'b',productId:samples[0].id,occurredAt:'2026-11-05T03:00:00.0000000Z',kind:'receiving',delta:7,reference:'STORE-RECEIPT-1'},
];
const sampleEvents=(productId,branchId)=>previewMovements.filter(row=>row.productId===productId&&row.branchId===branchId);
function sampleBalance(product,branchId,cutoff,inclusive=true){
 return sampleEvents(product.id,branchId).reduce((quantity,row)=>
  quantity+(row.occurredAt>cutoff||!inclusive&&row.occurredAt===cutoff?-row.delta:0),stockAt(product,branchId));
}
export const usePos=()=>{const m=watch(),products=useMemo(()=>m.balanceBatch?[
 ...samples.slice(0,3),
 {...samples[3],name:'Added after the cutoff',createdAt:'2098-01-01T00:00:00.000Z'},
 ]:preview?(m.largeCatalogue?
 [...samples,...Array.from({length:10000},(_,index)=>sample('demo-'+index,'Fixture product '+index,'SKU-'+index,'TEST-'+index,'Other','','',0,0,0,0))]:samples):[
 {id:'live-a',ownerStoreId:'a',name:'Current branch A stock',sku:'CUR-A',barcode:'101',createdAt,stockByStore:{a:m.liveQuantity}},
 {id:'live-a-zero',ownerStoreId:'a',name:'Zero stock item',sku:'CUR-Z',barcode:'103',createdAt,stockByStore:{a:0}},
 {id:'live-b',ownerStoreId:'b',name:'Current branch B stock',sku:'CUR-B',barcode:'102',createdAt,stockByStore:{b:51}},
 ...(m.lateProduct?[{id:'live-a-later',ownerStoreId:'a',name:'Added after the cutoff',sku:'NEW-A',createdAt:'2098-01-01T00:00:00.000Z',stockByStore:{a:14}}]:[]),
 ],[m.liveQuantity,m.lateProduct,m.largeCatalogue,m.balanceBatch]);return{ready:m.inventoryReady,loadPhase:m.inventoryPhase,storesLoaded:true,state:{shifts:[],settings,stores,transfers,currentStoreId:m.branch,products},stores,currentStore:{id:m.branch,name:m.name}};};
export const effectiveTimeZone=()=>watch().zone,sessionEpoch=()=>model.epoch,isCurrentEpoch=epoch=>epoch===model.epoch;
export const posTimeZone=()=>model.zone,isManagementDevice=()=>preview,isWindowsShell=()=>false;
export const setManagementDevice=()=>{},bumpSessionEpoch=()=>model.epoch;
export const effectiveDatabaseMode=()=> 'online',preferredDatabaseMode=()=> 'online',subscribeDatabaseMode=()=>()=>{};
const sync={phase:'idle',lastSyncAt:new Date().toISOString(),pending:0,failed:0,lastError:null};
export const syncState=()=>sync,subscribeSyncState=()=>()=>{},useSyncSummary=()=>sync;
export const setSyncState=()=>{},setLastSuccessfulPull=()=>{},setLastTablePull=()=>{},lastSuccessfulPull=()=>sync.lastSyncAt,lastTablePull=()=>sync.lastSyncAt;
export const useAuthOptional=()=>null,usePosOptional=()=>null,usePersonalAppearance=()=>({profile:{tableViews:{}},editable:false,update:()=>{}});
export const usePersonalAppearanceSync=()=>undefined,appearanceCacheKey=()=> 'local-stock-preview';
export const useReportShifts=(_seed,branch,_from,_to,enabled)=>({shifts:enabled?[{id:'30000000-0000-4000-8000-000000000001',storeId:branch,status:'CLOSED',closedAt:'2026-11-05T13:00:00.1234567Z',cashier:'Fixture cashier'}]:[],loading:false,error:''});
const first='20000000-0000-4000-8000-000000000001',second='20000000-0000-4000-8000-000000000002';
function response(r){const cutoff=r.closedShiftId?'2026-11-05T13:00:00.1234567Z':r.cutoff;
 const base={status:model.kind,reasons:[],cutoff,timeZone:r.timeZone,branchId:r.branchId,baselineAt:'2026-11-01T00:00:00.0000000Z',readAt:'2099-01-01T00:00:00.0000000Z',sourceRevision:'source-'+r.branchId,pendingCount:'0',restatable:true,next:null};
 if(r.periodStart){
  const dayEnd=preview?stockEndOfDay(stockDateTimeInput(new Date(cutoff),r.timeZone).slice(0,10),r.timeZone).cutoff:null;
  const endExclusive=dayEnd?new Date(Date.parse(dayEnd)+1).toISOString().slice(0,19)+'.0000000Z':'2026-11-06T16:00:00.0000000Z';
  base.period={start:r.periodStart,endExclusive,through:cutoff,fullDay:cutoff===dayEnd};
 }
 if(preview&&(model.kind==='incomplete'||cutoff<base.baselineAt||r.periodStart&&r.periodStart<base.baselineAt))return{...base,status:'incomplete',baselineAt:undefined,reasons:['NO_VERIFIED_OPENING'],rows:[]};
 if(preview)return{...base,status:'complete',rows:samples.map(product=>{const closing=sampleBalance(product,r.branchId,cutoff);
  const moves=r.periodStart?sampleEvents(product.id,r.branchId).filter(row=>row.occurredAt>=r.periodStart&&row.occurredAt<=cutoff):[];
  return{
  productId:product.id,locationId:r.branchId,name:product.name,sku:product.sku,barcode:product.barcode,quantity:String(closing),negative:false,
  ...(r.periodStart?{openingQuantity:String(sampleBalance(product,r.branchId,r.periodStart,false)),
   inQuantity:String(moves.reduce((total,row)=>total+Math.max(0,row.delta),0)),
   outQuantity:String(moves.reduce((total,row)=>total+Math.max(0,-row.delta),0))}:{}),
 };})};
 const row=(id,negative)=>({productId:id,locationId:r.branchId,name:r.branchId==='a'?'Fixture A product':'Fixture B product',sku:'00001',barcode:'0000001',quantity:negative?'-2':'9007199254740993',negative,
  ...(r.periodStart?{openingQuantity:negative?'1':'9007199254740991',inQuantity:negative?'0':'5',outQuantity:'3'}:{})});
 if(model.savedOpening){
  const baselineAt='2026-11-05T03:35:00.3858070Z';
  if(cutoff!==baselineAt)return {...base,baselineAt,status:'incomplete',reasons:['INCOMPLETE_MOVEMENTS'],rows:[]};
  return {...base,baselineAt,status:'complete',openingBasis:'physical_count',rows:[
   {...row(first,false),name:'Stocked at opening',quantity:'5'},
   {...row(second,false),name:'Zero at opening',quantity:'0'},
  ].slice(0,r.limit??2)};
 }
 if(model.movementReport&&r.periodStart)return {...base,rows:[
  {...row(first,false),openingQuantity:'0',inQuantity:'2',outQuantity:'2',quantity:'0'},
 ]};
 if(model.kind==='incomplete')return{...base,baselineAt:undefined,reasons:['NO_VERIFIED_OPENING'],rows:[]};
 if(model.kind==='schema')return{...base,status:'unavailable',cutoff:r.cutoff,baselineAt:undefined,period:undefined,reasons:['SCHEMA_NOT_INSTALLED'],rows:[]};
 if(model.kind==='zero-pages')return{...base,status:'complete',rows:[
  {...row(r.after?second:first,false),name:r.after?'Historical zero stock':'Historical earlier balance',quantity:r.after?'0':'7'},
 ],next:r.after?null:first};
 const record={...base,rows:r.after?[row(second,true)]:[row(first,false)],next:r.after?null:first};
 if(model.historicalValuation){
  const opening='2026-11-05T15:59:59.9999999Z',priced=r.valuation&&r.cutoff===opening;
  return {...record,baselineAt:opening,next:null,rows:[
   {...row(first,false),name:'Opening stock item',quantity:'8',...(priced?{unitCost:'1.2345',stockCost:'9.8760'}:{})},
   {...row(second,false),name:'Opening zero item',quantity:'0'},
  ]};
 }
 if(model.kind==='provisional')return{...record,status:'incomplete',reasons:['WRITER_COVERAGE_PENDING'],coverage:{acceptedLedger:'complete',writers:'pending',balanceGrade:'recorded_provisional',timeGrade:'author_entered'}};
 if(model.kind==='ungraded')return{...record,status:'incomplete',reasons:['NO_VERIFIED_OPENING']};
 return record;
}
export const loadStockHistoryPage=async r=>{calls.push(r);if(model.kind==='error')throw new Error('Synthetic stock reader unavailable');
 const cutoff=r.verificationDate&&model.databaseClockSkewMs
  ?new Date(Date.parse(r.cutoff)-model.databaseClockSkewMs).toISOString().replace('Z','0000Z'):r.cutoff;
 const page=response({...r,cutoff});if(defer){defer=false;return new Promise(resolve=>pending.push(()=>resolve(page)));}return page;};
export const readStockRolloutReadiness=async branchId=>['enrolled','draining','mismatch','verified'].includes(model.enrollmentCase)
 ?{branchId,writers:1,confirmed:1,reasons:[],
  ...(model.enrollmentCase==='draining'?{opening:{state:'draining'}}:{}),
  ...(model.enrollmentCase==='mismatch'?{opening:{state:'needs_reconciliation'}}:{}),
  ...(model.enrollmentCase==='verified'?{opening:{state:'verified',kind:'database_reconciled',cutoff:'2026-11-30T23:10:00.0000000Z'}}:{})}
 :{branchId,writers:0,confirmed:0,reasons:model.enrollmentCase==='retired'
  ?['ROLLOUT_SCOPE_UNCONFIRMED','ROLLOUT_RETIRED_WRITERS_UNCONFIRMED']:['ROLLOUT_SCOPE_UNCONFIRMED']};
const auditedCutoff='2026-11-30T23:10:00.0000000Z';
const retiredTerminalIds=['90000000-0000-4000-8000-000000000001','90000000-0000-4000-8000-000000000002'];
const auditedReason='The retired profiles have no final upload receipt.';
const auditedRoster=samples.slice(0,2).map(row=>({id:row.id,name:row.name,sku:row.sku,barcode:row.barcode,owner_store_id:row.ownerStoreId}));
export const auditCalls=[];
export const readRetiredOpeningScope=async branchId=>{
 const state=model.auditedCase||'not_available';
 if(state==='not_available')return{branchId,state,retiredTerminalIds:[]};
 if(state==='already_verified')return{branchId,state,retiredTerminalIds:[],baselineId:model.stocktakeId,cutoff:auditedCutoff};
 if(state==='needs_review'||state==='window_closed')return {branchId,state,retiredTerminalIds};
 if(state==='lease_ended')return {branchId,state,retiredTerminalIds,stocktakeId:model.stocktakeId,
  previousApprovalSince:'2026-11-30T23:00:00.0000000Z',canRestart:model.renewedWindow===true};
 const initial={branchId,state,retiredTerminalIds,stocktakeId:model.stocktakeId,retiredApprovalHash:'c'.repeat(64),
  retiredReason:auditedReason,leaseExpiresAt:'2026-11-30T23:15:00.0000000Z',canCount:model.epoch===1&&state!=='awaiting_review',
  canReview:model.epoch===2&&state==='awaiting_review'};
 return state==='counting'&&initial.canCount?{...initial,cutoff:auditedCutoff,rosterHash:'a'.repeat(64),roster:auditedRoster}:initial;
};
export const authorizeRetiredOpening=async (branchId,stocktakeId,ids,reason)=>{
 if(model.localAbsence==='retained')throw new Error('This till already has a saved opening. Reconnect to recover and verify that same opening before publishing anything.');
 if(model.localAbsence==='unreadable')throw new Error('The action could not be confirmed. Check the same stocktake status before continuing.');
 auditCalls.push({action:'authorize',branchId,stocktakeId,ids,reason});set({auditedCase:'draining',stocktakeId});return {branchId,stocktakeId};
};
export const armRetiredOpening=async (branchId,stocktakeId)=>{auditCalls.push({action:'arm',branchId,stocktakeId});set({auditedCase:'counting'});};
export const sealRetiredOpening=async (branchId,stocktakeId,cutoff,rosterHash,counts)=>{
 auditCalls.push({action:'seal',branchId,stocktakeId,cutoff,rosterHash,counts});set({auditedCase:'awaiting_review',sealedCounts:counts});
};
export const reviewRetiredOpening=async (branchId,stocktakeId)=>{
 if(model.epoch!==2)throw new Error('Same Administrator');
 auditCalls.push({action:'review',branchId,stocktakeId});
 return{branchId,stocktakeId,cutoff:auditedCutoff,evidenceHash:'b'.repeat(64),roster:auditedRoster,physicalCounts:model.sealedCounts};
};
export const publishRetiredOpening=async (branchId,stocktakeId,cutoff,evidenceHash,retiredApprovalHash)=>{
 auditCalls.push({action:'publish',branchId,stocktakeId,cutoff,evidenceHash,retiredApprovalHash});set({auditedCase:'already_verified'});return{released:true};
};
export const releaseRetiredOpening=async()=>{throw new Error('Unexpected test release');};
export const recordStockRolloutOpening=()=>Promise.reject(new Error('Opening is outside this fixture.'));
export const enrollExistingStockShop=async branchId=>{
 enrollmentCalls.push(branchId);
 if(model.enrollmentCase!=='ready')return{branchId,status:'waiting',reasons:['ROLLOUT_WRITERS_PENDING']};
 set({enrollmentCase:'enrolled'});
 return{branchId,status:'enrolled'};
};
export const loadStockHistoryMovements=async r=>{
 movementCalls.push(r);
 const {after,limit,...scope}=r;
 const first='40000000-0000-4000-8000-000000000001',second='40000000-0000-4000-8000-000000000002';
 const page={...scope,status:model.movementKind,reasons:[],baselineAt:'2026-11-01T00:00:00.0000000Z',next:null,rows:[]};
 if(model.movementReport){
  const effectiveAt='2026-11-05T01:00:00.0000000Z',later='2026-11-05T03:00:00.0000000Z';
  return {...page,rows:[
   {id:first,effectiveAt,recordedAt:effectiveAt,kind:'receiving',delta:'2'},
   {id:second,effectiveAt:later,recordedAt:later,kind:'sale',delta:'-2'},
  ]};
 }
 if(preview){
  const eligible=sampleEvents(r.productId,r.branchId).filter(row=>row.occurredAt<=r.cutoff&&
   (!r.periodStart||row.occurredAt>=r.periodStart)&&(!after||row.occurredAt>after.effectiveAt||row.occurredAt===after.effectiveAt&&row.id>after.id));
  const rows=eligible.slice(0,limit??50).map(row=>({id:row.id,effectiveAt:row.occurredAt,recordedAt:row.occurredAt,kind:row.kind,delta:String(row.delta)}));
  const last=rows.at(-1);
  return {...page,rows,next:eligible.length>rows.length?{id:last.id,effectiveAt:last.effectiveAt}:null};
 }
 if(model.movementKind==='complete'){
  const row={id:after?second:first,effectiveAt:r.cutoff,recordedAt:'2099-01-01T00:00:00.0000000Z',kind:after?'sale':'receiving',delta:after?'-3':'9007199254740993'};
  page.rows=[row];page.next=after?null:{id:row.id,effectiveAt:row.effectiveAt};
 }else if(model.movementKind==='incomplete')page.reasons=['WRITER_COVERAGE_PENDING'];
 if(deferMovement){deferMovement=false;return new Promise(resolve=>pending.push(()=>resolve(page)));}return page;
};
export const deferNext=()=>defer=true,resolve=()=>pending.shift()?.();
export const deferNextMovement=()=>deferMovement=true;
export const deferNextActivity=()=>deferActivity=true;
export const deferNextWorksheet=()=>deferWorksheet=true;
export const reportWorksheet=async rows=>{
 if(deferWorksheet){deferWorksheet=false;return new Promise(resolve=>pending.push(()=>resolve(rows)));}
 return rows;
};
const activities=[
 {id:'50000000-0000-4000-8000-000000000001',productId:first,productName:'Recorded test item',branchId:'a',occurredAt:'2026-11-05T02:00:00.0000000Z',kind:'receive',delta:7,before:0,after:7,reference:'RECEIVE-1'},
 {id:'50000000-0000-4000-8000-000000000002',productId:first,productName:'Recorded test item',branchId:'a',occurredAt:'2026-11-05T03:00:00.1234567Z',kind:'sale',delta:-1,before:null,after:null,reference:'SALE-1'},
 {id:'50000000-0000-4000-8000-000000000003',productId:second,productName:'Recorded zero item',branchId:'a',occurredAt:'2026-11-05T02:00:00.0000001Z',kind:'stock_adjustment',delta:-1,before:1,after:0,reference:'ADJUST-1'},
];
export const loadStockActivityPage=async request=>{
 activityCalls.push(request);
 const {cursor,limit,...scope}=request;
 if(cursor&&model.failActivityContinuation)throw Object.assign(new Error('Inventory permission is required.'),{code:'PERMISSION_DENIED'});
 const earlier=scope.side==='through-cutoff', extra=model.pagedActivity?Array.from({length:25},(_,index)=>({
  ...activities[0],id:'60000000-0000-4000-8000-'+String(index+1).padStart(12,'0'),reference:null,delta:0,before:null,after:null,
  occurredAt:'2026-11-05T02:00:'+String(index+1).padStart(2,'0')+'.0000000Z',kind:'stock_adjustment',
 })):[];
 const position=(a,b)=>a.occurredAt.localeCompare(b.occurredAt)||a.id.localeCompare(b.id);
 const recorded=preview?previewMovements.map(row=>{const product=samples.find(item=>item.id===row.productId);
  const before=sampleBalance(product,row.branchId,row.occurredAt,false);
  return {...row,productName:product.name,before,after:before+row.delta};
 }):activities;
 const background=model.lookupActivity?['10','17'].flatMap((hour,side)=>Array.from({length:26},(_,index)=>({
   ...activities[2],id:'80000000-0000-4000-8000-'+String(side*26+index+1).padStart(12,'0'),
   occurredAt:'2026-11-05T'+hour+':00:'+String(index).padStart(2,'0')+'.0000000Z',reference:null,delta:0,before:null,after:null,
 }))):[];
 const all=model.activity?[...recorded,...extra,...background].filter(row=>row.branchId===request.branchId&&(!scope.productId||row.productId===scope.productId)&&
  (earlier?row.occurredAt<=scope.cutoff:row.occurredAt>scope.cutoff)&&(!cursor||(earlier?position(row,cursor)<0:position(row,cursor)>0)))
  .sort((a,b)=>earlier?position(b,a):position(a,b)):[];
 const rows=all.slice(0,limit),last=rows.at(-1),page={...scope,rows,next:all.length>limit?{occurredAt:last.occurredAt,id:last.id}:null};
 if(deferActivity){deferActivity=false;return new Promise(resolve=>pending.push(()=>resolve(page)));}
 return page;
};
export const loadStockActivityBalances=async request=>{
 balanceCalls.push(request);
 if(!model.balanceBatch)return null;
 const {branchId,cutoff,productIds}=request;
 const events=activities.filter(row=>row.branchId===branchId);
 return {branchId,cutoff,products:productIds.map(productId=>{
  const rows=events.filter(row=>row.productId===productId);
  return {productId,through:rows.filter(row=>row.occurredAt<=cutoff).reverse(),after:rows.filter(row=>row.occurredAt>cutoff)};
 })};
};
export const xlsx={utils:{book_new:()=>({sheets:[]}),aoa_to_sheet:rows=>rows,json_to_sheet:rows=>rows,book_append_sheet:(book,sheet,name)=>book.sheets.push({name,sheet})},writeFile:(book,name)=>exports.push({book,name})};
`);
 fs.writeFileSync(path.join(directory,'xlsx.ts'),`export{utils,writeFile};import{xlsx}from'./fixture';const{utils,writeFile}=xlsx;`);
 fs.writeFileSync(path.join(directory,'shell.tsx'),`export const AppShell=({children})=><main>{children}</main>;`);
 fs.writeFileSync(path.join(directory,'main.tsx'),`import React,{useLayoutEffect}from'react';import{createRoot}from'react-dom/client';
import{createMemoryHistory,createRootRoute,createRouter,RouterProvider}from'@tanstack/react-router';
${preview?"import{Route as inventoryRoute}from'@/routes/reports.inventory';import{setPosTimeZone}from'@/lib/time-zone';":"import{StockReport}from'@/platforms/web/components/pos/StockReport';import{CurrentInventoryReport}from'@/platforms/web/components/pos/CurrentInventoryReport';import{StockMovementReport}from'@/platforms/web/components/pos/StockMovementReport';import{StockHistoryVerification}from'@/platforms/web/components/pos/StockHistoryVerification';import{RetiredTillOpening}from'@/platforms/web/components/pos/RetiredTillOpening';"}import*as f from'./fixture';import'@/styles.css';
${preview?"setPosTimeZone('Asia/Brunei');":""}
const verificationRouter=createRouter({routeTree:createRootRoute({component:${preview?"inventoryRoute.options.component":"StockHistoryVerification"}}),history:createMemoryHistory({initialEntries:['/']})});
window.fixture=f;const noop=()=>{};function App(){const m=f.watch();useLayoutEffect(()=>{f.commits.push({branch:m.branch,epoch:m.epoch,inventory:m.inventory,export:m.export,text:document.getElementById('root')?.textContent});},[m]);return !m.mount?null:${preview?"<><div className='border-b border-border bg-muted px-6 py-2 text-xs font-medium text-muted-foreground'>Local Beta preview · Sample inventory</div><RouterProvider router={verificationRouter}/></>":"<main className='pos-page-container'>{m.inventory?(m.stocktakeOnly?<RetiredTillOpening key={m.epoch} branchId={m.branch} timeZone={m.zone} windowsTill localOpeningAbsent showMissingEvidence onAccepted={noop} onAuditedStatus={noop}/>:m.verification?<RouterProvider router={verificationRouter}/>:m.movementReport?<StockMovementReport branchId={m.branch} branchName={m.name}/>:m.currentInventory?<CurrentInventoryReport branchId={m.branch} branchName={m.name}/>:<StockReport key={String(m.historicalValuation)} branchId={m.branch} branchName={m.name} initialView={m.balanceBatch||m.historicalValuation?'history':'current'} historicalValuation={m.historicalValuation}/>):<p role='status'>Inventory permission is required to view this report.</p>}</main>"};}createRoot(document.getElementById('root')).render(<App/>);`);
 if(refreshPreviewFixture){console.log('Refreshed the synthetic preview fixture.');return;}
 const{createServer}=await import('vite'),react=(await import('@vitejs/plugin-react')).default,tailwind=(await import('@tailwindcss/vite')).default;
 const{popupRuntimeAliases}=await import(pathToFileURL(path.join(root,'scripts/popup-runtime-aliases.mjs')).href);
 let server,browser,passed=0;
 try{
  const fixture=path.join(directory,'fixture.ts');
  const entry={name:'stock-report-preview-entry',configureServer(vite){vite.middlewares.use((req,res,next)=>{
   if(req.url==='/'&&preview){res.writeHead(302,{Location:pagePath});res.end();return;} next();
  });}};
  server=await createServer({configFile:false,envFile:false,root,cacheDir:path.join(directory,'.vite'),plugins:[entry,react(),tailwind()],
   define:preview?{}:{'import.meta.env.VITE_POS_RELEASE_CHANNEL':JSON.stringify('beta')},resolve:{alias:[
   ...['pos-auth','pos-store','use-report-shifts','session-epoch','stock-history-client','stocktake-retired-client','stock-history-movements-client','stock-activity-client','personal-appearance','management-device','sync-summary','sync-status',...(!preview?['time-zone']:[])].map(name=>({find:new RegExp('^@/lib/'+name+'$'),replacement:fixture})),
   {find:/^(?:@\/platforms\/web\/components\/pos\/|\.\/)AppShell$/,replacement:path.join(directory,'shell.tsx')},
   ...(!preview?[{find:/^xlsx$/,replacement:path.join(directory,'xlsx.ts')},{find:/^@\/lib\/report-export$/,replacement:fixture}]:[]),...popupRuntimeAliases(),{find:'@',replacement:path.join(root,'src')},
  ]},server:{host:'127.0.0.1',port,strictPort:preview,
    headers:preview?{'Content-Security-Policy':"connect-src 'self' ws://127.0.0.1:"+port+"; img-src 'self' data: blob:; form-action 'self'"}:undefined,
    fs:{allow:[root,fs.realpathSync(path.join(root,'node_modules'))]}},logLevel:'error'});
  await server.listen();const origin='http://127.0.0.1:'+server.httpServer.address().port;
  if(preview&&!checkPreview){console.log('Stock Report local preview: '+origin);await new Promise(resolve=>{process.once('SIGINT',resolve);process.once('SIGTERM',resolve);});return;}
  browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  if(checkPreview){
   for(const width of [390,820,1440]){
    const page=await browser.newPage({viewport:{width,height:840}});
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    await page.goto(origin+pagePath,{waitUntil:'domcontentloaded'});
    await page.getByRole('tablist',{name:'Inventory report types'}).waitFor();
    const routeExports=await page.evaluate(async()=>Object.keys(await import('/src/routes/reports.inventory.tsx')));
    assert.deepEqual(routeExports,['Route'],'Keep the stock report component private for route splitting');
    for(const [label,panel] of [['Stock As of Date','history'],['Stock Movement','movement'],['Stock Valuation','valuation'],['Current Stock','current']]){
     await page.getByRole('tab',{name:label,exact:true}).click();
     await page.locator('[data-stock-report-panel="'+panel+'"]:visible').waitFor();
    }
    assert.deepEqual(errors,[]);
    await page.close();
    console.log('PASS mounted Stock Report route and tabs at '+width+'px');
   }
   return;
  }
  const fresh=async(width=390,dark=false)=>{const page=await browser.newPage({viewport:{width,height:840},colorScheme:dark?'dark':'light'});
   await page.route('**/*',route=>route.request().url().startsWith(origin)?route.continue():route.abort());await page.goto(origin+pagePath,{waitUntil:'domcontentloaded',timeout:60000});
   if(dark)await page.evaluate(()=>document.documentElement.classList.add('dark'));await page.getByRole('region',{name:'Stock report data'}).waitFor();return page;};
  const show=page=>page.getByRole('button',{name:'Show stock at selected time',exact:true}),explain=page=>page.getByRole('switch',{name:/Show opening and closing balances/});
  const stockHeading=page=>page.getByRole('heading',{name:'Stock at selected time',exact:true});
  const coverageDetails=page=>page.getByText('Report coverage details',{exact:true});
  const details=page=>page.getByRole('button',{name:/View movements for Fixture A product/});
  for(const width of[1440,390])for(const dark of[false,true]){
   const page=await fresh(width,dark);assert.equal(await page.evaluate(()=>window.fixture.calls.length),0);
   await page.getByLabel('Stock report date and time').fill('2026-11-06T08:00');await explain(page).check();await show(page).click();
   await page.getByText('9007199254740993',{exact:true}).waitFor();
   for (const label of ['Opening stock','Stock in','Stock out','Closing stock']) {
     if (width === 390) {
       const cell=page.locator('tbody tr').first().locator('td[data-label="'+label+'"]');
       await cell.waitFor();
       assert.equal(await cell.evaluate(node=>getComputedStyle(node,'::before').content),JSON.stringify(label));
     } else {
       const header=page.getByRole('columnheader',{name:new RegExp('^'+label)});
       await header.waitFor();
       assert.equal(await header.count(),1);
     }
   }
   const cells=await page.locator('tbody tr').first().locator('td').evaluateAll(nodes=>nodes.map(node=>({label:node.getAttribute('data-label'),value:node.textContent})));
   assert.deepEqual(cells.map(cell=>cell.label),['Product','SKU / barcode','Opening stock','Stock in','Stock out','Closing stock','Last recorded change','Balance status']);
   assert.deepEqual(cells.slice(2,6).map(cell=>cell.value),['9007199254740991','5','3','9007199254740993']);
   const request=await page.evaluate(()=>window.fixture.calls[0]);assert.equal(request.cutoff,'2026-11-06T00:00:00.0000000Z');assert.equal(request.periodStart,'2026-11-05T16:00:00.0000000Z');
   const before=await page.evaluate(()=>window.fixture.calls.length);await page.waitForTimeout(100);assert.equal(await page.evaluate(()=>window.fixture.calls.length),before);
   await page.getByRole('button',{name:'Next products'}).click();await page.getByText('Negative stock',{exact:true}).waitFor();const next=await page.evaluate(()=>window.fixture.calls[1]);assert.equal(next.sourceRevision,'source-a');assert.equal(next.periodStart,request.periodStart);assert.equal(next.cutoff,request.cutoff);
   await page.getByRole('button',{name:'Export Excel'}).click();await page.waitForFunction(()=>window.fixture.exports.length===1);const saved=await page.evaluate(()=>window.fixture.exports[0]);
   assert.equal(saved.book.sheets[1].sheet.length,2);assert.equal(saved.book.sheets[1].sheet[0].Quantity,'9007199254740993');assert.equal(saved.book.sheets[1].sheet[0]['Opening stock'],'9007199254740991');
   const geometry=await page.getByRole('region',{name:'Stock report data'}).evaluate(element=>{const box=element.getBoundingClientRect();return{left:box.left,right:box.right,overflow:element.scrollWidth>element.clientWidth+1};});assert(geometry.left>=0&&geometry.right<=width+1&&!geometry.overflow,JSON.stringify(geometry));
   await page.screenshot({path:path.join(directory,'stock-report-'+width+'-'+(dark?'dark':'light')+'.png'),fullPage:true});passed++;console.log('PASS selected-time period strings/paging/export/theme/layout '+width+' '+(dark?'dark':'light'));await page.close();
  }
  for(const kind of['incomplete','ungraded','error']){
   const page=await fresh();await page.evaluate(kind=>window.fixture.set({kind,lateProduct:true}),kind);await show(page).click();
   if(kind==='error')await page.getByRole('alert').getByText('Synthetic stock reader unavailable').waitFor();else await stockHeading(page).waitFor();
   if(kind==='error')assert.equal(await page.getByRole('table').count(),0);else{
    const balances=page.getByRole('table',{name:'Stock at selected time'});
    await balances.getByRole('row',{name:/Current branch A stock/}).getByText('No recorded balance',{exact:true}).waitFor();
    assert.equal(await balances.getByText('Added after the cutoff',{exact:true}).count(),0);
    assert.equal(await balances.getByText('9007199254740993',{exact:true}).count(),0);
    const opening=page.getByText(/This location needs a verified opening\./);assert.equal(await opening.isVisible(),false);
    assert.equal(await page.getByRole('alert').count(),0);
    await coverageDetails(page).click();await opening.waitFor();
   }
   assert(await page.getByRole('button',{name:'Export Excel'}).isDisabled());passed++;console.log('PASS '+kind+' cannot display unsupported stock or export');await page.close();
  }
  for(const width of[1440,390]){
   const page=await fresh(width);await page.evaluate(()=>window.fixture.set({kind:'provisional'}));await show(page).click();
   await stockHeading(page).waitFor();await page.getByText('9007199254740993',{exact:true}).waitFor();
   await page.getByRole('table',{name:'Stock at selected time'}).getByText('Recorded',{exact:true}).waitFor();
   assert.equal(await page.getByRole('alert').count(),0);
   const pendingUploads=page.getByText('Some terminals have not confirmed uploads; this recorded balance may change.',{exact:true});
   assert.equal(await pendingUploads.isVisible(),false);await coverageDetails(page).click();await pendingUploads.waitFor();
   assert(await page.getByRole('button',{name:'Export Excel'}).isDisabled());
   assert.equal(await details(page).count(),0);assert.equal(await page.evaluate(()=>window.fixture.movementCalls.length),0);
   assert.equal(await page.evaluate(()=>window.fixture.exports.length),0);passed++;console.log('PASS explicit provisional recorded stock visible with warning/no export '+width);await page.close();
  }
  for(const change of[{branch:'b',name:'Fixture B'},{epoch:2},{export:false}]){
   const page=await fresh();await show(page).click();await page.getByText('Fixture A product',{exact:true}).waitFor();await page.evaluate(change=>window.fixture.set(change),change);
   await page.waitForFunction(()=>window.fixture.commits.length>1);const commits=await page.evaluate(()=>window.fixture.commits.filter(m=>m.branch==='b'||m.epoch===2||m.export===false));
   assert(commits.length);assert(commits.every(commit=>!commit.text.includes('Fixture A product')),JSON.stringify(commits));assert.equal(await page.getByRole('table',{name:'Current inventory'}).count(),1);
   passed++;console.log('PASS prior protected rows hidden in first layout before passive effects '+JSON.stringify(change));await page.close();
  }
  {
   const page=await fresh();await page.evaluate(()=>window.fixture.deferNext());await show(page).click();assert(await show(page).isDisabled());
   await page.getByLabel('Stock report date and time').fill('2026-11-05T09:00');await page.evaluate(()=>window.fixture.resolve());assert.equal(await page.getByRole('table').count(),0);
   await show(page).click();await page.getByText('9007199254740993',{exact:true}).waitFor();assert.equal((await page.evaluate(()=>window.fixture.calls[1])).cutoff,'2026-11-05T01:00:00.0000000Z');
   passed++;console.log('PASS loading/late response cannot replace a newer selected exact time');await page.close();
  }
  {
   const page=await fresh();await show(page).click();await page.getByText('9007199254740993',{exact:true}).waitFor();await page.evaluate(()=>window.fixture.deferNext());
   await page.getByRole('button',{name:'Export Excel'}).click();await page.waitForFunction(()=>window.fixture.pending.length===1);await page.evaluate(()=>{window.fixture.set({export:false});window.fixture.resolve();});
   assert.equal(await page.getByRole('button',{name:'Export Excel'}).count(),0);await page.waitForTimeout(100);assert.equal(await page.evaluate(()=>window.fixture.exports.length),0);
   passed++;console.log('PASS export permission revoked during await produces no workbook');await page.close();
  }
  for(const displayedTime of ['2026-03-08T02:30','2026-11-01T01:30']){
   const page=await fresh();await page.evaluate(()=>window.fixture.set({zone:'America/New_York'}));await page.getByLabel('Stock report date and time').fill(displayedTime);
   await page.getByRole('combobox',{name:'Stock cutoff method'}).click();await page.getByRole('option',{name:'After a closed shift'}).click();assert.equal(await explain(page).count(),0);
   await page.getByRole('combobox',{name:'Closed shift stock cutoff'}).click();await page.getByRole('option',{name:/Fixture cashier/}).click();await show(page).click();
   await stockHeading(page).locator('..').locator('time[datetime="2026-11-05T13:00:00.1234567Z"]').waitFor();const request=await page.evaluate(()=>window.fixture.calls[0]);assert.equal(request.closedShiftId,'30000000-0000-4000-8000-000000000001');assert.equal(request.periodStart,undefined);assert.equal(request.cutoff,'1970-01-01T00:00:00.0000000Z');
   assert.equal(await page.getByRole('combobox',{name:'Stock cutoff UTC offset'}).count(),0);assert.equal(await page.getByRole('columnheader',{name:/^Opening stock/}).count(),0);passed++;console.log('PASS saved shift bypasses displayed DST gap/repetition '+displayedTime);await page.close();
  }
  for(const width of [1440,390]){
   const page=await fresh(width);await page.getByLabel('Stock report date and time').fill('2026-11-06T08:00');await explain(page).check();await show(page).click();
   assert.equal(await page.evaluate(()=>window.fixture.movementCalls.length),0);await details(page).click();
   const region=page.getByRole('region',{name:/Stock movements/}),heading=region.getByRole('heading',{name:/Stock movements/});
   await region.getByText('+9007199254740993',{exact:true}).waitFor();assert.equal(await heading.evaluate(element=>document.activeElement===element),true);
   const first=await page.evaluate(()=>window.fixture.movementCalls[0]);
   assert.equal(first.branchId,'a');assert.equal(first.productId,'20000000-0000-4000-8000-000000000001');assert.equal(first.sourceRevision,'source-a');
   assert.equal(first.cutoff,'2026-11-06T00:00:00.0000000Z');assert.equal(first.periodStart,'2026-11-05T16:00:00.0000000Z');assert.equal(first.after,null);
   await region.getByRole('button',{name:'Next movements'}).click();await region.getByText('-3',{exact:true}).waitFor();assert(await region.getByText('Page 2',{exact:true}).isVisible());
   assert.equal(await region.getByText('+9007199254740993',{exact:true}).count(),0);
   const next=await page.evaluate(()=>window.fixture.movementCalls[1]);assert.deepEqual(next,{...first,after:{id:'40000000-0000-4000-8000-000000000001',effectiveAt:first.cutoff}});
   await region.getByRole('button',{name:'First movement page'}).click();await region.getByText('+9007199254740993',{exact:true}).waitFor();
   await region.getByRole('button',{name:'Close movements'}).click();await region.waitFor({state:'detached'});assert(await details(page).evaluate(element=>document.activeElement===element));
   passed++;console.log('PASS accessible finite product movement paging and exact quantities '+width);await page.close();
  }
  {
   const page=await fresh();await page.getByLabel('Stock report date and time').fill('2026-11-06T08:00');
   await page.getByRole('combobox',{name:'Stock cutoff method'}).click();await page.getByRole('option',{name:'After a closed shift'}).click();
   await page.getByRole('combobox',{name:'Closed shift stock cutoff'}).click();await page.getByRole('option',{name:/Fixture cashier/}).click();await show(page).click();
   await details(page).click();await page.getByRole('region',{name:/Stock movements/}).getByText('2026-11-05T13:00:00.1234567Z',{exact:true}).waitFor();
   const request=await page.evaluate(()=>window.fixture.movementCalls[0]);assert.equal(request.cutoff,'2026-11-05T13:00:00.1234567Z');assert.equal(request.closedShiftId,'30000000-0000-4000-8000-000000000001');
   passed++;console.log('PASS movement details keep the exact saved shift cutoff and authority');await page.close();
  }
  {
   const page=await fresh();await show(page).click();await details(page).waitFor();await page.evaluate(()=>window.fixture.deferNextMovement());
   await details(page).click();await page.getByRole('status').getByText('Loading stock movements…').waitFor();
   const region=page.getByRole('region',{name:/Stock movements/});await region.getByRole('button',{name:'Close movements'}).click();
   await region.waitFor({state:'detached'});await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='View movements for Fixture A product');
   await page.evaluate(()=>window.fixture.resolve());assert.equal(await region.count(),0);
   passed++;console.log('PASS cancelling an in-flight movement read returns focus and ignores its response');await page.close();
  }
  {
   const page=await fresh();await show(page).click();await details(page).waitFor();await page.evaluate(()=>window.fixture.deferNextMovement());
   await details(page).click();await page.getByRole('status').getByText('Loading stock movements…').waitFor();
   await page.evaluate(()=>{window.fixture.set({branch:'b',name:'Fixture B',epoch:2});window.fixture.resolve();});
   assert.equal(await page.getByRole('region',{name:/Stock movements/}).count(),0);
   assert((await page.evaluate(()=>window.fixture.commits.filter(commit=>commit.branch==='b'))).every(commit=>!commit.text.includes('Stock movements')));
   passed++;console.log('PASS pending movement rows stay hidden on the first changed branch/session layout');await page.close();
  }
  {
   const page=await fresh();await show(page).click();await details(page).waitFor();await page.evaluate(()=>window.fixture.set({movementKind:'incomplete'}));
   await details(page).click();const region=page.getByRole('region',{name:/Stock movements/});await region.getByRole('alert').getByText(/Movement details are unavailable/).waitFor();
   assert.equal(await region.getByRole('table').count(),0);assert.equal(await region.getByRole('button',{name:'Next movements'}).count(),0);
   passed++;console.log('PASS an incomplete movement page exposes no rows or pagination');await page.close();
  }
  {
   const page=await fresh();await page.evaluate(()=>window.fixture.set({zone:'America/New_York'}));await page.getByLabel('Stock report date and time').fill('2026-11-01T01:30');await show(page).click();
   await page.getByRole('alert').getByText(/occurs twice/).waitFor();assert.equal(await page.evaluate(()=>window.fixture.calls.length),0);await page.getByRole('combobox',{name:'Stock cutoff UTC offset'}).click();await page.getByRole('option',{name:/UTC−05:00/}).click();await show(page).click();
   await page.getByText('9007199254740993',{exact:true}).waitFor();assert.equal((await page.evaluate(()=>window.fixture.calls[0])).cutoff,'2026-11-01T06:30:00.0000000Z');passed++;console.log('PASS repeated local selected time requires exact occurrence');await page.close();
  }
  for(const width of[1440,390]){
   const page=await fresh(width);
   assert.equal(await page.getByRole('dialog').count(),0);
   const current=page.getByRole('table',{name:'Current inventory'});
   await current.getByRole('row',{name:/Current branch A stock/}).getByText('7',{exact:true}).waitFor();
   await current.getByRole('row',{name:/Zero stock item/}).getByText('0',{exact:true}).waitFor();
   assert.equal(await page.getByText('Current branch B stock',{exact:true}).count(),0);
   assert.equal(await page.evaluate(()=>window.fixture.calls.length),0);
   const date=page.getByLabel('Stock report date and time');
   const now=await page.evaluate(()=>Date.now());
   assert(Math.abs(Date.parse((await date.inputValue())+'+08:00')-now)<60000);
   await page.evaluate(()=>window.fixture.set({liveQuantity:11,kind:'incomplete'}));
   await current.getByRole('row',{name:/Current branch A stock/}).getByText('11',{exact:true}).waitFor();
   await date.fill('2026-11-06T09:15:12');await date.press('Enter');
   await stockHeading(page).waitFor();
   assert.equal((await page.evaluate(()=>window.fixture.calls[0])).cutoff,'2026-11-06T01:15:12.0000000Z');
   assert.equal(await current.count(),0);
   await page.getByRole('button',{name:'Return to current stock'}).click();
   await current.getByText('11',{exact:true}).waitFor();
   assert.equal(await page.evaluate(()=>window.fixture.calls.length),1);
   await page.evaluate(()=>window.fixture.set({inventoryReady:false,inventoryPhase:'loading'}));
   await page.getByText('Loading current inventory…',{exact:true}).waitFor();
   assert.equal(await current.count(),0);
   await page.evaluate(()=>window.fixture.set({inventory:false,epoch:2}));
   await page.getByRole('region',{name:'Stock report data'}).waitFor({state:'detached'});
   await page.getByText('Inventory permission is required to view this report.',{exact:true}).waitFor();
   passed++;console.log('PASS in-page current stock, cutoff, missing opening, scope and permissions '+width);await page.close();
  }
  {
   const page=await fresh();await page.evaluate(()=>window.fixture.set({kind:'incomplete',activity:true}));
   const date=page.getByLabel('Stock report date and time');
   const balances=page.getByRole('table',{name:'Stock at selected time'}), before=page.getByRole('table',{name:'Activity at or before the cutoff'}), after=page.getByRole('table',{name:'Activity after the cutoff'});
   const target=balances.getByRole('row',{name:/Recorded test item/}), zero=balances.getByRole('row',{name:/Recorded zero item/});
   await date.fill('2026-11-05T10:30');await show(page).click();
   await target.getByText('7',{exact:true}).waitFor();await target.getByText('Recorded',{exact:true}).waitFor();
   await zero.getByText('0',{exact:true}).waitFor();
   await balances.getByRole('row',{name:/Current branch A stock/}).getByText('No recorded balance',{exact:true}).waitFor();
   await before.getByText('RECEIVE-1',{exact:true}).waitFor();await after.getByText('SALE-1',{exact:true}).waitFor();
   const resultOrder=await page.getByRole('region',{name:'Stock report data'}).locator('table, details > summary').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('aria-label')??node.textContent));
   assert.deepEqual(resultOrder.slice(0,4),['Stock at selected time','Activity at or before the cutoff','Activity after the cutoff','Report coverage details']);
   await page.getByText('Items without a recorded balance can still have activity.',{exact:false}).waitFor();
   assert.equal(await after.locator('time').getAttribute('datetime'),'2026-11-05T03:00:00.1234567Z');
   await target.getByRole('button',{name:'Filter activity for Recorded test item'}).click();
   await before.getByText('RECEIVE-1',{exact:true}).waitFor();assert.equal(await before.getByText('ADJUST-1',{exact:true}).count(),0);
   assert((await page.evaluate(()=>window.fixture.activityCalls.slice(-2))).every(request=>request.productId==='20000000-0000-4000-8000-000000000001'));
   await page.getByRole('button',{name:'All products'}).click();await before.getByText('ADJUST-1',{exact:true}).waitFor();
   await date.fill('2026-11-05T11:15');await show(page).click();
   await target.getByText('6',{exact:true}).waitFor();await before.getByText('SALE-1',{exact:true}).waitFor();
   assert.equal(await after.count(),0);assert(await page.getByRole('button',{name:'Export Excel'}).isDisabled());
   await page.getByRole('switch',{name:'Zero stock only'}).check();await zero.getByText('0',{exact:true}).waitFor();assert.equal(await target.count(),0);
   const width=await page.getByRole('region',{name:'Stock report data'}).evaluate(element=>element.scrollWidth-element.clientWidth);assert(width<=1);
   passed++;console.log('PASS recorded activity carries the last balance through the inclusive cutoff and keeps later sales separate');await page.close();
  }
  {
   const page=await fresh();await page.evaluate(()=>window.fixture.set({kind:'schema',activity:true,pagedActivity:true}));
   await page.getByLabel('Stock report date and time').fill('2026-11-05T10:30');await explain(page).check();await show(page).click();
   await stockHeading(page).waitFor();const schemaMessage=page.getByText(/needs the reviewed stock-history upgrade/);
   assert.equal(await schemaMessage.isVisible(),false);await coverageDetails(page).click();await schemaMessage.waitFor();
   const target=page.getByRole('table',{name:'Stock at selected time'}).getByRole('row',{name:/Recorded test item/});
   await target.getByText('No recorded balance',{exact:true}).waitFor();
   await target.getByRole('button',{name:'Filter activity for Recorded test item'}).click();
   const earlier=page.getByRole('region',{name:'Activity at or before the cutoff'});
   await page.evaluate(()=>window.fixture.set({failActivityContinuation:true}));
   await earlier.getByRole('button',{name:'Earlier activity'}).click();await earlier.getByRole('alert').getByText(/Inventory permission is required/).waitFor();
   assert.equal(await earlier.getByRole('table').count(),0);
   assert.equal(await page.getByRole('table',{name:'Activity after the cutoff'}).count(),0);
   await target.getByText('No recorded balance',{exact:true}).waitFor();
   await page.evaluate(()=>window.fixture.set({failActivityContinuation:false}));
   await earlier.getByRole('button',{name:'Retry activity'}).click();
   await earlier.getByRole('button',{name:'Earlier activity'}).click();await target.getByText('7',{exact:true}).waitFor();
   await earlier.getByRole('button',{name:'First activity page'}).click();await target.getByText('7',{exact:true}).waitFor();
   await page.getByRole('combobox',{name:'Stock cutoff method'}).click();await page.getByRole('option',{name:'After a closed shift'}).click();
   await page.getByRole('combobox',{name:'Closed shift stock cutoff'}).click();await page.getByRole('option',{name:/Fixture cashier/}).click();
   const requests=await page.evaluate(()=>window.fixture.activityCalls.length);await show(page).click();
   await page.getByText('The saved closing time could not be resolved.',{exact:true}).waitFor();
   assert.equal(await page.getByRole('region',{name:'Inventory activity'}).count(),0);
   assert.equal(await page.evaluate(()=>window.fixture.activityCalls.length),requests);
   passed++;console.log('PASS activity paging reaches an older anchor without a ledger schema and withholds unresolved shift cutoffs');await page.close();
  }
  {
   const page=await fresh();await page.evaluate(()=>{window.fixture.set({kind:'incomplete',activity:true});window.fixture.deferNextActivity();});
   await page.getByLabel('Stock report date and time').fill('2026-11-05T10:30');await show(page).click();
   await page.waitForFunction(()=>window.fixture.pending.length===1);
   await page.evaluate(()=>{window.fixture.set({branch:'b',name:'Fixture B',epoch:2});window.fixture.resolve();});
   await page.getByRole('table',{name:'Current inventory'}).getByText('Current branch B stock',{exact:true}).waitFor();
   assert.equal(await page.getByRole('region',{name:'Inventory activity'}).count(),0);
   assert((await page.evaluate(()=>window.fixture.commits.filter(commit=>commit.branch==='b'))).every(commit=>!commit.text.includes('Recorded test item')));
   passed++;console.log('PASS late inventory activity cannot cross the report location and account fence');await page.close();
  }
  {
   const page=await fresh();
   const zero=page.getByRole('switch',{name:'Zero stock only'});
   const current=page.getByRole('table',{name:'Current inventory'});
   await current.getByText('Current branch A stock',{exact:true}).waitFor();
   await zero.check();
   await current.getByText('Zero stock item',{exact:true}).waitFor();
   assert.equal(await current.getByText('Current branch A stock',{exact:true}).count(),0);
   assert.equal(await page.evaluate(()=>window.fixture.calls.length),0);
   await zero.uncheck();

   await page.evaluate(()=>window.fixture.set({kind:'zero-pages'}));
   await page.getByRole('combobox',{name:'Stock cutoff method'}).click();
   await page.getByRole('option',{name:'End of selected date'}).click();
   const date=page.getByLabel('Stock report date',{exact:true});
   await date.fill('2026-11-06');await show(page).click();
   await page.getByText('Historical earlier balance',{exact:true}).waitFor();
   assert.equal((await page.evaluate(()=>window.fixture.calls[0])).cutoff,'2026-11-06T15:59:59.9999999Z');

   await zero.check();
   await page.getByText('Historical zero stock',{exact:true}).waitFor();
   assert.equal(await page.getByText('Historical earlier balance',{exact:true}).count(),0);
   const scanned=await page.evaluate(()=>window.fixture.calls.slice(1));
   assert.equal(scanned.length,2);
   assert.equal(scanned[0].after,null);
   assert.equal(scanned[1].after,'20000000-0000-4000-8000-000000000001');
   assert(scanned.every(r=>r.cutoff===scanned[0].cutoff&&r.sourceRevision==='source-a'));
   assert(await page.getByRole('button',{name:'Export full report'}).isEnabled());

   await zero.uncheck();
   await page.getByText('Historical earlier balance',{exact:true}).waitFor();
   const requests=await page.evaluate(()=>window.fixture.calls.length);
   const today=await page.evaluate(()=>new Date(Date.now()+8*3600000).toISOString().slice(0,10));
   await date.fill(today);await show(page).click();
   await current.getByText('Current branch A stock',{exact:true}).waitFor();
   assert.equal(await page.evaluate(()=>window.fixture.calls.length),requests);
   passed++;console.log('PASS business-day balance and a zero-stock filter across verified historical pages');await page.close();
  }
  {
   const page=await fresh();
   await page.evaluate(()=>window.fixture.set({currentInventory:true}));
   const excel=page.getByRole('button',{name:'Excel',exact:true});
   await excel.click();
   await page.waitForFunction(()=>window.fixture.exports.length===1);
   const original=await page.evaluate(()=>window.fixture.exports[0]);
   assert(original.book.sheets.some(sheet=>sheet.name==='Stock report'&&sheet.sheet.some(row=>row.includes('Current branch A stock'))));
   await page.evaluate(()=>window.fixture.deferNextWorksheet());
   await excel.click();
   await page.waitForFunction(()=>window.fixture.pending.length===1);
   await page.evaluate(()=>window.fixture.set({mount:false}));
   await excel.waitFor({state:'detached'});
   await page.evaluate(async()=>{window.fixture.resolve();await new Promise(requestAnimationFrame);});
   assert.equal(await page.evaluate(()=>window.fixture.exports.length),1);
   passed++;console.log('PASS current stock workbook honors scope unmount while an export is preparing');await page.close();
  }
  {
   const page=await fresh();await page.evaluate(()=>window.fixture.set({balanceBatch:true}));
   await page.getByLabel('Stock report date',{exact:true}).fill('2026-11-05');
   await page.getByRole('switch',{name:/Show opening and closing balances/}).check();
   await page.getByRole('button',{name:'Generate Report',exact:true}).click();
   const balances=page.getByRole('table',{name:'Stock at selected time'});
   await balances.locator('td[data-label="Closing stock"]').filter({hasText:'9007199254740993'}).waitFor();
   assert.deepEqual(await balances.locator('tbody tr').first().locator('td').evaluateAll(cells=>cells.map(cell=>cell.dataset.label)),['Product','Barcode','Opening stock','Stock in','Stock out','Closing stock']);
   const amounts=await balances.getByRole('row',{name:/Fixture A product/}).getByRole('cell').allTextContents();
   assert.deepEqual(amounts.slice(2),['9007199254740991','5','3','9007199254740993']);
   passed++;console.log('PASS standard As of Date shows verified opening, stock in, stock out and closing quantities');await page.close();
  }
  {
   const page=await fresh();await page.evaluate(()=>window.fixture.set({kind:'incomplete',balanceBatch:true}));
   await page.getByLabel('Stock report date',{exact:true}).fill('2026-11-05');
   await page.getByRole('button',{name:'Generate Report',exact:true}).click();
   const balances=page.getByRole('table',{name:'Stock at selected time'});
   const quiet=balances.getByRole('row',{name:/Canvas Court Sneaker/});
   const zero=balances.getByRole('row',{name:/Ribbed Crew Socks/});
   // The preceding sale belongs to the selected date and is applied once.
   await quiet.getByText('Recorded',{exact:false}).waitFor();
   assert.match(await quiet.getByRole('cell').last().innerText(),/^6\s+Recorded/);
   await zero.getByText('Recorded',{exact:false}).waitFor();
   assert.match(await zero.getByRole('cell').last().innerText(),/^0\s+Recorded/);
   await balances.getByRole('row',{name:/Everyday Cotton Tee/}).getByText('Unavailable',{exact:true}).waitFor();
   assert.equal(await balances.getByText('Added after the cutoff',{exact:true}).count(),0);
   const request=await page.evaluate(()=>window.fixture.balanceCalls.at(-1));
   assert.equal(request.branchId,'a');assert.equal(request.productIds.length,3);
   await page.getByRole('switch',{name:'Zero stock only'}).check();
   await zero.waitFor(); assert.equal(await quiet.count(),0);
   passed++;console.log('PASS As of Date fills quiet and zero balances per product, keeps unknown distinct, and excludes products created after the cutoff');await page.close();
  }
  {
   const page=await fresh();
   await page.evaluate(()=>window.fixture.set({movementReport:true,activity:true}));
   await page.getByLabel('From date').fill('2026-11-05');
   await page.getByLabel('To date').fill('2026-11-05');
   await page.getByRole('button',{name:'Generate Report',exact:true}).click();
   await page.getByRole('button',{name:'View movements',exact:true}).click();
   const table=page.getByRole('table',{name:'Verified movement records'});
   await table.getByRole('columnheader',{name:/^Before/}).or(table.locator('td[data-label^="Before"]:visible')).first().waitFor();
   await table.getByRole('columnheader',{name:/^After/}).or(table.locator('td[data-label^="After"]:visible')).first().waitFor();
   const values=await table.locator('tbody tr').evaluateAll(rows=>rows.map(row=>Array.from(row.cells).slice(-3).map(cell=>cell.textContent)));
   assert.deepEqual(values,[['+2','0','2'],['-2','2','0']]);
   const recorded=page.getByRole('table',{name:'Recorded stock movements by date'}).getByRole('row',{name:/SALE-1/});
   await recorded.waitFor();
   assert.deepEqual((await recorded.getByRole('cell').allTextContents()).slice(-4),['-1','—','—','SALE-1']);
   passed++;console.log('PASS Stock Movement shows verified before and after including zero, with missing legacy figures left blank');await page.close();
  }
  {
   const page=await fresh();await page.evaluate(()=>window.fixture.set({verification:true}));
   const panel=page.getByRole('region',{name:'Stock History Verification'});
   await panel.getByText('Verified',{exact:true}).waitFor();
   await panel.getByLabel(/Verification date/).fill('2026-11-05');
   await page.waitForFunction(()=>window.fixture.calls.at(-1)?.cutoff==='2026-11-05T15:59:59.9999999Z');
   await panel.getByText('Verified',{exact:true}).waitFor();
   assert.deepEqual(await page.evaluate(()=>window.fixture.calls.at(-1)),
    {branchId:'a',timeZone:'Asia/Brunei',cutoff:'2026-11-05T15:59:59.9999999Z',limit:1,verifiedOnly:true});
   await page.evaluate(()=>{window.fixture.deferNext();window.dispatchEvent(new Event('online'));});
   await page.waitForFunction(()=>window.fixture.pending.length===1);
   await page.evaluate(()=>window.fixture.set({kind:'incomplete'}));
   await panel.getByRole('combobox',{name:'Verification location'}).click();
   await page.getByRole('option',{name:'Fixture B',exact:true}).click();
   await panel.getByText('Waiting for verification',{exact:true}).waitFor();
   await page.evaluate(()=>window.fixture.resolve());
   assert.equal(await panel.getByText('Verified',{exact:true}).count(),0);
   assert.equal(await page.evaluate(()=>window.fixture.calls.at(-1).branchId),'b');
   await page.evaluate(()=>{window.fixture.set({kind:'complete'});window.dispatchEvent(new Event('online'));});
   await panel.getByText('Verified',{exact:true}).waitFor();
   assert.equal(await page.evaluate(()=>window.fixture.calls.at(-1).branchId),'b');
   passed++;console.log('PASS selected branch and date are automatically checked, prior scope is cleared, and reconnect retries');await page.close();
  }
  {
   const page=await fresh();await page.evaluate(()=>window.fixture.set({balanceBatch:true,savedOpening:true}));
   await page.getByLabel('Stock report date',{exact:true}).fill('2026-11-05');
   await page.getByRole('button',{name:'Generate Report',exact:true}).click();
   await page.getByRole('button',{name:'View balances at saved opening time'}).click();
   await page.getByText('Opening balance verified by physical count.',{exact:true}).waitFor();
   const table=page.getByRole('table',{name:'Stock at selected time'});
   await table.locator('td[data-label="Opening balance"]').first().waitFor();
   await table.getByRole('row',{name:/Stocked at opening/}).getByText('5',{exact:true}).waitFor();
   await table.getByRole('row',{name:/Zero at opening/}).getByText('0',{exact:true}).waitFor();
   const baseline='2026-11-05T03:35:00.3858070Z';
   assert.equal(await page.evaluate(()=>window.fixture.calls.at(-1).cutoff),baseline);
   await page.evaluate(()=>window.fixture.set({verification:true}));
   const panel=page.getByRole('region',{name:'Stock History Verification'});
   await panel.getByLabel(/Verification date/).fill('2026-11-05');
   await panel.getByText('Waiting for verification',{exact:true}).waitFor();
   await panel.locator('dt', {hasText:'Earlier verified cutoff'}).locator('..').locator('time[datetime="'+baseline+'"]').waitFor();
   await panel.locator('dt', {hasText:'Selected cutoff'}).locator('..').locator('time[datetime="2026-11-05T15:59:59.9999999Z"]').waitFor();
   assert.deepEqual(await page.evaluate(()=>window.fixture.calls.at(-1)),
    {branchId:'a',timeZone:'Asia/Brunei',cutoff:baseline,limit:1,verifiedOnly:true});
   assert.equal(await panel.getByText('Verified',{exact:true}).count(),0);
   passed++;console.log('PASS exact saved opening is independently rechecked beside a waiting later cutoff, with verified stocked and zero quantities');await page.close();
  }
  {
   const page=await fresh();
   await page.clock.install({time:new Date('2026-11-30T23:12:00Z')});
   await page.evaluate(()=>window.fixture.set({verification:true,kind:'incomplete',databaseClockSkewMs:120000}));
   const panel=page.getByRole('region',{name:'Stock History Verification'});
   await panel.getByText('Waiting for verification',{exact:true}).waitFor();
   const original=await page.evaluate(()=>window.fixture.calls[0]);
   assert.equal(original.verificationDate,'2026-12-01');
   const cutoff=await panel.locator('dt',{hasText:'Selected cutoff'}).locator('..').locator('time').getAttribute('datetime');
   assert.equal(Date.parse(original.cutoff)-Date.parse(cutoff),120000);
   await page.evaluate(()=>{
    Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});
    document.dispatchEvent(new Event('visibilitychange'));
    window.fixture.set({kind:'complete'});
   });
   await page.clock.fastForward(31000);
   assert.equal(await page.evaluate(()=>window.fixture.calls.length),1);
   await page.evaluate(()=>{
    Reflect.deleteProperty(document,'visibilityState');
    document.dispatchEvent(new Event('visibilitychange'));
   });
   await page.clock.fastForward(31000);
   await page.clock.runFor(500);
   await panel.getByText('Verified',{exact:true}).waitFor();
   assert.deepEqual(await page.evaluate(()=>window.fixture.calls[1]),
    {branchId:'a',timeZone:'Asia/Brunei',cutoff,limit:1,verifiedOnly:true});
   await page.clock.fastForward(61000);
   assert.equal(await page.evaluate(()=>window.fixture.calls.length),2);
   await panel.getByRole('button',{name:'Check again',exact:true}).click();
   await page.waitForFunction(()=>window.fixture.calls.length===3);
   assert.equal(await page.evaluate(()=>window.fixture.calls.at(-1).verificationDate),'2026-12-01');
   assert((await page.evaluate(()=>window.fixture.calls.at(-1).cutoff))>original.cutoff);
   passed++;console.log('PASS visible Web Management uses the database cutoff despite clock skew, rechecks the exact time and stops after verification');await page.close();
  }
  {
   const page=await fresh();
   await page.clock.install({time:new Date('2026-11-30T23:12:00Z')});
   await page.evaluate(()=>window.fixture.set({verification:true,kind:'incomplete'}));
   const panel=page.getByRole('region',{name:'Stock History Verification'});
   await panel.getByText('Waiting for verification',{exact:true}).waitFor();
   const cutoff=await panel.locator('dt',{hasText:'Selected cutoff'}).locator('..').locator('time').getAttribute('datetime');
   let reads=1;
   for(const interval of [30000,60000,120000,240000]){
    await page.clock.fastForward(interval-3000);
    assert.equal(await page.evaluate(()=>window.fixture.calls.length),reads);
    await page.clock.fastForward(4000);
    await page.clock.runFor(1000);
    await page.waitForFunction(count=>window.fixture.calls.length===count,++reads);
    await panel.getByText('Waiting for verification',{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>window.fixture.calls.at(-1).cutoff),cutoff);
   }
   await page.clock.fastForward(600000);
   assert.equal(await page.evaluate(()=>window.fixture.calls.length),reads);
   await page.evaluate(()=>window.dispatchEvent(new Event('online')));
   await page.waitForFunction(count=>window.fixture.calls.length===count,++reads);
   await panel.getByText('Waiting for verification',{exact:true}).waitFor();
   await page.clock.fastForward(31000);
   await page.clock.runFor(500);
   await page.waitForFunction(count=>window.fixture.calls.length===count,++reads);
   passed++;console.log('PASS Web Management backs off bounded retries at the same cutoff and resumes after reconnect');await page.close();
  }
  {
   const page=await fresh();await page.evaluate(()=>window.fixture.set({historicalValuation:true,costMargin:true}));
   const submit=page.getByRole('button',{name:'Generate Report',exact:true});
   await page.getByLabel('Stock report date',{exact:true}).fill('2026-11-05');await submit.click();
   const table=page.getByRole('table',{name:'Stock at selected time'});
   const stocked=table.getByRole('row',{name:/Opening stock item/});
   await stocked.getByText('1.2345',{exact:true}).waitFor();await stocked.getByText('9.8760',{exact:true}).waitFor();
   const zero=table.getByRole('row',{name:/Opening zero item/});
   await zero.getByText('Unavailable',{exact:true}).waitFor();
   assert.equal(await zero.getByText('0',{exact:true}).count(),2);
   await page.getByLabel('Stock report date',{exact:true}).fill('2026-11-06');await submit.click();
   await stocked.getByText('8',{exact:true}).waitFor();
   assert.equal(await stocked.getByText('Unavailable',{exact:true}).count(),2);
   await page.evaluate(()=>window.fixture.set({costMargin:false}));
   assert.equal(await table.getByRole('columnheader',{name:'Dated unit cost'}).count(),0);
   passed++;console.log('PASS historical valuation uses saved cutoff costs, preserves quantity and zero value, and hides costs after revocation');await page.close();
  }
  {
   const page=await fresh();await page.evaluate(()=>window.fixture.set({verification:true,kind:'incomplete',enrollmentCase:'retired',auditedCase:'needs_review'}));
   const opening=page.getByRole('region',{name:'Opening stocktake'});
   await opening.getByText(/Final upload proof is missing/).waitFor();
   await opening.getByText('90000000-0000-4000-8000-000000000002',{exact:true}).waitFor();
   assert.equal(await opening.getByRole('button',{name:'Start physical stocktake'}).count(),0);
   assert.equal(await page.getByRole('button',{name:'Record rollout opening',exact:true}).count(),0);
   await page.evaluate(()=>{window.fixture.set({auditedCase:'already_verified',stocktakeId:'90000000-0000-4000-8000-000000000003'});
     window.dispatchEvent(new Event('online'));});
   await opening.getByText(/Verified opening at/).waitFor();
   assert.equal(await opening.locator('time').getAttribute('datetime'),'2026-11-30T23:10:00.0000000Z');
   assert.equal(await opening.getByText(/Final upload proof is missing/).count(),0);
   assert.equal(await page.evaluate(()=>window.fixture.auditCalls.length),0);
   passed++;console.log('PASS Web shows scoped retired evidence and the single verified cutoff without stocktake write authority');await page.close();
  }
  {
   const page=await fresh();await page.evaluate(()=>window.fixture.set({stocktakeOnly:true,auditedCase:'needs_review'}));
   const panel=page.getByRole('region',{name:'Opening stocktake'});
   const start=panel.getByRole('button',{name:'Start physical stocktake'});
   await start.waitFor();assert(await start.isDisabled());
   await panel.getByLabel('Retired till evidence review').fill('The retired profiles have no final upload receipt.');
   await start.click();
   await panel.getByRole('button',{name:'Confirm uploads and open the count'}).click();
   const seal=panel.getByRole('button',{name:'Seal count for review'});
   await seal.waitFor();
   assert(await seal.isDisabled());
   await panel.getByLabel(/Canvas Court Sneaker/).fill('7');
   assert(await seal.isDisabled());
   await panel.getByLabel(/Ribbed Crew Socks/).fill('0');
   await page.evaluate(()=>{Object.defineProperty(navigator,'onLine',{configurable:true,get:()=>false});
     window.dispatchEvent(new Event('offline'));});
   await panel.getByText(/Reconnect to check the opening stocktake/).waitFor();
   assert(await seal.isDisabled());
   assert.equal(await panel.getByLabel(/Ribbed Crew Socks/).inputValue(),'0');
   await page.evaluate(()=>{Object.defineProperty(navigator,'onLine',{configurable:true,get:()=>true});
     window.dispatchEvent(new Event('online'));});
   await seal.click();
   await panel.getByText(/different authorized Administrator must sign in/).waitFor();
   assert.equal(await panel.getByRole('button',{name:'Read sealed count'}).count(),0);
   await page.evaluate(()=>window.fixture.set({epoch:2}));
   await panel.getByRole('button',{name:'Read sealed count'}).click();
   const reviewedZero=panel.getByRole('row',{name:/Ribbed Crew Socks/}).getByRole('cell',{name:'0',exact:true});
   await reviewedZero.waitFor();
   const publish=panel.getByRole('button',{name:'Publish verified opening'});
   assert(await publish.isDisabled());
   const reviewConfirmation=panel.getByRole('switch',{name:/independently reviewed/});
   await reviewConfirmation.click();
   assert.equal(await reviewConfirmation.getAttribute('aria-checked'),'true');
   await publish.click();
   await panel.getByText(/Verified opening at/).waitFor();
   const calls=await page.evaluate(()=>window.fixture.auditCalls);
   assert.deepEqual(calls.map(call=>call.action),['authorize','arm','seal','review','publish']);
   assert(calls.every(call=>call.branchId==='a'&&call.stocktakeId===calls[0].stocktakeId));
   assert.deepEqual(calls[2].counts.map(count=>count[1]),['7','0']);
   assert.equal(calls[2].cutoff,calls[4].cutoff);
   assert.equal(calls[4].retiredApprovalHash,'c'.repeat(64));
   assert.equal(await start.count(),0);
   passed++;console.log('PASS Windows stocktake view requires explicit zero, survives disconnect, and binds independent review to the original sealed count');await page.close();
  }
  {
   const expired='90000000-0000-4000-8000-000000000008';
   const page=await fresh();await page.evaluate(stocktakeId=>window.fixture.set({stocktakeOnly:true,auditedCase:'lease_ended',stocktakeId}),expired);
   const panel=page.getByRole('region',{name:'Opening stocktake'});
   const restart=panel.getByRole('button',{name:'Start a new approved stocktake'});
   await panel.getByText(/A new approved pause is required/).waitFor();
   assert.equal(await restart.count(),0);
   await page.evaluate(()=>{window.fixture.set({renewedWindow:true});window.dispatchEvent(new Event('online'));});
   await restart.waitFor();
   await panel.getByLabel('Retired till evidence review').fill('The retired profiles have no final upload receipt.');
   await restart.click();
   await panel.getByRole('button',{name:'Confirm uploads and open the count'}).waitFor();
   const calls=await page.evaluate(()=>window.fixture.auditCalls);
   assert.equal(calls.length,1);assert.equal(calls[0].action,'authorize');assert.notEqual(calls[0].stocktakeId,expired);
   passed++;console.log('PASS expired count requires a fresh approved window and uses a new attempt identity');await page.close();
  }
  for(const localAbsence of ['retained','unreadable']){
   const page=await fresh();await page.evaluate(result=>window.fixture.set({stocktakeOnly:true,auditedCase:'needs_review',localAbsence:result}),localAbsence);
   const panel=page.getByRole('region',{name:'Opening stocktake'});
   await panel.getByLabel('Retired till evidence review').fill('The retired profiles have no final upload receipt.');
   await panel.getByRole('button',{name:'Start physical stocktake'}).click();
   await panel.getByRole('alert').filter({hasText:localAbsence==='retained'?/already has a saved opening/:/action could not be confirmed/}).waitFor();
   assert.equal(await page.evaluate(()=>window.fixture.auditCalls.length),0);
   assert.equal(await panel.getByRole('button',{name:'Confirm uploads and open the count'}).count(),0);
   passed++;console.log('PASS local opening preflight remains on the review screen without a pause for '+localAbsence);await page.close();
  }
  {
   const page=await fresh();await page.evaluate(()=>window.fixture.set({verification:true,kind:'incomplete',enrollmentCase:'retired'}));
   const panel=page.getByRole('region',{name:'Stock History Verification'});
   const enroll=panel.getByRole('button',{name:'Enroll existing till',exact:true});
   await panel.getByText(/An earlier till registration has no verified final upload or handover/).waitFor();
   assert.equal(await enroll.count(),0);
   assert.equal(await panel.getByRole('button',{name:'Record rollout opening',exact:true}).count(),0);
   await page.evaluate(()=>{window.fixture.set({enrollmentCase:'waiting'});window.dispatchEvent(new Event('online'));});
   await enroll.waitFor();
   assert.equal(await page.evaluate(()=>window.fixture.enrollmentCalls.length),0);
   await enroll.click();
   await panel.getByText('Some tills still need to confirm their latest stock uploads.',{exact:true}).waitFor();
   await page.evaluate(()=>window.fixture.set({enrollmentCase:'ready'}));
   await enroll.click();
   await panel.getByText('Till enrolled. Verification can finish during the approved rollout window after the till confirms its uploads.',{exact:true}).waitFor();
   await panel.getByText('Waiting for verification',{exact:true}).waitFor();
   assert.deepEqual(await page.evaluate(()=>window.fixture.enrollmentCalls),['a','a']);
   assert.equal(await panel.getByText('Verified',{exact:true}).count(),0);
   await page.evaluate(()=>{window.fixture.set({enrollmentCase:'draining'});window.dispatchEvent(new Event('online'));});
   await panel.getByText('The tills are confirming their final uploads for the one-time opening.',{exact:true}).waitFor();
   assert.equal(await panel.getByRole('button',{name:'Record rollout opening',exact:true}).count(),0);
   await page.evaluate(()=>{window.fixture.set({enrollmentCase:'mismatch'});window.dispatchEvent(new Event('online'));});
   await panel.getByText(/The Windows till and online inventory had different quantities/).waitFor();
   assert.equal(await panel.getByText(/Verified database-reconciled opening at/).count(),0);
   assert.equal(await panel.getByRole('button',{name:'Record rollout opening',exact:true}).count(),0);
   await page.evaluate(()=>{window.fixture.set({enrollmentCase:'verified'});window.dispatchEvent(new Event('online'));});
   const opening=panel.getByText(/Verified database-reconciled opening at/);
   await opening.waitFor();
   assert.equal(await opening.locator('time').getAttribute('datetime'),'2026-11-30T23:10:00.0000000Z');
   await panel.getByText('Waiting for verification',{exact:true}).waitFor();
   assert.deepEqual(await page.evaluate(()=>window.fixture.enrollmentCalls),['a','a']);
   passed++;console.log('PASS Web Management shows automatic drain, inventory mismatch and the verified opening independently of later coverage');await page.close();
  }
  console.log('PASS '+passed+' actual mounted Stock report groups');
 }finally{await browser?.close();await server?.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
