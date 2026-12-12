import type {CallerProof} from './privileged-caller.server';
import type {StockHistoryPage,StockHistoryRequest,StockRolloutEnrollment,StockRolloutOpening,StockRolloutReadiness} from './stock-history-report';
import {STOCK_AUTOMATION_ACCEPTANCE_REVISION,STOCK_AUTOMATION_OBSERVATION_REVISION,isRecordedStockOpening} from './stock-history-report';
import {checkedStockHistoryPage,stockHistoryCostSchema,stockHistoryRequestSchema} from './stock-history-validation';
import {sameBranchId} from './branch-id';
import {stockDateTimeInput} from './stock-history-selection';
import {RELEASE_CHANNEL} from './release-channel';
import {z} from 'zod';
import {
 checkedStockHistoryMovementPage,stockHistoryMovementRequestSchema,
 type StockHistoryMovementPage,type StockHistoryMovementRequest,
} from './stock-history-movements';

function isMultiDayPeriod(start:string|undefined,cutoff:string,timeZone:string){
 if(!start)return false;
 const date=new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'});
 return date.format(new Date(start))!==date.format(new Date(cutoff));
}

export async function authorizeStockHistoryRead(proof:CallerProof,request:Pick<StockHistoryRequest,'branchId'|'closedShiftId'|'export'>){
 const {requireCallerScope}=await import('./privileged-caller.server');
 const {canCrossBranches}=await import('@/core/api/relay-policy.server');
 const scope=await requireCallerScope(proof,{permission:'can_view_inventory'});
 if(scope.kind==='terminal'||!scope.staffUserId)throw new Error('A current staff sign-in is required for historical stock.');
 const owner=scope.role==='admin'||scope.roleSlug==='admin';
 if(!owner&&scope.permissions['page:inventory']===false)throw new Error('Inventory permission is required.');
 if(request.export&&!owner&&(scope.permissions.can_export_reports!==true||scope.permissions['page:reports']===false))throw new Error('Report export permission is required.');
 if(request.closedShiftId&&!owner&&(scope.permissions.can_shift_closing_history_view!==true||scope.permissions['page:shifts']===false))throw new Error('Shift history permission is required for a saved closing cutoff.');
 if(!scope.storeId&&(scope.kind==='cashier'||scope.terminalId)&&(!scope.managementDevice||scope.managementMobileDevice))
  throw new Error('This terminal needs an assigned branch to read Stock History. Use an authorized Management PC to view multiple branch ledgers.');
 const branchId=request.branchId??scope.storeId;
 if(!branchId||((scope.storeId||!canCrossBranches(scope))&&(!scope.storeId||!sameBranchId(scope.storeId,branchId))))
  throw new Error('You can only read historical stock for your authorized branch.');
 return {scope,branchId};
}

const rolloutBranch=z.string().min(1).max(128);
const rolloutCutoff=z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{7}Z$/);
const rolloutOpening=z.discriminatedUnion('status',[
 z.object({status:z.literal('already_verified'),branchId:rolloutBranch,cutoff:rolloutCutoff}),
 z.object({status:z.literal('recorded'),branchId:rolloutBranch,cutoff:rolloutCutoff,productCount:z.number().int().min(0).max(10000)}),
 z.object({status:z.literal('waiting'),branchId:rolloutBranch,reasons:z.array(z.string().max(64)).min(1).max(10)}),
]);

async function authorizeStockRollout(proof:CallerProof,branch:string){
 if(RELEASE_CHANNEL!=='beta')throw new Error('Stock Report rollout is available on Beta.');
 const {scope,branchId}=await authorizeStockHistoryRead(proof,{branchId:branch});
 if(scope.role!=='admin'&&scope.roleSlug!=='admin')throw new Error('Stock history rollout requires an Administrator.');
 return {scope,branchId};
}

