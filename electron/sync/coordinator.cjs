const { AsyncLocalStorage } = require("node:async_hooks");
const { bootstrapDiagnostic, tagBootstrapDiagnostic } = require("../diagnostics.cjs");
const { sqlErrorDiagnostic } = require("../db/sql-error-diagnostic.cjs");
const { posFeedEvidence } = require("./status-evidence.cjs");
const { pilotEnrollment, TABLE: GROUPED_SETTINGS } = require("./grouped-store-settings.cjs");
function retainDiagnostic(target, source) {
  const { bootstrapPhase: phase, bootstrapOrigin: origin, ...fields } = bootstrapDiagnostic(source, []);
  try {
    const privateFields = Object.getOwnPropertyDescriptor(source, "bootstrapDiagnostic")?.value;
    const table = Object.getOwnPropertyDescriptor(privateFields, "table")?.value;
    if (typeof table === "string" && /^[a-z][a-z0-9_]{0,62}$/.test(table)) fields.table = table;
  } catch { /* Diagnostics never replace the original outcome. */ }
  return tagBootstrapDiagnostic(target, { ...fields, ...(phase ? { phase } : {}), ...(origin ? { origin } : {}) });
}
const syncLease = new AsyncLocalStorage();
const authorHold = error => /^(?:ESYNC_SHIFT_AUTHOR_|ESHIFT_AUTHOR_)/.test(String(error?.code??""));
class SyncCoordinator {
  #groupedSettingsPilot;
  #groupedSettingsPilotMode;
  #uploadStoreSettingsEdit;
  constructor({ pushWorker, pullWorker, publish = () => {}, recoverHeldStatuses = null, groupedSettingsPilot = null,
    groupedSettingsPilotMode = null, uploadStoreSettingsEdit = null, observeStockFrontier = null, downloadStockHistory = null }) {
    this.pushWorker=pushWorker; this.pullWorker=pullWorker; this.publish=publish; this.recoverHeldStatuses=recoverHeldStatuses;
    this.#groupedSettingsPilot=pilotEnrollment(groupedSettingsPilot);
    this.#groupedSettingsPilotMode=["run", "handback"].includes(groupedSettingsPilotMode) ? groupedSettingsPilotMode : null;
    this.#uploadStoreSettingsEdit=uploadStoreSettingsEdit;
    this.observeStockFrontier=observeStockFrontier;
    this.downloadStockHistory=downloadStockHistory;
    this.running=false; this.activeRun=null; this.activeOptions=null; this.paused=false;
    this.status={ phase:"idle", pending:0, failed:0, conflicts:0, lastPushAt:null, lastPullAt:null, lastError:null, lastComparedAt:null, lastVerifiedAt:null, tables:[], recentTables:[], credentialsInvalid:false, membershipDeferred:false, membershipMirrored:0 };
  }
  snapshot() { return { ...this.status, running:this.running, paused:this.paused }; }
  unresolved() { return this.unresolvedFailures??=new Map(); }
  reportMirrorRecovery({branchId,table,state,message}) {
    if(state==="waiting" && this.status.mirrorRecovery?.code==="ELOCAL_UPLOAD_PENDING"){
      // A journal write may have arrived during verification. Invalidate
      // an older zero (and any older in-flight read) until the next read.
      this.refreshSequence=(this.refreshSequence??0)+1;
      this.status.pendingUnavailable=true;
    }
    // Replace the original gap only for the corresponding upload. Keep
    // unrelated denials, download failures and deferred scopes visible.
    for(const [key,failure] of this.unresolved()){
      if(failure.code!=="ECHANGEGAP" || failure.credentialsInvalid || failure.direction!=="push" ||
        failure.branchId!==String(branchId) || failure.table!==table)continue;
      if(state==="restored")this.unresolved().delete(key);
      else if(message){failure.error=message;failure.mirrorMessage=true;}
    }
    this.publishFailureStatus(branchId);
  }
  publishFailureStatus(branchId) {
    const failures=[...this.unresolved().values()].filter(failure=>failure.branchId===String(branchId??""));
    const history=(this.historyHolds??=new Map()).get(String(branchId??''))??null;
    const cash=(this.cashHolds??=new Map()).get(String(branchId??''))??null;
    this.status.historyUploadHeld=history;
    this.status.cashUploadHeld=cash;
    // Show the scoped repair outcome instead of a second expired-history
    // message. The original failure stays pending until its own proof commits.
    const run=this.status.recoveryRun;
    const active=run && branchId && run.branchId===branchId && (run.running || run.phase==="paused");
    const visible=failures.filter(f=>!(active && !f.credentialsInvalid && f.direction==="push" &&
      f.code==="ECHANGEGAP" && f.table && (f.table===run.table || run.holds.some(h=>h.table===f.table))));
    const display=failure=>{
      if(!failure.mirrorMessage && run?.phase==="held" && run.branchId===branchId && failure.direction==="push" &&
          !failure.credentialsInvalid && failure.code==="ECHANGEGAP"){
        const held=run.holds.find(h=>h.table===failure.table || h.waiting?.includes(failure.table));
        if(held){
          const name=held.table.replaceAll("_"," ");
          return name[0].toUpperCase()+name.slice(1)+" · "+held.reason;
        }
      }
      return failure.error;
    };
    this.status.lastError=[...new Set([...visible.map(display),...[history,cash].filter(Boolean).map(hold=>hold.message)])].join(' ')||null;
    this.status.credentialsInvalid=failures.some(failure=>failure.credentialsInvalid);
  }
  rememberFailure(error,options,direction) {
    const table=String(error?.table??error?.detail??"").trim(),raw=String(error?.message??error);
    const message=table&&!raw.includes(table)?`${raw} (table: ${table})`:raw;
    const code=String(error?.code??"ESYNC"),status=Number(error?.status??error?.statusCode??0);
    const branchId=String(options.branchId??""),includeActivity=direction==="push"&&options.includeActivity!==false,skipMembership=direction==="pull"&&Boolean(options.skipMembership);
    const domain=direction==="pull"&&posFeedEvidence(error,branchId)==="failed"?"pos_feed":"unspecified";
    // Bound entries by actual work scope, never an arbitrary error message.
    const key=JSON.stringify([branchId,direction,includeActivity,skipMembership,domain]),previous=this.unresolved().get(key);
    const denied=!authorHold(error)&&(status===401||status===403||code==="HTTP_401"||code==="HTTP_403");
    this.unresolved().set(key,{branchId,direction,includeActivity,skipMembership,domain,table,code,error:message,credentialsInvalid:Boolean(previous?.credentialsInvalid||denied)});
    this.publishFailureStatus(branchId);
    return message;
  }
  clearSuccessfulFailures(options,direction,result) {
    // A deferred Membership read is not a POS-feed failure. Only the worker's
    // private matching-branch completion evidence can resolve that domain;
    // unknown/full-scope failures still require their full successful pass.
    const deferredTables=Boolean(result?.deferredTables?.length);
    const pendingFeed=Boolean(result?.deferredLocalChanges||result?.deferredHeldDeletion);
    for(const [key,failure] of this.unresolved()) {
      if(failure.branchId!==String(options.branchId??"")||failure.direction!==direction||failure.includeActivity&&options.includeActivity===false)continue;
      if(direction==='push'&&result?.historyUploadHeld&&(!failure.table||failure.table==='change_history'||failure.table==='transaction batch'))continue;
      if(direction==="pull"&&failure.domain==="pos_feed") {
        if(!deferredTables&&!pendingFeed&&posFeedEvidence(result,options.branchId)==="complete")this.unresolved().delete(key);
        continue;
      }
      if(deferredTables||pendingFeed||result?.membershipDeferred)continue;
      if(direction==="pull"&&!failure.skipMembership&&options.skipMembership)continue;
      this.unresolved().delete(key);
    }
  }
  async withExclusive(work) {
    if (syncLease.getStore() === this) return work();
    const prior = this.exclusiveTail ?? Promise.resolve();
    let release;
    this.exclusiveTail = new Promise(resolve => { release = resolve; });
    await prior.catch(() => undefined);
    try { return await syncLease.run(this, work); } finally { release(); }
  }
  get installingUpdate() { return Boolean(this.installLease); }
  // Queue behind already-admitted work. Signal readiness to the installer
  // without releasing the lease between the SQL check and Windows exit.
  // Never pause a running transaction or resume an operator-paused till.
  holdForInstall(verify) {
    if (this.installLease || this.ownsExclusive()) throw new Error("Update already in progress.");
    const ready = Promise.withResolvers();
    const release = Promise.withResolvers();
    const lease = {ready, release};
    this.installLease = lease;
    this.withExclusive(async () => {
      if (this.installLease !== lease) return;
      await verify();
      if (this.installLease !== lease) return;
      ready.resolve();
      await release.promise;
    }).catch(ready.reject);
    return ready.promise;
  }
  cancelInstall() {
    const lease = this.installLease;
    if (!lease) return false;
    this.installLease = null;
    lease.ready.reject(new Error("Update cancelled. Saved work is retained."));
    lease.release.resolve();
    return true;
  }
  recordWork(branchId,direction,batches){
    const revision=this.status.workRevision;
    require("./record-days.cjs").recordWork(this,branchId,direction,batches);
    if(revision!==this.status.workRevision)this.publish(this.snapshot());
  }
  runPush(options) {
    return this.withExclusive(async()=>{
      const onWork=(direction,tables,count,batches)=>{
        options.onWork?.(direction,tables,count);
        this.recordWork(options.branchId,direction,batches);
      };
      try{return await this.pushWorker.run({...options,onWork});}
      finally{this.recordWork(options.branchId,null);}
    });
  }
  ownsExclusive(){return syncLease.getStore()===this;}

