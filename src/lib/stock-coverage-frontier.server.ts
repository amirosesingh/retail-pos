import{serviceRest}from'@/core/api/pos-relay.server';
import{runtimeEnvValue,supabaseConfig}from'./external-supabase-config';
import{canonicalBranchId}from'./branch-id';
import{RELEASE_CHANNEL}from'./release-channel';
import{stockInstant}from'./stock-as-of';
import type{VerifiedTerminalDescriptor}from'./terminal-binding.server';
import{ShiftAuthorError,createStockEventVerificationRequest}from'./shift-author-verification.server';
import{verifyStockCoverageFrontier}from'./stock-coverage-frontier-verification.server';
type Base={version:1;branchId:string;terminalId:string};
export type StockCoverageFrontierOperation=Base&({action:'preopening-scope'}|{action:'challenge';challengeId:string;authorId:string;keyId:string}|{action:'accept';frontierJson:string;proofJson:string});
const encoder=new TextEncoder(),fail=(code='ESTOCK_FRONTIER_UNCONFIRMED',status=503):never=>{throw new ShiftAuthorError(code,'Stock writer coverage remains unconfirmed.',status);};

export function configuredStockPreopeningTill(branchId:string,projectOrigin:string,requestUrl:string|undefined){
 if(RELEASE_CHANNEL!=='beta'||!requestUrl)return null;
 const origin=new URL(requestUrl).origin;
 if(!origin.startsWith('https://'))return null;
 const raw=runtimeEnvValue('POS_STOCK_HISTORY_PREOPENING_TILL');
 if(!raw||encoder.encode(raw).length>1024)return null;
 let configured:Record<string,unknown>;
 try{configured=JSON.parse(raw);}catch{return null;}
 if(!configured||Object.keys(configured).length!==5||configured.backendOrigin!==origin||
    configured.projectOrigin!==projectOrigin||configured.branchId!==branchId)return null;
 const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
 const {terminalId,databaseId}=configured;
 if(typeof terminalId!=='string'||typeof databaseId!=='string'||!uuid.test(terminalId)||!uuid.test(databaseId))return null;
 return{terminalId,databaseId};
}

export function configuredStockRolloutWindow(branchId:string, projectOrigin:string, requestUrl?:string) {
 const till = configuredStockPreopeningTill(branchId, projectOrigin, requestUrl);
 const raw = runtimeEnvValue('POS_STOCK_HISTORY_AUTOMATIC_ROLLOUT_WINDOW');
 if (!till || !requestUrl || !raw || encoder.encode(raw).length > 1024) return null;
 try {
  const window = JSON.parse(raw);
  if (!window || Object.keys(window).length !== 7 || window.backendOrigin !== new URL(requestUrl).origin ||
      window.projectOrigin !== projectOrigin || window.branchId !== branchId || window.terminalId !== till.terminalId ||
      window.databaseId !== till.databaseId || typeof window.since !== 'string' || typeof window.until !== 'string') return null;
  const duration = stockInstant(window.until) - stockInstant(window.since);
  if (duration < 3_000_000_000n || duration > 864_000_000_000n) return null;
  return { ...till, since: window.since as string, until: window.until as string };
 } catch { return null; }
}

/** Verified native sync lane only. No opening/stock/financial acknowledgement. */
export async function stockCoverageFrontierOperation(input:StockCoverageFrontierOperation,terminal:VerifiedTerminalDescriptor,requestUrl?:string){
 if(terminal.platform!=='pc'||terminal.mode!=='operations'||!terminal.branchId||input.terminalId!==terminal.id||
  canonicalBranchId(input.branchId)!==canonicalBranchId(terminal.branchId))return fail('SYNC_BRANCH_FORBIDDEN',403);
 const project=new URL(supabaseConfig().url).origin;let endpoint:string,parameters:Record<string,unknown>,challengeId:string,frontierHash:string|undefined,pending:Record<string,string>|undefined;
 if(input.version!==1||!['challenge','accept','preopening-scope'].includes(input.action)||encoder.encode(JSON.stringify(input)).length>20480)return fail('ESTOCK_FRONTIER_INVALID',400);
 if(input.action==='preopening-scope'){
  if(input.branchId!==terminal.branchId)return fail('SYNC_BRANCH_FORBIDDEN',403);
  const approved=configuredStockPreopeningTill(input.branchId,project,requestUrl);
  const preopening=approved?.terminalId===input.terminalId?{projectOrigin:project,databaseId:approved.databaseId,
   ...(configuredStockRolloutWindow(input.branchId,project,requestUrl)?{automaticRollout:true}:{})}:null;
  return{ok:true,version:1,branchId:input.branchId,terminalId:terminal.id,preopening};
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
