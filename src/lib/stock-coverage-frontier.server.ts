import{serviceRest}from'@/core/api/pos-relay.server';
import{runtimeEnvValue,supabaseConfig}from'./external-supabase-config';
import{canonicalBranchId}from'./branch-id';
import{RELEASE_CHANNEL}from'./release-channel';
import{stockInstant}from'./stock-as-of';
import type{VerifiedTerminalDescriptor}from'./terminal-binding.server';
import{ShiftAuthorError,createStockEventVerificationRequest}from'./shift-author-verification.server';
import{verifyStockCoverageFrontier}from'./stock-coverage-frontier-verification.server';
type Base={version:1;branchId:string;terminalId:string};
export type StockCoverageFrontierOperation=Base&({action:'preopening-scope';databaseId?:string}|{action:'challenge';challengeId:string;authorId:string;keyId:string}|{action:'accept';frontierJson:string;proofJson:string});
const encoder=new TextEncoder(),fail=(code='ESTOCK_FRONTIER_UNCONFIRMED',status=503):never=>{throw new ShiftAuthorError(code,'Stock writer coverage remains unconfirmed.',status);};

const writerId=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
type RolloutWriter={terminalId:string;databaseId:string};

function configuredRollout(branchId:string,projectOrigin:string,requestUrl:string|undefined,windowVariable?:string){
 if(RELEASE_CHANNEL!=='beta'||!requestUrl)return null;
 const raw=runtimeEnvValue(windowVariable??'POS_STOCK_HISTORY_PREOPENING_TILL');
 if(!raw||encoder.encode(raw).length>4096)return null;
 try{
  const origin=new URL(requestUrl).origin,configured=JSON.parse(raw);
  if(!origin.startsWith('https://')||!configured||configured.backendOrigin!==origin||
     configured.projectOrigin!==projectOrigin||configured.branchId!==branchId)return null;
  const windowFields=windowVariable?2:0;
  const legacy=!Object.hasOwn(configured,'writers');
  if(Object.keys(configured).length!==(legacy?5:4)+windowFields)return null;
  const writers:RolloutWriter[]=legacy?[{terminalId:configured.terminalId,databaseId:configured.databaseId}]:configured.writers;
  if(!Array.isArray(writers)||writers.length<1||writers.length>16||writers.some(writer=>!writer||
     Object.keys(writer).length!==2||typeof writer.terminalId!=='string'||!writerId.test(writer.terminalId)||
     typeof writer.databaseId!=='string'||!writerId.test(writer.databaseId))||
     new Set(writers.map(writer=>writer.terminalId)).size!==writers.length||
     new Set(writers.map(writer=>writer.databaseId)).size!==writers.length)return null;
  const sorted=[...writers].sort((a,b)=>a.terminalId<b.terminalId?-1:1);
  if(windowVariable){
   if(typeof configured.since!=='string'||typeof configured.until!=='string')return null;
   const duration=stockInstant(configured.until)-stockInstant(configured.since);
   if(duration<3_000_000_000n||duration>864_000_000_000n)return null;
  }
  return {writers:sorted,since:configured.since as string|undefined,until:configured.until as string|undefined};
 }catch{return null;}
}

export function configuredStockPreopeningWriters(branchId:string,projectOrigin:string,requestUrl?:string){
 return configuredRollout(branchId,projectOrigin,requestUrl)?.writers??null;
}

export function configuredStockPreopeningTill(branchId:string,projectOrigin:string,requestUrl?:string){
 const writers=configuredStockPreopeningWriters(branchId,projectOrigin,requestUrl);
 return writers?.length===1?writers[0]:null;
}

function configuredWriterWindow(branchId:string, projectOrigin:string, requestUrl:string|undefined, variable:string) {
 const writers=configuredStockPreopeningWriters(branchId,projectOrigin,requestUrl);
 const window=configuredRollout(branchId,projectOrigin,requestUrl,variable);
 if(!writers||!window?.since||!window.until||writers.length!==window.writers.length||writers.some((writer,i)=>
    writer.terminalId!==window.writers[i].terminalId||writer.databaseId!==window.writers[i].databaseId))return null;
 return {...writers[0],writers,since:window.since,until:window.until};
}

export function configuredStockRolloutWindow(branchId:string, projectOrigin:string, requestUrl?:string) {
 return configuredWriterWindow(branchId,projectOrigin,requestUrl,'POS_STOCK_HISTORY_AUTOMATIC_ROLLOUT_WINDOW');
}

export function configuredRetiredOpeningWindow(branchId:string, projectOrigin:string, requestUrl?:string) {
 const window=configuredWriterWindow(branchId,projectOrigin,requestUrl,'POS_STOCK_HISTORY_RETIRED_OPENING_WINDOW');
 return window?.writers.length===1?window:null;
}

async function currentStockLocation(branchId: string): Promise<boolean> {
 const query = new URLSearchParams({
  id: 'eq.' + branchId,
  is_active: 'eq.true',
  archived_at: 'is.null',
  deleted_at: 'is.null',
  select: 'id',
  limit: '1',
 });
 const response = await serviceRest('stores?' + query);
 if (!response.ok) return fail('ESTOCK_FRONTIER_UNAVAILABLE');
 const matches: unknown = await response.json();
 if (!Array.isArray(matches) || matches.length > 1 || matches.some(row => row?.id !== branchId))
  return fail('ESTOCK_FRONTIER_UNAVAILABLE');
 return matches.length === 1;
}

