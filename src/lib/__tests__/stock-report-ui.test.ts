import {readFileSync} from 'node:fs';
import {describe,expect,it} from 'vitest';
import {stockReportDisplayGrade} from '@/platforms/web/components/pos/StockReport';
import {openingBalanceDescription,stockHistoryOpeningCutoff,stockHistoryVerificationCandidates,type StockHistoryPage} from '../stock-history-report';
import {withSavedOpeningBasis} from '../stock-history.server';
import {stockInstant} from '../stock-as-of';

const page=():StockHistoryPage=>({status:'complete',reasons:[],cutoff:'2026-11-06T00:00:00.1234567Z',timeZone:'Asia/Brunei',branchId:'a',
 baselineAt:'2026-11-01T00:00:00.0000000Z',readAt:'2026-11-07T00:00:00.0000000Z',sourceRevision:'fixture',pendingCount:'0',
 rows:[{productId:'11111111-1111-4111-8111-111111111111',locationId:'a',name:'Original archive',sku:'0001',barcode:'00001',quantity:'9007199254740993',negative:false}],next:null});
const provisional=():StockHistoryPage=>({...page(),status:'incomplete',reasons:['WRITER_COVERAGE_PENDING'],coverage:{acceptedLedger:'complete',writers:'pending',balanceGrade:'recorded_provisional',timeGrade:'author_entered'}});

describe('opening balances',()=>{
 it('binds hosted count evidence to the authorized baseline, branch and cutoff',async()=>{
  const baseline='3ccc9f35-c69a-4286-aa53-ddec984825c2';
  const initial=page();
  const saved={...initial,cutoff:initial.baselineAt!,sourceRevision:'stock-history.v1:a:0:1:'+baseline+':capture'};
  const evidence={id:baseline,store_id:'a',cutoff_at_raw:saved.cutoff,verification_state:'verified',opening_kind:'physical_count'};
  const read=(rows:unknown[])=>async(path:string)=>{
   expect(new URL(path,'https://test.invalid').searchParams.get('id')).toBe('eq.'+baseline);
   return Response.json(rows);
  };
  expect((await withSavedOpeningBasis(saved,read([evidence]))).openingBasis).toBe('physical_count');
  for(const invalid of [[],[{...evidence,store_id:'b'}],[{...evidence,id:'other'}],[{...evidence,cutoff_at_raw:initial.cutoff}],
    [{...evidence,verification_state:'unverified'}],[evidence,evidence]]){
   expect(await withSavedOpeningBasis(saved,read(invalid))).toEqual(saved);
  }
  expect(await withSavedOpeningBasis(saved,async()=>{throw new Error('offline');})).toEqual(saved);
  expect(await withSavedOpeningBasis(initial,async()=>{throw new Error('unexpected read');})).toEqual(initial);
 });
 it('labels only the source of an exact opening and preserves a recorded zero',()=>{
  const snapshot=page();
  const saved={...snapshot,cutoff:snapshot.baselineAt!,rows:[{...snapshot.rows[0]!,quantity:'0',negative:false}]};
  expect(openingBalanceDescription({...saved,openingBasis:'physical_count'})).toContain('verified by physical count');
  expect(openingBalanceDescription({...saved,openingBasis:'system_snapshot'})).toContain('physical count has not been confirmed');
  expect(openingBalanceDescription(saved)).toContain('source of verification is unavailable');
  expect(openingBalanceDescription({...snapshot,openingBasis:'physical_count'})).toBeNull();
  expect(stockHistoryOpeningCutoff(saved)).toBeNull();
  expect(stockHistoryOpeningCutoff(snapshot)).toBe(snapshot.baselineAt);
  expect(stockHistoryOpeningCutoff({...snapshot,status:'unavailable'})).toBeNull();
 });
});

