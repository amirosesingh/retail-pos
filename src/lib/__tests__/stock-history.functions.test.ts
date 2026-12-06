import {beforeEach,describe,it,expect,vi} from 'vitest';
const {rest,verify,runtimeEnvValue,getRequest}=vi.hoisted(()=>({rest:vi.fn(),verify:vi.fn(),runtimeEnvValue:vi.fn(),getRequest:vi.fn()}));
vi.mock('@/core/api/pos-relay.server',()=>({serviceRest:rest,verifyRelayCaller:verify}));
vi.mock('../release-channel',()=>({RELEASE_CHANNEL:'beta'}));
vi.mock('../external-supabase-config',()=>({runtimeEnvValue,supabaseConfig:()=>({url:'https://beta.fixture'})}));
vi.mock('@tanstack/react-start/server',()=>({getRequest}));
vi.mock('@tanstack/react-start',()=>({createServerFn:()=>({validator:(parse:(value:unknown)=>unknown)=>({handler:(fn:(input:{data:unknown})=>unknown)=>async(input:{data:unknown})=>fn({data:parse(input.data)})})})}));
import {enrollExistingStockShopDirect,loadStockHistoryMovementsDirect,loadStockHistoryPageDirect} from '../stock-history.functions';
import {checkedStockHistoryPage} from '../stock-history-validation';
const terminal='10000000-0000-4000-8000-000000000001',product='20000000-0000-4000-8000-000000000001';
const request={cutoff:'2026-11-05T01:00:00.0000001Z',timeZone:'Asia/Brunei',branchId:'a'};
let row:Record<string,unknown>;
const complete=()=>({status:'complete',reasons:[],cutoff:request.cutoff,timeZone:'Asia/Brunei',branchId:'a',baselineAt:'2026-11-05T00:00:00.0000000Z',
 readAt:'2026-11-06T00:00:00.0000000Z',sourceRevision:'source-1',pendingCount:'0',restatable:true,rows:[{productId:product,locationId:'a',name:'鞋',sku:null,barcode:'0001',quantity:'9007199254740993',negative:false}],next:null});