  // Used by the disposable cutover drill. Installed scheduling derives its
  // enrollment from Main and establishes this same handoff when needed.
  prepareGroupedSettingsHandoff() {
    const enrollment = this.#groupedSettingsPilot;
    if (!enrollment) throw Object.assign(new Error("This coordinator has no grouped settings enrollment."),
      { code: "ESYNC_GROUPED_SCOPE" });
    return this.withExclusive(() => this.pullWorker.prepareGroupedSettingsHandoff(enrollment, () => this.paused));
  }
  runGroupedSettingsPilot() {
    const enrollment = this.#groupedSettingsPilot;
    if (!enrollment) return Promise.resolve({ status: "DISABLED", reason: null, branchId: null, position: null });
    return this.withExclusive(async () => {
      let result;
      if (this.paused) {
        result = { status: "PAUSED", reason: null, branchId: enrollment.branchId,
          position: this.status.groupedSettingsPilot?.position ?? null };
      } else {
        try {
          result = await this.pullWorker.runGroupedSettingsPilot(enrollment, () => this.paused);
        } catch (error) {
          const refused = ["ESYNC_GROUPED_SCOPE", "ESYNC_GROUPED_DATABASE_CHANGED", "ESYNC_GROUPED_DATABASE_UNVERIFIED",
            "ESYNC_REQUEST_CONTEXT_CHANGED", "ESYNC_GROUPED_HANDOFF_REQUIRED"].includes(error?.code);
          result = { status: refused ? "REFUSED" : "RETRY", reason: refused ? error.code : "ESYNC_GROUPED_RETRY",
            branchId: enrollment.branchId, position: null };
        }
      }
      this.status.groupedSettingsPilot = result;
      this.publish(this.snapshot());
      return result;
    });
  }