describe('Earlier coverage exact-time candidates',()=>{
 it('preserves the final 100ns digit and tries the verified opening if the later bound no longer holds',()=>{
  const through='2026-11-06T00:00:00.1234566Z';
  const response={...page(),status:'incomplete' as const,coverageThroughTicks:String(stockInstant(through))};
  expect(stockHistoryVerificationCandidates(response)).toEqual([through,response.baselineAt]);
  expect(stockHistoryVerificationCandidates({...response,cutoff:through})).toEqual([response.baselineAt]);
  expect(stockHistoryVerificationCandidates({...response,cutoff:response.baselineAt!})).toEqual([]);
 });
 it('never offers a provisional recorded cutoff as a verified candidate',()=>{
  const record={...provisional(),coverageThroughTicks:String(stockInstant('2026-11-06T00:00:00.1234566Z'))};
  expect(stockHistoryVerificationCandidates(record)).toEqual([record.baselineAt]);
 });
});

describe('Stock report presentation follows supplied accepted-ledger evidence',()=>{
 it('preserves complete legacy point reports without fabricating a coverage DTO',()=>{
  const original=page(),before=JSON.stringify(original);expect(stockReportDisplayGrade(original)).toBe('verified');
  expect(JSON.stringify(original)).toBe(before);expect(original.coverage).toBeUndefined();expect(original.rows[0]!.quantity).toBe('9007199254740993');
 });
 it.each(['pending','unknown'] as const)('shows only explicitly supplied %s-writer provisional recorded quantities',writers=>{
  const record=provisional();record.coverage!.writers=writers;expect(stockReportDisplayGrade(record)).toBe('provisional');
  expect(record.status).toBe('incomplete');
 });
 it.each(['ledger','writers','grade','status','ungraded','null','opening','readAt','revision'] as const)('refuses an incomplete or contradictory %s display claim',mode=>{
  const record=provisional();if(mode==='ledger')record.coverage!.acceptedLedger='incomplete';if(mode==='writers')record.coverage!.writers='confirmed';
  if(mode==='grade')record.coverage!.balanceGrade='verified';if(mode==='status')record.status='unsupported';if(mode==='ungraded')delete record.coverage;
  if(mode==='null')record.rows[0]!.quantity=null;if(mode==='opening')delete record.baselineAt;if(mode==='readAt')delete record.readAt;if(mode==='revision')delete record.sourceRevision;
  expect(stockReportDisplayGrade(record)).toBe('unavailable');
 });
 it.each(['MISSING_OPENING','CAPTURE_GAPS','UNVALIDATED_STOCK_EFFECTS','BASELINE_PREHISTORY_CHANGED'])('hides estimated numbers behind actual ledger gap %s',reason=>{
  const record=provisional();record.reasons.push(reason);expect(stockReportDisplayGrade(record)).toBe('unavailable');
 });
 it('does not label a complete response with provisional writer grades as verified',()=>{
  const record=provisional();record.status='complete';expect(stockReportDisplayGrade(record)).toBe('unavailable');
  expect(stockReportDisplayGrade(null)).toBe('unavailable');
 });
 it('preserves an explicit recorded-time uncertainty without fabricating physical clock truth',()=>{
  const record=provisional();record.reasons.push('CLOCK_UNVERIFIED');record.coverage!.timeGrade='mixed';
  expect(stockReportDisplayGrade(record)).toBe('provisional');
 });
 it('uses the same authorized request and supplied row strings, with no client sums or extra reader',()=>{
  const source=readFileSync('src/platforms/web/components/pos/StockReport.tsx','utf8');
  expect(source).toContain('stockReportDay(value.slice(0, 10), timeZone).start');
  expect(source).toContain('Object.freeze({ ...selected })');expect(source).toContain('cutoff, timeZone, branchId');
  expect(source).toContain('pageIdentity === identity');expect(source).toContain('!mounted.current');
  for(const field of ['row.openingQuantity','row.inQuantity','row.outQuantity','row.quantity'])expect(source).toContain(field);
  expect(source).not.toMatch(/BigInt\s*\(|parseFloat\s*\(|calculateStockAsOf\s*\(|calculateStockDaySummary\s*\(/);
 });
});
