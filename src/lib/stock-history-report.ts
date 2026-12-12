import {stockInstant,stockInstantFromTicks} from './stock-as-of';

/** Rows must come from the authorized SQL adapter.
 * current product stock and activity rows are never historical substitutes. */
export type StockHistoryRequest={
 cutoff:string;
 timeZone:string;
 branchId?:string;
 after?:string|null;
 sourceRevision?:string|null;
 limit?:number;
 export?:boolean;
 /** Read verified coverage without substituting a provisional recorded timeline. */
 verifiedOnly?:boolean;
 /** A Beta web check can resolve its exact cutoff from the database's clock. */
 verificationDate?:string;
 /** Include authorized dated cost for products at a supported cutoff. */
 valuation?:boolean;
 /** Resolve the exact saved CLOSED instant at the authorized source. */
 closedShiftId?:string;
 /** Optional opening business-day boundary for a movement period with an inclusive cutoff. */
 periodStart?:string;
};
export type StockHistoryRow={
 productId:string;locationId:string;name:string;sku:string|null;barcode:string|null;
 quantity:string|null;negative:boolean|null;
 openingQuantity?:string|null;inQuantity?:string|null;outQuantity?:string|null;
 unitCost?:string;stockCost?:string;
};
export type StockHistoryPage={
 status:'unavailable'|'unsupported'|'incomplete'|'complete';
 reasons:string[];
 cutoff:string;
 timeZone:string;
 branchId:string;
 baselineAt?:string|null;
 openingBasis?:"physical_count"|"system_snapshot";
 readAt?:string;
 coverageThroughTicks?:string|null;
 /** Last supported central-ledger admission cutoff, when recorded stock is available. */
 recordedThrough?:string;
 recordedOpeningAt?:string;
 sourceRevision?:string|null;
 pendingCount?:string;
 restatable?:true;
 valuationReadFailed?:true;
 /** Accepted ledger and all-writer knowledge are separate. No clock proof. */
 coverage?:{acceptedLedger:'complete'|'incomplete';writers:'confirmed'|'pending'|'unknown';
  balanceGrade:'verified'|'recorded_provisional'|'recorded_opening';timeGrade:'recorded'|'author_entered'|'mixed'};
 /** The exclusive end bounds the final business day; fullDay indicates that its last tick was requested. */
 period?:{start:string;endExclusive:string;through:string;fullDay:boolean};
 rows:StockHistoryRow[];
 next:string|null;
};
export const STOCK_HISTORY_PAGE_SIZE=100;
export const STOCK_AUTOMATION_ACCEPTANCE_REVISION = 'stock-history-automation.v1:';
export const STOCK_AUTOMATION_OBSERVATION_REVISION = 'stock-history-automation-observed.v1:';
export function isRecordedStockOpening(page:StockHistoryPage):boolean {
 return page.coverage?.balanceGrade==='recorded_opening'&&page.coverage.acceptedLedger==='incomplete'&&
  page.coverage.writers==='unknown'&&page.coverage.timeGrade==='recorded'&&page.status==='incomplete'&&
  page.reasons.length===1&&page.reasons[0]==='OPENING_OBSERVED'&&page.recordedOpeningAt===page.cutoff&&
  page.baselineAt===page.cutoff&&!!page.readAt&&stockInstant(page.readAt)>=stockInstant(page.cutoff)&&
  !!page.sourceRevision?.startsWith(STOCK_AUTOMATION_OBSERVATION_REVISION)&&!page.period&&
  page.rows.every(row=>row.quantity!==null);
}
export type StockRolloutOpening =
 | {status:'already_verified';branchId:string;cutoff:string}
 | {status:'recorded';branchId:string;cutoff:string;productCount:number}
 | {status:'waiting';branchId:string;reasons:string[]};
export type StockRolloutReadiness={branchId:string;writers:number;confirmed:number;reasons:string[];
 automationUnavailable?:true;
 automation?:{checkedAt:string;openingAt:string|null;openingGrade:'verified'|'recorded'|null;
  acceptedThroughTicks:string|null;verifiedAcceptedThroughTicks:string|null;lastVerifiedThroughTicks:string|null;reasons:string[]};
 opening?:{state:'draining'}|{state:'needs_reconciliation'}|{state:'verified';cutoff:string;kind:'database_reconciled'|'verified_opening'}};
export type StockRolloutEnrollment={branchId:string;status:'enrolled'}|
 {branchId:string;status:'waiting';reasons:string[]};

export function stockHistoryOpeningCutoff(page: StockHistoryPage | null | undefined): string | null {
 if (!page?.baselineAt || (page.baselineAt === page.cutoff && !page.period)) return null;
 if (page.status === 'complete') return page.baselineAt;
 if ((page.status !== 'incomplete' && page.status !== 'unsupported') ||
     !page.reasons.length || page.reasons.some(reason => reason !== 'BEFORE_BASELINE' && reason !== 'INCOMPLETE_MOVEMENTS')) return null;
 return page.baselineAt;
}