export async function readRetiredOpeningScope(proof: CallerProof, branch: string, requestUrl: string) {
 const {scope,branchId}=await authorizeStockRollout(proof,branch);
 const [{serviceRest},{supabaseConfig},{configuredRetiredOpeningWindow},{retiredOpeningScopeSchema}]=await Promise.all([
  import('@/core/api/pos-relay.server'),import('./external-supabase-config'),import('./stock-coverage-frontier.server'),
  import('./stocktake-retired-contract'),
 ]);
 const project=new URL(supabaseConfig().url).origin;
 const window=configuredRetiredOpeningWindow(branchId,project,requestUrl);
 if (!window || (scope.terminalId ? scope.terminalId!==window.terminalId ||
   proof.terminalToken!==scope.terminalId || !proof.deviceBindingProof : scope.kind!=='staff'))
  return retiredOpeningScopeSchema.parse({branchId,state:'not_available',retiredTerminalIds:[]});
 const response=await serviceRest('rpc/pos_stock_history_retired_opening_scope',{method:'POST',redirect:'error',body:JSON.stringify({
  p_subject:scope.staffUserId,p_terminal:scope.terminalId??null,p_project:project,p_branch:branchId,
 })});
 const raw=await response.text();
 if(!response.ok || new TextEncoder().encode(raw).length>8*1024*1024)
  throw new Error('The approved stocktake status could not be verified.');
 const status=retiredOpeningScopeSchema.refine(result=>result.branchId===branchId).parse(JSON.parse(raw));
 const now=Date.now();
 const open=now>=Date.parse(window.since) && now+300_000<=Date.parse(window.until);
 if(status.state==='needs_review' && !open) return {...status,state:'window_closed' as const};
 if(status.state==='lease_ended') {
  const activeRenewal=open && Date.parse(window.since)>Date.parse(status.previousApprovalSince);
  return {...status,canRestart:Boolean(scope.terminalId && activeRenewal)};
 }
 return status;
}

export async function readStockRolloutReadiness(proof:CallerProof,branch:string):Promise<StockRolloutReadiness>{
 const {scope,branchId}=await authorizeStockRollout(proof,branch);
 const [{serviceRest},{supabaseConfig,runtimeEnvValue}]=await Promise.all([
  import('@/core/api/pos-relay.server'),import('./external-supabase-config'),
 ]);
 const project=new URL(supabaseConfig().url).origin;
 const request={method:'POST',body:JSON.stringify({
  p_actor:scope.staffUserId,p_terminal:scope.terminalId??null,p_branch:branchId,p_project:project,
 })};
 const read=async(name:string)=>{
  const response=await serviceRest('rpc/'+name,request);
  return {response,payload:await response.json().catch(()=>null)};
 };
 let {response,payload}=await read('pos_stock_history_rollout_status');
 if(response.status===404&&payload?.code==='PGRST202'&&String(payload.message).includes('pos_stock_history_rollout_status'))
  ({response,payload}=await read('pos_stock_history_rollout_progress'));
 if(response.status===404&&payload?.code==='PGRST202'&&String(payload.message).includes('pos_stock_history_rollout_progress'))
  ({response,payload}=await read('pos_stock_history_rollout_readiness'));
 if(!response.ok){
  if(response.status===404&&payload?.code==='PGRST202')throw new Error('This database needs the reviewed Stock Report rollout upgrade.');
  throw new Error('The rollout writer evidence could not be checked.');
 }
 const result=z.object({branchId:rolloutBranch,writers:z.number().int().min(0).max(16),
  confirmed:z.number().int().min(0).max(16),reasons:z.array(z.string().max(64)).max(10),
  opening:z.discriminatedUnion('state',[
   z.object({state:z.literal('draining')}).strict(),
   z.object({state:z.literal('needs_reconciliation')}).strict(),
   z.object({state:z.literal('verified'),cutoff:rolloutCutoff,kind:z.enum(['database_reconciled','verified_opening'])}).strict(),
  ]).optional()}).parse(payload);
 if(!sameBranchId(result.branchId,branchId)||result.confirmed>result.writers)throw new Error('The rollout source returned invalid writer evidence.');
 if(runtimeEnvValue('POS_STOCK_HISTORY_FLEET_PROJECT')!==project)return result;
 const background=await read('pos_stock_history_automation_status');
 if(background.response.status===404&&background.payload?.code==='PGRST202')return result;
 if(!background.response.ok)return {...result,automationUnavailable:true};
 if(background.payload===null)return result;
 const ticks=z.string().regex(/^-?\d{1,20}$/).nullable();
 const {branchId: observedBranch,...automation}=z.object({branchId:rolloutBranch,checkedAt:rolloutCutoff,
  openingAt:rolloutCutoff.nullable(),openingGrade:z.enum(['recorded','verified']).nullable(),
  acceptedThroughTicks:ticks,verifiedAcceptedThroughTicks:ticks,lastVerifiedThroughTicks:ticks,reasons:z.array(z.string().max(64)).max(8),
 }).strict().parse(background.payload);
 if(observedBranch!==branchId)throw new Error('The background stock-history check returned a different location.');
 return {...result,automation};
}