  async #runInstalledGroupedSettings(enrollment, pullOnly) {
    const branchId = enrollment.branchId;
    let status, reason = null;
    try {
      if (this.paused) status = "PAUSED";
      else if (this.#groupedSettingsPilotMode === "handback") {
        await this.pullWorker.returnGroupedSettingsHandoff(enrollment, () => this.paused);
        status = "HANDED_BACK";
      } else {
        await this.pullWorker.ensureGroupedSettingsHandoff(enrollment, () => this.paused);
        if (!pullOnly && !this.paused && this.#uploadStoreSettingsEdit) {
          try { this.status.storeSettingsEditUpload = await this.#uploadStoreSettingsEdit(); }
          catch { this.status.storeSettingsEditUpload = { status: "RETRY", branchId, reason: "ESYNC_GROUPED_RETRY" }; }
          this.publish(this.snapshot());
        }
        return this.runGroupedSettingsPilot();
      }
    } catch (error) {
      reason = error?.code;
      if (reason === "ESYNC_PAUSED") { status = "PAUSED"; reason = null; }
      else if (["ELOCAL_UPLOAD_PENDING", "ESETTINGS_EDIT_PENDING"].includes(reason)) status = "DEFERRED";
      else if (["ESYNC_GROUPED_REVIEW_REQUIRED", "ELOCAL_PENDING_UNVERIFIED", "ESYNC_GROUPED_PROTOCOL"].includes(reason)) status = "REVIEW_REQUIRED";
      else if (["GROUPED_FEED_UNAVAILABLE", "HTTP_401", "HTTP_403"].includes(reason)) status = "UNAVAILABLE";
      else if (["ESYNC_GROUPED_SCOPE", "ESYNC_GROUPED_DATABASE_CHANGED", "ESYNC_GROUPED_DATABASE_UNVERIFIED",
        "ESYNC_REQUEST_CONTEXT_CHANGED", "ESYNC_GROUPED_HANDOFF_REQUIRED"].includes(reason)) status = "REFUSED";
      else { status = "RETRY"; reason = "ESYNC_GROUPED_RETRY"; }
    }
    return this.#recordInstalledGroupedSettings(status, reason, branchId);
  }