export function openingBalanceDescription(page: StockHistoryPage | null): string | null {
 if (!page || page.period || page.baselineAt !== page.cutoff) return null;
 if (isRecordedStockOpening(page)) return 'System opening balance. Awaiting a verified physical count.';
 if (page.status !== 'complete') return null;
 if (page.openingBasis === 'physical_count') return 'Opening balance verified by physical count.';
 if (page.openingBasis === 'system_snapshot') return 'Opening balance from branch inventory. A physical count has not been confirmed for this opening.';
 return 'Saved opening balance. The source of verification is unavailable.';
}

/** Each candidate must be read again from the authorized source before display. */
export function stockHistoryVerificationCandidates(page: StockHistoryPage): string[] {
 if (page.status !== 'incomplete' || !page.baselineAt) return [];
 const opening = stockInstant(page.baselineAt), requested = stockInstant(page.cutoff);
 if (opening >= requested) return [];
 const candidates = [page.baselineAt];
 if (!page.recordedThrough && !page.coverage && page.coverageThroughTicks) {
  const through = BigInt(page.coverageThroughTicks);
  if (through > opening && through < requested) candidates.unshift(stockInstantFromTicks(through));
 }
 return candidates;
}

export function stockHistoryExplanation(reason:string):string{
 switch(reason){
  case 'SCHEMA_NOT_INSTALLED':return 'This database needs the reviewed stock-history upgrade.';
  case 'MULTI_DAY_SCHEMA_NOT_INSTALLED':return 'This database needs the reviewed multi-day stock-history upgrade to verify this date range.';
  case 'PARTIAL_SCHEMA':case 'UNKNOWN_SCHEMA':return 'The stock-history database structure needs review; existing stock has not been changed.';
  case 'NO_VERIFIED_OPENING':return 'This location needs a verified opening. An enrolled shop can establish it from reconciled database stock after its till uploads are confirmed.';
  case 'UNVERIFIED_OPENING':return 'The opening balance is not fully verified.';
  case 'MISSING_OPENING':return 'An item has no verified opening or creation evidence in this historical scope.';
  case 'BEFORE_BASELINE':return 'This date is earlier than the verified opening balance.';
  case 'FUTURE_CUTOFF':return 'Choose a date and time that has already occurred.';
  case 'PENDING_UPLOADS':return 'Some stock movements are waiting to synchronize. Historical coverage is incomplete.';
  case 'INCOMPLETE_MOVEMENTS':return 'Complete stock movement coverage has not been proved for this date and time.';
  case 'BASELINE_PREHISTORY_CHANGED':return 'A late movement predates the opening balance; it needs reconciliation before quantities can be shown.';
  case 'CLOCK_UNVERIFIED':return 'An original device clock is unverified; the exact historical timing needs review.';
  case 'WRITER_COVERAGE_PENDING':case 'WRITER_COVERAGE_UNKNOWN':return 'Some terminals have not confirmed uploads; this recorded balance may change.';
  case 'UNVALIDATED_STOCK_EFFECTS':return 'Accepted stock changes are waiting for their original movement and coverage checks.';
  case 'CAPTURE_GAPS':return 'Some stock changes have incomplete history evidence and need review.';
  case 'OPENING_SCOPE_OVERSIZED':return 'This location exceeds the supported size for a single opening snapshot.';
  case 'OPENING_EVIDENCE_REQUIRED':return 'The location is waiting for sufficient evidence to record an opening.';
  case 'OPENING_OBSERVED':return 'These quantities were recorded at the opening time. Writer coverage is still unverified.';
  case 'STOCK_AUTOMATION_RETRY':return 'The background check will retry after the current stock work finishes.';
  case 'STOCK_AUTOMATION_CHECK_FAILED':return 'The background check could not read this location’s evidence and will retry.';
  case 'STOCK_VALUE_UNVERIFIED':return 'Some opening quantities or product identities could not be validated.';
  case 'CAPTURE_CONTRACT_UNVERIFIED':return 'The stock history capture schema could not be verified.';
  case 'UNSCOPED_STOCK_PAIRS':return 'Some stocked products could not be matched to this location’s catalogue.';
  case 'ROLLOUT_SCOPE_UNCONFIRMED':return 'This location has no approved writer scope for ledger activation.';
  case 'ROLLOUT_EXISTING_SHOP_NOT_CONFIGURED':return 'This location needs an approved list of tills and their local SQL Server databases.';
  case 'ROLLOUT_EXISTING_SHOP_SLOT_IN_USE':return 'An existing location is already enrolled in this rollout.';
  case 'ROLLOUT_WRITER_ROSTER_UNCONFIRMED':return 'The registered stock writers need to be reconciled with this location’s approved scope.';
  case 'ROLLOUT_RETIRED_WRITERS_UNCONFIRMED':return 'An earlier till registration has no verified final upload or handover. Review its saved work before publishing the opening.';
  case 'ROLLOUT_WAITING_FOR_COORDINATOR':return 'Waiting for the authorized till to start the one-time opening.';
  case 'ROLLOUT_WRITERS_PENDING':return 'Some tills still need to confirm their latest stock uploads.';
  case 'MANAGEMENT_LOCAL_HISTORY_UNAVAILABLE':return 'Historical stock on a management terminal uses its authorized online report.';
  case 'STOCK_HISTORY_REPLICA_MISMATCH':return 'This copy of stock history belongs to a different terminal or project. Check the active database profile and terminal registration.';
  default:return 'The requested historical stock could not be verified.';
 }
}