export async function enrollExistingStockShop(proof:CallerProof,branch:string,requestUrl:string):Promise<StockRolloutEnrollment>{
 const {scope,branchId}=await authorizeStockRollout(proof,branch);
 if(scope.kind!=='staff'||scope.terminalId)throw new Error('Existing-shop enrollment requires a Web Management administrator.');
 const [{serviceRest},{supabaseConfig},{configuredStockPreopeningWriters}]=await Promise.all([
  import('@/core/api/pos-relay.server'),import('./external-supabase-config'),import('./stock-coverage-frontier.server'),
 ]);
 const project=new URL(supabaseConfig().url).origin;
 const writers=configuredStockPreopeningWriters(branchId,project,requestUrl);
 if(!writers)return{branchId,status:'waiting',reasons:['ROLLOUT_EXISTING_SHOP_NOT_CONFIGURED']};
 const actor={p_actor:scope.staffUserId,p_terminal:null,p_project:project,p_branch:branchId};
 async function enroll(name:string, parameters:Record<string,unknown>){
  const response=await serviceRest('rpc/'+name,{method:'POST',redirect:'error',body:JSON.stringify(parameters)});
  return{response,payload:await response.json().catch(()=>null)};
 }
 let {response,payload}=await enroll('pos_stock_history_enroll_rollout_shop',{...actor,p_writers:writers});
 if(writers.length===1&&response.status===404&&payload?.code==='PGRST202'&&String(payload.message).includes('pos_stock_history_enroll_rollout_shop'))
  ({response,payload}=await enroll('pos_stock_history_enroll_existing_shop',{...actor,p_writer:writers[0].terminalId,p_database:writers[0].databaseId}));
 if(!response.ok){
  if(response.status===404&&payload?.code==='PGRST202'&&/pos_stock_history_enroll_(?:existing|rollout)_shop/.test(String(payload.message)))
   return{branchId,status:'waiting',reasons:['SCHEMA_NOT_INSTALLED']};
  if(payload?.code==='55P03'||payload?.message==='STOCK_CUTOVER_ENROLLMENT_BUSY')
   throw new Error('A stock operation is in progress. Try enrollment again when it finishes.');
  if(payload?.message==='STOCK_CUTOVER_ROSTER_UNCONFIRMED')
   return{branchId,status:'waiting',reasons:['ROLLOUT_WRITER_ROSTER_UNCONFIRMED']};
  throw new Error('The shop could not be enrolled for Stock History.');
 }
 return z.discriminatedUnion('status',[
  z.object({branchId:z.literal(branchId),status:z.literal('enrolled')}).strict(),
  z.object({branchId:z.literal(branchId),status:z.literal('waiting'),reasons:z.array(z.string().max(64)).min(1).max(10)}).strict(),
 ]).parse(payload);
}

export async function recordStockRolloutOpening(proof:CallerProof,branch:string):Promise<StockRolloutOpening>{
 const {scope,branchId}=await authorizeStockRollout(proof,branch);
 const {serviceRest}=await import('@/core/api/pos-relay.server');
 const response=await serviceRest('rpc/pos_stock_history_initialize_rollout_opening',{method:'POST',body:JSON.stringify({
  p_actor:scope.staffUserId,p_terminal:scope.terminalId??null,p_branch:branchId,
 })});
 const payload=await response.json().catch(()=>null);
 if(!response.ok){
  if(response.status===404&&payload?.code==='PGRST202')throw new Error('This database needs the reviewed Stock Report rollout upgrade.');
  if(payload?.message==='STOCK_OPENING_SOURCE_CHANGED')throw new Error('Inventory changed while the opening was being read. Try again.');
  throw new Error('The rollout opening could not be recorded for this location.');
 }
 const result=rolloutOpening.parse(payload);
 if(!sameBranchId(result.branchId,branchId))throw new Error('The opening source returned a different location.');
 return result;
}