  #recordInstalledGroupedSettings(status, reason, branchId) {
    const prior = this.status.groupedSettingsPilot;
    this.status.groupedSettingsPilot = { status, reason, branchId,
      position: prior?.branchId === branchId && status !== "HANDED_BACK" ? prior.position : null };
    this.publish(this.snapshot());
    return this.status.groupedSettingsPilot;
  }

  async refresh(branchId) {
    const reader=this.pushWorker?.reader;
    const pool=reader?.connectionManager?.pool;
    const sequence=this.refreshSequence=(this.refreshSequence??0)+1;
    try {
      if (pool) {
        const summary=await reader.pendingSummary(branchId);
        if (sequence===this.refreshSequence && reader.connectionManager.pool===pool){
          Object.assign(this.status,summary,{pendingUnavailable:false});
          this.refreshRecoveryUploads(branchId,summary);
        }
      }
    } catch {
      if(sequence===this.refreshSequence && reader?.connectionManager?.pool===pool)
        this.status.pendingUnavailable=true;
    }
    return this.snapshot();
  }
  refreshRecoveryUploads(branchId,summary){
    const mirror=this.status.mirrorRecovery;
    if(!branchId || mirror?.branchId!==branchId || mirror.code!=="ELOCAL_UPLOAD_PENDING")return;
    // Never explain away a record with unknown ownership using the
    // branch-only queue. Counts remain unconfirmed until the guarded retry.
    if(mirror.uploads?.unscoped || !Array.isArray(summary.queuedTables)){
      this.status.pendingUnavailable=true;
      return;
    }
    const owners=require("./expiry-plan.cjs").groupFor(mirror.table)??[mirror.table];
    const rows=summary.queuedTables.filter(row=>owners.includes(row.table));
    const count=rows.reduce((total,row)=>total+Number(row.pending)+Number(row.failed),0);
    if(!Number.isSafeInteger(count) || count<0){this.status.pendingUnavailable=true;return;}
    const review=rows.some(row=>row.unassigned),failed=rows.some(row=>row.failed>0);
    const reason=review?"Missing operation ID. Verify the upload.":failed?"A saved upload failed":
      count?"Waiting for saved uploads":"Uploads cleared. Verification pending";
    const message=mirror.table.replaceAll("_"," ")+" · "+reason;
    const uploads={count:Math.min(count,100),more:count>100,review,failed};
    if(mirror.message===message && mirror.uploads?.count===uploads.count && mirror.uploads?.more===uploads.more &&
      mirror.uploads?.failed===failed && mirror.uploads?.review===review)return;
    this.status.mirrorRecovery={...mirror,uploads,message};
    const run=this.status.recoveryRun;
    if(run?.branchId===branchId)this.status.recoveryRun={...run,holds:run.holds.map(h=>
      h.table===mirror.table && h.code===mirror.code?{...h,reason}:h)};
    for(const failure of this.unresolved().values()){
      if(failure.branchId===String(branchId) && failure.table===mirror.table && failure.mirrorMessage)failure.error=message;
    }
    this.publishFailureStatus(branchId);
  }
  async runNow(options = {}) {
    // Startup restore, the periodic timer and a manual click can converge on
    // the same tick. Share the active result instead of reporting a false
    // synchronization failure to two of those callers.
    if (syncLease.getStore() === this) return this.runOnce(options);
    if (this.activeRun) {
      const active = this.activeRun;
      if (JSON.stringify(this.activeOptions) === JSON.stringify(options)) return active;
      // A different caller (notably the final shift-close pass) must still get
      // its own run even if the background pass itself rejects unexpectedly.
      await active.catch(() => undefined);
      return this.runNow(options);
    }
    if (this.paused) return { ok:false, ...this.snapshot(), paused:true, code:"ESYNC_PAUSED", error:"Synchronization is paused." };
    this.activeOptions={ ...options };
    this.activeRun=this.withExclusive(() => this.runOnce(options));
    try{return await this.activeRun;}finally{this.activeRun=null;this.activeOptions=null;}
  }
  async runFinal(options = {}) {
    // A distinct option makes a shift-close request wait for an already
    // running periodic cycle and then perform its own catch-up pass. It never
    // overlaps the active coordinator run.
    // Closing needs central acknowledgement of outgoing records. Downloading
    // unrelated history must not turn an acknowledged close into a failure.
    const finalOptions={ ...options, includeActivity:true, final:true, pushOnly:true };
    // Cutover already owns the exclusive lane. A periodic run queued behind
    // that lane cannot finish until this final drain releases it.
    if (this.ownsExclusive() && (this.running || this.paused))
      return {ok:false,allUploaded:false,code:this.paused?"ESYNC_PAUSED":"ESYNC_BUSY"};
    const result=await (this.ownsExclusive()?this.runOnce(finalOptions):this.runNow(finalOptions));
    if(!result.ok)return result;
    if(result.historyUploadHeld)return{...result,ok:false,allUploaded:false,code:'EHISTORY_UPLOAD_REVIEW',error:result.historyUploadHeld.message};
    const financialHold = result.cashUploadHeld ?? result.refundUploadHeld;
    if(financialHold)return{...result,ok:false,allUploaded:false,code:financialHold.code,error:financialHold.message};
    if(result.deferredTables?.length)return {...result,ok:false,code:"ESYNC_AUTH_PENDING",error:`Settings changes still need an authorized sign-in: ${result.deferredTables.join(", ")}.`};
    const reader=this.pushWorker?.reader;
    const remaining=reader?.pendingSummary
      ? await reader.pendingSummary(options.branchId)
      : { pending:0,failed:0 };
    const pending=Number(remaining.pending??0),failed=Number(remaining.failed??0),total=pending+failed;
    if(!Number.isSafeInteger(pending)||pending<0||!Number.isSafeInteger(failed)||failed<0||!Number.isSafeInteger(total))
      return {...result,...remaining,ok:false,code:"ESYNC_PENDING",error:"Pending transaction status could not be verified."};
    let reportHistoryPending=0;
    if(total>0&&this.pushWorker?.stockHistory?.reviewHeldCount){
      try{const reviewed=await this.pushWorker.stockHistory.reviewHeldCount(remaining,options.branchId,this.pushWorker.cloud?.terminalId?.()??'');
        if(Number.isSafeInteger(reviewed)&&reviewed>0&&reviewed<=total)reportHistoryPending=reviewed;
      }catch{/* Unknown schema/context/metadata remains critical; never guess. */}
    }
    if(total-reportHistoryPending>0){
      return {
        ...result,
        ...remaining,
        ok:false,
        code:"ESYNC_PENDING",
        error:"Required local transactions are still waiting for central acknowledgement.",
      };
    }
    return { ...result, ...remaining, final:true,allUploaded:total===0,...(reportHistoryPending?{reportHistoryPending}: {}) };
  }
  async runOnce(options = {}) {
    this.running=true;
    if (options.branchId) {
      if (this.heldCheckBranch !== options.branchId) {
        this.heldCheckBranch=options.branchId;
        this.heldCheckDue=0;
        delete this.status.heldStatusRecovery;
      }
      if(this.status.recoveryRun?.branchId!==options.branchId)delete this.status.recoveryRun;
      if(this.status.mirrorRecovery?.branchId!==options.branchId)delete this.status.mirrorRecovery;
      if (this.status.storeSettingsEditUpload?.branchId !== options.branchId) delete this.status.storeSettingsEditUpload;
      if (this.status.groupedSettingsPilot?.branchId !== options.branchId) delete this.status.groupedSettingsPilot;
    }
    Object.assign(this.status, { activeWork:null, pushed:0, merged:0, currentTable:null, startedAt:new Date().toISOString() });
    this.publishFailureStatus(options.branchId);
    const onWork=(direction,tables,count,batches)=>{
      if(!direction&&!this.status.activeWork)return;
      require("./record-days.cjs").recordWork(this,options.branchId,direction,batches);
      this.status.activeWork=direction ? {branchId:options.branchId,direction,count,
        tables:tables.filter(name=>/^[a-z][a-z0-9_]{0,100}$/.test(name))} : null;
      this.publish(this.snapshot());
    };
    let ticketChanges=false;
    const workerOptions = { ...options, onWork, onProgress: progress => {
      if(progress.direction==="pull" && String(progress.table).split(/,\s*/).some(name=>
        ["sales","sale_items","payment_transactions","bookings","booking_payments","held_orders"].includes(name)))ticketChanges=true;
      const field = progress.direction === "push" ? "pushed" : "merged";
      this.status[field] += Number(progress.completed) || 0;
      this.status.currentTable = progress.table;
      this.status.lastProgressAt = new Date().toISOString();
      // A bounded local activity view is enough to answer which tables moved
      // without querying the cloud audit log on every status refresh.
      const table=String(progress.table??"").trim();
      if(table) this.status.recentTables.unshift({table,direction:progress.direction,rows:Number(progress.completed)||0,at:this.status.lastProgressAt});
      this.status.recentTables.length=Math.min(this.status.recentTables.length,50);
      this.publish(this.snapshot());
    } };
    const enrollment = this.#groupedSettingsPilotMode && this.#groupedSettingsPilot?.branchId === options.branchId
      ? this.#groupedSettingsPilot : null;
    let result;let failedDirection="push";
    try {
      this.status.phase="pushing"; this.publish(this.snapshot());
      let pushError = null; let pushed = {};
      try { if (!options.pullOnly) { pushed=await this.pushWorker.run(workerOptions);
        this.status.uploadPending=Boolean(pushed?.deferredTables?.length||pushed?.allUploaded===false);
        if(!this.status.uploadPending)this.status.lastPushAt=new Date().toISOString();
        if(pushed?.historyUploadHeld)(this.historyHolds??=new Map()).set(String(options.branchId??''),pushed.historyUploadHeld);
        else (this.historyHolds??=new Map()).delete(String(options.branchId??''));
        const financialHold = pushed?.cashUploadHeld ?? pushed?.refundUploadHeld;
        if(financialHold)(this.cashHolds??=new Map()).set(String(options.branchId??''),financialHold);
        else (this.cashHolds??=new Map()).delete(String(options.branchId??''));
        this.clearSuccessfulFailures(options,"push",pushed);this.publishFailureStatus(options.branchId); } }
      catch(error) { pushError=error;this.rememberFailure(error,options,"push"); }
      if(pushError?.code==="ECHANGEGAP" && ["shifts","shift_cash_counts","shift_reconciliations","shift_close_events","shift_notifications","shift_variance_alerts"].includes(pushError.table) && this.recoverHeldStatuses) {
        // A verified terminal-state adoption is independent of full shift
        // recovery. Preserve the original guard, feed cursor and failure status.
        try { this.status.heldStatusRecovery=await this.recoverHeldStatuses({branchId:options.branchId}); }
        catch { this.status.heldStatusRecovery={updated:0,reviewRequired:0,deferred:true,code:"EHELD_STATUS_RETRY"}; }
      }
      if (pushError && (pushError.code === "ECHANGEGAP" || (!authorHold(pushError)&&[401,403].includes(Number(pushError.status))))) {
        if (enrollment && !options.pushOnly && this.#groupedSettingsPilotMode === "run" &&
            pushError.code === "ECHANGEGAP" && pushError.table !== GROUPED_SETTINGS)
          await this.#runInstalledGroupedSettings(enrollment, options.pullOnly);
        throw pushError;
      }
      let pulled = {}, handedBackForStock = false;
      if (!options.pushOnly) {
        failedDirection="pull";
        this.status.phase="pulling"; this.status.currentTable=null; this.publish(this.snapshot());
        const pullOptions = enrollment?.extended && this.#groupedSettingsPilotMode === "handback"
          ? { ...workerOptions, extendedHandback: true } : workerOptions;
        try {
          pulled=(await (enrollment ? this.pullWorker.run(pullOptions, enrollment) : this.pullWorker.run(pullOptions))) ?? {};
        } catch (error) {
          if (error?.code !== "ESYNC_GROUPED_STOCK_PARENT_FENCED" || !enrollment?.extended ||
              this.#groupedSettingsPilotMode !== "handback") throw error;
          const handback = await this.#runInstalledGroupedSettings(enrollment, options.pullOnly);
          if (handback.status !== "HANDED_BACK") throw error;
          handedBackForStock = true;
          pulled = (await this.pullWorker.run(pullOptions, enrollment)) ?? {};
        } finally {
          if (enrollment && this.#groupedSettingsPilotMode === "run")
            await this.#runInstalledGroupedSettings(enrollment, options.pullOnly);
        }
        if (enrollment && this.#groupedSettingsPilotMode === "handback" && !handedBackForStock) {
          if (pulled.deferredLocalChanges || pulled.deferredHeldDeletion)
            this.#recordInstalledGroupedSettings("DEFERRED", "ELOCAL_UPLOAD_PENDING", enrollment.branchId);
          else await this.#runInstalledGroupedSettings(enrollment, options.pullOnly);
        }
        this.status.downloadPending=Boolean(pulled.deferredLocalChanges||pulled.deferredHeldDeletion);
        if(!this.status.downloadPending)this.status.lastPullAt=new Date().toISOString();
        this.status.conflicts=Number(pulled.conflicts??this.status.conflicts); this.status.membershipDeferred=Boolean(pulled.membershipDeferred); this.status.membershipMirrored=Number(pulled.membershipMirrored??0);
        this.clearSuccessfulFailures(options,"pull",pulled);this.publishFailureStatus(options.branchId);
      }
      this.status.pushed=Number(pushed.pushed??this.status.pushed); this.status.merged=Number(pulled.merged??this.status.merged);
      if (pushError) { failedDirection="push"; throw pushError; }
      // A web sale can finish a ticket while this till is offline, even
      // without a shift gap. Recheck after committed ticket dependencies,
      // on manual retry and periodically for missed wake-ups. Main checks
      // for active tickets locally before requesting any cloud evidence.
      if(this.recoverHeldStatuses && options.branchId && !options.pushOnly && !options.final &&
        !this.paused && (ticketChanges || options.retryReviewHolds || Date.now()>=this.heldCheckDue)){
        try {
          this.status.heldStatusRecovery=await this.recoverHeldStatuses({branchId:options.branchId,requireExactHold:true});
        }catch{
          this.status.heldStatusRecovery={updated:0,reviewRequired:0,deferred:true,code:"EHELD_STATUS_RETRY"};
        }
        this.heldCheckDue=Date.now()+300000;
      }
      if (this.downloadStockHistory && options.branchId && !options.final && !options.pushOnly && !this.paused) {
        // All network requests run outside the trading lane. The lease only
        // protects the local SQL Server stock-report metadata installation.
        syncLease.exit(() => {
          void Promise.resolve().then(() => this.downloadStockHistory({ branchId: options.branchId,
            runInstall: work => this.withExclusive(() => work(() => this.ownsExclusive() && !this.paused)),
          })).catch(() => undefined);
        });
      }
      if (this.observeStockFrontier && options.branchId && !options.final && !options.pushOnly && !options.pullOnly && !this.paused) {
        try {
          await this.observeStockFrontier({branchId:options.branchId,assertLease:()=>this.ownsExclusive()&&!this.paused});
        } catch { /* Optional observation cannot change the outcome of business sync. */ }
      }
      this.status.phase="idle"; this.publishFailureStatus(options.branchId);
      result={ ok:true,...pushed,...pulled,historyHoldOnly:Boolean(this.status.historyUploadHeld&&![...this.unresolved().values()].some(failure=>failure.branchId===String(options.branchId??''))) };
    } catch(error) {
      const failedTable=String(error?.table??error?.detail??"").trim();
      this.status.phase="idle";
      const message=this.rememberFailure(error,options,failedDirection);
      const code=String(error?.code??"ESYNC");
      result=retainDiagnostic({ ok:false,code,error:message,table:failedTable||null,...sqlErrorDiagnostic(error) },error);
    } finally {
      this.running=false;
      this.status.activeWork=null;
      require("./record-days.cjs").recordWork(this,options.branchId,null);
      this.status.currentTable=null;
      await this.refresh(options.branchId);
      this.publish(this.snapshot());
    }
    return retainDiagnostic({ ...result, ...this.snapshot() }, result);
  }
  pause(){this.paused=true;this.publish(this.snapshot());return this.snapshot();}
  resume(){this.paused=false;this.publish(this.snapshot());return this.snapshot();}
  recordVerification(report){this.status.lastComparedAt=report.comparedAt??new Date().toISOString();this.status.lastVerifiedAt=report.verified?this.status.lastComparedAt:this.status.lastVerifiedAt;this.status.tables=report.tables??[];this.publish(this.snapshot());return this.snapshot();}
  recordHistoryRecovery(state){this.status.historyRecovery={...state};this.publish(this.snapshot());return this.snapshot();}
}
module.exports = { SyncCoordinator };
