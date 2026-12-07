import{createRequire}from'node:module';
import{createHash,generateKeyPairSync,sign}from'node:crypto';
import{afterEach,beforeEach,describe,it,expect,vi}from'vitest';
import{stockCoverageFrontierJson}from'../../../electron/shared/stock-coverage-frontier.mjs';
const require=createRequire(import.meta.url),{CloudClient}=require('../../../electron/sync/cloud-client.cjs'),protocol=require('../../../electron/security/stock-event-author-protocol.cjs');
const terminalId='11111111-1111-4111-8111-111111111111',author='22222222-2222-4222-8222-222222222222',key='33333333-3333-4333-8333-333333333333',challenge='44444444-4444-4444-8444-444444444444';
const pair=generateKeyPairSync('ed25519'),tick=()=>new Promise(resolve=>setTimeout(resolve,0));
const challengeInput=()=>({branchId:'a',terminalId,challengeId:challenge,authorId:author,keyId:key});
function acceptance(){
 const frontierJson=stockCoverageFrontierJson({version:1,projectOrigin:'https://project.test',branchId:'a',terminalId,authorId:author,databaseId:'55555555-5555-4555-8555-555555555555',
  challengeId:challenge,nonce:'A'.repeat(43),cohortHash:'a'.repeat(64),writerRevision:'stock-history-source.v1',sourceSequence:'0',sourceRoot:null,sourceGeneration:'b'.repeat(64),gapHash:'c'.repeat(64),
  pending:{business:'0',metadata:'0',unsigned:'0',unknown:'0'},observedAt:'2026-11-06T00:00:00.1234567Z'});
 const fields={version:1,algorithm:'Ed25519',keyId:key,projectOrigin:'https://project.test',terminalId,authorId:author,subject:'cashier',branchId:'a',challengeId:challenge,
  frontierHash:createHash('sha256').update(frontierJson).digest('hex')};
 return{branchId:'a',terminalId,frontierJson,proofJson:JSON.stringify({...fields,signature:sign(null,Buffer.from(protocol.stockCoverageFrontierMessage(fields)),pair.privateKey).toString('base64url')})};
}
type RequestBody = Record<string, unknown> & { sqlServerScopedHistory?: { action?: string } };
type Pending = { body: RequestBody; resolve: (value: Response) => void };
let pending: Pending[];
beforeEach(()=>{pending=[];vi.stubGlobal('fetch',vi.fn((_url:unknown,options:RequestInit)=>new Promise(resolve=>pending.push({body:JSON.parse(String(options.body)),resolve}))));});
afterEach(()=>vi.unstubAllGlobals());
function fixture(){const terminal={tokenId:terminalId,branchId:'a',locationId:'a',deviceUse:'operations',deviceBindingProof:'a'.repeat(64)},manager={pool:{},profile:{id:'profile',host:'SQL',database:'fixture'}};
 const backend={value:'https://pos.test'},client=new CloudClient({configStore:{get:()=>backend.value},terminalStore:{read:()=>terminal},connectionManager:manager,financialBasisContext:()=>({branchId:'a',projectOrigin:'https://project.test'})});
 return{client,terminal,manager,backend};}