// The authorized report revision identifies the immutable baseline used for these rows.
export async function withSavedOpeningBasis(page: StockHistoryPage, read: (path: string, init: RequestInit) => Promise<Response>): Promise<StockHistoryPage> {
 if (page.status !== 'complete' || page.period || page.baselineAt !== page.cutoff) return page;
 const prefix = 'stock-history.v1:' + page.branchId + ':';
 if (!page.sourceRevision?.startsWith(prefix)) return page;
 const [cursor, generation, id] = page.sourceRevision.slice(prefix.length).split(':');
 const baseline = z.string().uuid().safeParse(id);
 if (!baseline.success || !/^\d+$/.test(cursor) || !/^\d+$/.test(generation)) return page;
 const params = new URLSearchParams({id: 'eq.' + baseline.data, select: 'id,store_id,cutoff_at_raw,verification_state,opening_kind', limit: '1'});
 const response = await read('stock_history_baselines?' + params, {redirect:'error', signal:AbortSignal.timeout(3000)}).catch(() => null);
 if (!response?.ok) return page;
 const basis = z.tuple([z.object({id:z.literal(baseline.data), store_id:z.literal(page.branchId), cutoff_at_raw:z.literal(page.cutoff),
  verification_state:z.literal('verified'), opening_kind:z.enum(['physical_count','system_snapshot'])})]).safeParse(await response.json().catch(() => null));
 return basis.success ? {...page, openingBasis:basis.data[0].opening_kind} : page;
}