beforeEach(()=>{
 vi.resetAllMocks();row={id:'00000000-0000-4000-8000-000000000111',user_id:'cashier',role:'staff',role_slug:'cashier',store_id:'a',is_active:true,permissions:{can_view_inventory:true}};
 verify.mockResolvedValue({kind:'cashier',staffUserId:'cashier',storeId:'a',terminalId:terminal,label:'Cashier'});
 rest.mockImplementation(async(path:string)=>path.startsWith('app_users?')?new Response(JSON.stringify([row]),{status:200}):new Response(JSON.stringify(complete()),{status:200}));
});
const call=(extra={})=>loadStockHistoryPageDirect({data:{terminalToken:terminal,deviceBindingProof:'a'.repeat(64),cashierToken:'signed',request:{...request,...extra}}});
const movementsRequest={...request,productId:product,sourceRevision:'source-1'};
const callMovements=(extra={})=>loadStockHistoryMovementsDirect({data:{terminalToken:terminal,deviceBindingProof:'a'.repeat(64),cashierToken:'signed',request:{...movementsRequest,...extra}}});
describe('actual stock-history function with existing current-account scope resolver',()=>{
 it('enrolls only the device approved for this Beta origin and branch through Web Management',async()=>{
  const route='https://relay.fixture/api/v1/pos/sync';
  getRequest.mockReturnValue(new Request(route));
  runtimeEnvValue.mockReturnValue(JSON.stringify({backendOrigin:'https://relay.fixture',projectOrigin:'https://beta.fixture',
   branchId:'a',terminalId:terminal,databaseId:product}));
  const enroll=(branchId='a')=>enrollExistingStockShopDirect({data:{sessionToken:'web-session',branchId}});
  const staff={kind:'staff',staffUserId:'cashier',storeId:'a',label:'Back office'};
  verify.mockResolvedValue(staff);
  await expect(enroll()).rejects.toThrow(/administrator/i);
  row={...row,role:'admin',role_slug:'admin'};
  await expect(enroll('b')).rejects.toThrow(/authorized branch/);
  verify.mockResolvedValue({...staff,terminalId:terminal});
  await expect(enroll()).rejects.toThrow(/Web Management/i);
  verify.mockResolvedValue(staff);
  getRequest.mockReturnValue(new Request('https://elsewhere.fixture/api/v1/pos/sync'));
  await expect(enroll()).resolves.toMatchObject({status:'waiting',reasons:['ROLLOUT_EXISTING_SHOP_NOT_CONFIGURED']});
  expect(rest.mock.calls.some(([path])=>path.startsWith('rpc/'))).toBe(false);
  getRequest.mockReturnValue(new Request(route));
  rest.mockImplementation(async(path:string)=>Response.json(path.startsWith('app_users?')?[row]:{branchId:'a',status:'enrolled'}));
  await expect(enroll()).resolves.toEqual({branchId:'a',status:'enrolled'});
  const [,init]=rest.mock.calls.find(([path])=>path==='rpc/pos_stock_history_enroll_rollout_shop')!;
  expect(init.redirect).toBe('error');
  expect(JSON.parse(init.body)).toEqual({p_actor:'cashier',p_terminal:null,p_project:'https://beta.fixture',p_branch:'a',
   p_writers:[{terminalId:terminal,databaseId:product}]});
 });
 it('uses the database time for today and keeps any recorded fallback at that exact instant',async()=>{
  const selected='2026-11-05T01:00:00.9876540Z';
  const recorded={...complete(),cutoff:selected,status:'incomplete',reasons:['WRITER_COVERAGE_UNKNOWN'],
   sourceRevision:'stock-history-recorded.v1:source',
   coverage:{acceptedLedger:'complete',writers:'unknown',balanceGrade:'recorded_provisional',timeGrade:'recorded'}};
  const incomplete={...recorded,reasons:['INCOMPLETE_MOVEMENTS'],rows:[],coverage:undefined};
  rest.mockImplementation(async(path:string)=>Response.json(path.startsWith('app_users?')?[row]:
   path==='rpc/pos_stock_history_recorded_page'?recorded:incomplete));
  const verification={verificationDate:'2026-11-05',limit:1};
  await expect(call(verification)).resolves.toMatchObject({cutoff:selected,status:'incomplete'});
  const sent=(rpc:string)=>JSON.parse(rest.mock.calls.find(([path])=>path===`rpc/${rpc}`)![1].body);
  expect(sent('pos_stock_history_verification_day')).toEqual({p_actor:'cashier',p_terminal:terminal,p_branch:'a',p_day:'2026-11-05',p_zone:'Asia/Brunei'});
  expect(sent('pos_stock_history_recorded_page').p_cutoff).toBe(selected);
  await expect(call({...verification,verificationDate:'2026-11-04'})).rejects.toThrow(/unexpected business date/);
  await expect(call({...verification,branchId:'b'})).rejects.toThrow(/authorized branch/);
  await expect(call({...verification,after:product})).rejects.toThrow(/point-in-time verification/);
 });
 it('reads a recorded-only timeline after strict history reports an unproved cutoff',async()=>{
  const recordedRevision='stock-history-recorded.v1:exact-source';
  const unavailable={...complete(),status:'incomplete',reasons:['INCOMPLETE_MOVEMENTS','CLOCK_UNVERIFIED'],rows:[]};
  const recorded={...complete(),status:'incomplete',reasons:['WRITER_COVERAGE_UNKNOWN'],sourceRevision:recordedRevision,
   coverage:{acceptedLedger:'complete',writers:'unknown',balanceGrade:'recorded_provisional',timeGrade:'recorded'}};
  rest.mockImplementation(async(path:string)=>Response.json(path.startsWith('app_users?')?[row]:
   path==='rpc/pos_stock_history_recorded_page'?recorded:unavailable));
  expect(await call()).toMatchObject(recorded);
  expect(rest.mock.calls.filter(([path])=>path.startsWith('rpc/')).map(([path])=>path)).toEqual(
   ['rpc/pos_stock_history_page','rpc/pos_stock_history_recorded_page']);
  rest.mockClear();
  expect(await call({sourceRevision:recordedRevision})).toMatchObject(recorded);
  expect(rest.mock.calls.filter(([path])=>path.startsWith('rpc/')).map(([path])=>path)).toEqual(['rpc/pos_stock_history_recorded_page']);
  rest.mockClear();
  expect(await call({verifiedOnly:true})).toMatchObject(unavailable);
  expect(rest.mock.calls.filter(([path])=>path.startsWith('rpc/')).map(([path])=>path)).toEqual(['rpc/pos_stock_history_page']);
  rest.mockClear();row={...row,role:'admin',role_slug:'admin'};
  expect(await call({export:true})).toMatchObject(unavailable);
  expect(rest.mock.calls.some(([path])=>path==='rpc/pos_stock_history_recorded_page')).toBe(false);
 });
 it('propagates secure proof and resolves current actor rather than trusting request identity',async()=>{
  expect(await call()).toMatchObject({status:'complete',rows:[{quantity:'9007199254740993'}]});
  expect(verify).toHaveBeenCalledWith({terminalToken:terminal,deviceBindingProof:'a'.repeat(64),cashierToken:'signed'});
  const sent=JSON.parse(rest.mock.calls.find(([path])=>path==='rpc/pos_stock_history_page')![1].body);
  expect(sent).toMatchObject({p_actor:'cashier',p_terminal:terminal,p_branch:'a',p_cutoff:request.cutoff});
 });
 it('requires cost permission and reads exact opening cost by returned product without changing quantity',async()=>{
  const amount={productId:product,unitCost:'1.2500',stockCost:'11258999068426241.2500'};
  const valuationPage={...complete(),baselineAt:request.cutoff};
  let costs:unknown=[amount];
  let costStatus=200;
  rest.mockImplementation(async(path:string)=>path==='rpc/pos_stock_history_opening_costs'
   ?Response.json(costs,{status:costStatus}):Response.json(path.startsWith('app_users?')?[row]:valuationPage));
  await expect(call({valuation:true})).rejects.toThrow(/cost and margin permission/i);
  expect(rest.mock.calls.some(([path])=>path.startsWith('rpc/'))).toBe(false);
  row={...row,permissions:{can_view_inventory:true,can_view_cost_margin:true}};
  await expect(call({valuation:true})).resolves.toMatchObject({rows:[{...amount,quantity:'9007199254740993'}]});
  const [,init]=rest.mock.calls.find(([path])=>path==='rpc/pos_stock_history_opening_costs')!;
  expect(JSON.parse(init.body)).toEqual({p_actor:'cashier',p_terminal:terminal,p_branch:'a',p_cutoff:request.cutoff,p_products:[product]});
  costs=[{...amount,productId:terminal}];
  await expect(call({valuation:true})).rejects.toThrow(/do not match/);
  costStatus=503;
  await expect(call({valuation:true})).resolves.toEqual({...valuationPage,valuationReadFailed:true});
  await expect(call()).resolves.toEqual(valuationPage);
 });
 it('rejects a bare activation before privileged report reads',async()=>{
  verify.mockResolvedValue({kind:'terminal',storeId:'a',terminalId:terminal,label:'Till'});
  await expect(call()).rejects.toThrow(/permission|staff sign-in/i);expect(rest.mock.calls.some(([p])=>p==='rpc/pos_stock_history_page')).toBe(false);
 });
 it('does not let an Administrator widen an Operations terminal branch',async()=>{
  row={...row,role:'admin',role_slug:'admin',store_id:null};
  await expect(call({branchId:'b'})).rejects.toThrow(/authorized branch/);expect(rest.mock.calls.some(([p])=>p==='rpc/pos_stock_history_page')).toBe(false);
 });
 it('does not treat case-distinct legacy branch codes as the same terminal assignment',async()=>{
  row={...row,role:'admin',role_slug:'admin',store_id:'A'};
  await expect(call({branchId:'A'})).rejects.toThrow(/different branch/);
  expect(rest.mock.calls.some(([path])=>path.startsWith('rpc/'))).toBe(false);
 });
 it('allows only existing unrestricted Management scope and pins an assigned manager',async()=>{
  row={...row,role:'manager',role_slug:'supervisor',store_id:null,permissions:{can_view_inventory:true,can_use_management_pc:true}};
  verify.mockResolvedValue({kind:'cashier',staffUserId:'cashier',storeId:null,terminalId:terminal,managementDevice:true,label:'Manager'});
  rest.mockImplementation(async(path:string)=>path.startsWith('app_users?')?new Response(JSON.stringify([row])):new Response(JSON.stringify({...complete(),branchId:'b',rows:[]})));
  expect(await call({branchId:'b'})).toMatchObject({branchId:'b'});
  row.store_id='a';await expect(call({branchId:'b'})).rejects.toThrow(/authorized branch/);
 });
 it('requires unassigned native sessions to use a Management PC and preserves a branch-assigned mobile',async()=>{
  row={...row,role:'admin',role_slug:'admin',store_id:null};
  const native={kind:'staff',staffUserId:'cashier',storeId:null,terminalId:terminal,label:'Manager'};
  verify.mockResolvedValue({...native,managementDevice:true,managementMobileDevice:true});
  await expect(call()).rejects.toThrow(/assigned branch/);
  verify.mockResolvedValue(native);
  await expect(call()).rejects.toThrow(/assigned branch/);
  verify.mockResolvedValue({kind:'cashier',staffUserId:'cashier',storeId:null,label:'Manager'});
  await expect(call()).rejects.toThrow(/assigned branch/);
  expect(rest.mock.calls.some(([path])=>path.startsWith('rpc/'))).toBe(false);
  verify.mockResolvedValue({...native,managementDevice:true,managementMobileDevice:true});
  row.store_id='a';
  await expect(call()).resolves.toMatchObject({branchId:'a'});
  await expect(call({branchId:'b'})).rejects.toThrow(/authorized branch/);
 });
 it('lets signed-in Web Management select one authorized branch without issuing a device replica',async()=>{
  row={...row,role:'admin',role_slug:'admin',store_id:null};
  verify.mockResolvedValue({kind:'staff',staffUserId:'cashier',storeId:null,label:'Web administrator'});
  const data={sessionToken:'web-session',request};
  const result=await loadStockHistoryPageDirect({data});
  expect(result).toMatchObject({branchId:'a',status:'complete'});
  const requestBody=JSON.parse(rest.mock.calls.find(([path])=>path==='rpc/pos_stock_history_page')![1].body);
  expect(requestBody).toMatchObject({p_branch:'a',p_terminal:null});
  await expect(loadStockHistoryPageDirect({data:{...data,request:{...request,branchIds:['a','b']}} as never})).rejects.toThrow();
 });
 it('rechecks actual disabled Management capability through the existing helper',async()=>{
  row={...row,role:'manager',role_slug:'supervisor',store_id:null,permissions:{can_view_inventory:true,can_use_management_pc:false}};
  verify.mockResolvedValue({kind:'cashier',staffUserId:'cashier',storeId:null,terminalId:terminal,managementDevice:true,label:'Manager'});
  await expect(call()).rejects.toThrow(/management computers/);expect(rest.mock.calls.some(([p])=>p==='rpc/pos_stock_history_page')).toBe(false);
 });
 it('requires current inventory and export permissions independently',async()=>{
  await expect(call({export:true})).rejects.toThrow(/export permission/);
  row.permissions={can_view_inventory:false};await expect(call()).rejects.toThrow(/permission/);
  expect(rest.mock.calls.some(([p])=>p==='rpc/pos_stock_history_page')).toBe(false);
 });
 it('rejects forged actor/role fields and invalid zone/cursor before verification',async()=>{
  await expect(loadStockHistoryPageDirect({data:{request,actorId:'admin'} as never})).rejects.toThrow();
  await expect(call({timeZone:'Not/AZone'})).rejects.toThrow();await expect(call({limit:501})).rejects.toThrow();
  expect(verify).not.toHaveBeenCalled();
 });
 it('distinguishes a missing upgrade from a failed database read without fabricating data',async()=>{
  rest.mockImplementation(async(path:string)=>path.startsWith('app_users?')?new Response(JSON.stringify([row])):new Response(JSON.stringify({code:'PGRST202',message:'pos_stock_history_page was not found'}),{status:404}));
  expect(await call()).toMatchObject({status:'unavailable',reasons:['SCHEMA_NOT_INSTALLED'],rows:[]});
  rest.mockImplementation(async(path:string)=>path.startsWith('app_users?')?new Response(JSON.stringify([row])):new Response('{}',{status:503}));
  await expect(call()).rejects.toThrow(/database did not answer/);
 });
 it('leaves a multi-day request unavailable on an older hosted reader while preserving one-day validation',async()=>{
  rest.mockImplementation(async(path:string)=>path.startsWith('app_users?')?Response.json([row]):
   Response.json({code:'P0001',message:'STOCK_HISTORY_PERIOD_INVALID'},{status:400}));
  await expect(call({periodStart:'2026-11-03T16:00:00.0000000Z'})).resolves.toMatchObject({
   status:'unavailable',reasons:['MULTI_DAY_SCHEMA_NOT_INSTALLED'],cutoff:request.cutoff,rows:[],
  });
  await expect(call({periodStart:'2026-11-04T16:00:00.0000000Z'})).rejects.toThrow('needs review');
 });
 it('uses the server-resolved saved shift cutoff and rejects an unexpected ordinary cutoff',async()=>{
  row.permissions={can_view_inventory:true,can_shift_closing_history_view:true};
  const shifted={...complete(),cutoff:'2026-11-05T02:00:00.0000000Z'};
  rest.mockImplementation(async(path:string)=>path.startsWith('app_users?')?new Response(JSON.stringify([row])):new Response(JSON.stringify(shifted)));
  expect(await call({closedShiftId:product})).toMatchObject({cutoff:shifted.cutoff});await expect(call()).rejects.toThrow(/cutoff changed/);
 });
 it('accepts the authorized database cutoff only for the requested point verification day',async()=>{
  const verification={verificationDate:'2026-11-05',limit:1,verifiedOnly:true};
  const selected={...complete(),cutoff:'2026-11-05T01:00:00.9876540Z'};
  rest.mockImplementation(async(path:string)=>Response.json(path.startsWith('app_users?')?[row]:selected));
  expect(await call(verification)).toMatchObject({cutoff:selected.cutoff});
  const sent=JSON.parse(rest.mock.calls.find(([path])=>path==='rpc/pos_stock_history_verification_day')![1].body);
  expect(sent).toEqual({p_actor:'cashier',p_terminal:terminal,p_branch:'a',p_day:'2026-11-05',p_zone:'Asia/Brunei'});
  await expect(call({...verification,verificationDate:'2026-11-04'})).rejects.toThrow(/unexpected business date/);
  await expect(call({...verification,branchId:'b'})).rejects.toThrow(/authorized branch/);
  await expect(call({...verification,after:product})).rejects.toThrow(/point-in-time verification/);
 });
 it('rejects response scope, precision, cursor and false completeness inconsistencies',()=>{
  for(const value of [{...complete(),pendingCount:'1'},{...complete(),sourceRevision:null},{...complete(),baselineAt:null},
   {...complete(),rows:[{...complete().rows[0],locationId:'b'}]},
   {...complete(),rows:[{...complete().rows[0],quantity:'1.5'}]},
   {...complete(),rows:[{...complete().rows[0],negative:true}]},
   {...complete(),next:'20000000-0000-4000-8000-000000000099'}])expect(()=>checkedStockHistoryPage(value,'a')).toThrow();
 });
 it('uses the same current branch and signed-in authority for bounded movement details',async()=>{
  const movement={id:product,effectiveAt:request.cutoff,recordedAt:request.cutoff,kind:'stock',delta:'9007199254740993'};
  const details={...movementsRequest,status:'complete',reasons:[],baselineAt:'2026-11-05T00:00:00.0000000Z',rows:[movement],next:null};
  rest.mockImplementation(async(path:string)=>new Response(JSON.stringify(path.startsWith('app_users?')?[row]:details)));
  expect(await callMovements()).toEqual(details);
  const sent=JSON.parse(rest.mock.calls.find(([path])=>path==='rpc/pos_stock_history_movements_v1')![1].body);
  expect(sent).toMatchObject({p_actor:'cashier',p_terminal:terminal,p_branch:'a',p_product:product,p_cutoff:request.cutoff,p_source_revision:'source-1',p_limit:50});
  await expect(callMovements({branchId:'b'})).rejects.toThrow(/authorized branch/);
  await expect(callMovements({closedShiftId:product})).rejects.toThrow(/shift history permission/i);
  expect(rest.mock.calls.filter(([path])=>path==='rpc/pos_stock_history_movements_v1')).toHaveLength(1);
 });
 it('returns an unavailable movement page only when the specific upgrade function is absent',async()=>{
  rest.mockImplementation(async(path:string)=>path.startsWith('app_users?')?new Response(JSON.stringify([row])):
   new Response(JSON.stringify({code:'PGRST202',message:'pos_stock_history_movements_v1 not found'}),{status:404}));
  expect(await callMovements()).toEqual({...movementsRequest,status:'unavailable',reasons:['SCHEMA_NOT_INSTALLED'],rows:[],next:null});
  rest.mockImplementation(async(path:string)=>path.startsWith('app_users?')?new Response(JSON.stringify([row])):
   new Response(JSON.stringify({message:'STOCK_HISTORY_SOURCE_CHANGED'}),{status:400}));
  await expect(callMovements()).rejects.toMatchObject({code:'ESTOCK_HISTORY_SOURCE_CHANGED'});
 });
});