const respond=(index:number,value:unknown={})=>{
 const {body,resolve}=pending[index]!;
 const action=body.sqlServerScopedHistory?.action;
 const scope={"X-POS-Scoped-History-Transport":"1"};
 const headers=action==="feed"?{...scope,"X-POS-Feed-Projection":"1","X-POS-Feed-Continue":"0"}:action==="counts"?scope:undefined;
 resolve(Response.json(value,{headers}));
};
describe('original frontier metadata on the existing serialized data lane',()=>{
 it('accepts preopening scope only from the currently configured hosted project and device',async()=>{
  const {client}=fixture();
  const input={branchId:'a',terminalId};
  const scoped=(projectOrigin:string)=>({ok:true,version:1,...input,preopening:{projectOrigin,databaseId:challenge}});
  const first=client.stockPreopeningScope(input);
  expect(pending[0]?.body).toMatchObject({sqlServerStockFrontier:{action:'preopening-scope',...input},deviceBindingProof:'a'.repeat(64)});
  respond(0,scoped('https://project.test'));
  await expect(first).resolves.toEqual({databaseId:challenge});
  const second=client.stockPreopeningScope(input);
  await tick();
  respond(1,scoped('https://other.test'));
  await expect(second).rejects.toMatchObject({code:'ESTOCK_HISTORY_CONTEXT_CHANGED'});
 });
 it('binds automatic discovery to the physical database and rejects rollout flags on a readiness-only response',async()=>{
  const {client,manager}=fixture();
  const query=vi.fn().mockResolvedValue({recordset:[{database_guid:challenge}]});
  class Request { query=query; }
  Object.assign(manager,{sql:()=>({Request})});
  const input={branchId:'a',terminalId,discoverLocation:true};
  const scope={ok:true,version:1,branchId:'a',terminalId};
  const observed={projectOrigin:'https://project.test',databaseId:challenge,observationOnly:true};
  async function discover(preopening:object){
   const index=pending.length;
   const result=client.stockPreopeningScope(input);
   await tick();
   expect(pending[index]?.body.sqlServerStockFrontier).not.toHaveProperty('databaseId');
   respond(index,{...scope,preopening:null});
   await tick();
   expect(pending[index+1]?.body.sqlServerStockFrontier).toMatchObject({action:'preopening-scope',databaseId:challenge});
   respond(index+1,{...scope,preopening});
   return result;
  }
  await expect(discover(observed)).resolves.toEqual({databaseId:challenge,observationOnly:true});
  expect(query).toHaveBeenCalledWith(expect.stringContaining('database_id=DB_ID()'));
  await expect(discover({...observed,automaticRollout:true})).rejects.toMatchObject({code:'ESTOCK_FRONTIER_ACK_UNCONFIRMED'});
  await expect(discover({...observed,databaseId:key})).rejects.toMatchObject({code:'ESTOCK_HISTORY_CONTEXT_CHANGED'});
  const legacy=client.stockPreopeningScope(input);
  await tick();
  respond(6,{...scope,preopening:{projectOrigin:observed.projectOrigin,databaseId:challenge,automaticRollout:true}});
  await expect(legacy).resolves.toEqual({databaseId:challenge,automaticRollout:true});
  expect(query).toHaveBeenCalledTimes(3);
 });
 it('gives bounded frontier metadata an upload turn between existing downloads without overlap',async()=>{
  const{client}=fixture(),first=client.counts({branchId:'a'}),download=client.pullBatch({branchId:'a',cursor:0,limit:10}),frontier=client.requestStockFrontierChallenge(challengeInput());
  expect(pending).toHaveLength(1);
  expect(pending[0]!.body).toHaveProperty('sqlServerScopedHistory.action','counts');
  respond(0,[]);await first;await tick();expect(pending[1]!.body).toHaveProperty('sqlServerStockFrontier.action','challenge');
  respond(1);await frontier;await tick();expect(pending[2]!.body).toHaveProperty('sqlServerScopedHistory.action','feed');
  respond(2,[]);await download;
 });
 it('retains exact frontier/proof bytes through queueing and lost-response retries',async()=>{
  const{client}=fixture(),input=acceptance(),first=client.counts({branchId:'a'}),accepted=client.acceptStockFrontier(input),original=structuredClone(input);
  input.frontierJson='mutated';respond(0,[]);await first;await tick();expect(pending[1]!.body.sqlServerStockFrontier).toMatchObject(original);respond(1);await accepted;
  const retry=client.acceptStockFrontier(original);await tick();expect(pending[2]!.body).toEqual(pending[1]!.body);respond(2);await retry;
 });
 it.each(['branch','terminal','hash','extra'])('refuses substituted %s before a network request',mode=>{
  const{client}=fixture(),input:Record<string,unknown>=acceptance();if(mode==='branch')input.branchId='A';if(mode==='terminal')input.terminalId=author;
  if(mode==='hash')input.frontierJson=String(input.frontierJson).replace('"business":"0"','"business":"1"');if(mode==='extra')input.authorVerified=true;
  expect(()=>client.acceptStockFrontier(input)).toThrow();expect(pending).toHaveLength(0);
 });
 it('rejects an old queued observation after a SQL profile change without sending it',async()=>{
  const f=fixture(),first=f.client.counts({branchId:'a'}).catch((error:unknown)=>error),next=f.client.requestStockFrontierChallenge(challengeInput()).catch((error:unknown)=>error);
  f.manager.profile.database='changed';respond(0,[]);expect(await first).toMatchObject({code:'ESYNC_REQUEST_CONTEXT_CHANGED'});expect(await next).toMatchObject({code:'ESYNC_REQUEST_CONTEXT_CHANGED'});expect(pending).toHaveLength(1);
 });
});