/** A report read only; the service key never accepts a renderer ledger write. */
export async function readStockHistoryPage(proof:CallerProof,input:StockHistoryRequest):Promise<StockHistoryPage>{
 const request=stockHistoryRequestSchema.parse(input);
 const {scope,branchId}=await authorizeStockHistoryRead(proof,request);
 if(request.valuation&&scope.role!=='admin'&&scope.roleSlug!=='admin'&&scope.permissions.can_view_cost_margin!==true)
  throw new Error('Cost and margin permission is required for historical stock valuation.');
 const {serviceRest}=await import('@/core/api/pos-relay.server');
 const acceptancePinned=request.sourceRevision?.startsWith(STOCK_AUTOMATION_ACCEPTANCE_REVISION);
 const observationPinned=request.sourceRevision?.startsWith(STOCK_AUTOMATION_OBSERVATION_REVISION);
 const approvedProject=async()=>{
  if(RELEASE_CHANNEL!=='beta')return null;
  const {runtimeEnvValue,supabaseConfig}=await import('./external-supabase-config');
  const approved=runtimeEnvValue('POS_STOCK_HISTORY_FLEET_PROJECT');
  return approved&&approved===new URL(supabaseConfig().url).origin?approved:null;
 };
 const acceptedPage=async(cutoff:string):Promise<StockHistoryPage|null>=>{
  if(request.closedShiftId||request.valuation)return null;
  const approved=await approvedProject();
  if(!approved)return null;
  const rpc='pos_stock_history_automation_accepted_page';
  const response=await serviceRest('rpc/'+rpc,{method:'POST',redirect:'error',body:JSON.stringify({
   p_actor:scope.staffUserId,p_terminal:scope.terminalId??null,p_project:approved,p_branch:branchId,p_cutoff:cutoff,p_zone:request.timeZone,
   p_after:request.after??null,p_limit:request.limit??100,p_source_revision:request.sourceRevision??null,
   p_period_start:request.periodStart??null,p_export:request.export??false,
  })});
  const result=await response.json().catch(()=>null) as unknown;
  if(!response.ok){
   const error=result as {code?:string;message?:string}|null;
   if(response.status===404&&error?.code==='PGRST202'&&error.message?.includes(rpc))return null;
   if(error?.message==='STOCK_HISTORY_SOURCE_CHANGED')throw Object.assign(new Error('Stock history changed. Refresh the report before continuing.'),{code:'ESTOCK_HISTORY_SOURCE_CHANGED'});
   if(!acceptancePinned&&response.status>=500)return null;
   throw new Error('Verified stock history by database acceptance time could not be read.');
  }
  if(result===null)return null;
  const page=checkedStockHistoryPage(result,branchId);
  if(page.status!=='complete'||page.cutoff!==cutoff||page.timeZone!==request.timeZone||page.period?.start!==request.periodStart||
   page.coverage?.timeGrade!=='recorded'||!page.sourceRevision?.startsWith(STOCK_AUTOMATION_ACCEPTANCE_REVISION))
   throw new Error('The stock history returned unexpected database acceptance evidence.');
  return page;
 };
 if(acceptancePinned){
  const accepted=await acceptedPage(request.cutoff);
  if(accepted)return accepted;
  throw Object.assign(new Error('Stock history changed. Refresh the report before continuing.'),{code:'ESTOCK_HISTORY_SOURCE_CHANGED'});
 }
 const observedPage=async(cutoff:string):Promise<StockHistoryPage|{recordedOpeningAt:string}|null>=>{
  if(request.verifiedOnly||request.export||request.closedShiftId||request.periodStart||request.valuation)return null;
  const approved=await approvedProject();
  if(!approved)return null;
  const rpc='pos_stock_history_automation_observed_page';
  const response=await serviceRest('rpc/'+rpc,{method:'POST',redirect:'error',body:JSON.stringify({
   p_actor:scope.staffUserId,p_terminal:scope.terminalId??null,p_project:approved,p_branch:branchId,p_cutoff:cutoff,p_zone:request.timeZone,
   p_after:request.after??null,p_limit:Math.min(request.limit??100,100),p_source_revision:request.sourceRevision??null,
  })});
  const result=await response.json().catch(()=>null) as unknown;
  if(!response.ok){
   const error=result as {code?:string;message?:string}|null;
   if(response.status===404&&error?.code==='PGRST202'&&error.message?.includes(rpc))return null;
   if(error?.message==='STOCK_HISTORY_SOURCE_CHANGED')throw Object.assign(new Error('Stock history changed. Refresh the report before continuing.'),{code:'ESTOCK_HISTORY_SOURCE_CHANGED'});
   if(!observationPinned&&response.status>=500)return null;
   throw new Error('The recorded opening could not be read.');
  }
  if(result===null)return null;
  const metadata=z.object({recordedOpeningAt:rolloutCutoff}).strict().safeParse(result);
  if(metadata.success)return metadata.data;
  const page=checkedStockHistoryPage(result,branchId);
  if(!isRecordedStockOpening(page)||page.cutoff!==cutoff||page.timeZone!==request.timeZone)
   throw new Error('The recorded opening returned an unexpected location or time.');
  return page;
 };
 if(observationPinned){
  const observed=await observedPage(request.cutoff);
  if(observed&&'rows' in observed)return observed;
  throw Object.assign(new Error('Stock history changed. Refresh the report before continuing.'),{code:'ESTOCK_HISTORY_SOURCE_CHANGED'});
 }
 const readRecorded=async(cutoff=request.cutoff):Promise<StockHistoryPage|null>=>{
  const rpc='pos_stock_history_recorded_page';
  const response=await serviceRest('rpc/'+rpc,{method:'POST',body:JSON.stringify({
   p_actor:scope.staffUserId,p_terminal:scope.terminalId??null,p_branch:branchId,p_cutoff:cutoff,p_zone:request.timeZone,
   p_after:request.after??null,p_limit:request.limit??100,p_source_revision:request.sourceRevision??null,p_period_start:request.periodStart??null,
  })});
  const result=await response.json().catch(()=>undefined) as unknown;
  if(!response.ok){
   const error=result as {code?:string;message?:string}|undefined;
   if(response.status===404&&error?.code==='PGRST202'&&error.message?.includes(rpc))return null;
   if(error?.message==='STOCK_HISTORY_PERIOD_INVALID'&&isMultiDayPeriod(request.periodStart,request.cutoff,request.timeZone))return null;
   if(error?.message==='STOCK_HISTORY_SOURCE_CHANGED')throw Object.assign(new Error('Stock history changed. Refresh the report before continuing.'),{code:'ESTOCK_HISTORY_SOURCE_CHANGED'});
   if(response.status===401||response.status===403||error?.code==='42501')throw new Error('Your current account or terminal is not allowed to read this stock report.');
   throw new Error('The recorded stock history could not be verified.');
  }
  if(result===null)return null;
  const page=checkedStockHistoryPage(result,branchId);
  if(page.cutoff!==cutoff||page.period?.start!==request.periodStart||(!page.recordedThrough&&
     (page.coverage?.timeGrade!=='recorded'||page.coverage.balanceGrade!=='recorded_provisional')))
   throw new Error('The recorded stock history returned unexpected evidence.');
  return page;
 };
 const allowRecorded=!request.verifiedOnly&&!request.export&&!request.closedShiftId;
 if(allowRecorded&&request.sourceRevision?.startsWith('stock-history-recorded.v1:')){
  const page=await readRecorded();
  if(page)return page;
  throw Object.assign(new Error('Recorded stock history changed. Refresh the report before continuing.'),{code:'ESTOCK_HISTORY_SOURCE_CHANGED'});
 }
 const rpc=request.verificationDate?'pos_stock_history_verification_day':request.periodStart?'pos_stock_history_period_page':'pos_stock_history_page';
 const reportScope={p_actor:scope.staffUserId,p_terminal:scope.terminalId??null,p_branch:branchId,p_zone:request.timeZone};
 const reportArgs=request.verificationDate?{p_day:request.verificationDate}:{
  p_cutoff:request.cutoff,
  p_after:request.after??null,p_limit:request.limit??100,p_source_revision:request.sourceRevision??null,p_export:request.export??false,p_closed_shift:request.closedShiftId??null,
  ...(request.periodStart?{p_period_start:request.periodStart}:{}),
 };
 const response=await serviceRest('rpc/'+rpc,{method:'POST',body:JSON.stringify({...reportScope,...reportArgs})});
 if(!response.ok){
  const error=await response.json().catch(()=>null) as {code?:string;message?:string}|null;
  if(response.status===404&&error?.code==='PGRST202'&&error.message?.includes(rpc))return{
   status:'unavailable',reasons:['SCHEMA_NOT_INSTALLED'],cutoff:request.cutoff,timeZone:request.timeZone,branchId,rows:[],next:null,
  };
  if(error?.message==='STOCK_HISTORY_PERIOD_INVALID'&&isMultiDayPeriod(request.periodStart,request.cutoff,request.timeZone))return{
   status:'unavailable',reasons:['MULTI_DAY_SCHEMA_NOT_INSTALLED'],cutoff:request.cutoff,timeZone:request.timeZone,branchId,rows:[],next:null,
  };
  if(error?.message==='STOCK_HISTORY_RANGE_INVALID')throw new Error('The selected stock movement date range is invalid.');
  if(error?.message?.includes('STOCK_HISTORY_SOURCE_CHANGED'))throw Object.assign(new Error('Stock history changed. Refresh the report before continuing.'),{code:'ESTOCK_HISTORY_SOURCE_CHANGED'});
  if(error?.message?.includes('STOCK_HISTORY_SHIFT_UNAVAILABLE'))throw new Error('The selected shift is not closed or is outside this report branch.');
  if(error?.message?.includes('STOCK_HISTORY_ROW_OVERSIZED'))throw new Error('One historical product record is too large for a safe report page. Ask an administrator to review its saved description.');
  if(response.status===401||response.status===403||error?.code==='42501')throw new Error('Your current account or terminal is not allowed to read this stock report.');
  throw new Error(response.status>=500?'The company database did not answer the stock report. Try again shortly.':'The stock-history database structure or report needs review.');
 }
 let page=checkedStockHistoryPage(await response.json(),branchId);
 if(request.verificationDate){
  if(page.timeZone!==request.timeZone||stockDateTimeInput(new Date(page.cutoff),request.timeZone).slice(0,10)!==request.verificationDate)
   throw new Error('The verification returned an unexpected business date.');
 }else if(!request.closedShiftId&&page.cutoff!==request.cutoff)throw new Error('The stock report cutoff changed unexpectedly.');
 if(request.periodStart?(page.period?.start!==request.periodStart):page.period!==undefined)throw new Error('The stock report period changed unexpectedly.');
 if(!request.sourceRevision&&!request.after&&page.reasons.some(reason=>reason==='NO_VERIFIED_OPENING'||reason==='BEFORE_BASELINE')){
  const observed=await observedPage(page.cutoff);
  if(observed)return 'rows' in observed?observed:{...page,...observed};
 }
 if(page.status==='incomplete'&&!request.sourceRevision&&!request.after&&page.reasons.includes('INCOMPLETE_MOVEMENTS')){
  const accepted=await acceptedPage(page.cutoff);
  if(accepted)return accepted;
 }
 if(allowRecorded&&!request.sourceRevision&&!request.after&&page.status==='incomplete'&&
    page.reasons.includes('INCOMPLETE_MOVEMENTS')&&page.reasons.every(reason=>
     ['INCOMPLETE_MOVEMENTS','CLOCK_UNVERIFIED','BASELINE_PREHISTORY_CHANGED'].includes(reason)))
  return await readRecorded(page.cutoff)??page;
 page=await withSavedOpeningBasis(page,serviceRest);
 if(!request.valuation||page.status!=='complete'||page.baselineAt!==page.cutoff||!page.rows.length)return page;
 const rpcCosts='pos_stock_history_opening_costs';
 const productIds=new Set(page.rows.map(row=>row.productId));
 const costResponse=await serviceRest('rpc/'+rpcCosts,{method:'POST',redirect:'error',body:JSON.stringify({
  p_actor:scope.staffUserId,p_terminal:scope.terminalId??null,p_branch:branchId,p_cutoff:page.cutoff,p_products:[...productIds],
 })}).catch(()=>null);
 if(!costResponse||costResponse.status>=500)return {...page,valuationReadFailed:true};
 const costs=await costResponse.json().catch(()=>null) as unknown;
 if(!costResponse.ok){
  const error=costs as {code?:string;message?:string}|null;
  if(costResponse.status===404&&error?.code==='PGRST202'&&error.message?.includes(rpcCosts))return page;
  throw new Error('Dated stock costs could not be read for this location.');
 }
 const byProduct=new Map<string,{unitCost:string;stockCost:string}>();
 for(const {productId,unitCost,stockCost} of z.array(stockHistoryCostSchema).max(productIds.size).parse(costs)){
  if(!productIds.has(productId)||byProduct.has(productId))throw new Error('Dated costs do not match the selected stock report.');
  byProduct.set(productId,{unitCost,stockCost});
 }
 return checkedStockHistoryPage({...page,rows:page.rows.map(row=>({...row,...byProduct.get(row.productId)}))},branchId);
}