/** Verified native sync lane only. No opening/stock/financial acknowledgement. */
export async function stockCoverageFrontierOperation(input:StockCoverageFrontierOperation,terminal:VerifiedTerminalDescriptor,requestUrl?:string){
 if(terminal.platform!=='pc'||terminal.mode!=='operations'||!terminal.branchId||input.terminalId!==terminal.id||
  canonicalBranchId(input.branchId)!==canonicalBranchId(terminal.branchId))return fail('SYNC_BRANCH_FORBIDDEN',403);
 const project=new URL(supabaseConfig().url).origin;let endpoint:string,parameters:Record<string,unknown>,challengeId:string,frontierHash:string|undefined,pending:Record<string,string>|undefined;
 if(input.version!==1||!['challenge','accept','preopening-scope'].includes(input.action)||encoder.encode(JSON.stringify(input)).length>20480)return fail('ESTOCK_FRONTIER_INVALID',400);
 if(input.action==='preopening-scope'){
  if(input.branchId!==terminal.branchId)return fail('SYNC_BRANCH_FORBIDDEN',403);
  const approved=configuredStockPreopeningWriters(input.branchId,project,requestUrl)?.find(writer=>writer.terminalId===input.terminalId);
  const window=configuredStockRolloutWindow(input.branchId,project,requestUrl);
  const preopening=approved?{projectOrigin:project,databaseId:approved.databaseId,
   ...(window?{automaticRollout:true,...(window.writers.length>1?{coordinatedRollout:true,
    rolloutCoordinator:window.terminalId===input.terminalId}:{})}:{})}:null;
  const discover = !preopening && RELEASE_CHANNEL === 'beta' && input.databaseId && writerId.test(input.databaseId);
  const observed = discover && await currentStockLocation(input.branchId)
   ? {projectOrigin:project,databaseId:input.databaseId,observationOnly:true as const} : null;
  return{ok:true,version:1,branchId:input.branchId,terminalId:terminal.id,preopening:preopening??observed};
 }
 if(input.action==='challenge'){
  challengeId=input.challengeId;endpoint='pos_stock_history_frontier_challenge';
  parameters={p_id:challengeId,p_project:project,p_branch:input.branchId,p_terminal:terminal.id,p_author:input.authorId,p_key:input.keyId};
 }else{
  let proof:unknown;try{proof=JSON.parse(input.proofJson);}catch{return fail('ESTOCK_AUTHOR_INVALID',403);}
  const checked=await verifyStockCoverageFrontier({frontierJson:input.frontierJson,proof,terminal,branchId:input.branchId},createStockEventVerificationRequest());
  challengeId=checked.frontier.challengeId;frontierHash=checked.proof.frontierHash;pending=checked.frontier.pending;endpoint='pos_stock_history_accept_frontier';
  parameters={p_project:project,p_branch:input.branchId,p_terminal:terminal.id,p_frontier_json:input.frontierJson,p_proof_json:input.proofJson,p_author_verified:true};
 }
 let response:Response;try{response=await serviceRest('rpc/'+endpoint,{method:'POST',body:JSON.stringify(parameters)});}catch{return fail('ESTOCK_FRONTIER_UNAVAILABLE');}
 const raw=await response.text();if(encoder.encode(raw).length>8192)return fail();
 let result:Record<string,unknown>;try{result=JSON.parse(raw);}catch{return fail();}
 if(!response.ok){
  const allowed=['STOCK_FRONTIER_CHALLENGE_STALE','STOCK_FRONTIER_REPLAY_CONFLICT','STOCK_FRONTIER_CHALLENGE_CONFLICT','STOCK_FRONTIER_CHALLENGE_INVALID','STOCK_FRONTIER_IDENTITY_INVALID'];
  return fail(typeof result?.message==='string'&&allowed.includes(result.message)?result.message:'ESTOCK_FRONTIER_UNAVAILABLE',response.status>=500?503:409);
 }
 if(!result||typeof result!=='object'||Array.isArray(result)||result.challengeId!==challengeId)return fail();
 if(input.action==='challenge'){
  if(typeof result.nonce!=='string'||!/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(result.nonce)||typeof result.cohortHash!=='string'||!/^[a-f0-9]{64}$/.test(result.cohortHash))return fail();
  try{if(stockInstant(String(result.expiresAt))<=stockInstant(String(result.issuedAt))||stockInstant(String(result.expiresAt))-stockInstant(String(result.issuedAt))>3000000000n)return fail();}catch{return fail();}
 }else{
  if(result.frontierHash!==frontierHash||!['accepted','unconfirmed'].includes(String(result.state))||result.observationGrade!=='author_claimed'||
    !Array.isArray(result.reasons)||result.reasons.length>8||result.reasons.some(value=>typeof value!=='string'||value.length>80)||
    (result.state==='accepted'&&(result.reasons.length!==0||Object.values(pending??{}).some(value=>value!=='0'))))return fail();
  try{stockInstant(String(result.acceptedAt));}catch{return fail();}
 }
 return{ok:true,version:1,branchId:input.branchId,terminalId:terminal.id,...(input.action==='challenge'?{challenge:result}:{receipt:result})};
}