export async function readStockHistoryMovements(proof:CallerProof,input:StockHistoryMovementRequest):Promise<StockHistoryMovementPage>{
 const request=stockHistoryMovementRequestSchema.parse(input);
 const {scope,branchId}=await authorizeStockHistoryRead(proof,request);
 const {serviceRest}=await import('@/core/api/pos-relay.server');
 const rpc='pos_stock_history_movements_v1';
 const response=await serviceRest('rpc/'+rpc,{method:'POST',body:JSON.stringify({
  p_actor:scope.staffUserId,p_terminal:scope.terminalId??null,p_branch:branchId,p_product:request.productId,
  p_cutoff:request.cutoff,p_zone:request.timeZone,p_source_revision:request.sourceRevision,
  p_period_start:request.periodStart??null,p_closed_shift:request.closedShiftId??null,
  p_after_effective:request.after?.effectiveAt??null,p_after_id:request.after?.id??null,p_limit:request.limit??50,
 })});
 if(response.ok)return checkedStockHistoryMovementPage(await response.json(),request);
 const error=await response.json().catch(()=>null) as {code?:string;message?:string}|null;
 if(response.status===404&&error?.code==='PGRST202'&&error.message?.includes(rpc))return{
  branchId,productId:request.productId,cutoff:request.cutoff,timeZone:request.timeZone,sourceRevision:request.sourceRevision,
  ...(request.periodStart?{periodStart:request.periodStart}:{}),...(request.closedShiftId?{closedShiftId:request.closedShiftId}:{}),
  status:'unavailable',reasons:['SCHEMA_NOT_INSTALLED'],rows:[],next:null,
 };
 if(error?.message==='STOCK_HISTORY_RANGE_INVALID')throw new Error('The selected stock movement date range is invalid.');
 if(error?.message?.includes('STOCK_HISTORY_SOURCE_CHANGED'))throw Object.assign(new Error('Stock history changed. Refresh the report before continuing.'),{code:'ESTOCK_HISTORY_SOURCE_CHANGED'});
 if(response.status===401||response.status===403||error?.code==='42501')throw new Error('Your current account or terminal is not allowed to read these stock movements.');
 if(error?.message?.includes('STOCK_HISTORY_SHIFT_UNAVAILABLE'))throw new Error('The selected shift is not closed or is outside this report branch.');
 if(error?.message?.includes('STOCK_HISTORY_MOVEMENT_CURSOR_INVALID'))throw new Error('The movement page is no longer available. Open the report again.');
 throw new Error('The historical stock movements could not be verified.');
}
