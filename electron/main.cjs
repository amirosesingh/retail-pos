const { recordId } = require("./sync/uuid-fields.cjs");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const net = require("node:net");
const { randomUUID, createHash } = require("node:crypto");
const { spawn } = require("node:child_process");
const { app, BrowserWindow, ipcMain, screen, dialog, session, shell, safeStorage, Menu, net: electronNet } = require("electron");

require("./window-rendering.cjs").configureWindowRendering(app);

const updater = require("./updater.cjs");
const terminalStore = require("./terminal-store.cjs");
const configStore = require("./config-store.cjs");
const brandingStore = require("./branding-store.cjs");
const health = require("./health.cjs");
const recovery = require("./recovery.cjs");
const netHttp = require("./net.cjs");
// Every channel argument arriving from the window goes through these checks.
const guard = require("./ipc-guard.cjs");
const diagnostics = require("./diagnostics.cjs");
const serverKeys = require("./server-keys.cjs");
const cloudCredentials = require("./cloud-credentials.cjs");
const storageHygiene = require("./storage-hygiene.cjs");
const { createSecureConfig } = require("./db/secure-config.cjs");
const { ConnectionManager } = require("./db/connection-manager.cjs");
const { DatabaseService } = require("./db/service.cjs");
const { ShiftRecoveryMetadataInstaller, RecoveryMetadataGate, shouldRetryRecoveryMetadata, packageFiles } = require("./db/shift-recovery-metadata.cjs");
const { BackupService } = require("./db/backup.cjs");
const { JobRepository } = require("./jobs/repository.cjs");
const { JobManager } = require("./jobs/manager.cjs");
const { LocalDataLifecycle } = require("./jobs/lifecycle.cjs");
const { reconciliationError, MEMBERSHIP_TABLES } = require("./sync/reconciliation.cjs");
const { loadRegistry } = require("./db/schema-registry.cjs");
const { CheckpointRepository } = require("./sync/checkpoints.cjs");
const { ChangeReader } = require("./sync/change-reader.cjs");
const { PushWorker } = require("./sync/push-worker.cjs");
const { PullWorker } = require("./sync/pull-worker.cjs");
const { ConflictRepository } = require("./sync/conflicts.cjs");
const { SyncCoordinator } = require("./sync/coordinator.cjs");
const { installedGroupedSettingsPilot } = require("./sync/grouped-store-settings.cjs");
const { CloudClient } = require("./sync/cloud-client.cjs");
const { HeldStatusRecovery } = require("./sync/held-status-recovery.cjs");
const closeWriteBarrier = new (require("./sync/write-barrier.cjs").WriteBarrier)();
const recoveryMetadataGate = new RecoveryMetadataGate();
const { createTelemetry } = require("./telemetry.cjs");
const { OperationsRepository } = require("./db/repositories/operations.cjs");
const { ShiftSyncJournal } = require("./db/shift-sync-journal.cjs");
const { readAnalytics } = require("./db/repositories/analytics.cjs");
const { aggregatePolicy } = require("./db/write-policy.cjs");
const { AggregateRepository } = require("./db/repositories/aggregates.cjs");
const { ReceiptRepository } = require("./db/repositories/receipts.cjs");
const { AuthorizationRulesRepository } = require("./db/repositories/authorization-rules.cjs");
const { applyMigrations, ensureDatabase, migrationBundleSql } = require("./db/migrations.cjs");
const { discoverLocalSqlServers } = require("./db/local-server-discovery.cjs");
const ipcPrivilege = require("./ipc-privilege.cjs");
const adminSession = require("./admin-session.cjs");
let sessionAdoptionRevision = 0;
let offlineStaffLoginWitness = null;
const { listSyncedStaff, verifySyncedStaffPin, verifySyncedApprovalPin } = require("./synced-staff-login.cjs");

const databaseManager = new ConnectionManager();
const terminalOnlineRecovery = require("./terminal-online-recovery.cjs").createTerminalOnlineRecovery({
  app, safeStorage, configStore, terminalStore, cloudCredentials,
  activationBoundary: require("./verified-activation.cjs"),
});
const currentLocalAdmission = require("./current-local-admission.cjs").createCurrentLocalAdmission({
  app, safeStorage, onlineRecovery: terminalOnlineRecovery, terminalStore,
  activationBoundary: require("./verified-activation.cjs"),
});
const databaseConfig = createSecureConfig({ app, safeStorage, configStore, recoveryLocal: currentLocalAdmission });
const databaseService = new DatabaseService({
  secureConfig: databaseConfig,
  manager: databaseManager,
  localRecoveryPending: () => currentLocalAdmission.pending(),
  recoveryLocal: currentLocalAdmission,
  migrate: (profile) => applyMigrations(databaseManager, profile),
  prepareRecoveryMetadata: prepareShiftRecoveryMetadata,
  log: diagnostics.logConnection,
  startupPaused:()=>syncCoordinator.paused,
  startupIdentity:()=>{const terminal=terminalStore.read();return [authorizationServerUrl(),cloudCredentials.read()?.url??"",terminal?[terminal.tokenId,terminal.deviceUse,terminal.locationId,terminal.storeId,terminal.branchId]:null];},
  publishStartupActivity:(activity)=>{
    startupWindow?.update({ startupActivity: activity });
    if(mainWindow&&!mainWindow.isDestroyed())mainWindow.webContents.send("database:startup-activity",activity);
  },
  publish: (state) => {
    startupWindow?.update(state);
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send("database:state", state);
  },
});
const backupService = new BackupService(databaseManager,databaseConfig);
const jobRepository = new JobRepository(databaseManager);
const jobManager = new JobManager(jobRepository, { publish: (job) => { for (const win of BrowserWindow.getAllWindows()) win.webContents.send("jobs:state", job); } });
const syncRegistry = loadRegistry();
const syncCheckpoints = new CheckpointRepository(databaseManager);
const syncCloud = new CloudClient({ configStore, terminalStore, connectionManager: databaseManager,financialBasisContext:()=>({projectOrigin:cloudCredentials.read({strict:true})?.url,branchId:localBranchId()}) });
const shiftAuthorKeys = require("./security/shift-author-key.cjs").createShiftAuthorKeys({safeStorage,directory:()=>app.getPath("userData")});
const shiftAuthority = new (require("./shift-authority.cjs").ShiftAuthorAuthority)({
  keys:shiftAuthorKeys,session:adminSession,connectionManager:databaseManager,
  terminal:()=>terminalStore.read(),project:()=>cloudCredentials.read({strict:true})?.url,
  branch:()=>localBranchId(),isManagementDevice:()=>isManagementDevice(),backendUrl:()=>authorizationServerUrl(),
});
const { installedStockHistoryEnrollment, createStockHistoryRuntime } = require("./stock-history-runtime.cjs");
const stockHistory = createStockHistoryRuntime({
  enrollment: installedStockHistoryEnrollment(process.env),
  allowPreopening: /^\d+\.\d+\.\d+-beta\.\d+$/.test(app.getVersion()) ||
    (!app.isPackaged && process.env.POS_RELEASE_CHANNEL === 'beta'),
  manager: databaseManager, cloud: syncCloud, keys: shiftAuthorKeys, session: adminSession,
  terminal:()=>terminalStore.read(), branch:localBranchId, project:()=>cloudCredentials.read({strict:true})?.url,
  stocktakeBackend: {
    drain: options => syncCoordinator.runFinal(options),
    enroll: request => syncCloud.enrollStocktake(request),
    approveFinancial: request => syncCloud.approveStocktakeFinancial(request),
    loadLease: ({ branchId, terminalId, databaseId, stocktakeId }, purpose) =>
      syncCloud.loadStocktakeLease({ branchId, terminalId, databaseId, stocktakeId, purpose }),
    loadRelease: ({ branchId, terminalId, databaseId, stocktakeId }) =>
      syncCloud.loadStocktakeRelease({ branchId, terminalId, databaseId, stocktakeId }),
    resumeRollout: request => syncCloud.automaticStockRollout("resume-rollout", request),
    joinRollout: request => syncCloud.automaticStockRollout("join-rollout", request),
    rolloutRoster: request => syncCloud.automaticStockRollout("rollout-roster", request),
    finishRollout: request => syncCloud.automaticStockRollout("finish-rollout", request),
  },
  ready:()=>{
    const state=databaseService.snapshot();
    return process.platform==="win32" && app.hasSingleInstanceLock() && !safeMode &&
      (!quitting || closeWriteBarrier.sealed) && !jobManager.running && !localDataPreparePromise &&
      state.enabled && state.configured && state.connected && state.tradingReady && !isManagementDevice();
  },
});
const changeReader = new ChangeReader(databaseManager, syncRegistry, {reviewedShiftRecovery:{
  prepare:graph=>legacyShiftRecovery?.prepareCoverage(graph),
  verify:(tx,token,graph,branch)=>legacyShiftRecovery.verifyCoverage(tx,token,graph,branch),
}});
const conflictRepository = new ConflictRepository(databaseManager);
const uploadCashCheckout = wire => cashCheckoutRuntime.upload(wire);
const uploadGroupedRefund = wire => groupedRefundRuntime.upload(wire);
const wholesaleRuntime = require("./sync/wholesale-runtime.cjs").createWholesaleRuntime({
  config: process.env.POS_WHOLESALE_TILL_ENROLLMENT, manager:databaseManager, authority:shiftAuthority,
  keys:shiftAuthorKeys, cloud:syncCloud, stockHistory:stockHistory.capture, ready:()=>{
    const state=databaseService.snapshot();
    const terminal=terminalStore.read();
    const registration=require("./verified-activation.cjs").binding(terminal);
    return registration?.mode==="operations" && registration.platform==="pc" &&
      recordId(registration.branchId)===recordId(localBranchId()) && /^[a-f0-9]{64}$/.test(terminal.deviceBindingProof??"") &&
      syncCoordinator.ownsExclusive() && !syncCoordinator.paused && !quitting &&
      process.platform==="win32" && app.hasSingleInstanceLock() && !safeMode && !jobManager.running &&
      !localDataPreparePromise && state.enabled && state.configured && state.connected && state.tradingReady &&
      adminSession.hasPosAuthority() && adminSession.identity()?.level==="admin" && !isManagementDevice();
  },
});
const uploadWholesale=(...input)=>wholesaleRuntime.upload(...input);
const legacyPushWorker = new PushWorker({ reader:changeReader,cloud:syncCloud,checkpoints:syncCheckpoints,registry:syncRegistry,validateAuthor:proof=>shiftAuthority.validatePending(proof),validateClosingStart:proof=>shiftAuthority.validatePendingClosingStart(proof),uploadCashCheckout,uploadWholesale,uploadGroupedRefund,stockHistory:stockHistory.uploader });
let legacyShiftRecovery;
const legacyRecoveryRuntime = require("./sync/legacy-shift-recovery-runtime.cjs").createLegacyShiftRecoveryRuntime({
  reader:changeReader,recovery:()=>legacyShiftRecovery,enabled:supportsLegacyShiftRecovery,activeBranch:localBranchId,
  captureSource:()=>{
    const pool=databaseManager.pool;
    const identity=()=>JSON.stringify([databaseManager.profile,terminalStore.read(),authorizationServerUrl(),cloudCredentials.read()?.url??null]);
    const expected=identity();
    return ()=>{if(databaseManager.pool!==pool||identity()!==expected)throw Object.assign(new Error("The configured sync source changed. Saved work remains pending."),{code:"SYNC_BRANCH_FORBIDDEN",table:"shifts"});};
  },
});
const groupedSettingsPilot = installedGroupedSettingsPilot(process.env);
const pullWorker = new PullWorker({ connectionManager:databaseManager,cloud:syncCloud,checkpoints:syncCheckpoints,registry:syncRegistry,reader:changeReader,conflicts:conflictRepository,publish:publishBusinessChange });
const syncCoordinator = new SyncCoordinator({
  pushWorker: {reader:legacyRecoveryRuntime.reader,cloud:syncCloud,stockHistory:stockHistory.uploader,
    run:options=>legacyRecoveryRuntime.run(options,value=>shiftFinancialRuntime.runPush(value))},
  pullWorker,
  recoverHeldStatuses:recoverLocalHeldStatuses,
  groupedSettingsPilot: groupedSettingsPilot?.enrollment,
  groupedSettingsPilotMode: groupedSettingsPilot?.mode,
  uploadStoreSettingsEdit: () => storeSettingsEdits.upload(),
  observeStockFrontier: options => stockHistory.observe(options),
  downloadStockHistory: options => stockHistory.download(options),
  publish: (state) => { for (const win of BrowserWindow.getAllWindows()) win.webContents.send("sync:state",{...legacyRecoveryRuntime.status(state),management:isManagementDevice()}); },
});
const { cashSenderEnrollment, createCashCheckoutRuntime } = require("./sync/cash-checkout-runtime.cjs");
const configuredCashSender = cashSenderEnrollment(process.env);
const cashCheckoutRuntime = createCashCheckoutRuntime({
  configured: configuredCashSender, cloud: syncCloud, connectionManager: databaseManager,
  registry: syncRegistry, coordinator: syncCoordinator, authority: shiftAuthority,
  handoff: proof => pullWorker.cashSenderHandoff(proof, groupedSettingsPilot),
  ready: () => {
    const state = databaseService.snapshot();
    return process.platform === "win32" && app.hasSingleInstanceLock() && !safeMode &&
      (!quitting || closeWriteBarrier.sealed) && !jobManager.running && !localDataPreparePromise &&
      state.enabled && state.configured && state.connected && state.tradingReady;
  },
});
const storeSettingsEdits = require("./sync/store-settings-edit-runtime.cjs").createStoreSettingsEditRuntime({
  pilot: groupedSettingsPilot,
  installationGeneration: process.env.POS_GROUPED_SETTINGS_EDIT_INSTALLATION_GENERATION,
  coordinator: syncCoordinator, cloud: syncCloud, connectionManager: databaseManager, registry: syncRegistry,
  ready: () => {
    const state = databaseService.snapshot();
    return process.platform === "win32" && app.hasSingleInstanceLock() && !safeMode && !quitting &&
      !closeWriteBarrier.sealed && !jobManager.running && !localDataPreparePromise &&
      state.enabled && state.configured && state.connected && state.tradingReady;
  },
  actor: () => {
    const current = adminSession.identity();
    if (current?.source !== "pos" || !current.settingsPersonId ||
        !(adminSession.hasLevel("admin") || adminSession.hasPermission("can_access_pos_settings"))) return null;
    return { personId: current.settingsPersonId, branchId: recordId(current.branchId), epoch: adminSession.epoch() };
  },
});
const refreshPinApprovalActivity = require("./sync/approval-activity-wake.cjs").createApprovalActivityWake({
  coordinator: syncCoordinator, manager: databaseManager, registry: syncRegistry, reader: changeReader,
  publish: publishBusinessChange, runApply: work => closeWriteBarrier.run(work),
  capture: capturePinApprovalActivity,
});
const { createOfflineStaffRefresh, matchesHostedStaffSession, refreshAfterPreparation } = require("./sync/offline-staff-refresh.cjs");
const refreshOfflineStaff = createOfflineStaffRefresh({
  cloud: syncCloud, manager: databaseManager, coordinator: syncCoordinator, registry: syncRegistry,
  reader: changeReader, runApply: work => closeWriteBarrier.run(() =>
    !jobManager.running && !localDataPreparePromise ? work() : false),
});
// Main-private ownership evidence for retaining, not executing, an interrupted
// history-only v1 job. No renderer flag or job timestamp can supply this proof.
async function ownsHistoryRecoveryExecution({jobId,source,requestParent=null}={}){
  const same=()=>{
    if(app.hasSingleInstanceLock()!==true||syncCoordinator.ownsExclusive()!==true||!source||source.pool!==databaseManager.pool)return false;
    const current=syncCloud.requestContext(false),running=jobManager.running;
    return current.pool===source.pool&&current.fingerprint===source.fingerprint&&recordId(syncCloud.terminalId())===source.terminalId&&
      (!running||running.job_type==='history_index_recovery_v1'&&recordId(running.job_id)===recordId(jobId));
  };
  try{
    if(!same()||typeof source.databaseGuid!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(source.databaseGuid))return false;
    const request=requestParent?new(databaseManager.sql().Request)(requestParent):source.pool.request();
    const result=await request.query('SELECT LOWER(CONVERT(nvarchar(36),database_guid)) database_guid FROM sys.database_recovery_status WHERE database_id=DB_ID();');
    return same()&&result.recordset?.length===1&&result.recordset[0].database_guid===source.databaseGuid;
  }catch{return false;}
}
const localDataLifecycle = new LocalDataLifecycle({ connectionManager:databaseManager,databaseService,jobManager,jobRepository,registry:syncRegistry,cloud:syncCloud,syncCoordinator,checkpoints:syncCheckpoints,reader:changeReader,publish:publishBusinessChange,historyExecutionProof:ownsHistoryRecoveryExecution,recoverHeldStatuses:recoverLocalHeldStatuses });
function managementStockReplicaReady() {
  const state = databaseService.snapshot();
  return process.platform === "win32" && app.hasSingleInstanceLock() && !safeMode && !quitting &&
    !syncCoordinator.paused && state.enabled && state.configured && state.connected && state.tradingReady &&
    !state.localRecoveryPending;
}
const managementInventorySource = require("./sync/management-inventory-source.cjs").createManagementInventorySource({
  manager: databaseManager, cloud: syncCloud, registry: syncRegistry, ready: managementStockReplicaReady,
});
const downloadManagementStockHistory = require("./sync/management-stock-history.cjs").createManagementStockHistory({
  manager: databaseManager, cloud: syncCloud, ready: managementStockReplicaReady,
});
const managementReplica = new (require("./sync/management-replica.cjs").ManagementReplica)({
  cloud: syncCloud, databaseService, connectionManager: databaseManager, lifecycle: localDataLifecycle,
  jobs: jobRepository, coordinator: syncCoordinator,
  verifyCurrentInventory: () => managementInventorySource.verifyNext(),
  downloadStockHistory: () => downloadManagementStockHistory(work =>
    syncCoordinator.withExclusive(() => work(() => syncCoordinator.ownsExclusive() && !syncCoordinator.paused))),
});
const mainTelemetry = createTelemetry({ databaseService,syncCoordinator,jobRepository,configStore,terminalStore,app });
const operationsRepository = new OperationsRepository(databaseManager, syncRegistry, {
  stockHistory:stockHistory.capture,
  sessionGuard:async(branch,shift,opening)=>{
    const epoch=adminSession.epoch(),pool=databaseManager.pool;
    const check=await require("./db/shift-session-guard.cjs").verifyOnline(syncCloud,branch,shift,require("electron").net.isOnline(),opening);
    return ()=>{
      check();
      if(epoch!==adminSession.epoch() || pool!==databaseManager.pool || branch!==localBranchId())
        throw Object.assign(new Error("Shift sign-in context changed."),{code:"ESYNC_REQUEST_CONTEXT_CHANGED"});
    };
  }
});
const heldStatusRecovery = new HeldStatusRecovery({manager:databaseManager,registry:syncRegistry,cloud:syncCloud,publish:publishBusinessChange});
const shiftSyncJournal = new ShiftSyncJournal(operationsRepository,{authorRequired:true});
// Main-private FIN62 seam. No renderer/IPC configuration and no activation.
const shiftFinancialDraftProvider = null;
const aggregateRepository = new AggregateRepository(databaseManager, operationsRepository);
const receiptRepository = new ReceiptRepository(databaseManager, syncCloud, { stockHistory:stockHistory.capture });
const groupedRefundRuntime = require("./sync/grouped-refund-runtime.cjs").createGroupedRefundRuntime({
  configured: configuredCashSender, cash: cashCheckoutRuntime, cloud: syncCloud, coordinator: syncCoordinator, connectionManager: databaseManager,
  authority: shiftAuthority, legacyRepository: () => receiptRepository,
});
const shiftFinancialRuntime = new (require('./db/shift-financial-runtime.cjs').ShiftFinancialRuntime)({
  manager:databaseManager,cloud:syncCloud,terminal:()=>terminalStore.read(),authority:shiftAuthority,
  vault:require('./security/financial-capability-vault.cjs').createFinancialCapabilityVault({safeStorage,directory:()=>app.getPath('userData')}),
  operationsRepository,registry:syncRegistry,checkpoints:syncCheckpoints,uploadCashCheckout,uploadWholesale,uploadGroupedRefund,stockHistory:stockHistory.uploader,
  legacy:{aggregate:aggregateRepository,receipts:receiptRepository,journal:shiftSyncJournal,push:legacyPushWorker},
});
const authorizationRulesRepository = new AuthorizationRulesRepository(databaseManager);
const { OfflineApprovalService, OfflineApprovalStore } = require("./offline-approval-service.cjs");
function captureOfflineApprovalScope(permission = "can_process_sale") {
    const identity = adminSession.identity(), terminal = terminalStore.read();
    if (!adminSession.hasPosAuthority() || !adminSession.hasPermission(permission) || !identity?.authorId || isManagementDevice() || !databaseManager.pool || !databaseService.snapshot().tradingReady || !terminal?.tokenId || !localBranchId())
      throw Object.assign(new Error("Sign in on the registered branch terminal before approving a bill."), { code: "EPRIVILEGE" });
    adminSession.touch();
    const pool = databaseManager.pool, epoch = adminSession.epoch();
    const stamp = () => JSON.stringify([adminSession.identity(), adminSession.epoch(), terminalStore.read(), databaseManager.profile, authorizationServerUrl(), cloudCredentials.read()?.url]);
    const expected = stamp();
    const assertCurrent = () => { if (databaseManager.pool !== pool || stamp() !== expected) throw Object.assign(new Error("The signed-in operator or terminal changed. Request approval again."), { code: "EAPPROVAL_CONTEXT" }); };
    return { branchId: localBranchId(), terminalId: recordId(terminal.tokenId), requester: identity.canonicalSubject ?? identity.subject, requesterId: recordId(identity.authorId), epoch, assertCurrent };
}
const {createClearanceCheckout,saleWrites:hasClearanceSaleWrites}=require("./clearance-checkout.cjs");
const verifyClearanceCheckout=createClearanceCheckout({
  manager:databaseManager,store:new OfflineApprovalStore(databaseManager,operationsRepository),
  captureScope:()=>captureOfflineApprovalScope(),
  verifyHosted:require("./clearance-hosted-authority.cjs").createHostedClearanceVerifier({backend:()=>authorizationServerUrl(),terminal:()=>terminalStore.read()})
});
const offlineApprovalService = new OfflineApprovalService({
  captureScope: () => captureOfflineApprovalScope(),
  verify: (username, pin, scope) => verifySyncedApprovalPin(databaseManager.pool, username, pin, scope.branchId,
    { verifyTotp: approvalTokenVerifier.verify, identifyTotp: approvalTokenVerifier.identify, prepareTotp: approvalTokenVerifier.prepare }),
  store: new OfflineApprovalStore(databaseManager, operationsRepository),
});
const refundApprovalService = new (require("./refund-approval-service.cjs").RefundApprovalService)({
  captureScope: () => captureOfflineApprovalScope("can_process_refund"),
  allowPin: () => true,
  captureSource: captureRefundApprovalSource,
  readPending: (scope, saleId, operationId, tx) => require("./sync/refund-recovery-native.cjs").readPendingOriginal(databaseManager, scope, saleId, operationId, tx),
  verifyHosted: require("./refund-hosted-authority.cjs").createHostedRefundVerifier({ backend: () => authorizationServerUrl(), terminal: () => terminalStore.read() }),
  verify: (username, pin, scope) => verifySyncedApprovalPin(databaseManager.pool, username, pin, scope.branchId,
    { verifyTotp: approvalTokenVerifier.verify, identifyTotp: approvalTokenVerifier.identify, prepareTotp: approvalTokenVerifier.prepare }),
  store: new OfflineApprovalStore(databaseManager, operationsRepository),
});
const legacyRecoveryAuthority = new (require("./legacy-shift-recovery-authority.cjs").LegacyShiftRecoveryAuthority)({
  keys:shiftAuthorKeys,session:adminSession,connectionManager:databaseManager,
  terminal:()=>terminalStore.read(),project:()=>cloudCredentials.read({strict:true})?.url,
  branch:()=>localBranchId(),isManagementDevice:()=>isManagementDevice(),backendUrl:()=>authorizationServerUrl(),
});
const recoveryScope = (tx, value) => legacyShiftRecovery?.assertScope(tx, value) === true;
const recoveryEvidence = new (require("./db/shift-recovery-evidence.cjs").ShiftRecoveryEvidenceStore)({
  connectionManager:databaseManager,registry:syncRegistry,assertScope:recoveryScope,
});
const recoveryOutbox = new (require("./db/legacy-shift-recovery-outbox.cjs").LegacyShiftRecoveryOutbox)({
  connectionManager:databaseManager,registry:syncRegistry,evidenceStore:recoveryEvidence,authority:legacyRecoveryAuthority,
  assertScope:recoveryScope,assertReceipt:require("./sync/legacy-shift-recovery-receipt.cjs").assertLegacyRecoveryReceipt,
});
legacyShiftRecovery = new (require("./sync/legacy-shift-recovery-service.cjs").LegacyShiftRecoveryService)({
  connectionManager:databaseManager,registry:syncRegistry,cloud:syncCloud,evidenceStore:recoveryEvidence,outbox:recoveryOutbox,authority:legacyRecoveryAuthority,
  adopter:new (require("./sync/reviewed-shift-adoption.cjs").ReviewedShiftAdoption)({
    connectionManager:databaseManager,registry:syncRegistry,evidenceStore:recoveryEvidence,outbox:recoveryOutbox,authority:legacyRecoveryAuthority,
    assertScope:recoveryScope,assertReceipt:require("./sync/legacy-shift-recovery-receipt.cjs").assertLegacyRecoveryReceipt,
  }),
  readContext:()=>{
    const binding = require("./verified-activation.cjs").binding(terminalStore.read());
    if (!binding || binding.mode !== "operations" || binding.platform !== "pc" || isManagementDevice())
      throw Object.assign(new Error("Saved closing recovery requires its registered Operations terminal."),{code:"SYNC_BRANCH_FORBIDDEN"});
    const source = syncCloud.financialBasisIdentity(localBranchId(),"00000000-0000-0000-0000-000000000000").identity;
    const hash = value => createHash("sha256").update(JSON.stringify(value),"utf8").digest("hex");
    return {branchId:source.branchId,terminalId:source.terminalId,backendOriginHash:hash([source.backend,source.projectOrigin]),profileKey:hash(source)};
  },
});

const heldSaleReview = new (require("./sync/held-sale-review.cjs").HeldSaleReview)({
  connectionManager: databaseManager, registry: syncRegistry, cloud: syncCloud, authority: legacyRecoveryAuthority,
});

const recoveryMetadataInstaller = new ShiftRecoveryMetadataInstaller({
  manager: databaseManager,
  // Implementation/isolated-test approval is not permission for fleet DDL.
  // A separately reviewed rollout must pin the final approved SQL hash here.
  approvedArtifactHash: null,
  verified: () => legacyShiftRecovery.invalidateCapability(),
});
async function recoverLocalHeldStatuses({branchId,onActivity=()=>{},requireExactHold=false}={}) {
  const deferred=code=>({updated:0,reviewRequired:0,deferred:true,code});
  try {
    const terminal=terminalStore.read(),registered=require("./verified-activation.cjs").binding(terminal);
    const ready=()=>{const state=databaseService.snapshot();return Boolean(process.platform==="win32"&&app.hasSingleInstanceLock()&&syncCoordinator.ownsExclusive()&&!syncCoordinator.paused&&!safeMode&&!quitting&&!closeWriteBarrier.sealed&&state.enabled&&state.configured&&state.connected&&state.tradingReady&&databaseManager.pool&&registered?.mode==="operations"&&registered.platform==="pc"&&!isManagementDevice()&&recordId(localBranchId())===recordId(branchId)&&recordId(registered.branchId)===recordId(branchId));};
    if(!ready()||!terminal?.tokenId||! /^[a-f0-9]{64}$/.test(String(terminal.deviceBindingProof??"")))return deferred("EHELD_STATUS_CONTEXT");
    const source=syncCloud.requestContext(false),sourceFingerprint=source.fingerprint,pool=databaseManager.pool;
    const identity=()=>JSON.stringify([databaseManager.profile,databaseConfig.profile(),terminalStore.read(),authorizationServerUrl(),cloudCredentials.read()?.url??null]);
    const expected=identity(),assertCurrent=()=>{const current=syncCloud.requestContext(false);if(!ready()||databaseManager.pool!==pool||identity()!==expected||current.pool!==pool||current.fingerprint!==sourceFingerprint)throw Object.assign(new Error("Held ticket recovery source changed."),{code:"EHELD_STATUS_CONTEXT"});};
    assertCurrent();
    const sql=databaseManager.sql(),result=(await new sql.Request(pool,{requestTimeout:5000}).input("database",sql.NVarChar(128),databaseManager.profile.database).input("branch",sql.NVarChar(128),branchId).query(`
      DECLARE @transactions int=@@TRANCOUNT,@implicit int=CONVERT(int,@@OPTIONS&2);
      IF @transactions<>0 OR @implicit<>0 BEGIN RAISERROR('Held recovery requires an unowned SQL session.',16,1);RETURN;END;
      SELECT LOWER(CONVERT(varchar(36),database_guid)) database_guid,DB_NAME() database_name,DB_ID(@database) configured_id,DB_ID() actual_id,
        CASE WHEN EXISTS(SELECT 1 FROM dbo.held_orders WHERE store_id=@branch AND status IN(N'draft',N'held',N'waiting',N'ready')) THEN 1 ELSE 0 END has_tickets
      FROM sys.database_recovery_status WHERE database_id=DB_ID();`)).recordset;
    assertCurrent();
    if(result?.length!==1||! /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(result[0].database_guid)||typeof result[0].database_name!=="string"||!result[0].database_name||result[0].configured_id!==result[0].actual_id||!Number.isInteger(result[0].actual_id)||result[0].actual_id<5||![0,1].includes(result[0].has_tickets))return deferred("EHELD_STATUS_CONTEXT");
    if(!result[0].has_tickets)return{updated:0,reviewRequired:0,deferred:false,code:null};
    try{onActivity({phase:"checking",table:"held_orders"});}catch{/* Presentation grants no recovery authority. */}
    const recovered=await heldStatusRecovery.reconcile({branchId:recordId(branchId),terminalId:recordId(terminal.tokenId),profile:databaseManager.profile,assertCurrent,sourceKey:createHash("sha256").update(expected).digest("hex"),expectedDatabaseGuid:result[0].database_guid,expectedDatabaseName:result[0].database_name,requireExactHold});
    assertCurrent();return recovered;
  } catch(error) {
    const code=/^EHELD_STATUS_[A-Z_]{1,40}$/.test(String(error?.code??""))?error.code:"EHELD_STATUS_RETRY";
    diagnostics.logConnection("held-status-recovery",{code});
    return deferred(code);
  }
}
async function prepareShiftRecoveryMetadata({profile,pool,assertCurrent}) {
  if(process.platform!=="win32" || !supportsLegacyShiftRecovery() || !app.hasSingleInstanceLock())
    return {available:false,state:"not_applicable"};
  const identity=()=>JSON.stringify([databaseManager.profile,databaseConfig.profile(),terminalStore.read(),authorizationServerUrl(),cloudCredentials.read()?.url??null]);
  const expected=identity();
  const assertBound=()=>{
    assertCurrent();
    if(databaseManager.pool!==pool || identity()!==expected || !supportsLegacyShiftRecovery() || !app.hasSingleInstanceLock() || quitting || safeMode)
      throw Object.assign(new Error("The recovery preparation source changed."),{code:"ERECOVERY_METADATA_CONTEXT"});
  };
  return recoveryMetadataGate.prepare({
    coordinator:syncCoordinator,assertCurrent:assertBound,
    isBusy:()=>Boolean(quitting || safeMode || closePreparation || closeWriteBarrier.sealed || jobManager.running || localDataPreparePromise),
    work:async()=>{
      assertBound();
      const activity=databaseService.beginStartupActivity?.()??{report:()=>{},finish:()=>{}};
      try{
        activity.report({phase:"metadata_packagecheck"});
        packageFiles(); // No SQL, even the identity read, precedes package pins.
        assertBound();activity.report({phase:"metadata_probe"});
        const request=new(databaseManager.sql().Request)(pool,{requestTimeout:5000});
        const source=(await request.input("configuredDatabase",databaseManager.sql().NVarChar(128),profile.database).query(`
          DECLARE @transactions int,@implicit int;
          SELECT @transactions=@@TRANCOUNT,@implicit=CONVERT(int,@@OPTIONS&2);
          IF @transactions<>0 OR @implicit<>0 BEGIN RAISERROR('Recovery preparation requires an unowned SQL session.',16,1);RETURN;END;
          SELECT LOWER(CONVERT(varchar(36),database_guid)) database_guid,DB_NAME() database_name,
            DB_ID(@configuredDatabase) configured_database_id,DB_ID() current_database_id,
            @transactions transaction_count,XACT_STATE() transaction_state,@implicit implicit_transactions
          FROM sys.database_recovery_status WHERE database_id=DB_ID();`)).recordset;
        assertBound();
        const row=source?.[0];
        if(source?.length!==1 || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(row.database_guid) || typeof row.database_name!=="string" || !row.database_name || row.database_name.length>128 || !Number.isInteger(row.current_database_id) || row.current_database_id<5 || row.configured_database_id!==row.current_database_id || row.transaction_count!==0 || ![0,1].includes(row.transaction_state) || row.implicit_transactions!==0)
          throw Object.assign(new Error("The active database identity could not be verified."),{code:"ERECOVERY_METADATA_CONTEXT"});
        return await recoveryMetadataInstaller.prepare({profile,expectedDatabaseGuid:row.database_guid,expectedDatabaseName:row.database_name,assertCurrent:assertBound,onProgress:activity.report});
      }
      // Preparing schema is not proof that retained business data recovered.
      // Keep any existing recovery warning until the normal lifecycle succeeds.
      finally{activity.finish(undefined,{complete:false});}
    },
  });
}

function publishBusinessChange(change){
  for(const win of BrowserWindow.getAllWindows()){
    try{if(!win.isDestroyed()&&!win.webContents.isDestroyed())win.webContents.send("business:changed",change);}
    catch{/* the commit remains successful if a renderer is closing */}
  }
}

const { createApprovalTokenVerifier } = require("./approval-token-verifier.cjs");
const approvalVerifierKey = require("./approval-token-key.cjs").createApprovalKey({
  safeStorage, directory: () => app.getPath("userData"), terminal: () => terminalStore.read(),
  origin: () => `${authorizationServerUrl()}|${cloudCredentials.read()?.url ?? ""}`,
});
const ownApprovalTokenVault = require("./approval-token-vault.cjs").createApprovalTokenVault({
  safeStorage, directory: () => app.getPath("userData"),
  binding: () => { const token = terminalStore.read()?.tokenId; const project = cloudCredentials.read()?.url; return token && project ? `${token}|${project}` : null; },
});
const approvalTokenVerifier = createApprovalTokenVerifier({
  safeStorage, directory: () => app.getPath("userData"), terminal: () => terminalStore.read(),
  branch: () => localBranchId(), origin: () => `${authorizationServerUrl()}|${cloudCredentials.read()?.url ?? ""}`,
  fetchBundle: async terminalToken => {
    const url = authorizationServerUrl(); if (!url) return null;
    const abort = new AbortController(); const timer = setTimeout(() => abort.abort(), 10000);
    try {
      const response = await fetch(`${url}/api/v1/pos/sync?operation=authorization`, {
        method: "POST", signal: abort.signal, headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "approval_credentials", data: { action: "bundle", data: { terminalToken, deviceBindingProof:terminalStore.read()?.deviceBindingProof } } }),
      });
      return response.ok ? approvalVerifierKey.openEnvelope(await response.json()) : null;
    } finally { clearTimeout(timer); }
  },
});

function isManagementDevice(){const t=terminalStore.read();return Boolean(t?.tokenId&&t.deviceUse==="management"&&!t.locationId&&!t.storeId&&!t.branchId);}
function supportsLegacyShiftRecovery(){
  const binding=require("./verified-activation.cjs").binding(terminalStore.read());
  return Boolean(databaseManager.pool && binding?.mode==="operations" && binding.platform==="pc" && !isManagementDevice());
}
const activationBoundary = require("./verified-activation.cjs");
const terminalRepair = require("./terminal-repair.cjs").createTerminalRepair({
  terminalStore,activationBoundary,adminSession,databaseManager,databaseConfig,cloudCredentials,configStore,
  withExclusive:work=>syncCoordinator.withExclusive(work),canCheck:()=>!quitting&&!closeWriteBarrier.sealed,
  onlineRecovery:terminalOnlineRecovery,
  assertNoCurrentLocalAdmission:()=>currentLocalAdmission.assertNoCurrentAdmission(),
  onlineBusy:()=>closeWriteBarrier.active.size>1||recoveryMetadataGate.control.size>1||jobManager.running||Boolean(localDataPreparePromise)||
    ["enabled_connecting","enabled_validating","enabled_bootstrapping"].includes(databaseService.snapshot().state),
  onOnlineHold:()=>databaseService.holdLocalRecovery(),
});
function localBranchId(){
  if(isManagementDevice())return null;
  const terminal=terminalStore.read()??{};
  return [terminal.locationId,terminal.storeId,terminal.branchId]
    .map(value=>recordId(String(value??"").trim())).find(Boolean)??null;
}
function rememberVerifiedBranch(){ /* Account scope never assigns a physical terminal. */ }
function authorizedLocalBranch(){return activationBoundary.authorizedBranch(terminalStore.read(),adminSession.branchId());}
function captureOfflineStaffReplica(cashier, backendUrl, proof, level) {
  const ready = () => {
    const state = databaseService.snapshot();
    return process.platform === "win32" && !safeMode && !quitting && !closeWriteBarrier.sealed &&
      state.enabled && state.configured && state.connected && state.tradingReady;
  };
  if (!ready()) return null;
  const source = syncCloud.requestContext(false);
  const registration = activationBoundary.binding(source.terminal);
  const branchId = registration?.branchId;
  const id = recordId(cashier.id);
  const expected = { ...proof, id, username: cashier.username, level, branchId, permissions: cashier.permissions };
  // Renderer re-adoption can reverify the same hosted session while startup
  // settles. Require the same two proofs and the exact current POS authority.
  const sameSession = () => matchesHostedStaffSession(adminSession.identity(), syncCloud.requestContext(true).personProof, expected);
  if (registration?.mode !== "operations" || registration.platform !== "pc" || !branchId ||
      !/^[a-f0-9]{64}$/i.test(source.terminal.deviceBindingProof ?? "") ||
      branchId !== recordId(cashier.store_id) || branchId !== recordId(source.project?.branchId) ||
      !id || !sameSession() || !source.pool || !source.profile || source.base !== backendUrl ||
      !/^https:\/\//i.test(source.base) || !/^https:\/\//i.test(source.project?.projectOrigin ?? "") ||
      typeof cashier.username !== "string" || !cashier.username) return null;
  const expiresAt = Date.now() + 45_000;
  offlineStaffLoginWitness = expected;
  return Object.freeze({ pool: source.pool, branchId, id, expiresAt, username: cashier.username,
    role: cashier.role, roleSlug: cashier.role_slug, permissions: cashier.permissions,
    assertCurrent() {
      if (!ready() || Date.now() >= expiresAt || offlineStaffLoginWitness !== expected || !sameSession())
        throw Object.assign(new Error("The hosted sign-in for offline staff refresh changed."), { code: "EOFFLINE_STAFF_CONTEXT" });
      syncCloud.assertRequestContext(source, false);
    },
    release() { if (offlineStaffLoginWitness === expected) offlineStaffLoginWitness = null; },
  });
}
function capturePinApprovalActivity() {
  const ready = () => {
    const state = databaseService.snapshot();
    return process.platform === "win32" && app.hasSingleInstanceLock() && adminSession.hasPosAuthority() &&
      !safeMode && !quitting && !closeWriteBarrier.sealed && !syncCoordinator.paused &&
      state.enabled && state.configured && state.connected && state.tradingReady;
  };
  try {
    if (!ready()) return null;
    const source = syncCloud.requestContext(true);
    const registration = activationBoundary.binding(source.terminal);
    const branchId = registration?.branchId;
    const projectUrl = source.project?.projectOrigin?.replace(/\/+$/, "");
    const { sessionToken, accessToken } = source.personProof;
    const deviceBindingProof = source.terminal.deviceBindingProof;
    if (registration?.platform !== "pc" || registration.mode !== "operations" || !branchId ||
        recordId(adminSession.branchId()) !== branchId || recordId(source.project?.branchId) !== branchId ||
        !source.pool || !source.profile || !/^https:\/\//i.test(source.base) || !/^https:\/\//i.test(projectUrl ?? "") ||
        !sessionToken || accessToken || !/^[a-f0-9]{64}$/i.test(deviceBindingProof ?? "")) return null;
    const epoch = adminSession.epoch();
    return { key: `${epoch}:${source.fingerprint}`, pool: source.pool, branchId, projectUrl, sessionToken,
      backendUrl: source.base, terminalToken: registration.id, deviceBindingProof,
      assertCurrent() {
        if (!ready() || adminSession.epoch() !== epoch) throw new Error("The signed-in approval reader changed.");
        syncCloud.assertRequestContext(source, true);
      },
    };
  } catch { return null; }
}
async function assertSafeRegistrationChange(config){
  const retained=terminalStore.lastBinding({strict:true});
  const previous=activationBoundary.binding(retained);
  if(!previous&&(retained||terminalStore.wasProvisioned?.()))throw Object.assign(new Error("The previous terminal binding could not be read safely. Your saved setup has been kept."),{code:"EACTIVATION_STORE"});
  if(!previous||activationBoundary.sameBinding(previous,activationBoundary.binding(config)))return;
  if(!adminSession.hasLevel("admin")&&!adminSession.recoveryActive())throw Object.assign(new Error("An administrator must authorize terminal reassignment."),{code:"EPRIVILEGE"});
  if(!databaseManager.isConnected())throw Object.assign(new Error("Connect the local database before changing terminal registration so pending transactions can be checked."),{code:"EACTIVATION_REPAIR_DATABASE"});
  const branch=previous.branchId;
  // Management can have pending work from several branches in the same SQL
  // store. Inspect all unacknowledged work rather than treating null as a
  // branch or preventing a legitimate replacement activation forever.
  const summary=branch?await legacyRecoveryRuntime.reader.pendingSummary(branch):{
    pending:Number((await databaseManager.pool.request().query("SELECT COUNT_BIG(*) pending FROM dbo.sync_change_journal WHERE acknowledged_at IS NULL;")).recordset?.[0]?.pending??0),failed:0,
  };
  const conflicts=await conflictRepository.unresolved();
  if(summary.pending||summary.failed||conflicts?.length)throw Object.assign(new Error("Synchronize or review pending transactions before changing terminal registration."),{code:"EACTIVATION_REPAIR_PENDING"});
  if(branch && previous.id) await syncCoordinator.withExclusive(async () => {
    const pool = databaseManager.pool;
    const { assertStoreSettingsEditReassignmentClear } = require("./db/store-settings-edit-outbox.cjs");
    try {
      await assertStoreSettingsEditReassignmentClear(pool, { branchId: branch, terminalId: previous.id });
      if (pool !== databaseManager.pool) throw new Error("The local database changed.");
    } catch (error) {
      if (error?.code === "ESETTINGS_EDIT_PENDING")
        throw Object.assign(new Error("Synchronize or review the pending store settings edit before changing terminal registration."), { code: error.code });
      throw new Error("Store settings upload status could not be verified. Retry with the same local database connected.");
    }
  });
}
function recordRegistrationChange(previous,config){
  const before=activationBoundary.binding(previous),after=activationBoundary.binding(config);
  if(!before||activationBoundary.sameBinding(before,after))return;
  diagnostics.logConnection("activation.reassignment.succeeded",{category:"activation",stage:"reassignment",actor:adminSession.identity()?.subject??null,previousMode:before.mode,previousBranch:before.branchId,mode:after.mode,branch:after.branchId});
}
async function verifiedTerminalMirror(config,{strictProject=false}={}){
  const existing=terminalStore.read();
  activationBoundary.assertUnchanged(existing,config);
  if(existing&&(existing.deviceBindingProof||!config.deviceBindingProof))return {...existing};
  const backend=authorizationServerUrl();
  if(!backend||!config?.deviceBindingProof)throw new Error("Connect to the POS backend to verify this terminal registration.");
  const response=await fetch(`${backend}/api/public/terminal-pairing`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({tokenId:config.tokenId,proofHash:config.deviceBindingProof}),signal:AbortSignal.timeout(8000)});
  const result=await response.json();
  if(!response.ok||!result.approved)throw new Error("The terminal registration could not be verified.");
  if(strictProject){
    const project=String(cloudCredentials.read({strict:true})?.url??"").trim().replace(/\/+$/,"");
    if(!["used","active"].includes(result.status)||String(result.supabaseUrl??"").trim().replace(/\/+$/,"")!==project||String(config?.supabaseUrl??"").trim().replace(/\/+$/,"")!==project)
      throw new Error("The online database could not verify this replacement registration. Check the saved connection and retry.");
  }
  return activationBoundary.canonicalConfig(config,result.terminal,existing);
}
function stampVerifiedBranchOperations(operations,branchId,aggregateKind=null){
  const branchStampedTables=new Set(["audit_logs","shift_sessions","activity_events","authorization_requests","authorization_log","record_edits","member_verifications","entity_status_history"]);
  // Audit rows and staff shift sessions describe work performed on this
  // physical till. Renderer/session state can contain an older branch alias,
  // so Main replaces it with the branch verified from the sealed terminal.
  const verifiedBranchTables=new Set(["audit_logs","shift_sessions"]);
  // A sale performed on this physical till can only belong to the paired
  // terminal branch.  Stamp every financial child consistently so stale UI
  // branch state cannot either block checkout or redirect a sale elsewhere.
  const saleBranchFields=new Map([
    ["sales",["store_id","branch_id"]],
    ["sale_items",["branch_id"]],
    ["payment_transactions",["store_id"]],
    ["item_activity_logs",["store_id"]],
  ]);
  return operations.map((operation)=>{
    const table=syncRegistry.tables.find((entry)=>entry.sqlServerTable===operation.table);
    const supportedColumns=new Set((table?.columns??[]).map((column)=>column.sqlServerColumn));
    const saleFields=aggregateKind==="sale"
      ? (saleBranchFields.get(operation.table)??[]).filter((field)=>supportedColumns.has(field))
      : null;
    // Receiving is performed by the physical till. Renderer state may still
    // carry an old branch alias after activation recovery, so the purchase
    // header always receives the branch verified from the sealed terminal.
    const receivingFields=aggregateKind==="receiving"&&operation.table==="purchase_orders"
      ? ["store_id"].filter((field)=>supportedColumns.has(field))
      : null;
    const verified=verifiedBranchTables.has(operation.table);
    const fillMissing=branchStampedTables.has(operation.table);
    if(operation.kind==="insert"||operation.kind==="upsert"){
      const rows=operation.rows??(operation.values?[operation.values]:[]);
      if(!rows.length||(!saleFields?.length&&!receivingFields?.length&&!verified&&!fillMissing))return operation;
      const stamped=rows.map((row)=>{
        if(saleFields?.length)return saleFields.reduce((next,field)=>({...next,[field]:branchId}),{...row});
        if(receivingFields?.length)return receivingFields.reduce((next,field)=>({...next,[field]:branchId}),{...row});
        if(!supportedColumns.has("store_id"))return row;
        return verified||!String(row?.store_id??"").trim()?{...row,store_id:branchId}:row;
      });
      return operation.rows
        ? {...operation,rows:stamped}
        : {...operation,values:stamped[0]};
    }
    if(operation.kind==="update"&&verified&&supportedColumns.has("store_id"))
      return{...operation,values:{...operation.values,store_id:branchId}};
    return operation;
  });
}
async function observedDatabaseOperation(category, stage, work) {
  try {
    const result = await work();
    if (result?.ok === false) diagnostics.logConnection(`${category}.${stage}.failed`, {
      category, stage, code: result.code ?? "EDATABASE", message: result.error ?? result.message ?? "The database operation did not complete.",
      ...diagnostics.sqlErrorDiagnostic?.(result),
    });
    else if (result?.historyPending === true || result?.historyHoldOnly === true)
      diagnostics.logConnection(`${category}.${stage}.pending`, { category, stage, state: "history_recovery" });
    else diagnostics.logConnection(`${category}.${stage}.succeeded`, { category, stage });
    return result;
  } catch (error) {
    diagnostics.logConnection(`${category}.${stage}.failed`, {
      category, stage, code: error?.code ?? "EDATABASE", message: error?.message ?? String(error),
      ...diagnostics.sqlErrorDiagnostic?.(error),
      ...(["ELOCAL_UPLOAD_PENDING","ELOCAL_PENDING_UNVERIFIED","ESYNC_GAP_REVIEW","SYNC_BRANCH_FORBIDDEN","ESYNC_PAUSED"].includes(error?.code)
        ? diagnostics.bootstrapDiagnostic(error,syncRegistry.tables.map(table=>table.cloudTable)) : {}),
    });
    throw error;
  }
}
let localDataPreparePromise=null;
function prepareLocalData({force=false}={}){
  if(databaseService.snapshot().localRecoveryPending)return Promise.resolve(databaseService.holdLocalRecovery());
  if(isManagementDevice())return managementReplica.run();
  // Startup, the automatic ECHANGEGAP recovery path, and a manual database
  // action can request preparation together. Share one lifecycle run so a
  // periodic push cannot race the scoped checkpoint repairs.
  if(localDataPreparePromise)return localDataPreparePromise;
  const profile=databaseConfig.profile()??{};
  localDataPreparePromise=(async()=>{
    const activity=databaseService.beginStartupActivity?.()??{report:()=>{},finish:()=>{}};
    let preparationError;
    try{
      const result=await localDataLifecycle.ensure({branchId:localBranchId(),historyDays:Number(profile.retentionDays)||90,force,onActivity:activity.report});
      if(result.historyPending===true)
        diagnostics.logConnection("synchronization.bootstrap.pending", { category:"synchronization", stage:"bootstrap", state:"history_recovery" });
      else diagnostics.logConnection("synchronization.bootstrap.succeeded", { category:"synchronization", stage:"bootstrap", state:"ready" });
      return result;
    }
    catch(error){
      preparationError=error;
      // A healthy SQL connection is not proof of a complete local snapshot.
      // Preserve offline access only if this run already qualified that cache;
      // first/incomplete bootstrap failures keep the gate without disconnecting SQL.
      const registeredTables=syncRegistry.tables.map(table=>table.cloudTable);
      const failureDiagnostic=diagnostics.bootstrapDiagnostic(error,registeredTables);
      let sourceTable;
      try{sourceTable=Object.getOwnPropertyDescriptor(error,"table")?.value;}catch{/* Diagnostic fields do not replace the failure. */}
      const table=registeredTables.includes(sourceTable)?sourceTable:failureDiagnostic.table;
      const retryableConnection = Boolean(failureDiagnostic.transportStage && !failureDiagnostic.httpStatus &&
        (failureDiagnostic.transportCode || error?.code === "ETIMEDOUT" ||
         (failureDiagnostic.transportStage === "fetch" && failureDiagnostic.transportErrorName === "TypeError")));
      const detail={phase:"sync_pending",syncReady:false,code:error?.code??"EBOOTSTRAP",
        error:retryableConnection
          ? "Retail could not reach the central service to finish verifying store data. Verification will retry when the connection returns."
          : String(error?.message??error),
        differences:error?.differences,...(retryableConnection?{retryableConnection:true,retryForce:force}:{}),...(table?{table}:{})};
      if(["ELOCAL_UPLOAD_PENDING","ELOCAL_PENDING_UNVERIFIED","ESYNC_GAP_REVIEW","SYNC_BRANCH_FORBIDDEN","ESYNC_PAUSED"].includes(error?.code) && failureDiagnostic.bootstrapOrigin==="gap_recovery" && table){
        detail.bootstrapOrigin="gap_recovery";
        detail.retryPendingMirror=error.code==="ELOCAL_UPLOAD_PENDING" || error.code==="ESYNC_PAUSED" ||
          error.code==="ELOCAL_PENDING_UNVERIFIED" || error.code==="ESYNC_GAP_REVIEW";
        detail.branchId=localBranchId();
        detail.retryForce=force;
      }
      if(localDataLifecycle.preserveCachedReady?.())databaseService.markReady(detail);
      else databaseService.transition("enabled_bootstrapping",detail);
      diagnostics.logConnection("synchronization.bootstrap.failed", { category:"synchronization", stage:"bootstrap", code:error?.code??"EBOOTSTRAP", message:String(error?.message??error), ...diagnostics.sqlErrorDiagnostic?.(error), ...failureDiagnostic });
      throw error;
    }finally{activity.finish(preparationError);}
  })().finally(()=>{localDataPreparePromise=null;});
  return localDataPreparePromise;
}
let localDatabaseRecoveryPromise=null;
function recoverLocalDatabase({prepare=true}={}){
  if(localDatabaseRecoveryPromise)return localDatabaseRecoveryPromise;
  localDatabaseRecoveryPromise=(async()=>{
    const restored=await databaseService.restore({reuseValidation:!prepare});
    if(!restored.connected||!restored.tradingReady)return restored;
    if(isManagementDevice()){
      if(prepare){managementReplica.resetRetry();await managementReplica.run();}
      return databaseService.snapshot();
    }
    const branchId=localBranchId();
    if(!branchId)return databaseService.snapshot();
    if(prepare){
      try{await prepareLocalData();}
      catch{return databaseService.snapshot();}
      return databaseService.snapshot();
    }
    try{
      const synced=await syncCoordinator.runNow({branchId,batchSize:10});
      if(synced.code==="ECHANGEGAP")await prepareLocalData({force:true});
      else if(!synced.ok)throw Object.assign(new Error(synced.error??"Synchronization failed after reconnect."),{code:synced.code??"ESYNC"});
      else if(!synced.historyHoldOnly&&!localDataLifecycle.historyPending(branchId))
        databaseService.markReady({phase:"reconnected",syncReady:true});
    }catch(error){
      databaseService.markReady({phase:"sync_pending",syncReady:false,code:error?.code??"ESYNC",error:String(error?.message??error)});
    }
    return databaseService.snapshot();
  })().finally(()=>{localDatabaseRecoveryPromise=null;});
  return localDatabaseRecoveryPromise;
}

// Local commits and private cloud notifications wake delta sync immediately.
// The two-minute check flushes activity and recovers missed socket events.
const { ACTIVITY_INTERVAL_MS, activityOnly } = require("./sync/event-policy.cjs");
const expiryPlan = require("./sync/expiry-plan.cjs");
const AUTO_SYNC_OK_MS = ACTIVITY_INTERVAL_MS;
const AUTO_SYNC_RETRY_MS = 60_000;
const AUTO_VERIFY_MS = 15 * 60_000;
const SHUTDOWN_SYNC_TIMEOUT_MS = 120_000;
const automaticSyncScheduler = require("./sync/scheduler.cjs").createSyncScheduler(async () => {
  try { await runAutomaticSync(); }
  catch (error) {
    scheduleAutomaticSync(AUTO_SYNC_RETRY_MS);
    recordFault("sync.automatic", error);
  }
});
const historyCadence = new (require('./sync/history-cadence.cjs').HistoryCadence)();
let automaticSyncQueued = false;
let lastAutomaticVerification = 0;
let terminalIdentityPausedSync = false;
function requestRegisteredRefresh() {
  if (!safeMode && !quitting && !terminalIdentityPausedSync && !syncCoordinator.paused &&
      !syncCoordinator.installingUpdate && !closeWriteBarrier.sealed && databaseManager.isConnected() &&
      terminalStore.read()?.tokenId && localBranchId() && adminSession.hasPosAuthority()) {
    scheduleAutomaticSync(250);
  }
}
let lastActivityFlush = 0;
function scheduleLocalChanges(operations) {
  scheduleAutomaticSync(activityOnly(operations) ? ACTIVITY_INTERVAL_MS : 250);
}
function scheduleAutomaticSync(delay = AUTO_SYNC_OK_MS,{historyContinuation=false}={}) {
  if (quitting || syncCoordinator.installingUpdate) return;
  // Every ordinary/unknown notification requests a real core pass. Only this
  // Main-owned continuation marker may reuse the existing history quantum.
  if(!historyContinuation)historyCadence.requestCore();
  if (syncCoordinator.running && delay <= 250) automaticSyncQueued = true;
  automaticSyncScheduler.schedule(delay);
}
async function runAutomaticSync() {
  if(syncCoordinator.installingUpdate)return;
  if(databaseService.snapshot().localRecoveryPending){
    if(databaseService.canRestoreAdmitted())await recoverLocalDatabase({prepare:false}).catch(error=>recordFault("database.current-local-reconnect",error));
    scheduleAutomaticSync(AUTO_SYNC_RETRY_MS);return;
  }
  if(isManagementDevice()){
    const decision=historyCadence.decision(),revision=historyCadence.beginCore();
    if(decision==='wait'){scheduleAutomaticSync(historyCadence.nextDelay(),{historyContinuation:true});return;}
    try { const result=await managementReplica.run({historyOnly:decision==='history'});
      if(decision==='core')historyCadence.finishCore(revision,{ok:result.ok,nextMs:AUTO_SYNC_RETRY_MS});
      if(result.history)historyCadence.historyOutcome(result.history);
      else if(decision==='history')historyCadence.historyFailure();
    }
    catch(error) { if(decision==='core')historyCadence.finishCore(revision,{ok:false,nextMs:AUTO_SYNC_RETRY_MS});else historyCadence.historyFailure();
      diagnostics.logConnection("synchronization.management.failed", { category:"synchronization", message:String(error?.message??error) }); }
    finally { if(terminalStore.read()?.tokenId && !terminalIdentityPausedSync) scheduleAutomaticSync(historyCadence.nextDelay(),{historyContinuation:true}); }
    return;
  }
  const databaseState=databaseService.snapshot();
  if(databaseState.enabled&&databaseState.configured&&!databaseManager.isConnected()){
    const recovered=await recoverLocalDatabase({prepare:false}).catch(error=>{
      recordFault("database.automatic-reconnect",error);
      return databaseService.snapshot();
    });
    scheduleAutomaticSync(recovered.connected?250:AUTO_SYNC_RETRY_MS);
    return;
  }
  // A cached administrator branch is never a substitute for a registered
  // terminal identity. Revocation clears the vault before this can run again.
  if (!terminalStore.read()?.tokenId || !databaseManager.isConnected() || !localBranchId() || jobManager.running || localDataPreparePromise || syncCoordinator.paused) {
    scheduleAutomaticSync();
    return;
  }
  if (databaseState.state === "enabled_bootstrapping" && databaseState.detail?.retryableConnection === true) {
    let retryDelay = AUTO_SYNC_RETRY_MS;
    const branchId = localBranchId(), terminalId = terminalStore.read()?.tokenId, pool = databaseManager.pool;
    try {
      const centralReady = (await syncCloud.health({ timeoutMs: 5000 })).ready;
      const latest = databaseService.snapshot();
      if (centralReady && !quitting && !syncCoordinator.paused && databaseManager.pool === pool &&
          localBranchId() === branchId && terminalStore.read()?.tokenId === terminalId &&
          latest.state === "enabled_bootstrapping" && latest.detail?.retryableConnection === true) {
        await prepareLocalData({force:latest.detail.retryForce === true});
        retryDelay = 250;
      }
    } catch {
      // The lifecycle keeps and reports the original verification failure.
    }
    scheduleAutomaticSync(retryDelay);
    return;
  }
  // A pre-install busy lease may retry only while startup data is still gated.
  // Never turn routine trading or stable backup/schema denials into DDL retries.
  if (shouldRetryRecoveryMetadata({approvedArtifactHash:recoveryMetadataInstaller.approvedArtifactHash,snapshot:databaseState,paused:syncCoordinator.paused})) {
    await recoverLocalDatabase({prepare:true});
    scheduleAutomaticSync(AUTO_SYNC_RETRY_MS);
    return;
  }
  if (syncCoordinator.running) {
    automaticSyncQueued = true;
    scheduleAutomaticSync(250);
    return;
  }
  const decision=historyCadence.decision();
  if(decision==='wait'){scheduleAutomaticSync(historyCadence.nextDelay(),{historyContinuation:true});return;}
  if(decision==='history'){
    try{historyCadence.historyOutcome(await localDataLifecycle.historyStep(localBranchId()));}
    catch(error){historyCadence.historyFailure();recordFault('sync.history-recovery',error);}
    scheduleAutomaticSync(historyCadence.nextDelay(),{historyContinuation:true});return;
  }
  const coreRevision=historyCadence.beginCore();
  automaticSyncQueued = false;
  void approvalTokenVerifier.refresh();
  // A later ordinary sync can skip an activity table or encounter no gap
  // after another writer confirmed the last upload. Resume the interrupted
  // lifecycle so the original preparation checks also finish.
  if(databaseState.detail?.retryPendingMirror===true &&
      (databaseState.detail.code==="ELOCAL_UPLOAD_PENDING" ||
       (["ESYNC_PAUSED","ELOCAL_PENDING_UNVERIFIED","ESYNC_GAP_REVIEW"].includes(databaseState.detail.code) &&
         databaseState.detail.bootstrapOrigin==="gap_recovery" && databaseState.detail.branchId===localBranchId()))){
    let ok=false;
    try{
      const result=await expiryPlan.inBackground(()=>prepareLocalData({force:databaseState.detail.retryForce===true}));
      ok=result?.ok===true;
    }catch{ /* prepareLocalData retains the current cause and readiness gate. */ }
    historyCadence.finishCore(coreRevision,{ok,nextMs:ok?250:AUTO_SYNC_RETRY_MS});
    scheduleAutomaticSync(historyCadence.nextDelay(),{historyContinuation:true});
    return;
  }
  const includeActivity = Date.now() - lastActivityFlush >= ACTIVITY_INTERVAL_MS;
  let result = await syncCoordinator.runNow({ branchId: localBranchId(), batchSize: 500, includeActivity });
  if (syncCoordinator.installingUpdate) return;
  if (result.ok && includeActivity) lastActivityFlush = Date.now();
  let failure = result;
  if (result.code === "ECHANGEGAP") {
    // The scoped lifecycle owns recovery. A gap is not the final outcome while
    // it is running; activity reports its real download/apply progress.
    diagnostics.logConnection("synchronization.automatic.recovering", { category:"synchronization", stage:"automatic", state:"recovering", ...diagnostics.bootstrapDiagnostic(result,syncRegistry.tables.map(table=>table.cloudTable)) });
    try {
      result = await expiryPlan.inBackground(()=>prepareLocalData({force:!expiryPlan.eligible(syncRegistry.tables.find(t=>t.sqlServerTable===result.table))}));
      failure = result;
    } catch (error) {
      failure = error;
      result = { ok: false, code:error?.code??"EBOOTSTRAP", error: String(error?.message ?? error), ...diagnostics.sqlErrorDiagnostic?.(error) };
    }
  }
  if (!result.ok) diagnostics.logConnection("synchronization.automatic.failed", { category:"synchronization", stage:result.stage??"automatic", code:result.code??"ESYNC", message:result.error??result.message??"Automatic synchronization failed.", ...diagnostics.sqlErrorDiagnostic?.([result,failure]), ...diagnostics.bootstrapDiagnostic(failure,syncRegistry.tables.map(table=>table.cloudTable)) });
  const scopedReaderUnavailable = result.historyPending === true && result.code === "EHISTORY_POLICY_UNAVAILABLE";
  const coreComplete = result.ok && !scopedReaderUnavailable;
  historyCadence.finishCore(coreRevision,{ok:coreComplete,nextMs:coreComplete?Math.max(250,AUTO_SYNC_OK_MS-(Date.now()-lastActivityFlush)):AUTO_SYNC_RETRY_MS});
  let historyPending = result.historyPending===true||result.historyHoldOnly===true;
  if(coreComplete){
    try{
      const history=await localDataLifecycle.historyStep(localBranchId());
      historyCadence.historyOutcome(history);
      historyPending=historyPending||history?.pending===true;
    }catch(error){historyPending=true;historyCadence.historyFailure();recordFault('sync.history-recovery',error);}
  }
  if(result.ok){
    if(historyPending||result.pendingUnavailable||result.uploadPending||result.downloadPending||result.failed||result.conflicts||localDataLifecycle.historyPending(localBranchId()))
      diagnostics.logConnection("synchronization.automatic.pending", { category:"synchronization", stage:"automatic", state:"history_recovery" });
    else diagnostics.logConnection("synchronization.automatic.succeeded", { category:"synchronization", stage:"automatic", state:"ready" });
  }
  if (coreComplete && Date.now() - lastAutomaticVerification >= AUTO_VERIFY_MS) {
    lastAutomaticVerification = Date.now();
    void localDataLifecycle.reconcileAndRecover(localBranchId(), Number(databaseConfig.profile()?.retentionDays)||90)
      .then(differences=>{const unresolved=differences.filter(row=>!MEMBERSHIP_TABLES.has(row.table)&&!(row.table==='change_history'&&localDataLifecycle.historyPending(localBranchId())));if(unresolved.length)throw reconciliationError(unresolved);})
      .catch((error) => recordFault("sync.verify-counts", error));
  }
  if (result.groupedSettingsPilot?.status === "MORE") {
    scheduleAutomaticSync(250);
  } else {
    scheduleAutomaticSync(automaticSyncQueued ? 250 : historyCadence.nextDelay(), { historyContinuation: true });
  }
}
function stopAutomaticSync() {
  automaticSyncScheduler.stop();
}

const SHUTDOWN_RESOURCE_TIMEOUT_MS = 12_000;

/**
 * Native SQL/ODBC and child-process shutdowns can otherwise keep Electron
 * alive with no windows. The work promise is observed even after the deadline
 * so a late rejection never becomes an unhandled rejection.
 */
function settleWithin(work, timeoutMs = SHUTDOWN_RESOURCE_TIMEOUT_MS) {
  let timer;
  const operation = Promise.resolve()
    .then(work)
    .then(value => ({ ok: true, value }), (error) => ({ ok: false, error }));
  const deadline = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, timedOut: true }), timeoutMs);
  });
  return Promise.race([operation, deadline]).finally(() => clearTimeout(timer));
}

async function flushSyncBeforeShutdown({ allowSignedOutExit = false } = {}) {
  const branchId = localBranchId();
  if (!databaseManager.isConnected() || !branchId)
    return { ok:false, code:"ELOCALDB", error:"Connect the local database before closing so pending transactions can be checked." };
  const wasPaused = syncCoordinator.paused;
  syncCoordinator.resume();
  try {
    return await require('./sync/shutdown-sync.cjs').finishShutdownSync({
      progress: reportCloseProgress,
      run: async () => {
        const settled = await settleWithin(() => require('./sync/shutdown-sync.cjs').runShutdownSync({
          networkOnline: () => electronNet.isOnline(),
          health: () => syncCloud.health({ timeoutMs: 8000 }),
          pendingSummary: () => legacyRecoveryRuntime.reader.pendingSummary(branchId),
          run: () => syncCoordinator.runFinal({branchId,batchSize:500}),
          signedOut: !adminSession.hasPosAuthority(),
          allowSignedOutExit,
        }), SHUTDOWN_SYNC_TIMEOUT_MS);
        if (settled.timedOut) return {ok:false,timedOut:true,error:"Synchronization is still running. Your data remains saved locally; retry closing when it finishes."};
        if (!settled.ok) return {ok:false,code:settled.error?.code,error:String(settled.error?.message ?? settled.error)};
        return settled.value;
      },
    });
  } finally { if (wasPaused) syncCoordinator.pause(); }
}

function reportCloseProgress(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('sync:closing', payload);
    mainWindow.setProgressBar(payload.active ? 2 : -1);
  }
}

async function synchronizeClosingShifts(shiftId = null) {
  if (shiftId) pendingShiftCloseSync.add(String(shiftId));
  if (!pendingShiftCloseSync.size) return { ok: true, skipped: true };
  if (mandatoryShiftSyncRun) return mandatoryShiftSyncRun;
  mandatoryShiftSyncRun = (async () => {
    const branchId = localBranchId();
    if (!databaseManager.isConnected() || !branchId)
      return { ok: false, code: "ELOCALDB", error: "The local database is not ready." };
    const healthResult = await syncCloud.health({ timeoutMs: SHUTDOWN_SYNC_TIMEOUT_MS });
    if (!healthResult.online) {
      const remaining = await legacyRecoveryRuntime.reader.pendingSummary(branchId);
      return { ok: false, offline: true, ...remaining, code:"EOFFLINE", error:"The shift is saved locally but has not been acknowledged by the cloud. Reconnect and retry synchronization before closing." };
    }
    if (!healthResult.ready)
      return {
        ok: false,
        code: healthResult.code ?? "ECENTRAL_UNAVAILABLE",
        error: healthResult.error ?? "The central POS server is not ready.",
      };
    const wasPaused = syncCoordinator.paused;
    syncCoordinator.resume();
    try {
      const result = await require('./sync/shutdown-sync.cjs').finishShutdownSync({
        run: async () => {
          let result = await syncCoordinator.runFinal({ branchId, batchSize: 500 });
          if (result.code === "ECHANGEGAP") {
            await prepareLocalData({ force: true });
            result = await syncCoordinator.runFinal({ branchId, batchSize: 500 });
          }
          return result;
        },
      });
      if (result.ok) pendingShiftCloseSync.clear();
      return result;
    } finally { if (wasPaused) syncCoordinator.pause(); }
  })();
  try {
    return await mandatoryShiftSyncRun;
  } finally {
    mandatoryShiftSyncRun = null;
  }
}

async function restoreShiftCloseGuard() {
  const branchId = localBranchId();
  if (!databaseManager.isConnected() || !branchId) return;
  const result = await databaseManager.pool.request().input("branch", branchId).query(`SELECT TOP (1) 1 required
    WHERE EXISTS (
      SELECT 1 FROM dbo.shifts
      WHERE store_id=@branch AND COALESCE(state,CASE WHEN closed_at IS NULL THEN 'ACTIVE' ELSE 'CLOSED' END) NOT IN ('ACTIVE','CLOSED')
    ) OR EXISTS (
      SELECT 1 FROM dbo.sync_change_journal
      WHERE branch_id IN (@branch,'global') AND acknowledged_at IS NULL
        AND entity_type IN ('shifts','shift_cash_counts','shift_close_events','shift_reconciliations','shift_variance_alerts','shift_notifications')
    );`);
  if (result.recordset?.length) pendingShiftCloseSync.add("recovered-shift-close");
}

let closeFailureDialog = null;
function showMandatorySyncFailure(result) {
  if (closeFailureDialog) return closeFailureDialog;
  closeFailureDialog = showCloseFailure(result).finally(() => { closeFailureDialog = null; });
  return closeFailureDialog;
}

async function showCloseFailure(result) {
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
  const savingLocally = ["renderer", "local-writes", "local-storage"].includes(result?.stage);
  const mayDefer = result?.stage === "synchronization" && databaseService.snapshot().tradingReady === true;
  const response = await dialog.showMessageBox(win, {
    type: "error",
    title: savingLocally ? "Local changes still need saving" : "Synchronization incomplete",
    message: savingLocally ? "Retail could not finish saving local changes before closing." : "Retail could not confirm that synchronization finished.",
    detail: String(result?.error ?? "Retry after checking the synchronization status."),
    buttons: win ? [savingLocally ? "Retry closing" : "Retry sync and close", "Keep application open",
      ...(mayDefer ? ["Close and sync later"] : [])] : ["Keep application open"],
    defaultId: 0,
    cancelId: win ? 1 : 0,
    noLink: true,
  });
  if (win && response.response === 0) setImmediate(() => { if (!win.isDestroyed()) win.close(); });
  if (win && mayDefer && response.response === 2 && !win.isDestroyed()) {
    const prepared = await prepareApplicationClose(false, true);
    if (!prepared.ok) {
      setImmediate(() => { if (!win.isDestroyed()) void showMandatorySyncFailure(prepared); });
      return;
    }
    allowMainWindowClose = true;
    win.close();
  }
}

const DEV_URL = process.env.VITE_DEV_SERVER_URL;
const DEBUG = process.env.POS_DEBUG === "1";

// Must run before the first window exists, otherwise a native crash in the GPU
// or a driver leaves nothing behind to look at.
diagnostics.startCrashReporter();
diagnostics.watchApp(app);
diagnostics.logConnection("application.started", { state: "starting" });

/* ---------------------------------------------------------------------------
   Safety net.

   An unhandled error must never be the reason a shop cannot ring up a sale, so
   an ordinary fault is written to the diagnostics log and the till keeps
   trading. A fault that means the till can no longer be trusted — the local
   database file, the sealed activation or the sealed credentials — is a
   different thing: swallowing it would let the register keep taking money on a
   broken foundation. Those are logged as fatal and the window is told to stop.
   --------------------------------------------------------------------------- */

/** Faults that mean the till's own records or identity are unsound. */
const FATAL_PATTERNS = [
  /terminal-config/i,
  /safeStorage|DPAPI|decryptString/i,
  /EROFS|ENOSPC/i,
];

function isFatal(error) {
  const text = `${error?.code ?? ""} ${error?.message ?? String(error ?? "")}`;
  return FATAL_PATTERNS.some((p) => p.test(text));
}

/** Tell every window the till must stop, then leave it on screen to be read. */
function haltForFatal(detail) {
  try {
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send("app:fatal", {
        message:
          "This till has stopped because its own records or identity could not be trusted. Do not take payments on it. Call support and quote the diagnostics log.",
        detail,
      });
    }
  } catch {
    /* the window may already be gone */
  }
}

function recordFault(scope, error) {
  const fatal = isFatal(error);
  const detail = {
    error: error?.message ?? String(error),
    severity: fatal ? "fatal" : "recoverable",
    ...(error?.stage ? { stage: String(error.stage).slice(0, 80) } : {}),
    ...(error?.table ? { table: String(error.table).slice(0, 80) } : {}),
    ...diagnostics.sqlErrorDiagnostic?.(error),
    ...(error?.sqlDetail ? { sqlDetail: String(error.sqlDetail).slice(0, 500) } : {}),
    stack: String(error?.stack ?? "")
      .split("\n")
      .slice(0, 4)
      .join(" | "),
  };
  try {
    diagnostics.logCrash(scope, detail);
  } catch {
    console.error(`[pos] ${scope}:`, error);
  }
  if (fatal) haltForFatal(detail);
}

process.on("uncaughtException", (error) => recordFault("main.uncaught-exception", error));
process.on("unhandledRejection", (reason) => recordFault("main.unhandled-rejection", reason));


/* ---------------------------------------------------------------------------
   One till per PC.

   Two copies of the register on the same machine would each hold their own
   bill number, drawer state and sync queue, so the second launch is refused
   outright and the window that is already open is brought to the front.
   --------------------------------------------------------------------------- */
const singleInstance = app.requestSingleInstanceLock();
if (!singleInstance) {
  dialog.showErrorBox(
    "This terminal is already running",
    "The point of sale software is already open on this PC.\n\n" +
      "Switch to the window that is already running — only one till may run " +
      "on a machine at a time.",
  );
  app.quit();
  process.exit(0);
}

/** Built Node server produced by `DESKTOP_BUILD=1 vite build`. */
const serverEntry = path.join(__dirname, "..", "dist-desktop", "server", "index.mjs");

let mainWindow = null;
let startupWindow = null;
let displayWindow = null;
let serverProcess = null;
let baseUrl = DEV_URL || null;
const intentionallyStoppedServers = new WeakSet();
/** Cleared as soon as the renderer reports that the till actually mounted. */
let readyWatchdog = null;
let safeMode = false;
/** Set once the operator (or the shell) has genuinely asked the till to close. */
let quitting = false;
/** Shift closes committed locally but not yet finalized against the online peer. */
const pendingShiftCloseSync = new Set();
let mandatoryShiftSyncRun = null;
let allowMainWindowClose = false;
let closePreparation = null;
let startupDatabaseRestore = null;
let installUpdateAfterSync = null;

function flushRendererBeforeClose(forUpdate = false) {
  const win=mainWindow;
  if(!win || win.isDestroyed()) return Promise.resolve();
  const nonce=randomUUID();
  return new Promise((resolve,reject)=>{
    const finish=(error)=>{clearTimeout(timer);ipcMain.removeListener("sync:renderer-flushed",reply);error?reject(error):resolve();};
    const reply=(event,result)=>{
      if(event.sender!==win.webContents || result?.nonce!==nonce)return;
      finish(result.ok?null:new Error(String(result.error??"Activity logs could not be saved before closing.")));
    };
    const timer=setTimeout(()=>finish(new Error("The application has not finished saving its activity logs. Keep it open and retry closing.")),30_000);
    ipcMain.on("sync:renderer-flushed",reply);
    win.webContents.send("sync:prepare-close",{nonce,forUpdate});
  });
}

async function verifyLocalStorageForExit(requireConnected = false) {
  const state = databaseService.snapshot();
  if (requireConnected && state.tradingReady !== true)
    throw new Error("Reconnect the saved local database before closing with pending sync.");
  if (!state.enabled || !state.configured || state.localRecoveryPending) {
    if (requireConnected) throw new Error("Reconnect the saved local database before closing with pending sync.");
    return;
  }
  const pool = databaseManager.pool;
  const savedProfile = databaseConfig.profile();
  const profile = JSON.stringify(savedProfile);
  const target = value => JSON.stringify([
    value?.host, value?.instanceName, value?.port, value?.database, value?.authMode,
    value?.authMode === "sql" ? value.username : "",
  ]);
  const expectedTarget = target(savedProfile);
  const assertCurrent = () => {
    if (!pool || !databaseManager.isConnected() || databaseManager.pool !== pool ||
        JSON.stringify(databaseConfig.profile()) !== profile || target(databaseManager.profile) !== expectedTarget)
      throw new Error("Reconnect the saved local database so local work can be verified.");
  };
  await syncCoordinator.withExclusive(async () => {
    assertCurrent();
    const result = await pool.request().input("database", savedProfile.database).query(`
      SELECT CASE WHEN DB_ID()=DB_ID(@database) THEN 1 ELSE 0 END AS matches_profile;
      SELECT TOP (1) 1 AS journal_readable FROM dbo.sync_change_journal;
    `);
    assertCurrent();
    if (result.recordset?.[0]?.matches_profile !== 1)
      throw new Error("The connected local database changed. Reopen Retail before installing.");
  });
}

function prepareApplicationClose(forUpdate = false, syncLater = false, keepUpdateProgress = false) {
  if(closePreparation)return closePreparation;
  closePreparation=(async()=>{
    let closeStage="renderer";
    let handingOffUpdate = false;
    const report = message => reportCloseProgress({ active: true, purpose: keepUpdateProgress ? "update" : "close", message });
    mainWindow?.setEnabled(false);
    report("Saving pending activity and finishing local writes…");
    try {
      if (forUpdate && closeWriteBarrier.active.size) throw new Error("Please finish the current transaction before updating.");
      await flushRendererBeforeClose(forUpdate);
      closeStage="local-writes";
      const drained=await settleWithin(() => closeWriteBarrier.sealAndDrain(), SHUTDOWN_SYNC_TIMEOUT_MS);
      if(!drained.ok)throw new Error("Local writes are still finishing. Keep the application open and retry closing.");
      const restoring = startupDatabaseRestore;
      if (restoring) {
        closeStage = "local-storage";
        report("Finishing the local database check…");
        const settled = await settleWithin(() => restoring);
        if (!settled.ok) throw new Error("The local database check is still finishing. Try closing when it completes.");
      }
      if (forUpdate || syncLater) {
        closeStage = "local-storage";
        const installing = forUpdate && keepUpdateProgress;
        const verify = () => verifyLocalStorageForExit(syncLater);
        let checked;
        if (installing) {
          const pool = databaseManager.pool;
          const profile = JSON.stringify(databaseConfig.profile());
          const ensureStable = () => {
            const state = databaseService.snapshot();
            // A disabled, held SQL profile stays untouched in online recovery.
            if (jobManager.running || localDataPreparePromise || (state.enabled && state.localRecoveryPending) ||
                ["enabled_connecting","enabled_validating","enabled_bootstrapping"].includes(state.state))
              throw new Error("Finish local database preparation before updating.");
            if (pool !== databaseManager.pool || profile !== JSON.stringify(databaseConfig.profile()))
              throw new Error("The local database changed. Check the connection and retry.");
          };
          report("Finishing current sync before updating…");
          stopAutomaticSync();
          checked = await settleWithin(() => syncCoordinator.holdForInstall(async () => {
            ensureStable();
            report("Sync paused. Checking saved local data…");
            await verify();
            ensureStable();
          }), SHUTDOWN_SYNC_TIMEOUT_MS);
        } else {
          report("Checking saved local data…");
          checked = await settleWithin(verify, SHUTDOWN_SYNC_TIMEOUT_MS);
        }
        if (checked.timedOut) throw new Error("Local database work is still finishing. Try again when it finishes.");
        if (!checked.ok) throw new Error(checked.error?.message ?? "The saved local database could not be read. Retry installation after checking the local connection.");
        // Local verification leaves cloud acknowledgements and pending shift
        // closures for the next authorized synchronization.
        handingOffUpdate = keepUpdateProgress;
        return { ok: true, locallySaved: true, synchronized: false, syncDeferred: true };
      }
      // Once accepted writes are durable, a signed-out quit needs neither a
      // working database connection nor an upload. Leave the saved journal
      // and any unconfirmed shift close for the next authorized sync.
      if (!forUpdate && !adminSession.hasPosAuthority())
        return { ok: true, synchronized: false, authenticationRequired: true };
      const databaseState=databaseService.snapshot();
      if(databaseState.localRecoveryPending)return {ok:true,synchronized:false,syncDeferred:true,localRecoveryPending:true};
      if(databaseState.enabled === false)return {ok:true,synchronized:false,syncDeferred:true};
      if(isManagementDevice() || (!databaseState.configured && !pendingShiftCloseSync.size))return {ok:true,skipped:true};
      closeStage="synchronization";
      const result=await flushSyncBeforeShutdown({ allowSignedOutExit: !forUpdate && !pendingShiftCloseSync.size });
      if(!result?.ok)throw new Error(result?.error??"Pending data has not been acknowledged by the cloud.");
      if (result.synchronized !== false) pendingShiftCloseSync.clear();
      return result;
    } catch(error) {
      diagnostics.logConnection("shutdown.prepare.failed",{category:"application",stage:closeStage,code:error?.code??"ECLOSE",message:String(error?.message??error)});
      closeWriteBarrier.reopen();
      return {ok:false,stage:closeStage,error:String(error?.message??error)};
    } finally {
      if (!handingOffUpdate) {
        reportCloseProgress({ active: false });
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setEnabled(true);
      }
    }
  })();
  closePreparation.then(result=>{if(!result.ok)closePreparation=null;},()=>{closePreparation=null;});
  return closePreparation;
}

app.on("second-instance", () => {
  if (startupWindow) {
    startupWindow.reveal();
    return;
  }
  const win = mainWindow ?? BrowserWindow.getAllWindows()[0];
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});


/** The till reported in, the page painted, or a person is looking at a screen. */
function markStartupSettled() {
  if (!readyWatchdog) return;
  clearTimeout(readyWatchdog);
  readyWatchdog = null;
}

function enterSafeMode(reason) {
  if (safeMode) return;
  safeMode = true;
  markStartupSettled();
  if (reason) health.markFailed(reason);
  else health.beginRecovery("Repeated failed launches");
  updater.pause();
  // The repair window opens FIRST: destroying the last till window with no
  // replacement on screen fires `window-all-closed`, which used to quit the
  // whole app — the operator saw the till vanish instead of a repair screen.
  recovery.open();
  startupWindow?.dispose();
  for (const win of BrowserWindow.getAllWindows()) {
    if (!recovery.isOwn(win)) win.destroy();
  }
  mainWindow = null;
  displayWindow = null;
}



/* ------------------------- local app server ------------------------- */

/**
 * The renderer keeps preferences (branding, theme, scale) in browser storage,
 * which is keyed by origin — so the local server must come back on the SAME
 * port every launch. Only fall back to a random port if it is taken.
 */
const PREFERRED_PORT = Number(process.env.POS_APP_PORT) || 43117;

function portFree(port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.unref();
    probe.once("error", () => resolve(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
  });
}

function randomPort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function choosePort() {
  if (await portFree(PREFERRED_PORT)) return PREFERRED_PORT;
  return randomPort();
}

function waitForPort(port, timeoutMs = 30000, output = null) {
  const deadline = Date.now() + timeoutMs;
  let retryMs = 25;
  return new Promise((resolve, reject) => {
    let retry;
    // Nitro usually announces its listener between probes. The notification
    // only wakes the next check. A TCP connection is still required.
    const announced = (data) => {
      if (!retry || !String(data).includes(`127.0.0.1:${port}/`)) return;
      clearTimeout(retry);
      attempt();
    };
    const attempt = () => {
      retry = undefined;
      const socket = net.connect(port, "127.0.0.1");
      socket.once("connect", () => {
        socket.destroy();
        output?.removeListener("data", announced);
        resolve();
      });
      socket.once("error", () => {
        socket.destroy();
        if (Date.now() > deadline) {
          output?.removeListener("data", announced);
          reject(new Error(`Local app server did not start on port ${port}`));
        } else {
          retry = setTimeout(attempt, retryMs);
          retryMs = Math.min(250, retryMs * 2);
        }
      });
    };
    output?.once("data", announced);
    attempt();
  });
}

async function startAppServer(preferredPort = null) {
  if (!fs.existsSync(serverEntry)) {
    throw new Error(`Desktop build missing (${serverEntry}). Run: npm run desktop:build`);
  }
  // Older builds sealed a central service key on this machine. It is no longer
  // used or accepted, so it is erased the first time this build starts.
  serverKeys.purgeLegacyServiceKey();
  const cloud = cloudCredentials.read();
  const port = preferredPort && await portFree(preferredPort) ? preferredPort : await choosePort();
  // ELECTRON_RUN_AS_NODE makes the bundled Electron binary behave as plain
  // Node, so the packaged app needs no separate Node.js install.
  const child = spawn(process.execPath, [serverEntry], {
    env: {
      ...process.env,
      // Without these the bundled server cannot reach the central database and
      // every cashier sign-in fails with "no key configured".
      ...serverKeys.serverEnv(),
      ...(cloud
        ? {
            SUPABASE_URL: cloud.url,
            SUPABASE_ANON_KEY: cloud.key,
            SUPABASE_PUBLISHABLE_KEY: cloud.key,
          }
        : {}),
      ELECTRON_RUN_AS_NODE: "1",
      NODE_ENV: "production",
      HOST: "127.0.0.1",
      PORT: String(port),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  serverProcess = child;

  // Piped to a file as well as the console: on a shop PC nobody is watching a
  // console, and a server that refuses to start is exactly what the recovery
  // screen needs evidence for.
  child.stdout.on("data", (d) => {
    const line = String(d).trimEnd();
    console.log(`[app-server] ${line}`);
    diagnostics.logServer(line);
  });
  child.stderr.on("data", (d) => {
    const line = String(d).trimEnd();
    console.error(`[app-server] ${line}`);
    diagnostics.logServer(`ERR ${line}`);
  });
  child.on("exit", (code) => {
    console.error(`[app-server] exited with code ${code}`);
    diagnostics.logServer(`exited with code ${code}`);
    diagnostics.logCrash("app-server.exit", { code });
    // The pages the till is showing now point at a dead address. Go to the
    // repair screen instead of leaving a window that can never load again.
    if (!quitting && !safeMode && !intentionallyStoppedServers.has(child))
      enterSafeMode("The local app server stopped");
  });


  await waitForPort(port, 30_000, child.stdout);
  return `http://127.0.0.1:${port}`;
}

let cloudServerRestartTimer = null;
let cloudServerRestarting = false;
let cloudServerRestartPending = false;

function canReloadCloudWindow(win) {
  return !quitting && !safeMode && !win.isDestroyed() && !win.webContents.isDestroyed();
}

async function reloadCloudWindow(win, route) {
  if (!canReloadCloudWindow(win)) return;
  try {
    await load(win, route);
  } catch {
    if (!canReloadCloudWindow(win)) return;
    // Saving can move the renderer from setup to activation while the local
    // server is being replaced. If the old route fails, let the normal entry
    // screen choose where to resume using the newly saved profile.
    let entry = route;
    if (win === mainWindow) {
      const database = databaseService.snapshot();
      entry = database.enabled && database.configured && !database.tradingReady
        ? "/database-startup"
        : "/";
    }
    await new Promise(resolve => setTimeout(resolve, 250));
    if (!canReloadCloudWindow(win)) return;
    try {
      await load(win, entry);
    } catch (retryError) {
      if (!canReloadCloudWindow(win)) return;
      if (win === mainWindow) throw retryError;
      recordFault("app-server.cloud-config-companion-reload", retryError);
    }
  }
}

function scheduleCloudServerRestart() {
  // Vite is owned by the developer, not by this Electron process. Native
  // requests read the vault directly and the renderer applies its saved
  // override; only our packaged server needs a new environment after a save.
  if (DEV_URL || quitting || safeMode) return;
  if (cloudServerRestarting) {
    cloudServerRestartPending = true;
    return;
  }
  if (cloudServerRestartTimer) clearTimeout(cloudServerRestartTimer);
  cloudServerRestartTimer = setTimeout(async () => {
    cloudServerRestartTimer = null;
    if (quitting || safeMode) return;
    cloudServerRestarting = true;
    try {
      const currentOrigin = baseUrl ? new URL(baseUrl).origin : "";
      const targets = [];
      for (const win of BrowserWindow.getAllWindows()) {
        if (!canReloadCloudWindow(win)) continue;
        let current;
        try { current = new URL(win.webContents.getURL()); }
        catch { continue; }
        if (current.origin === currentOrigin)
          targets.push({ win, route: `${current.pathname}${current.search}${current.hash}` });
      }
      const previousPort = baseUrl ? Number(new URL(baseUrl).port) : null;
      await stopAppServer();
      if (quitting || safeMode) return;
      baseUrl = await startAppServer(previousPort);
      await Promise.all(targets.map(({ win, route }) => reloadCloudWindow(win, route)));
    } catch (error) {
      if (!quitting && !safeMode) {
        recordFault("app-server.cloud-config-restart", error);
        enterSafeMode("The local app server could not apply the saved cloud connection");
      }
    } finally {
      cloudServerRestarting = false;
      if (cloudServerRestartPending) {
        cloudServerRestartPending = false;
        scheduleCloudServerRestart();
      }
    }
  }, 1_000);
}

function stopAppServer() {
  const child = serverProcess;
  if (!child) return Promise.resolve();
  if (serverProcess === child) serverProcess = null;
  intentionallyStoppedServers.add(child);
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch { /* the process may have just exited */ }
      reject(new Error("The previous local app server did not stop in time."));
    }, 10_000);
    child.once("exit", () => { clearTimeout(timeout); resolve(); });
    child.once("error", (error) => { clearTimeout(timeout); reject(error); });
    try {
      child.kill();
    } catch (error) {
      clearTimeout(timeout);
      reject(error);
    }
  });
}

function load(win, route) {
  return win.loadURL(`${baseUrl}${route}`);
}

/**
 * The window that holds the till bridge must stay on the till.
 *
 * Nothing here changes normal use: the app's own pages, the print preview and
 * the update flow all still work. What it stops is a stray or planted link
 * moving this privileged window to somewhere on the internet, or opening a
 * second window that inherits the same bridge. Links to elsewhere are handed
 * to the operator's normal browser instead, where they hold nothing.
 */
function sameApp(target) {
  try {
    const url = new URL(target);
    if (url.protocol === "data:" || url.protocol === "about:") return true;
    if (!baseUrl) return false;
    return url.origin === new URL(baseUrl).origin;
  } catch {
    return false;
  }
}

function lockDownNavigation(win, route) {
  win.webContents.on("will-navigate", (event, target) => {
    if (sameApp(target)) return;
    event.preventDefault();
    diagnostics.logCrash("window.navigation-blocked", { route, target });
    void shell.openExternal(target).catch(() => {});
  });
  win.webContents.on("will-redirect", (event, target) => {
    if (sameApp(target)) return;
    event.preventDefault();
    diagnostics.logCrash("window.redirect-blocked", { route, target });
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    // No second window ever gets the bridge; outside links go to the browser.
    if (!sameApp(url)) void shell.openExternal(url).catch(() => {});
    return { action: "deny" };
  });
  // A page in this window may not attach anything of its own to the shell.
  win.webContents.on("will-attach-webview", (event) => event.preventDefault());
}

function instrument(win, route) {
  lockDownNavigation(win, route);
  void win.webContents.setVisualZoomLevelLimits(1, 1).catch(() => {});
  // A page that painted is proof the build works, whatever screen it landed on
  // — setup, sign-in or the register. Only a window that never renders at all
  // counts as a failed launch.
  win.webContents.on("did-finish-load", () => markStartupSettled());
  win.webContents.on("did-fail-load", (_e, code, description, url) => {
    console.error(`[window] failed to load ${url || route}: ${description} (${code})`);
    diagnostics.logCrash("window.did-fail-load", { route, code, description });
  });

  diagnostics.watchWindow(win, route);
  if (DEBUG) win.webContents.openDevTools({ mode: "detach" });
}

function createWindows(initialRoute = "/") {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    show: false,
    backgroundColor: "#0b0b0c",
    // Windows caption controls are rendered in the app and use existing window IPC.
    frame: process.platform !== "win32",
    autoHideMenuBar: true,
    ...(process.platform === "win32" ? {
      titleBarStyle: "hidden",
      titleBarOverlay: false,
    } : {}),
    transparent: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  instrument(mainWindow, initialRoute);
  void load(mainWindow, initialRoute);
  mainWindow.once("ready-to-show", () => {
    if (startupWindow) startupWindow.painted();
    else mainWindow.show();
    // No tenant keys sealed on this device yet: nudge once, never block.
    if (!cloudCredentials.read()) {
      mainWindow.webContents.send("cloud:setup-required", { platform: "electron" });
    }
  });

  // Keep the in-app maximise icon in step with the real window state.
  const sendWindowState = () =>
    mainWindow?.webContents.send("window:state", { maximized: mainWindow.isMaximized() });
  mainWindow.on("maximize", sendWindowState);
  mainWindow.on("unmaximize", sendWindowState);

  // Keep the renderer alive to flush logs, freeze writes and await cloud ACKs.
  mainWindow.on("close", (event) => {
    if (allowMainWindowClose || shutdownFlushComplete) return;
    event.preventDefault();
    if (syncCoordinator.installingUpdate) return;
    const closingWindow = mainWindow;
    void prepareApplicationClose().then(async (result) => {
      if (!result.ok) {
        await showMandatorySyncFailure(result);
        closingWindow?.show();
        closingWindow?.focus();
        return;
      }
      allowMainWindowClose = true;
      closingWindow?.close();
    }).catch(async (error) => {
      await showMandatorySyncFailure({ error: String(error?.message ?? error) });
    });
  });

  // The customer screen is a companion of the till, never the other way
  // round: closing the till takes the second screen with it.
  mainWindow.on("closed", () => {
    mainWindow = null;
    closeCustomerDisplay();
  });

  // A second monitor becomes the customer-facing display automatically.
  const external = screen.getAllDisplays().find((d) => d.bounds.x !== 0 || d.bounds.y !== 0);
  if (external) {
    displayWindow = new BrowserWindow({
      x: external.bounds.x,
      y: external.bounds.y,
      fullscreen: true,
      backgroundColor: "#0b0b0c",
      webPreferences: {
        preload: path.join(__dirname, "preload.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    // Closing only the customer screen leaves the till running.
    displayWindow.on("closed", () => {
      displayWindow = null;
    });
    instrument(displayWindow, "/display");
    void load(displayWindow, "/display");
  }
}

/** Destroy the customer-facing window if one is open. Safe to call twice. */
function closeCustomerDisplay() {
  const win = displayWindow;
  displayWindow = null;
  if (win && !win.isDestroyed()) win.destroy();
}
const fail = (err) => ({ ok: false, error: err instanceof Error ? err.message : String(err) });

/* ----------------------------- printing ----------------------------- */

/**
 * Renders receipt HTML in a hidden (but real) window and prints it without any
 * dialog. Offscreen windows are deliberately NOT used: they hand a job to the
 * spooler without a paint surface, so the printer reacts but nothing prints.
 * When no printer name is configured the system default is used.
 */
const PAGE_SIZES = {
  "30mm": { width: 30000, height: 297000 },
  "58mm": { width: 58000, height: 297000 },
  "80mm": { width: 80000, height: 297000 },
};

function printSilent(html, deviceName, paper, dialog = false) {
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      show: !!dialog,
      width: 420,
      height: 900,
      ...(dialog ? { title: "Print", autoHideMenuBar: true } : {}),
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false },
    });
    // A receipt is printed content, never a place to browse from.
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event) => event.preventDefault());
    let finished = false;
    let timeout;
    const done = (result) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      if (!win.isDestroyed()) win.destroy();
      resolve(result);
    };
    timeout = setTimeout(() => done({ ok: false, error: "The printer did not confirm the receipt. Check the printer before trying again." }), 60_000);
    const pageSize =
      PAGE_SIZES[paper] ?? (paper === "letter" ? "Letter" : paper === "a4" ? "A4" : undefined);
    win.webContents.once("did-finish-load", async () => {
      try {
        const ready = await win.webContents.executeJavaScript(`(async () => {
          const resources = Promise.all([
            document.fonts ? document.fonts.ready : Promise.resolve(),
            ...Array.from(document.images).map(image => image.complete ? Promise.resolve() :
              new Promise(resolve => { image.addEventListener('load', resolve, { once: true }); image.addEventListener('error', resolve, { once: true }); }))
          ]);
          await Promise.race([resources, new Promise(resolve => setTimeout(resolve, 5000))]);
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          return !!document.body && !!document.body.innerText.trim() && document.body.getBoundingClientRect().height > 0;
        })()`);
        if (finished || win.isDestroyed()) return;
        if (!ready) return done({ ok: false, error: "The receipt has no visible content. Open the receipt preview and check its layout before printing." });
        // A person may leave the Windows dialog open while choosing a printer.
        if (dialog) clearTimeout(timeout);
        win.webContents.print(
          {
            silent: !dialog,
            printBackground: true,
            margins: { marginType: "none" },
            ...(pageSize ? { pageSize } : {}),
            ...(deviceName ? { deviceName } : {}),
          },
          (success, reason) => done(success ? { ok: true } : reason === "cancelled"
            ? { ok: true, cancelled: true } : { ok: false, error: reason || "The printer could not print the receipt." }),
        );
      } catch (error) {
        done({ ok: false, error: error?.message || "The receipt could not be rendered for printing." });
      }
    });
    win.webContents.once("did-fail-load", (_e, code, description) =>
      done({ ok: false, error: `${description} (${code})` }),
    );
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(error => done({ ok: false, error: error?.message || "The receipt could not be loaded." }));
  });
}

/**
 * PowerShell helper that pushes a file of bytes into the Windows spooler with
 * the RAW datatype. RAW bypasses the driver entirely, so an ESC/POS drawer
 * pulse reaches the printer untouched and is forwarded to the RJ11 drawer port.
 * Printing by *name* means the printer does not have to be shared.
 */
const RAW_PS = `param([string]$Payload,[string]$PrinterName)
$ErrorActionPreference = 'Stop'
if (-not $PrinterName) {
  $PrinterName = (Get-CimInstance Win32_Printer -Filter "Default=True" | Select-Object -First 1).Name
}
if (-not $PrinterName) { throw 'No printer selected and no Windows default printer found.' }
Add-Type -TypeDefinition @"
using System;
using System.IO;
using System.Runtime.InteropServices;
public static class PosRaw {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public class DOCINFO { [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
    [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
    [MarshalAs(UnmanagedType.LPWStr)] public string pDataType; }
  [DllImport("winspool.drv", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern bool OpenPrinter(string src, out IntPtr h, IntPtr pd);
  [DllImport("winspool.drv", SetLastError=true)]
  public static extern bool ClosePrinter(IntPtr h);
  [DllImport("winspool.drv", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern bool StartDocPrinter(IntPtr h, int level, [In, MarshalAs(UnmanagedType.LPStruct)] DOCINFO di);
  [DllImport("winspool.drv", SetLastError=true)]
  public static extern bool EndDocPrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError=true)]
  public static extern bool StartPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError=true)]
  public static extern bool EndPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError=true)]
  public static extern bool WritePrinter(IntPtr h, IntPtr buf, int count, out int written);
  public static void Send(string printer, byte[] data) {
    IntPtr h;
    if (!OpenPrinter(printer, out h, IntPtr.Zero))
      throw new Exception("OpenPrinter failed for '" + printer + "' (" + Marshal.GetLastWin32Error() + ")");
    try {
      DOCINFO di = new DOCINFO();
      di.pDocName = "POS drawer pulse"; di.pDataType = "RAW";
      if (!StartDocPrinter(h, 1, di)) throw new Exception("StartDocPrinter failed (" + Marshal.GetLastWin32Error() + ")");
      try {
        if (!StartPagePrinter(h)) throw new Exception("StartPagePrinter failed (" + Marshal.GetLastWin32Error() + ")");
        IntPtr buf = Marshal.AllocCoTaskMem(data.Length);
        try {
          Marshal.Copy(data, 0, buf, data.Length);
          int written;
          if (!WritePrinter(h, buf, data.Length, out written) || written != data.Length)
            throw new Exception("WritePrinter failed (" + Marshal.GetLastWin32Error() + ")");
        } finally { Marshal.FreeCoTaskMem(buf); }
      } finally { EndPagePrinter(h); EndDocPrinter(h); }
    } finally { ClosePrinter(h); }
  }
}
"@
[PosRaw]::Send($PrinterName, [System.IO.File]::ReadAllBytes($Payload))
Write-Output ("sent:" + $PrinterName)
`;

function runProcess(cmd, args) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { windowsHide: true });
    let stderr = "";
    let stdout = "";
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      finish({ ok: false, error: "The receipt printer did not respond within 20 seconds. Check its connection." });
      child.kill();
    }, 20_000);
    child.stdout.on("data", (d) => (stdout += String(d)));
    child.stderr.on("data", (d) => (stderr += String(d)));
    child.on("error", (err) => finish({ ok: false, error: err.message }));
    child.on("close", (code) =>
      finish(
        code === 0
          ? { ok: true, stdout: stdout.trim() }
          : { ok: false, error: stderr.trim() || stdout.trim() || `${cmd} exited ${code}` },
      ),
    );
  });
}

/**
 * Writes raw ESC/POS bytes to the printer. Drawers are wired to the receipt
 * printer over RJ11, so the kick pulse has to reach the device unprocessed —
 * a driver-rendered page would swallow it (and spit out a slip instead).
 *
 * Primary path: RAW spooler write to the printer by name (no share needed).
 * Secondary path: copy to a printer share, but only when one is configured.
 */
async function printRaw(bytes, options = {}) {
  const deviceName = options.deviceName || "";
  const share = options.share || "";
  if (process.platform !== "win32") {
    return { ok: false, error: "Raw printing is only supported on Windows" };
  }

  const stamp = randomUUID();
  const binFile = path.join(os.tmpdir(), `pos-raw-${stamp}.bin`);
  const psFile = path.join(os.tmpdir(), `pos-raw-${stamp}.ps1`);
  const cleanup = () => {
    for (const f of [binFile, psFile]) {
      try {
        fs.unlinkSync(f);
      } catch {
        /* already gone */
      }
    }
  };

  try {
    fs.writeFileSync(binFile, Buffer.from(bytes));
    fs.writeFileSync(psFile, RAW_PS, "utf8");

    const primary = await runProcess("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      psFile,
      "-Payload",
      binFile,
      "-PrinterName",
      deviceName,
    ]);
    if (primary.ok) {
      cleanup();
      return { ok: true, via: "raw-spooler" };
    }

    if (share) {
      const target = share.startsWith("\\\\") ? share : `\\\\localhost\\${share}`;
      const copied = await runProcess("cmd", ["/c", "copy", "/b", binFile, target]);
      cleanup();
      return copied.ok
        ? { ok: true, via: "share" }
        : { ok: false, error: `${primary.error}; share copy: ${copied.error}` };
    }

    cleanup();
    return { ok: false, error: primary.error };
  } catch (err) {
    cleanup();
    return fail(err);
  }
}

const shiftMoney = (value) => Math.round(Number(value ?? 0) * 100) / 100;

async function startLocalShiftClose(raw) {
  const authorCapture = shiftAuthority.capture("START_CLOSE");
  const branchId = localBranchId();
  if (!branchId) throw Object.assign(new Error("The terminal branch is not configured."), { code: "EBRANCH" });
  const shiftId = guard.uuid(raw.shiftId, { name: "shift id" });
  const reason = guard.text(raw.reason, { name: "shift close reason", max: 400 }).trim();
  if (!reason) throw new Error("A reason for closing this shift is required.");
  const result = await operationsRepository.query(branchId, "shifts", { match: { id: shiftId }, limit: 1 });
  const shift = result.rows?.[0];
  authorCapture.assertCurrent();
  if (!shift) throw new Error("That shift no longer exists on this terminal.");
  const state = String(shift.state ?? (shift.closed_at ? "CLOSED" : "ACTIVE"));
  if (state !== "ACTIVE") {
    pendingShiftCloseSync.add(shiftId);
    return { ok: true, state, replayed: true };
  }
  const financialContext=typeof shiftFinancialRuntime==='undefined'?null:await shiftFinancialRuntime.shiftContext(branchId,shiftId);
  authorCapture.assertCurrent();
  const actor = authorCapture.subject;
  const terminalId = financialContext?.scope.terminalId??(String(raw.terminalId ?? shift.terminal_id ?? "").trim() || null);
  const differentOperator = Boolean(shift.opened_by_staff_id && actor && recordId(String(shift.opened_by_staff_id)) !== recordId(actor));
  const differentTerminal = Boolean(shift.terminal_id && recordId(String(shift.terminal_id)) !== recordId(terminalId));
  const forced = differentOperator || differentTerminal;
  const policyRows = await operationsRepository.query(branchId, "pos_settings", {match:{id:1},limit:1});
  const rawPolicy = policyRows.rows?.[0]?.integration_settings;
  const policy = typeof rawPolicy === "string" ? JSON.parse(rawPolicy) : rawPolicy;
  const { mayCloseShift } = require("./db/shift-close-policy.cjs");
  if (!mayCloseShift({differentOperator,differentTerminal,isAdmin:adminSession.hasLevel("admin"),canManageOthers:adminSession.hasPermission("can_manage_other_shifts"),canClose:adminSession.hasPermission("can_close_shift"),allowHandover:policy?.allowAnyStaffCloseShift === true}))
    throw Object.assign(new Error("You do not have permission to close another employee or terminal shift."), { code: "EFORBIDDEN" });
  const now = new Date().toISOString();
  const author = await shiftAuthority.prepare(authorCapture);
  const eventId = randomUUID();
  await operationsRepository.apply("Starting shift close", [
    { kind: "update", table: "shifts", match: { id: shiftId }, values: {
      store_id: branchId, state: "CASH_COUNT_REQUIRED", close_reason: reason,
      closing_started_at: now, closing_started_by: actor, updated_at: now,
    } },
    { kind: "insert", table: "shift_close_events", rows: [{
      id: eventId, shift_id: shiftId, store_id: branchId, terminal_id: terminalId,
      event: "closing_started", from_state: "ACTIVE", to_state: "CASH_COUNT_REQUIRED",
      detail: {
        reason, forced,
        opened_by_staff_id: shift.opened_by_staff_id ?? null,
        opened_terminal_id: shift.terminal_id ?? null,
      },
      actor_name: actor, actor_staff_id: actor, created_at: now,
    }] },
  ], { branchId, terminalId }, transaction => require('./db/shift-closing-start.cjs').save(operationsRepository, transaction, author, {branchId,shiftId,eventId}), async transaction => {
    author.assertCurrent();
    const request = new (operationsRepository.connectionManager.sql().Request)(transaction);
    const current = (await request.input('shift',shiftId).input('branch',branchId).query('SELECT * FROM dbo.[shifts] WITH(UPDLOCK,HOLDLOCK) WHERE id=@shift AND store_id=@branch;')).recordset?.[0];
    if (!current || String(current.state ?? (current.closed_at ? 'CLOSED' : 'ACTIVE')) !== 'ACTIVE' ||
      JSON.stringify(require('./sync/row-codec.cjs').toRendererRow(operationsRepository.tables.get('shifts'),current)) !== JSON.stringify(shift)) throw Object.assign(new Error('The shift changed while closing was being prepared. Reload and retry.'),{code:'ESHIFT_LOCAL_CHANGED'});
  }, () => author.assertCurrent());
  publishBusinessChange({ kind: "shift", branchId, operationId: shiftId });
  pendingShiftCloseSync.add(shiftId);
  scheduleAutomaticSync(250);
  return { ok: true, state: "CASH_COUNT_REQUIRED" };
}

/**
 * Trusted offline close. Expected totals and variance never cross into the renderer;
 * only the resulting workflow state is returned.
 */
async function commitLocalShiftCashCount(raw) {
  const authorCapture = shiftAuthority.capture("ORIGINAL");
  const branchId = localBranchId();
  if (!branchId) throw Object.assign(new Error("The terminal branch is not configured."), { code: "EBRANCH" });
  const shiftId = guard.uuid(raw.shiftId, { name: "shift id" });
  if(typeof shiftFinancialRuntime!=='undefined'){
    const saved=await shiftFinancialRuntime.savedReplay({branchId,shiftId,kind:'ORIGINAL',raw,actor:authorCapture.subject});
    authorCapture.assertCurrent();if(saved){pendingShiftCloseSync.add(shiftId);return saved;}
  }
  const financialContext=typeof shiftFinancialRuntime==='undefined'?null:await shiftFinancialRuntime.shiftContext(branchId,shiftId);
  const financialJournal=financialContext?.journal??shiftSyncJournal,financialDraftProvider=financialContext?.draftProvider??shiftFinancialDraftProvider;
  const exactEnabled = financialDraftProvider !== null;
  const exactCount = value => require("./db/shift-financial-draft.cjs").normalizeCountedInput(value);
  const cash = exactEnabled ? exactCount(raw.cash) : Number(raw.cash);
  const card = raw.card == null ? null : exactEnabled ? exactCount(raw.card) : Number(raw.card);
  const digital = raw.digital == null ? null : exactEnabled ? exactCount(raw.digital) : Number(raw.digital);
  if (!exactEnabled && (!Number.isFinite(cash) || cash < 0)) throw new Error("Enter the cash counted in the drawer.");
  if (!exactEnabled && card != null && (!Number.isFinite(card) || card < 0)) throw new Error("The card total counted cannot be negative.");
  if (!exactEnabled && digital != null && (!Number.isFinite(digital) || digital < 0)) throw new Error("The digital total counted cannot be negative.");
  const observation = await financialJournal.observe(branchId, shiftId);
  const shift = observation.parent;
  if (!shift) throw new Error("That shift no longer exists on this terminal.");
  const state = String(shift.state ?? (shift.closed_at ? "CLOSED" : "ACTIVE"));
  if (state === "ACTIVE") throw new Error("Start the closing process before counting the drawer.");
  authorCapture.assertCurrent();
  const actor = authorCapture.subject;
  const terminalId = financialContext?.scope.terminalId??(String(raw.terminalId ?? shift.terminal_id ?? "").trim() || null);
  const clientKey = String(raw.clientKey ?? `${shiftId}:original`);
  const intent = { branchId, shiftId, clientKey, actor, terminalId,
    cash: exactEnabled ? cash : shiftMoney(cash), card: card == null ? null : exactEnabled ? card : shiftMoney(card), digital: digital == null ? null : exactEnabled ? digital : shiftMoney(digital) };
  const replay = await financialJournal.originalReplay(intent);
  authorCapture.assertCurrent();
  if (replay) {
    pendingShiftCloseSync.add(shiftId);
    return { ok: true, state: replay.state, replayed: true };
  }
  if (!["CLOSING_STARTED", "CASH_COUNT_REQUIRED"].includes(state)) {
    pendingShiftCloseSync.add(shiftId);
    return { ok: true, state };
  }
  let storeResult = exactEnabled ? await operationsRepository.query(branchId, "stores", { match: { id: branchId }, limit: 1 }) : null;
  const exactPrepared = exactEnabled ? await financialDraftProvider.readDraft({branchId,shiftId,kind:"ORIGINAL",counted:{cash,card,digital},branchName:String(storeResult.rows?.[0]?.name ?? branchId),actor}) : null;
  authorCapture.assertCurrent();
  if(exactEnabled && (!exactPrepared || !/^[a-f0-9]{64}$/.test(exactPrepared.sourceHash))) throw Object.assign(new Error("The exact closing snapshot is unavailable."),{code:"EFINANCIAL_DRAFT_INVALID"});
  const exactDraft=exactPrepared?.draft;
  const expected = exactEnabled ? exactPrepared.totals : await operationsRepository.shiftExpectedTotals(branchId, shiftId);
  if(!storeResult) storeResult=await operationsRepository.query(branchId, "stores", { match: { id: branchId }, limit: 1 });
  const expectedCash = exactEnabled ? exactDraft.expected_cash : shiftMoney(expected.expected_cash);
  const expectedCard = exactEnabled ? exactDraft.expected_card : shiftMoney(expected.expected_card);
  const expectedDigital = exactEnabled ? exactDraft.expected_digital : shiftMoney(expected.expected_digital);
  const countedCash = exactEnabled ? exactDraft.counted_cash : shiftMoney(cash);
  const countedCard = exactEnabled ? exactDraft.counted_card : card == null ? null : shiftMoney(card);
  const countedDigital = exactEnabled ? exactDraft.counted_digital : digital == null ? null : shiftMoney(digital);
  const varianceCash = exactEnabled ? exactDraft.variance_cash : shiftMoney(countedCash - expectedCash);
  const varianceCard = exactEnabled ? exactDraft.variance_card : countedCard == null ? null : shiftMoney(countedCard - expectedCard);
  const varianceDigital = exactEnabled ? exactDraft.variance_digital : countedDigital == null ? null : shiftMoney(countedDigital - expectedDigital);
  const varianceTotal = exactEnabled ? exactDraft.variance_total : shiftMoney(varianceCash + (varianceCard ?? 0) + (varianceDigital ?? 0));
  const varianceStatus = exactEnabled ? exactDraft.variance_status : Math.abs(varianceTotal) <= 0.005 ? "NO_VARIANCE" : varianceTotal > 0 ? "OVER" : "SHORT";
  const countId = randomUUID();
  const reconciliationId = randomUUID();
  const now = new Date().toISOString();
  const openingFloat = exactEnabled ? exactDraft.opening_float : shiftMoney(shift.opening_float);
  const totalSales = exactEnabled ? exactPrepared.summary.total_sales : shiftMoney(expected.total_sales);
  const netCashSales = exactEnabled ? exactDraft.net_cash_sales : shiftMoney(expectedCash - openingFloat);
  const branchName = String(storeResult.rows?.[0]?.name ?? branchId);
  const terminalName = String(shift.terminal_name ?? terminalId ?? "");
  const operations = [
    { kind: "insert", table: "shift_cash_counts", rows: [{
      id: countId, shift_id: shiftId, store_id: branchId, terminal_id: terminalId,
      kind: "ORIGINAL", counted_cash: countedCash, counted_card: countedCard,
      counted_digital: countedDigital, reason: shift.close_reason ?? null,
      counted_by_name: actor, counted_by_staff_id: actor,
      client_key: clientKey, created_at: now,
    }] },
    { kind: "insert", table: "shift_reconciliations", rows: [{
      id: reconciliationId, shift_id: shiftId, store_id: branchId, count_id: countId,
      expected_cash: expectedCash, expected_card: expectedCard, expected_digital: expectedDigital,
      counted_cash: countedCash, counted_card: countedCard, counted_digital: countedDigital,
      variance_cash: varianceCash, variance_card: varianceCard, variance_digital: varianceDigital,
      variance_total: varianceTotal, variance_status: varianceStatus, created_at: now,
    }] },
    { kind: "insert", table: "shift_close_events", rows: [
      { id: randomUUID(), shift_id: shiftId, store_id: branchId, terminal_id: terminalId,
        event: "cash_count_submitted", from_state: state, to_state: "CASH_COUNT_SUBMITTED",
        detail: { count_id: countId }, actor_name: actor, actor_staff_id: actor, created_at: now },
      { id: randomUUID(), shift_id: shiftId, store_id: branchId, terminal_id: terminalId,
        event: "reconciled", from_state: "CASH_COUNT_SUBMITTED", to_state: "CLOSED",
        detail: { variance_status: varianceStatus, variance_total: varianceTotal },
        actor_name: actor, actor_staff_id: actor, created_at: now },
    ] },
    { kind: "update", table: "shifts", match: { id: shiftId }, values: {
      store_id: branchId, state: "CLOSED", status: "CLOSED",
      closed_at: shift.closed_at ?? now, closed_by_name: actor, closed_by_staff_id: actor,
      final_counted_cash: countedCash,
      counted_cash: countedCash, closing_float: countedCash, counted_card: countedCard,
      counted_digital: countedDigital, expected_cash: expectedCash, expected_card: expectedCard,
      expected_digital: expectedDigital, variance_cash: varianceCash,
      variance_card: varianceCard, variance_digital: varianceDigital,
      variance_total: varianceTotal, variance_status: varianceStatus, updated_at: now,
    } },
  ];
  const { shiftSummaryRow } = require("./db/shift-summary.cjs");
  operations.push({ kind: "insert", table: "shift_notifications", rows: [exactEnabled ? {
    id:randomUUID(),shift_id:shift.id,store_id:branchId,store_name:branchName,terminal_name:terminalName,closed_by:actor,opened_at:shift.opened_at,closed_at:shift.closed_at??now,channels:["in_app"],created_at:shift.closed_at??now,...exactPrepared.summary,
  } : shiftSummaryRow({
    id: randomUUID(), shift, totals: expected, branchId, branchName, terminalName,
    actor, closedAt: shift.closed_at ?? now, countedCash,
  })] });
  const amountText = value => exactEnabled ? value : value.toFixed(2);
  if (varianceStatus !== "NO_VARIANCE") {
    const message = [
      `Cashier: ${actor}`,
      `Branch: ${branchName}`,
      `Terminal: ${terminalName}`,
      `Shift: ${shiftId}`,
      `Closed: ${now}`,
      `Opening float: ${amountText(openingFloat)}`,
      `Total sales: ${amountText(totalSales)}`,
      `Net cash sales: ${amountText(netCashSales)}`,
      `Expected cash: ${amountText(expectedCash)}`,
      `Counted cash: ${amountText(countedCash)}`,
      `Card expected / counted: ${amountText(expectedCard)} / ${countedCard == null ? "not counted" : amountText(countedCard)}`,
      `Digital expected / counted: ${amountText(expectedDigital)} / ${countedDigital == null ? "not counted" : amountText(countedDigital)}`,
      `Variance: ${varianceStatus === "OVER" ? "+" : ""}${amountText(varianceTotal)}`,
    ].join("\n");
    operations.push({
      kind: "insert", table: "shift_variance_alerts", rows: [{
        id: randomUUID(), shift_id: shiftId, store_id: branchId,
        reconciliation_id: reconciliationId, variance_total: varianceTotal,
        variance_status: varianceStatus, severity: "warning", message,
        delivery_status: "pending", attempts: 0, created_at: now, updated_at: now,
      }],
    });
    operations.push({
      kind: "insert", table: "activity_events", rows: [{
        id: randomUUID(), event_type: "shift_cash_variance", severity: "warning",
        title: "Shift cash variance detected", message, actor_name: actor,
        terminal_id: terminalId, terminal_name: terminalName, store_id: branchId,
        branch_id: branchId, entity_type: "shift", entity_id: shiftId,
        amount: varianceTotal, client_event_id: `shift:${shiftId}:cash_variance`,
        meta: {
          branch_name: branchName, terminal_name: terminalName,
          opened_at: shift.opened_at ?? null, closed_at: now,
          opening_float: openingFloat, total_sales: totalSales, net_cash_sales: netCashSales,
          expected_cash: expectedCash, counted_cash: countedCash,
          expected_card: expectedCard, counted_card: countedCard,
          expected_digital: expectedDigital, counted_digital: countedDigital,
          variance_total: varianceTotal, variance_status: varianceStatus,
          reconciliation_id: reconciliationId,
        },
        created_at: now,
      }],
    });
  }
  const author = await shiftAuthority.prepare(authorCapture);
  try {
    await financialJournal.apply("Closing shift cash count", operations, { branchId, terminalId, observation, author, ...(exactEnabled ? {financialSourceHash:exactPrepared.sourceHash} : {}) });
  } catch (error) {
    if (![2601, 2627].includes(Number(error?.number ?? error?.originalError?.info?.number))) throw error;
    const saved = await financialJournal.originalReplay(intent);
    authorCapture.assertCurrent();
    if (!saved) throw error;
    pendingShiftCloseSync.add(shiftId);
    return { ok: true, state: saved.state, replayed: true };
  }
  publishBusinessChange({ kind: "shift", branchId, operationId: shiftId });
  pendingShiftCloseSync.add(shiftId);
  scheduleAutomaticSync(250);
  return { ok: true, state: "CLOSED" };
}

async function commitLocalShiftRecount(raw) {
  const authorCapture = shiftAuthority.capture("RECOUNT");
  const branchId = localBranchId();
  if (!branchId) throw Object.assign(new Error("The terminal branch is not configured."), { code: "EBRANCH" });
  const shiftId = guard.uuid(raw.shiftId, { name: "shift id" });
  const reason = guard.text(raw.reason, { name: "recount reason", max: 400 }).trim();
  if (!reason) throw new Error("A reason for the recount is required.");
  if(typeof shiftFinancialRuntime!=='undefined'){
    const saved=await shiftFinancialRuntime.savedReplay({branchId,shiftId,kind:'RECOUNT',raw,actor:authorCapture.subject,reason});
    authorCapture.assertCurrent();if(saved)return saved;
  }
  const financialContext=typeof shiftFinancialRuntime==='undefined'?null:await shiftFinancialRuntime.shiftContext(branchId,shiftId);
  const financialJournal=financialContext?.journal??shiftSyncJournal,financialDraftProvider=financialContext?.draftProvider??shiftFinancialDraftProvider;
  const exactEnabled = financialDraftProvider !== null;
  const exactCount = value => require("./db/shift-financial-draft.cjs").normalizeCountedInput(value);
  const cash = exactEnabled ? exactCount(raw.cash) : Number(raw.cash);
  const card = raw.card == null ? null : exactEnabled ? exactCount(raw.card) : Number(raw.card);
  const digital = raw.digital == null ? null : exactEnabled ? exactCount(raw.digital) : Number(raw.digital);
  if (!exactEnabled && (!Number.isFinite(cash) || cash < 0)) throw new Error("Enter the recounted cash amount.");
  if (!exactEnabled && card != null && (!Number.isFinite(card) || card < 0)) throw new Error("The card total counted cannot be negative.");
  if (!exactEnabled && digital != null && (!Number.isFinite(digital) || digital < 0)) throw new Error("The digital total counted cannot be negative.");
  const observation = await financialJournal.observe(branchId, shiftId);
  const shift = observation.parent;
  if (!shift) throw new Error("That shift no longer exists on this terminal.");
  const state = String(shift.state ?? (shift.closed_at ? "CLOSED" : "ACTIVE"));
  if (!["VARIANCE_REVIEW_REQUIRED", "RECONCILIATION", "CLOSED"].includes(state))
    throw new Error("This shift has not been counted yet.");
  // Preserve the existing ordinary default key spelling (12, 1.5), without
  // coercing exact counted decimals through binary Number arithmetic.
  const replayAmount = value => exactEnabled && typeof value === "string" ? value.replace(/\.00$/, "").replace(/(\.[0-9])0$/, "$1") : value;
  const clientKey = String(raw.clientKey ?? `${shiftId}:recount:${replayAmount(cash)}:${replayAmount(card) ?? ""}:${replayAmount(digital) ?? ""}:${reason}`);
  authorCapture.assertCurrent();
  const actor = authorCapture.subject;
  const terminalId = financialContext?.scope.terminalId??(String(raw.terminalId ?? shift.terminal_id ?? "").trim() || null);
  const intent = { branchId, shiftId, clientKey, reason, actor, terminalId,
    cash: exactEnabled ? cash : shiftMoney(cash), card: card == null ? null : exactEnabled ? card : shiftMoney(card), digital: digital == null ? null : exactEnabled ? digital : shiftMoney(digital) };
  const replayed = await financialJournal.recountReplay(intent);
  authorCapture.assertCurrent();
  if (replayed) return { ok: true, state: "CLOSED", replayed: true };
  const exactPrepared = exactEnabled ? await financialDraftProvider.readDraft({branchId,shiftId,kind:"RECOUNT",counted:{cash,card,digital},branchName:null,actor}) : null;
  authorCapture.assertCurrent();
  if(exactEnabled && (!exactPrepared || !/^[a-f0-9]{64}$/.test(exactPrepared.sourceHash))) throw Object.assign(new Error("The exact closing snapshot is unavailable."),{code:"EFINANCIAL_DRAFT_INVALID"});
  const exactDraft=exactPrepared?.draft;
  const expected = exactEnabled ? exactPrepared.totals : await operationsRepository.shiftExpectedTotals(branchId, shiftId);
  const expectedCash = exactEnabled ? exactDraft.expected_cash : shiftMoney(expected.expected_cash);
  const expectedCard = exactEnabled ? exactDraft.expected_card : shiftMoney(expected.expected_card);
  const expectedDigital = exactEnabled ? exactDraft.expected_digital : shiftMoney(expected.expected_digital);
  const countedCash = exactEnabled ? exactDraft.counted_cash : shiftMoney(cash);
  const countedCard = exactEnabled ? exactDraft.counted_card : card == null ? null : shiftMoney(card);
  const countedDigital = exactEnabled ? exactDraft.counted_digital : digital == null ? null : shiftMoney(digital);
  const varianceCash = exactEnabled ? exactDraft.variance_cash : shiftMoney(countedCash - expectedCash);
  const varianceCard = exactEnabled ? exactDraft.variance_card : countedCard == null ? null : shiftMoney(countedCard - expectedCard);
  const varianceDigital = exactEnabled ? exactDraft.variance_digital : countedDigital == null ? null : shiftMoney(countedDigital - expectedDigital);
  const varianceTotal = exactEnabled ? exactDraft.variance_total : shiftMoney(varianceCash + (varianceCard ?? 0) + (varianceDigital ?? 0));
  const varianceStatus = exactEnabled ? exactDraft.variance_status : Math.abs(varianceTotal) <= 0.005 ? "NO_VARIANCE" : varianceTotal > 0 ? "OVER" : "SHORT";
  const countId = randomUUID();
  const now = new Date().toISOString();
  const author = await shiftAuthority.prepare(authorCapture);
  try {
    await financialJournal.apply("Saving shift recount", [
      { kind: "insert", table: "shift_cash_counts", rows: [{
        id: countId, shift_id: shiftId, store_id: branchId, terminal_id: terminalId,
        kind: "RECOUNT", counted_cash: countedCash, counted_card: countedCard,
        counted_digital: countedDigital, reason, counted_by_name: actor,
        counted_by_staff_id: actor, client_key: clientKey, created_at: now,
      }] },
      { kind: "insert", table: "shift_reconciliations", rows: [{
        id: randomUUID(), shift_id: shiftId, store_id: branchId, count_id: countId,
        expected_cash: expectedCash, expected_card: expectedCard, expected_digital: expectedDigital,
        counted_cash: countedCash, counted_card: countedCard, counted_digital: countedDigital,
        variance_cash: varianceCash, variance_card: varianceCard, variance_digital: varianceDigital,
        variance_total: varianceTotal, variance_status: varianceStatus, created_at: now,
      }] },
      { kind: "insert", table: "shift_close_events", rows: [{
        id: randomUUID(), shift_id: shiftId, store_id: branchId, terminal_id: terminalId,
        event: "recount_submitted", from_state: state, to_state: "CLOSED",
        detail: { reason, count_id: countId }, actor_name: actor,
        actor_staff_id: actor, created_at: now,
      }] },
      { kind: "update", table: "shifts", match: { id: shiftId }, values: {
        store_id: branchId, state: "CLOSED", status: "CLOSED", closed_at: shift.closed_at ?? now,
        counted_cash: countedCash, final_counted_cash: countedCash, closing_float: countedCash,
        counted_card: countedCard, counted_digital: countedDigital,
        expected_cash: expectedCash, expected_card: expectedCard, expected_digital: expectedDigital,
        variance_cash: varianceCash, variance_card: varianceCard, variance_digital: varianceDigital,
        variance_total: varianceTotal, variance_status: varianceStatus, updated_at: now,
      } },
    ], { branchId, terminalId, observation, author, ...(exactEnabled ? {financialSourceHash:exactPrepared.sourceHash} : {}) });
  } catch (error) {
    if (![2601, 2627].includes(Number(error?.number ?? error?.originalError?.info?.number))) throw error;
    if (!await financialJournal.recountReplay(intent)) throw error;
    authorCapture.assertCurrent();
    pendingShiftCloseSync.add(shiftId);
    return { ok: true, state: "CLOSED", replayed: true };
  }
  publishBusinessChange({ kind: "shift", branchId, operationId: shiftId });
  pendingShiftCloseSync.add(shiftId);
  scheduleAutomaticSync(250);
  return { ok: true, state: "CLOSED" };
}

async function approveLocalShiftVariance(raw) {
  const authorCapture = shiftAuthority.capture("VARIANCE");
  const branchId = localBranchId();
  if (!branchId) throw Object.assign(new Error("The terminal branch is not configured."), { code: "EBRANCH" });
  const shiftId = guard.uuid(raw.shiftId, { name: "shift id" });
  const financialContext=typeof shiftFinancialRuntime==='undefined'?null:await shiftFinancialRuntime.shiftContext(branchId,shiftId);
  const financialJournal=financialContext?.journal??shiftSyncJournal;
  const observation = await financialJournal.observe(branchId, shiftId);
  authorCapture.assertCurrent();
  const shift = observation.parent;
  if (!shift) throw new Error("That shift no longer exists on this terminal.");
  const state = String(shift.state ?? (shift.closed_at ? "CLOSED" : "ACTIVE"));
  if (state === "CLOSED") {
    pendingShiftCloseSync.add(shiftId);
    return { ok: true, state: "CLOSED", replayed: true };
  }
  if (!["VARIANCE_REVIEW_REQUIRED", "RECONCILIATION"].includes(state))
    throw new Error("This shift is not waiting for variance approval.");
  const actor = authorCapture.subject;
  const terminal = terminalStore.read() ?? {};
  const terminalId = String(shift.terminal_id ?? terminal.tokenId ?? terminal.terminalId ?? "").trim() || null;
  const now = new Date().toISOString();
  const author = await shiftAuthority.prepare(authorCapture);
  await financialJournal.apply("Approving shift variance", [
    { kind: "update", table: "shifts", match: { id: shiftId }, values: {
      store_id: branchId, state: "CLOSED", status: "CLOSED", closed_at: shift.closed_at ?? now,
      closed_by_name: actor, updated_at: now,
    } },
    { kind: "insert", table: "shift_close_events", rows: [{
      id: randomUUID(), shift_id: shiftId, store_id: branchId, terminal_id: shift.terminal_id ?? null,
      event: "variance_approved", from_state: state, to_state: "CLOSED",
      detail: { note: String(raw.note ?? "").slice(0, 400) }, actor_name: actor,
      actor_staff_id: actor, created_at: now,
    }] },
  ], { branchId, terminalId, observation, author });
  publishBusinessChange({ kind: "shift", branchId, operationId: shiftId });
  pendingShiftCloseSync.add(shiftId);
  scheduleAutomaticSync(250);
  return { ok: true, state: "CLOSED" };
}

function redactShiftRow(row) {
  const copy = { ...row };
  if (!(adminSession.hasLevel("admin") || adminSession.hasPermission("can_shift_expected_cash_view")))
    for (const key of ["expected_cash", "expected_card", "expected_digital"]) delete copy[key];
  if (!(adminSession.hasLevel("admin") || adminSession.hasPermission("can_shift_counted_cash_view")))
    for (const key of ["counted_cash", "counted_card", "counted_digital", "final_counted_cash", "closing_float"]) delete copy[key];
  if (!(adminSession.hasLevel("admin") || adminSession.hasPermission("can_shift_variance_view")))
    for (const key of ["variance_cash", "variance_card", "variance_digital", "variance_total", "variance_status"]) delete copy[key];
  return copy;
}

async function localShiftReconciliationView(shiftId) {
  const branchId = localBranchId();
  if (!branchId) throw Object.assign(new Error("The terminal branch is not configured."), { code: "EBRANCH" });
  const result = await operationsRepository.query(branchId, "shift_reconciliations", {
    match: { shift_id: guard.uuid(shiftId, { name: "shift id" }) },
    orderBy: { column: "created_at", ascending: false }, limit: 200,
  });
  const expected = adminSession.hasLevel("admin") || adminSession.hasPermission("can_shift_expected_cash_view");
  const counted = adminSession.hasLevel("admin") || adminSession.hasPermission("can_shift_counted_cash_view");
  const variance = adminSession.hasLevel("admin") || adminSession.hasPermission("can_shift_variance_view");
  return { ok: true, rows: (result.rows ?? []).map((row) => ({
    id: row.id, shift_id: row.shift_id, store_id: row.store_id, count_id: row.count_id,
    expected_cash: expected ? row.expected_cash : null,
    expected_card: expected ? row.expected_card : null,
    expected_digital: expected ? row.expected_digital : null,
    counted_cash: counted ? row.counted_cash : null,
    counted_card: counted ? row.counted_card : null,
    counted_digital: counted ? row.counted_digital : null,
    variance_cash: variance ? row.variance_cash : null,
    variance_card: variance ? row.variance_card : null,
    variance_digital: variance ? row.variance_digital : null,
    variance_total: variance ? row.variance_total : null,
    variance_status: variance ? row.variance_status : null,
    created_at: row.created_at,
  })) };
}

/** ESC/POS drawer pulses must use drawer:open, where identity and permission are checked. */
function containsDrawerPulse(bytes) {
  return require("./receipt-command-guard.cjs").containsDrawerPulse(bytes);
}

function authorizationServerUrl() {
  const configured = String(configStore.get("backendUrl") ?? "").trim().replace(/\/+$/, "");
  if (/^https?:\/\//i.test(configured)) return configured;
  // The Vite server owns the API routes during development. A packaged till
  // must use its configured hosted backend because its local app server never
  // carries the central database service credential.
  return DEV_URL ? baseUrl : null;
}

function captureSessionAdoption() {
  const revision=++sessionAdoptionRevision,epoch=adminSession.epoch(),pool=databaseManager.pool;
  const terminal=JSON.stringify(terminalStore.read()),project=cloudCredentials.read()?.url,backend=authorizationServerUrl();
  return ()=>revision===sessionAdoptionRevision&&adminSession.epoch()===epoch&&databaseManager.pool===pool&&
    terminal===JSON.stringify(terminalStore.read())&&project===cloudCredentials.read()?.url&&backend===authorizationServerUrl();
}
function captureLocalOperationIdentity(){
  // Preserve an already-authorized legacy request without granting it a new
  // signing identity. Strict financial capture occurs only in an approved path.
  const epoch=adminSession.epoch(),identity=JSON.stringify(adminSession.identity()),pool=databaseManager.pool;
  const terminal=JSON.stringify(terminalStore.read()),project=cloudCredentials.read()?.url,backend=authorizationServerUrl();
  const assertCurrent=()=>{if(adminSession.epoch()!==epoch||JSON.stringify(adminSession.identity())!==identity||databaseManager.pool!==pool||JSON.stringify(terminalStore.read())!==terminal||cloudCredentials.read()?.url!==project||authorizationServerUrl()!==backend)throw Object.assign(new Error('The signed-in operator or terminal context changed. Try the action again.'),{code:'ESYNC_SHIFT_AUTHOR_CHANGED'});};
  return Object.freeze({assertCurrent,financialCapture(action){assertCurrent();return shiftAuthority.captureFinancial(action);}});
}

async function captureRefundApprovalSource({input,scope,recovery}) {
  return syncCoordinator.withExclusive(async () => {
    const capture=captureLocalOperationIdentity();capture.assertCurrent();scope.assertCurrent();
    const financial=await shiftFinancialRuntime.forRefund(scope.branchId,input.saleId,capture);
    capture.assertCurrent();scope.assertCurrent();
    let source,anchorKind,check;
    if(financial.source&&financial.author&&financial.expectedShiftId){
      financial.assertCurrent();source=financial.source;anchorKind="financial";check=financial.assertCurrent;
    }else if(financial.repository===receiptRepository){
      const active=await cashCheckoutRuntime.admit(!recovery);
      if(!active)return null;
      const authorCapture=capture.financialCapture("REFUND");
      source={projectOrigin:authorCapture.binding.projectOrigin,...active.scope};anchorKind="grouped";
      // The lease ends before HTTPS. Keep identity/profile checks, then the
      // real transaction admits and compares this exact source again.
      check=()=>{authorCapture.assertCurrent();syncCloud.assertRequestContext(active.source,false);};
    }else return null;
    await require("./sync/grouped-refund-native.cjs").assertRefundStorageReady(databaseManager.pool);
    if(recovery){
      const original={projectOrigin:recovery.attestation.projectOrigin,...recovery.source};
      if(recovery.route!==anchorKind||Object.keys(source).length!==Object.keys(original).length||
        Object.entries(source).some(([key,value])=>original[key]!==value))throw Object.assign(new Error("The original refund belongs to a different local source. Keep it pending for review."),{code:"EAPPROVAL_CONTEXT"});
    }
    const assertCurrent=()=>{capture.assertCurrent();scope.assertCurrent();check();};assertCurrent();
    return {scope:source,anchorKind,assertCurrent};
  });
}

function enrollCurrentShiftAuthor(proof) {
  // Enrollment grants no POS authority. Its unavailability cannot fail login.
  void shiftAuthority.enrollOnline(proof).catch(()=>undefined);
}

function registerIpc() {
  ipcPrivilege.install(ipcMain, {
    isFirstRun: () => !terminalStore.wasProvisioned(),
    writeBarrier: {run:work=>recoveryMetadataGate.run(()=>closeWriteBarrier.run(work))},
    isManagementDevice,
    isLocalRecoveryPending:()=>databaseService.snapshot().localRecoveryPending===true,
    canConfigureLocalRecovery:()=>databaseService.canConfigureRecovery(),
    isRetainedLocalRecoveryPending:()=>currentLocalAdmission.pending(),
  });
  recoveryMetadataGate.install(ipcMain);
  ipcMain.handle("admin:status", () => adminSession.status());
  ipcMain.handle("admin:lock", () => {
    sessionAdoptionRevision++; offlineStaffLoginWitness = null;
    adminSession.clear(); syncCloud.clearAuthorizationProof(); return adminSession.status();
  });
  ipcMain.handle("admin:recovery-unlock", async (_event, username, pin) => guard.guarded(async () => {
    const user = guard.text(username, { name: "username", max: 160 });
    const secret = guard.text(pin, { name: "password or PIN", max: 128 });

    // A real email address uses the operator's ordinary Supabase password.
    // Authentication happens in the main process with the project pair sealed
    // in DPAPI; neither the publishable key nor the returned bearer is exposed
    // to the recovery renderer. The hosted POS backend then re-reads the staff
    // row before granting database-management authority.
    if (user.includes("@")) {
      const cloud = cloudCredentials.read();
      if (!cloud)
        return { ok: false, error: "Cloud authentication is not configured on this terminal. Use a synchronized username and approval PIN instead." };
      const authController = new AbortController();
      const authTimer = setTimeout(() => authController.abort(), 8_000);
      let authResponse;
      try {
        authResponse = await fetch(`${cloud.url}/auth/v1/token?grant_type=password`, {
          method: "POST",
          headers: { apikey: cloud.key, "content-type": "application/json" },
          body: JSON.stringify({ email: user, password: secret }),
          signal: authController.signal,
        });
      } catch {
        return { ok: false, error: "Cloud authentication could not be reached. Use a synchronized username and approval PIN while offline." };
      } finally {
        clearTimeout(authTimer);
      }
      const auth = await authResponse.json().catch(() => ({}));
      if (!authResponse.ok || !auth.access_token)
        return { ok: false, error: "That administrator email or password was not accepted." };
      const authorizationUrl = authorizationServerUrl();
      if (!authorizationUrl)
        return { ok: false, error: "The hosted POS backend address is not configured." };
      const authorityController = new AbortController();
      const authorityTimer = setTimeout(() => authorityController.abort(), 8_000);
      let authorityResponse;
      try {
        authorityResponse = await fetch(`${authorizationUrl}/api/v1/pos/ipc-adopt`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ accessToken: auth.access_token }),
          signal: authorityController.signal,
        });
      } catch {
        return { ok: false, error: "The POS backend could not verify this administrator. Try again when the connection is available." };
      } finally {
        clearTimeout(authorityTimer);
      }
      const authority = await authorityResponse.json().catch(() => ({}));
      if (!authorityResponse.ok || !authority.ok)
        return { ok: false, error: authority.error ?? "This administrator could not be verified." };
      if (authority.level !== "admin" && authority.permissions?.can_manage_sync_backup !== true)
        return { ok: false, error: "Database-management permission is required." };
      adminSession.grantRecovery();
      return { ok: true };
    }

    const local = await verifySyncedApprovalPin(databaseManager.pool, user, secret, localBranchId())
      .catch(() => ({ ok: false, reason: "unavailable" }));
    if (local.ok) {
      const role = String(local.staff?.role_slug ?? "staff").toLowerCase();
      const permissions = local.staff?.permissions ?? {};
      if (role === "admin" || permissions.can_manage_sync_backup === true) {
        adminSession.grantRecovery();
        return { ok: true };
      }
      return { ok: false, error: "Database-management permission is required." };
    }
    // A freshly installed or repaired local database may not have pulled the
    // administrator yet, so "missing" may use the authoritative hosted check.
    // Never use that fallback to bypass a local lock, bad PIN or deactivation.
    if (!["unavailable", "missing"].includes(local.reason)) {
      const messages = {
        locked: "This administrator PIN is temporarily locked after repeated failed attempts.",
        inactive: "This administrator account is inactive.",
        invalid: "The administrator username or approval PIN is incorrect.",
      };
      return { ok: false, error: local.error ?? messages[local.reason] ?? "The administrator could not be verified." };
    }

    // If SQL Server itself is what needs repair, verify the same credential
    // through the configured hosted backend. Its response is authoritative;
    // no role or permission supplied by the renderer is ever trusted.
    const authorizationUrl = authorizationServerUrl();
    if (!authorizationUrl)
      return { ok: false, error: "The local database is unavailable and no POS backend is configured." };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8_000);
    let response;
    try {
      response = await fetch(`${authorizationUrl}/api/v1/pos/ipc-authorize`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: user, pin: secret, terminalId: terminalStore.read()?.tokenId ?? null, deviceBindingProof:terminalStore.read()?.deviceBindingProof }),
        signal: controller.signal,
      });
    } catch {
      return { ok: false, error: "The approval service could not be reached. Check the connection or use a PIN already synchronized to this terminal." };
    } finally {
      clearTimeout(timer);
    }
    const result = await response.json().catch(() => ({ ok: false, error: "Authorization failed." }));
    if (!response.ok || !result.ok)
      return { ok: false, error: result.error ?? "That username or PIN was not accepted." };
    if (result.level !== "admin" && result.permissions?.can_manage_sync_backup !== true)
      return { ok: false, error: "Database-management permission is required." };
    adminSession.grantRecovery();
    return { ok: true };
  }));
  ipcMain.handle("admin:recovery-lock", () => {
    adminSession.clearRecovery();
    return { ok: true };
  });
  ipcMain.handle("admin:adopt-session", async (_e, value, rawTerminal) => guard.guarded(async () => {
    // A transport or backend-protocol failure is not a staff permission denial.
    // Return only fixed operational guidance; upstream details may be private.
    const failed=(code,status)=>({ok:false,code,status,stage:"authorize",error:{
      EBACKEND_UPGRADE_REQUIRED:"The configured POS backend must be updated before this terminal registration can be verified. Ask an administrator to review the backend version; saved settings have not been changed.",
      EACTIVATION_BINDING:"The verified registration does not match this computer's saved terminal. Ask an administrator to review its registration; do not change the branch to bypass this check.",
      EAUTH_DENIED:"The signed-in user or terminal could not be authorized. Sign in again or ask an administrator to review access.",
      EAUTH_UNAVAILABLE:"The POS authorization service could not be reached or did not answer correctly. Reconnect and retry; saved registration and permissions have not been changed.",
      EACTIVATION_STORE:"This computer could not save the verified registration in its secure store. Retry after checking Windows secure storage.",
    }[code]??"The signed-in POS session could not be verified."});
    try {
    const current=captureSessionAdoption();
    const supplied=guard.credentialProof(typeof value==="string"?{accessToken:value}:value);
    const sealed=terminalStore.read();
    const candidate=rawTerminal==null?sealed:guard.terminalConfig(rawTerminal);
    if(sealed&&candidate)activationBoundary.assertUnchanged(sealed,candidate);
    const proof={...supplied,...(sealed?.tokenId?{terminalToken:sealed.tokenId,deviceBindingProof:sealed.deviceBindingProof||supplied.deviceBindingProof}: {})};
    if(!proof.accessToken&&!proof.sessionToken&&!proof.cashierToken)return failed("EAUTH_DENIED",401);
    const authorizationUrl=authorizationServerUrl();
    if(!authorizationUrl)return failed("EAUTH_UNAVAILABLE",503);
    const response=await fetch(`${authorizationUrl}/api/v1/pos/ipc-adopt`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(proof),signal:AbortSignal.timeout(8_000)});
    const result=await response.json().catch(()=>null);
    if(!response.ok||result?.ok!==true){
      if ((response.status === 401 || response.status === 403) && offlineStaffLoginWitness && current() &&
          proof.sessionToken === offlineStaffLoginWitness.sessionToken && proof.cashierToken === offlineStaffLoginWitness.cashierToken)
        offlineStaffLoginWitness = null;
      if(response.status===401||response.status===403)return failed("EAUTH_DENIED",response.status);
      if(response.status===426||result?.code==="EBACKEND_UPGRADE_REQUIRED")return failed("EBACKEND_UPGRADE_REQUIRED",426);
      if(result?.code==="EAUTH_DENIED"&&response.status<500)return failed("EAUTH_DENIED",403);
      return failed("EAUTH_UNAVAILABLE",503);
    }
    if(!["admin","supervisor","staff"].includes(result.level)||typeof result.subject!=="string"||!result.subject.trim()||
       !result.permissions||typeof result.permissions!=="object"||Array.isArray(result.permissions)||
       Object.values(result.permissions).some(flag=>typeof flag!=="boolean")||
       (result.branchId!==null&&typeof result.branchId!=="string"))return failed("EBACKEND_UPGRADE_REQUIRED",426);
    if(!current())return failed("EAUTH_DENIED",401);
    if(candidate){
      const currentTerminal=terminalStore.read();
      if(Boolean(sealed)!==Boolean(currentTerminal)||(sealed&&!activationBoundary.sameBinding(activationBoundary.binding(sealed),activationBoundary.binding(currentTerminal))))
        return failed("EACTIVATION_BINDING",403);
      const terminal=activationBoundary.canonicalConfig({...candidate,deviceBindingProof:proof.deviceBindingProof},result.terminal,sealed);
      if(!sealed)await assertSafeRegistrationChange(terminal);
      if(result.branchId&&terminal.deviceUse==="operations")activationBoundary.authorizedBranch(terminal,result.branchId);
      // Registration safety checks may await SQL; do not adopt an earlier
      // user's or activation's response after that asynchronous boundary.
      if(!current())return failed("EAUTH_DENIED",401);
      const latestTerminal=terminalStore.read();
      if(Boolean(sealed)!==Boolean(latestTerminal)||(sealed&&!activationBoundary.sameBinding(activationBoundary.binding(sealed),activationBoundary.binding(latestTerminal))))return failed("EACTIVATION_BINDING",403);
      const previous=terminalStore.lastBinding();
      const mirrored=terminalStore.write(terminal);
      if(mirrored?.ok===false)return failed("EACTIVATION_STORE",503);
      recordRegistrationChange(previous,terminal);
    }
    adminSession.grant(result.level,result.subject,result.permissions,"pos",result.branchId);
    adminSession.bindVerifiedAuthor(result.authorId,result.subject,result.settingsPersonId);
    syncCloud.setAuthorizationProof(proof);
    if (offlineStaffLoginWitness && !matchesHostedStaffSession(adminSession.identity(), proof, offlineStaffLoginWitness))
      offlineStaffLoginWitness = null;
    enrollCurrentShiftAuthor(proof);
    rememberVerifiedBranch(result.branchId);
    if (result.settingsPersonId && groupedSettingsPilot?.mode === "run") scheduleAutomaticSync(250);
    return {ok:true,level:result.level};
    }catch(error){
      if(error?.name==="BadArg")throw error;
      if(error?.code==="EBACKEND_UPGRADE_REQUIRED")return failed("EBACKEND_UPGRADE_REQUIRED",426);
      if(error?.code==="EACTIVATION_BINDING")return failed("EACTIVATION_BINDING",403);
      return failed("EAUTH_UNAVAILABLE",503);
    }
  }));
  ipcMain.handle("admin:unlock", async (_e, username, pin) => guard.guarded(async () => {
    const user = guard.text(username, { name: "username", max: 160 });
    const secret = guard.text(pin, { name: "PIN", max: 32 });
    const authorizationUrl = authorizationServerUrl();
    if (!authorizationUrl) return { ok: false, error: "Configure the hosted POS backend address before connecting the local database." };
    const response = await fetch(`${authorizationUrl}/api/v1/pos/ipc-authorize`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: user, pin: secret, terminalId: terminalStore.read()?.tokenId ?? null, deviceBindingProof:terminalStore.read()?.deviceBindingProof }),
    });
    const result = await response.json().catch(() => ({ ok: false, error: "Authorization failed." }));
    if (!response.ok || !result.ok) return { ok: false, error: result.error ?? "Authorization failed." };
    offlineStaffLoginWitness = null;
    adminSession.grant(result.level, result.subject, result.permissions, "manual", result.branchId);
    return { ok: true, level: result.level };
  }));
  ipcMain.handle("database:get-state", () => databaseService.snapshot());
  ipcMain.handle("database:retry-startup", () => recoverLocalDatabase({prepare:true}));
  ipcMain.handle("database:authorize-settings", () => ({ ok: true }));
  ipcMain.handle("database:set-enabled", (_e, value) => guard.guarded(async()=>{await databaseService.setEnabled(value===true);if(value===true&&databaseManager.isConnected())void prepareLocalData().catch(error=>recordFault("local-data.prepare",error));return databaseService.snapshot();}));
  ipcMain.handle("database:list-servers", () => discoverLocalSqlServers());
  ipcMain.handle("database:test-server", (_e, value) => guard.guarded(() => observedDatabaseOperation("connection","test",() => databaseService.testServer(guard.databaseProfile(value)))));
  ipcMain.handle("database:list-databases", (_e, value) => guard.guarded(() => observedDatabaseOperation("connection","list_databases",() => databaseService.databases(guard.databaseProfile(value)))));
  ipcMain.handle("database:validate", (_e, value) => guard.guarded(() => observedDatabaseOperation("validation","schema",() => databaseService.validate(guard.databaseProfile(value, { requireDatabase: true })))));
  ipcMain.handle("database:migrate", (_e, value) => guard.guarded(async () => {
    const profile=guard.databaseProfile(value,{requireDatabase:true});
    const ensured=await observedDatabaseOperation("migration","database",() => ensureDatabase(databaseManager,profile));
    if(!ensured.ok)return{...ensured,stage:"database"};
    const migrated=await observedDatabaseOperation("migration","apply",() => applyMigrations(databaseManager,profile));
    if(!migrated.ok)return{...migrated,stage:"migration",created:ensured.created,hint:migrated.code==="ETIMEOUT"?"The initial POS schema did not finish within the five-minute setup limit. SQL Server remains unchanged outside the current migration batch.":migrated.hint};
    const validation=await observedDatabaseOperation("migration","revalidate",() => databaseService.validate(profile));
    if(!validation.ok)return{...validation,stage:"validation",created:ensured.created,applied:migrated.applied};
    return validation.ready?{...validation,...migrated,ok:true,ready:true,created:ensured.created}:{...validation,ok:false,code:"EMIGRATION_INCOMPLETE",error:"The migration ran, but schema validation still found differences.",stage:"validation",created:ensured.created,applied:migrated.applied};
  }));
  ipcMain.handle("database:migrate-saved", () => guard.guarded(async()=>{
    const wasPaused=syncCoordinator.paused;
    if(!wasPaused)syncCoordinator.pause();
    databaseService.beginMigration();
    try{
      const preflight=await observedDatabaseOperation("migration","preflight",() => databaseService.health());
      if(!preflight.ok){databaseService.migrationFailed(preflight);return{...preflight,state:databaseService.snapshot()};}
      try{await databaseService.verifyRecoveryPool(databaseConfig.credentials());}
      catch(error){const failure=databaseService.recoveryError(error);databaseService.migrationFailed(failure);return{...failure,state:databaseService.snapshot()};}
      const migrated=await observedDatabaseOperation("migration","apply",() => applyMigrations(databaseManager));
      if(!migrated.ok){databaseService.migrationFailed(migrated);return{...migrated,state:databaseService.snapshot()};}
      const state=await databaseService.revalidateConnected();
      if(!state.tradingReady)return{...migrated,ok:false,code:"EMIGRATION_INCOMPLETE",error:"The packaged migration ran, but the local schema still requires attention.",state};
      databaseService.markReady({phase:"migration_complete",syncReady:!wasPaused});
      return{...migrated,ok:true,ready:true,state:databaseService.snapshot()};
    }finally{if(!wasPaused){syncCoordinator.resume();scheduleAutomaticSync(250);}}
  }));
  ipcMain.handle("database:provision-connect", (_e, value) => guard.guarded(async()=>{
    const profile=guard.databaseProfile(value,{requireDatabase:true});
    const wasPaused=syncCoordinator.paused;
    let resumed=false;
    if(!wasPaused)syncCoordinator.pause();
    try{
      if(syncCoordinator.activeRun)await syncCoordinator.activeRun;
      const ensured=await observedDatabaseOperation("provision","database",()=>ensureDatabase(databaseManager,profile));
      if(!ensured.ok)return{...ensured,stage:"database"};
      const migrated=await observedDatabaseOperation("provision","migration",()=>applyMigrations(databaseManager,profile));
      if(!migrated.ok)return{...migrated,stage:"migration",created:ensured.created,hint:migrated.code==="ETIMEOUT"?"The initial POS schema did not finish within the five-minute setup limit. SQL Server remains unchanged outside the current migration batch.":migrated.hint};
      const validation=await observedDatabaseOperation("provision","validation",()=>databaseService.validate(profile));
      if(!validation.ok)return{...validation,stage:"validation",created:ensured.created,applied:migrated.applied};
      if(!validation.ready)return{ok:false,code:"EMIGRATION_INCOMPLETE",error:"The database was prepared, but schema validation still found differences.",created:ensured.created,applied:migrated.applied,validation};
      const connected=await observedDatabaseOperation("provision","connect",()=>databaseService.saveAndConnect(profile));
      if(!connected.ok)return{...connected,stage:"connection",created:ensured.created,applied:migrated.applied,validation};
      // Schema work is complete. Let the existing bootstrap coordinator run;
      // it performs the initial push/pull itself and refuses to run paused.
      if(!wasPaused){syncCoordinator.resume();resumed=true;}
      let synchronization;
      try{synchronization=await prepareLocalData();}
      catch(error){synchronization={ok:false,pending:true,code:error?.code??"ESYNC",message:String(error?.message??error)};}
      return{...connected,ok:true,created:ensured.created,applied:migrated.applied,schemaRepair:migrated.schemaRepair,validation,synchronization,state:databaseService.snapshot()};
    }finally{
      if(!wasPaused&&!resumed)syncCoordinator.resume();
      if(!wasPaused)scheduleAutomaticSync(250);
    }
  }));
  ipcMain.handle("database:export-migrations", async()=>{
    const chosen=await dialog.showSaveDialog({
      title:"Save latest local SQL Server update",
      defaultPath:path.join(app.getPath("downloads"),`Retail POS Local Database Update ${app.getVersion()}.sql`),
      filters:[{name:"SQL Server script",extensions:["sql"]}],
      properties:["showOverwriteConfirmation"],
    });
    if(chosen.canceled||!chosen.filePath)return{ok:false,canceled:true};
    try{fs.writeFileSync(chosen.filePath,migrationBundleSql(app.getVersion()),"utf8");return{ok:true,file:chosen.filePath};}
    catch(error){diagnostics.logConnection("migration.export.failed",{category:"migration",stage:"download",code:"EMIGRATION_EXPORT",message:String(error?.message??error)});return{ok:false,code:"EMIGRATION_EXPORT",error:String(error?.message??error)};}
  });
  ipcMain.handle("database:save-connect", (_e, value) => guard.guarded(async()=>{
    const result=await observedDatabaseOperation("connection","save_connect",() => databaseService.saveAndConnect(guard.databaseProfile(value,{requireDatabase:true})));
    if(!result.ok)return result;
    // SQL Server is already validated, connected and saved. Bootstrap can
    // include every branch table and must not hold the setup dialog open or
    // make a healthy port-1433 connection look like a connection timeout.
    // prepareLocalData owns readiness/error publication and deduplicates with
    // startup or automatic recovery, so it is safe to continue in background.
    void prepareLocalData().catch(()=>undefined);
    return{...result,ok:true,synchronization:{ok:true,pending:true},state:databaseService.snapshot()};
  }));
  ipcMain.handle("database:disconnect", () => databaseService.disconnect());
  ipcMain.handle("database:remove-configuration", () => databaseService.remove());
  ipcMain.handle("database:health", () => databaseService.health());
  ipcMain.handle("database:schema-status", () => databaseService.schemaStatus());
  ipcMain.handle("database:backup", (_e, file) => guard.guarded(() => backupService.backup(guard.filePath(file,{name:"backup file",extension:"bak"}))));
  ipcMain.handle("database:restore", (_e, file) => guard.guarded(async () => { const result=await backupService.restore(guard.filePath(file,{name:"backup file",extension:"bak"})); if(result.ok)await databaseService.restore(); return result; }));
  ipcMain.handle("business:write-batch", (_e, context, ops) => guard.guarded(async() => { const terminal=terminalStore.read()??{};const branchId=localBranchId();const identity=adminSession.identity();if(identity?.source==="pos")adminSession.touch();const operations=stampVerifiedBranchOperations(guard.writeOps(ops,{max:200}),branchId);const result=await operationsRepository.apply(guard.text(context,{name:"operation context",max:160}),operations,{branchId,terminalId:terminal.tokenId??terminal.terminalId,permissions:identity?.permissions??{},...aggregatePolicy("general",operations,identity),...(hasClearanceSaleWrites(operations)?{verifyClearanceCheckout}:{})});publishBusinessChange({kind:"general",branchId,tables:[...new Set(operations.map(operation=>operation.table))],changes:operations.flatMap(op=>(op.rows??[op.match??{}]).map(row=>({table:op.table,entityId:op.table==="product_barcodes"?row.product_id:row.id??null})))});scheduleLocalChanges(operations);return result;}));
  ipcMain.handle("business:save-authorization-rule", (_e, value) => guard.guarded(async () => {
    const identity = adminSession.identity();
    if (!identity || !adminSession.hasPosAuthority() || !adminSession.hasPermission("can_access_pos_settings"))
      return { ok: false, code: "PERMISSION_DENIED", error: "POS settings permission is required." };
    const branchId = localBranchId();
    if (!branchId) return { ok: false, code: "EBRANCH", error: "The terminal branch is not configured." };
    try {
      const result = await authorizationRulesRepository.save(value, {
        branchId: String(branchId),
        actor: identity.subject,
        isAdmin: identity.level === "admin",
      });
      publishBusinessChange({ tables: ["authorization_actions", "authorization_action_history"], source: "local" });
      scheduleAutomaticSync(250);
      return result;
    } catch (error) {
      recordFault("business.save-authorization-rule", error);
      return { ok: false, code: error?.code ?? "ESQLSERVER_WRITE", error: error?.message ?? "The authorization rule could not be saved locally." };
    }
  }));
  ipcMain.handle("business:queue-store-settings-edit", (event, value) => guard.guarded(async () => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame)
      return { ok: false, code: "ESETTINGS_EDIT_UNAVAILABLE", error: "Offline save is unavailable on this till." };
    const input = guard.plainObject(value, { name: "settings edit" });
    const keys = ["operationId", "branchId", "expectedVersion", "patch"];
    if (Object.keys(input).length !== keys.length || keys.some(key => !Object.hasOwn(input, key)))
      throw new guard.BadArg("The settings edit has unsupported fields.");
    const patch = guard.plainObject(input.patch, { name: "settings changes" });
    if (Object.keys(patch).some(key => !["block_shift_close_on_hold", "max_drawer_cash_limit"].includes(key)))
      throw new guard.BadArg("This setting requires the central connection.");
    const result = await storeSettingsEdits.capture({
      operationId: guard.uuid(input.operationId, { name: "operation id" }),
      branchId: guard.text(input.branchId, { name: "store", max: 128 }),
      expectedVersion: input.expectedVersion,
      patch,
    });
    if (result.ok) scheduleAutomaticSync(250);
    return result;
  }));
  ipcMain.handle("business:review-store-settings-edit", (event, value) => guard.guarded(async () => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame)
      return { ok: false, code: "ESETTINGS_REVIEW_UNAVAILABLE", error: "Store settings review is unavailable on this till." };
    const input = guard.plainObject(value, { name: "settings review" });
    const branchId = guard.text(input.branchId, { name: "store", max: 128 });
    if (input.action === "preview" && Object.keys(input).length === 2) return storeSettingsEdits.review({ branchId });
    if (input.action !== "keep-central" || Object.keys(input).length !== 4 ||
        typeof input.decisionSha256 !== "string" || !/^[a-f0-9]{64}$/.test(input.decisionSha256))
      throw new guard.BadArg("Confirm the verified store settings comparison.");
    const result = await storeSettingsEdits.review({ branchId,
      operationId: guard.uuid(input.operationId, { name: "operation id" }), decisionSha256: input.decisionSha256 });
    if (result.ok) scheduleAutomaticSync(250);
    return result;
  }));
  ipcMain.handle("business:wholesale", (event, input) => guard.guarded(async () => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error("Invalid window.");
    if (!adminSession.hasPosAuthority() || adminSession.identity()?.level !== "admin" || isManagementDevice() ||
        !localBranchId() || !["read","issue","reserve","check","release"].includes(input?.action) || JSON.stringify(input).length>262144)
      throw Object.assign(new Error("A registered branch administrator is required."),{code:"EPRIVILEGE"});
    adminSession.touch();
    const current = shiftAuthority.capture("WHOLESALE");
    if (["reserve","check","release"].includes(input.action)) {
      const proof = await syncCoordinator.runFinal({branchId:current.branchId,batchSize:500});
      current.assertCurrent();
      if (proof?.ok!==true || proof.pending!==0 || proof.failed!==0 || proof.paused || proof.busy || proof.skipped)
        throw new Error("Complete the current upload before updating reservations.");
    }
    const result = await syncCoordinator.withExclusive(async () => {
      current.assertCurrent();
      const value = await wholesaleRuntime.handle(input);
      current.assertCurrent();
      return value;
    });
    if (input.action==="issue") {
      publishBusinessChange({kind:"wholesale",branchId:localBranchId(),tables:["products","item_activity_logs"]});
      scheduleAutomaticSync(250);
    }
    return result;
  }));
  ipcMain.handle("business:commit-aggregate", (_e, value) => guard.guarded(async() => {
    const aggregate=guard.aggregate(value);
    try {
      const branchId=localBranchId();
      if(!branchId)throw Object.assign(new Error("The terminal branch is not configured."),{code:"EBRANCH"});
      if(adminSession.branchId()&&recordId(String(adminSession.branchId()))!==recordId(String(branchId)))
        throw Object.assign(new Error("The signed-in account is not authorized for this terminal branch."),{code:"SYNC_BRANCH_FORBIDDEN"});
      // Early-startup governance events may be emitted before the renderer has
      // learned its branch. Main already owns the verified terminal branch, so
      // fill only a missing value here. Audit rows are the exception: renderer
      // context may contain a pre-canonical branch alias, while Main owns the
      // paired terminal identity, so audit rows always receive that verified
      // branch. Other supplied mismatches remain rejected below.
      const operations=stampVerifiedBranchOperations(aggregate.operations,branchId,aggregate.kind);
      const terminal=terminalStore.read()??{};
      adminSession.touch();
      const trustedAggregate={
        ...aggregate,
        operations,
        branchId,
        terminalId:terminal.tokenId??terminal.terminalId??null,
        managementDevice:isManagementDevice(),
        permissions:adminSession.identity()?.permissions??{},
        ...aggregatePolicy(aggregate.kind,operations,adminSession.identity()),
        ...(hasClearanceSaleWrites(operations) ? {verifyClearanceCheckout} : {}),
        // Automatic sale/payment accrual is governed by the aggregate itself.
        // Direct member administration uses the generic aggregate and must
        // enforce the same add/points permissions as the central relay.
        enforcePermissions:true,
      };
      const requestCapture=typeof shiftFinancialRuntime!=='undefined'&&operations.some(operation=>['sales','shifts'].includes(operation.table))?captureLocalOperationIdentity():null;
      const repository=typeof shiftFinancialRuntime==='undefined'?aggregateRepository:await shiftFinancialRuntime.forAggregate(trustedAggregate);
      requestCapture?.assertCurrent();
      const result = typeof cashCheckoutRuntime !== "undefined" && repository === aggregateRepository
        ? await cashCheckoutRuntime.commit(repository, aggregate.kind, trustedAggregate, requestCapture?.assertCurrent)
        : await repository.commit(aggregate.kind, trustedAggregate);
      publishBusinessChange({kind:aggregate.kind,branchId,operationId:result.operationId??null,tables:[...new Set(operations.map(op=>op.table))],changes:operations.flatMap(op=>(op.rows??[op.match??{}]).map(row=>({table:op.table,entityId:op.table==="product_barcodes"?row.product_id:row.id??null})))});
      scheduleLocalChanges(operations);
      return result;
    } catch(error) {
      recordFault("business.commit-aggregate", error);
      if ((error?.table === "held_orders" && (["EHELD_NOT_AVAILABLE", "EHELD_SHIFT_CLOSED", "EHELD_TERMINAL"].includes(error.code) ||
          error.sqlNumber === 51020)) || (error?.table === "shift_sessions" &&
          ["ESHIFT_SESSION_CLOSED", "ESYNC_REQUEST_CONTEXT_CHANGED"].includes(error.code))) {
        // Re-read through the current registration. Never replay the rejected write.
        try { requestRegisteredRefresh(); } catch (refreshError) { recordFault("sync.request-refresh",refreshError); }
      }
      return {ok:false,code:error?.code??"ESQLSERVER_WRITE",error:error?.message??"The local SQL Server transaction failed.",stage:error?.stage??null,table:error?.table??null,sqlNumber:error?.sqlNumber??null,sqlDetail:error?.sqlDetail??null};
    }
  }));
  ipcMain.handle("business:snapshot", (_e, options) => guard.guarded(async () => {
    if(!databaseManager.isConnected())return{ok:false,code:"EDATABASE_NOT_READY",error:"SQL Server setup or connection is not complete yet."};
    const snapshot = await operationsRepository.snapshot(authorizedLocalBranch(), terminalStore.read()?.tokenId ?? null, { salesOnly: options?.salesOnly === true, onProgress: (progress) => { if (!_e.sender.isDestroyed()) _e.sender.send("business:read-progress", progress); } });
    return require("./read-snapshot-policy.cjs").filterSnapshot({ ...snapshot, shifts: (snapshot.shifts ?? []).map(redactShiftRow) }, adminSession);
  }));
  const isStockReportSender=event=>event.sender===mainWindow?.webContents&&event.senderFrame===event.sender.mainFrame;
  const {createManagementInventoryAdmission,createManagementInventoryReader}=require("./management-inventory-ipc.cjs");
  const managementHistoryAdmission=createManagementInventoryAdmission({manager:databaseManager,databaseService,
    session:adminSession,terminal:()=>terminalStore.read(),cloud:syncCloud,isPosSender:isStockReportSender});
  ipcMain.handle("business:management-inventory",createManagementInventoryReader(managementHistoryAdmission,adminSession,syncRegistry,managementInventorySource));
  ipcMain.handle("business:catalogue-totals", (event, value) => guard.guarded(async () => {
    const branch = recordId(guard.text(value, { name: "catalogue location", max: 128 }));
    const canRead = () => adminSession.hasPosAuthority() &&
      adminSession.identity()?.permissions?.["page:inventory"] !== false &&
      (adminSession.hasLevel("admin") || adminSession.hasPermission("can_view_inventory"));
    if (!isStockReportSender(event) || !canRead()) throw Object.assign(new Error("Inventory permission is required."), { code: "PERMISSION_DENIED" });
    if (isManagementDevice()) {
      const context = await managementHistoryAdmission(event, { branchId: branch });
      const locations = await context.locations([branch]);
      if (locations.length !== 1 || !locations[0].replicaReady) throw Object.assign(new Error("The local catalogue for this location is still synchronizing."), { code: "ECATALOGUE_INCOMPLETE" });
      await managementInventorySource.assertVerified(context.proof, [branch]);
      const totals = await operationsRepository.inventoryCatalogueTotals(branch);
      await context.authorizeRead();
      context.assertCurrent();
      return { ok: true, ...totals };
    }
    const pool = databaseManager.pool, epoch = adminSession.epoch();
    const registration = terminalStore.read()?.tokenId;
    const current = () => canRead() && adminSession.epoch() === epoch &&
      databaseManager.pool === pool && databaseService.snapshot().tradingReady && !localDataPreparePromise &&
      terminalStore.read()?.tokenId === registration && authorizedLocalBranch() === branch;
    if (!pool || !registration || !current()) throw Object.assign(new Error("The selected location or its local database is unavailable."), { code: "ECATALOGUE_CONTEXT" });
    const totals = await operationsRepository.inventoryCatalogueTotals(branch);
    if (!current()) throw Object.assign(new Error("The catalogue context changed. Refresh the count."), { code: "ECATALOGUE_CONTEXT" });
    return { ok: true, ...totals };
  }));
  require("./stock-history-ipc.cjs").registerStockHistoryRead({
    ipcMain, manager:databaseManager, session:adminSession, terminal:()=>terminalStore.read(),
    branch:()=>authorizedLocalBranch(), context:()=>[authorizationServerUrl(),cloudCredentials.read()?.url],
    isPosSender:isStockReportSender,managementHistoryAdmission,
  });
  require("./stock-history-ipc.cjs").registerStocktakeControl({
    ipcMain, session: adminSession, coordinator: syncCoordinator, run: stockHistory.stocktake,
    isPosSender: event => event.sender === mainWindow?.webContents && event.senderFrame === event.sender.mainFrame,
  });
  const nativeProductMerge = require("./product-merge-ipc.cjs");
  nativeProductMerge.registerProductMerge({
    ipcMain, isPosSender: event => event.sender === mainWindow?.webContents && event.senderFrame === event.sender.mainFrame,
    runWrite: work => closeWriteBarrier.run(work), publish: publishBusinessChange,
    runtime: nativeProductMerge.createProductMergeRuntime({
      enrollment: /^\d+\.\d+\.\d+-beta\.\d+$/.test(app.getVersion()) || (!app.isPackaged && process.env.POS_RELEASE_CHANNEL === 'beta')
        ? nativeProductMerge.installedProductMergeEnrollment(process.env) : null,
      manager: databaseManager, session: adminSession, cloud: syncCloud, coordinator: syncCoordinator,
      ready: () => databaseService.snapshot().tradingReady && !isManagementDevice() && !safeMode && !quitting &&
        !jobManager.running && !localDataPreparePromise,
    }),
  });
  require("./stock-arrival-ipc.cjs").registerStockArrivalCapability({
    ipcMain,manager:databaseManager,session:adminSession,terminal:()=>terminalStore.read(),branch:()=>authorizedLocalBranch(),
    context:()=>[authorizationServerUrl(),cloudCredentials.read()?.url],captureReady:stockHistory.captureReady,
    isPosSender:event=>event.sender===mainWindow?.webContents&&event.senderFrame===event.sender.mainFrame,
  });
  ipcMain.handle("business:management-report", (_e, options) => guard.guarded(async () => {
    try {
      const safe = guard.options(options, { name: "management report", max: 10 });
      adminSession.touch();
      return await require("./db/repositories/management-reports.cjs").readManagementReport({ manager: databaseManager, databaseService, session: adminSession, management: isManagementDevice(), options: safe, redactShift: redactShiftRow });
    } catch (error) { return { ok: false, code: error?.code ?? "EMANAGEMENT_REPORT", error: String(error?.message ?? error) }; }
  }));
  ipcMain.handle("business:analytics", (_e, from, to, timeZone) => guard.guarded(async () => {
    if (!adminSession.hasPosAuthority() || !adminSession.hasPermission("can_view_sales_reports"))
      return { ok: false, code: "PERMISSION_DENIED", error: "Sales report permission is required." };
    const readEpoch = adminSession.epoch(), branch = authorizedLocalBranch();
    const result = await readAnalytics(databaseManager, branch, guard.text(from, { name: "from date", max: 10 }), guard.text(to, { name: "to date", max: 10 }), guard.text(timeZone || "UTC", { name: "time zone", max: 80 }), {
      canViewHourlyCost: () => adminSession.epoch() === readEpoch && adminSession.hasPosAuthority() && adminSession.hasPermission("can_view_cost_margin"),
    });
    if (adminSession.epoch() !== readEpoch || !adminSession.hasPosAuthority() || !adminSession.hasPermission("can_view_sales_reports") || authorizedLocalBranch() !== branch)
      return { ok: false, code: "PERMISSION_DENIED", error: "Report authority changed. Sign in and refresh the report." };
    return result;
  }));
  ipcMain.handle("business:query", (_e, table, options) => guard.guarded(async () => {
    try {
      const safeTable = guard.text(table, { name: "business table", max: 80 });
      if(!databaseManager.isConnected())return{ok:false,code:"EDATABASE_NOT_READY",rows:[],error:"SQL Server setup or connection is not complete yet."};
      if (safeTable === "authorization_log") {
        return await require("./approval-history.cjs").readLocalApprovalHistory({
          manager: databaseManager, session: adminSession, branch: authorizedLocalBranch,
          options: guard.queryOptions(options), trusted: isStockReportSender(_e) && !isManagementDevice(),
        });
      }
      const terminal = terminalStore.read() ?? {};
      const result = await operationsRepository.query(
        authorizedLocalBranch(), safeTable, guard.queryOptions(options),
        terminal.tokenId ?? terminal.terminalId ?? null,
      );
      return safeTable === "shifts"
        ? { ...result, rows: (result.rows ?? []).map(redactShiftRow) }
        : result;
    } catch (error) {
      // A fresh, revoked, or not-yet-paired terminal has no trusted branch.
      // Reads can race terminal restoration during startup; return a normal
      // not-ready result instead of rejecting the IPC promise and flooding the
      // Electron/Chromium console with an uncaught handler error.
      if (error?.code === "EBRANCH" || error?.code === "EACTIVATION_BINDING") {
        return { ok: false, code: error.code, rows: [], error: error.message };
      }
      throw error;
    }
  }));
  ipcMain.handle("business:shift-expected", (_e, shiftId) => guard.guarded(() =>
    operationsRepository.shiftExpectedTotals(localBranchId(), guard.uuid(shiftId, { name: "shift id" })),
  ));
  ipcMain.handle("business:shift-close-start", (_e, value) => guard.guarded(() =>
    startLocalShiftClose(guard.options(value, { name: "shift close start", max: 3 })),
  ));
  ipcMain.handle("business:shift-close-count", (_e, value) => guard.guarded(() =>
    commitLocalShiftCashCount(guard.options(value, { name: "shift cash count", max: 6 })),
  ));
  ipcMain.handle("business:shift-recount", (_e, value) => guard.guarded(() =>
    commitLocalShiftRecount(guard.options(value, { name: "shift recount", max: 7 })),
  ));
  ipcMain.handle("business:shift-variance-approve", (_e, value) => guard.guarded(() =>
    approveLocalShiftVariance(guard.options(value, { name: "shift variance approval", max: 2 })),
  ));
  ipcMain.handle("business:shift-reconciliation-view", (_e, shiftId) => guard.guarded(() =>
    localShiftReconciliationView(shiftId),
  ));
  ipcMain.handle("receipts:find-exact", (_e, value, branchId, proof) => guard.guarded(() => {
    const input = guard.options(proof, { name: "receipt authorization", max: 4 });
    const authorization = {
      ...(input.refresh === true ? {refresh:true} : {}),
      ...(input.sessionToken ? { sessionToken: guard.text(input.sessionToken, { name: "session token", max: 400 }) } : {}),
      ...(input.cashierToken ? { cashierToken: guard.text(input.cashierToken, { name: "cashier token", max: 2000 }) } : {}),
      ...(input.accessToken ? { accessToken: guard.text(input.accessToken, { name: "access token", max: 4000 }) } : {}),
    };
    return receiptRepository.findExact(
      guard.text(value, { name: "receipt lookup", max: 128 }),
      guard.text(branchId, { name: "branch", max: 128 }),
      authorization,
    );
  }));
  ipcMain.handle("receipts:refund", (_e, value) => guard.guarded(async () => {
    if(!adminSession.hasPosAuthority()||!adminSession.hasPermission("can_process_refund"))return{ok:false,code:"PERMISSION_DENIED",error:"Refund permission is required."};
    const input=guard.options(value,{name:"refund",max:5}),branch=localBranchId();
    if(input.branchId&&recordId(String(input.branchId))!==recordId(String(branch)))return{ok:false,code:"SYNC_BRANCH_FORBIDDEN",error:"The refund must belong to this terminal branch."};
    const saleId=guard.uuid(input.saleId,{name:"sale id"});
    const requestCapture=typeof shiftFinancialRuntime!=='undefined'?captureLocalOperationIdentity():null;
    const financial=typeof shiftFinancialRuntime==='undefined'?{repository:receiptRepository,author:null}:await shiftFinancialRuntime.forRefund(branch,saleId,requestCapture);
    requestCapture?.assertCurrent();
    const args = { saleId, refundId: guard.text(input.refundId,{name:"refund id",max:128}),
      branchId: guard.text(branch,{name:"branch",max:128}), reason: input.reason ? guard.text(input.reason,{name:"reason",max:400}) : null };
    const context = financial.terminalId ? { author: financial.author, terminalId: financial.terminalId,
      expectedShiftId: financial.expectedShiftId, source: financial.source } : null;
    const grant = input.grantToken ? guard.text(input.grantToken,{name:"refund authorization",max:4096}) : null;
    const admission = refundApprovalService.admission(grant, args);
    const result = typeof groupedRefundRuntime === "undefined"
      ? await financial.repository.refund(args, context, null, admission)
      : await groupedRefundRuntime.commit(financial.repository, args, context, requestCapture, admission.hostedGrantToken, admission);
    if (result?.ok) admission?.complete();
    publishBusinessChange({kind:"refund",branchId:branch});scheduleAutomaticSync(250);return result;
  }));
  ipcMain.handle("receipts:refund-approval-status",(event,value)=>guard.guarded(async()=>{
    if(event.sender!==mainWindow?.webContents||event.senderFrame!==event.sender.mainFrame)return{ok:false,code:"EPRIVILEGE",error:"Saved refund status is limited to this POS window."};
    const input=guard.options(value,{name:"saved refund status",max:2});
    const scope=captureOfflineApprovalScope("can_process_refund");
    if(input.branchId&&recordId(String(input.branchId))!==recordId(scope.branchId))return{ok:false,code:"SYNC_BRANCH_FORBIDDEN",error:"The saved refund must belong to this branch."};
    const saleId=guard.uuid(input.saleId,{name:"sale id"});
    const recovery=require("./sync/refund-recovery-native.cjs");
    return recovery.publicPendingStatus(await recovery.readPendingOriginal(databaseManager,scope,saleId));
  }));
  ipcMain.handle("receipts:recover-refund-approval",(event,value)=>guard.guarded(async()=>{
    if(event.sender!==mainWindow?.webContents||event.senderFrame!==event.sender.mainFrame)return{ok:false,code:"EPRIVILEGE",error:"Saved refund approval is limited to this POS window."};
    const input=guard.options(value,{name:"saved refund approval",max:4});
    const scope=captureOfflineApprovalScope("can_process_refund");
    if(input.branchId&&recordId(String(input.branchId))!==recordId(scope.branchId))return{ok:false,code:"SYNC_BRANCH_FORBIDDEN",error:"The saved refund must belong to this branch."};
    const saleId=guard.uuid(input.saleId,{name:"sale id"}),operationId=guard.uuid(input.operationId,{name:"refund operation"});
    const grantToken=guard.text(input.grantToken,{name:"refund authorization",max:4096});
    return syncCoordinator.withExclusive(async()=>{
      const recovery=require("./sync/refund-recovery-native.cjs");
      const pending=await recovery.readPendingOriginal(databaseManager,scope,saleId,operationId);
      if(!pending)throw require("./sync/refund-command.cjs").refundHeld();
      const admission=refundApprovalService.admission(grantToken,{saleId,refundId:pending.refundId,branchId:scope.branchId});
      const author=await shiftAuthority.prepare(shiftAuthority.captureFinancial("REFUND"));
      scope.assertCurrent();author.assertCurrent();
      const result=await recovery.attachPendingApproval(databaseManager,{scope,saleId,operationId,admission,author});
      scheduleAutomaticSync(250);return result;
    });
  }));
  const transferCentralHandoff = require("./transfer-central-handoff.cjs").createTransferCentralHandoff({
    captureScope: permission => captureOfflineApprovalScope(permission),
    readTransfer: async id => (await databaseManager.pool.request().input("id", id).query("SELECT id,from_store_id,to_store_id,row_version FROM dbo.stock_transfers WHERE id=TRY_CONVERT(uniqueidentifier,@id);")).recordset?.[0],
    uploadPending: branchId => syncCoordinator.runFinal({ branchId, batchSize: 500 }),
  });
  ipcMain.handle("transfers:prepare-central", (event, value) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) return { ok: false, code: "EPRIVILEGE", error: "Transfer handoff is limited to this POS window." };
    return closeWriteBarrier.run(() => transferCentralHandoff(value)).catch(error => ({ ok: false,
      code: ["TRANSFER_UPLOAD_PENDING", "STORE_FORBIDDEN", "TRANSFER_REQUEST_INVALID", "EPRIVILEGE"].includes(error?.code) ? error.code : "TRANSFER_UPLOAD_PENDING",
      error: "The saved transfer and its dependencies could not be confirmed centrally. Keep the draft and synchronize before continuing." }));
  });
  ipcMain.handle("jobs:get-active", async () => databaseManager.isConnected() ? jobRepository.active() : null);
  ipcMain.handle("jobs:get-history", async (_e, limit) => databaseManager.isConnected() ? jobRepository.history(Number(limit)||50) : []);
  ipcMain.handle("sync:get-status", async () => ({...legacyRecoveryRuntime.status(await syncCoordinator.refresh(localBranchId())),management:isManagementDevice()}));
  require("./sync/legacy-shift-recovery-ipc.cjs").installLegacyShiftRecoveryIpc({
    ipcMain,service:legacyShiftRecovery,session:adminSession,
    canCompareRecords:()=>!isManagementDevice() && Boolean(localBranchId()),
    // Reuse the existing coordinator/lifecycle retry. It creates fresh gap
    // proofs after adoption; a saved decision never resets a checkpoint.
    onAdoptCommitted:()=>{automaticSyncQueued=true;scheduleAutomaticSync(250);},
    isPosSender:event=>event.sender===mainWindow?.webContents && event.senderFrame===event.sender.mainFrame,
  });
  require("./sync/held-sale-review-ipc.cjs").installHeldSaleReviewIpc({
    ipcMain, service: heldSaleReview, session: adminSession,
    isPosSender: event => event.sender === mainWindow?.webContents && event.senderFrame === event.sender.mainFrame,
    runExclusive: work => syncCoordinator.withExclusive(work),
    canResolve: () => {
      const state = databaseService.snapshot();
      return app.hasSingleInstanceLock() && !safeMode && !quitting && !closeWriteBarrier.sealed &&
        state.enabled && state.configured && state.connected && state.tradingReady;
    },
    onCommitted: () => {
      automaticSyncQueued = true;
      scheduleAutomaticSync(250);
      publishBusinessChange({ kind: "general", branchId: localBranchId(), source: "cloud",
        tables: ["sales", "sale_items", "payment_transactions", "held_orders"] });
    },
  });

  ipcMain.handle("sync:run-now", (_e, options) => guard.guarded(async()=>{
    if(syncCoordinator.installingUpdate)return {ok:false,skipped:true,code:"EUPDATE_INSTALLING",error:"Sync will resume after the update."};
    const input=guard.options(options,{name:"sync options"});
    if(isManagementDevice()){
      return observedDatabaseOperation("synchronization","manual",async()=>{
        managementReplica.resetRetry();
        const result=await managementReplica.run();
        return {...result,historyPending:!!result.history?.pending};
      });
    }
    const branchId=localBranchId();
    if(!branchId)throw Object.assign(new Error("The terminal branch is not configured."),{code:"EBRANCH"});
    return observedDatabaseOperation("synchronization","manual",async()=>{
      if(localDataPreparePromise && syncCoordinator.status?.recoveryRun?.running &&
          syncCoordinator.status.recoveryRun.branchId===branchId)
        return {ok:false,recoveryPending:true,code:"ESYNC_BUSY",error:"Recovery is already running."};
      const result=await syncCoordinator.runNow({...input,branchId,retryReviewHolds:true});
      if(syncCoordinator.installingUpdate)return {...syncCoordinator.snapshot(),ok:false,skipped:true,code:"EUPDATE_INSTALLING"};
      if(result.code!=="ECHANGEGAP"){
        if(result.ok&&localDataLifecycle.historyPending(branchId))return {...result,historyPending:true,syncReady:false};
        return result;
      }
      diagnostics.logConnection("synchronization.manual.recovering", { category:"synchronization", stage:"manual", state:"recovering", ...diagnostics.bootstrapDiagnostic(result,syncRegistry.tables.map(table=>table.cloudTable)) });
      return prepareLocalData({force:!expiryPlan.eligible(syncRegistry.tables.find(t=>t.sqlServerTable===result.table))});
    }).catch(error=>{
      // Preserve the real code through Electron. IPC exceptions otherwise
      // surface as "Error invoking remote method" and duplicate the log.
      const detail=diagnostics.bootstrapDiagnostic(error,syncRegistry.tables.map(t=>t.cloudTable));
      if(detail.bootstrapOrigin!=="gap_recovery" || !detail.table ||
          !["ESYNC_GAP_REVIEW","ELOCAL_PENDING_UNVERIFIED","ELOCAL_UPLOAD_PENDING","ESYNC_PAUSED","SYNC_BRANCH_FORBIDDEN"].includes(error?.code))throw error;
      return {ok:false,code:error.code,table:detail.table,recoveryPending:true,
        paused:error.code==="ESYNC_PAUSED",error:String(error.message)};
    });
  }));
  ipcMain.handle("sync:finalize-shift-close", (_e, shiftId) => guard.guarded(() =>
    synchronizeClosingShifts(guard.uuid(shiftId, { name: "shift id" })),
  ));
  ipcMain.handle("sync:auto", async () => {
    if(syncCoordinator.installingUpdate)return {...syncCoordinator.snapshot(),ok:false,skipped:true,code:"EUPDATE_INSTALLING"};
    const branchId=localBranchId();
    if(!databaseManager.isConnected()||!branchId)return{ok:false,skipped:true};
    const pool=databaseManager.pool;
    const result=await syncCoordinator.runNow({branchId,batchSize:500,includeActivity:false});
    if(syncCoordinator.installingUpdate)return {...syncCoordinator.snapshot(),ok:false,skipped:true,code:"EUPDATE_INSTALLING"};
    if(result.code!=="ECHANGEGAP" || !expiryPlan.eligible(syncRegistry.tables.find(t=>t.sqlServerTable===result.table)) || isManagementDevice() ||
        syncCoordinator.paused || jobManager.running || !databaseManager.isConnected() ||
        !terminalStore.read()?.tokenId || localBranchId()!==branchId || databaseManager.pool!==pool)return result;
    // Reuse startup's lease and scoped upload/recovery checks. A competing
    // pass may already have repaired the table, so don't force a full bootstrap.
    let outcome;
    try { outcome=await expiryPlan.inBackground(()=>prepareLocalData()); }
    catch(error){
      outcome={ok:false,code:error?.code??"EBOOTSTRAP",table:error?.table??result.table,
        error:String(error?.message??"Table recovery is pending."),...diagnostics.sqlErrorDiagnostic?.(error)};
    }
    if(localBranchId()!==branchId || databaseManager.pool!==pool || !databaseManager.isConnected() ||
        isManagementDevice() || !terminalStore.read()?.tokenId)return{ok:false,skipped:true,code:"ERECONCILE_SCOPE"};
    // Include the coordinator's post-recovery queue, even on a review hold.
    return {...syncCoordinator.snapshot(),...outcome};
  });
  ipcMain.handle("approval:refresh-activity", event => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame)
      return { ok: false, skipped: true };
    return refreshPinApprovalActivity();
  });
  ipcMain.handle("sync:pause", () => syncCoordinator.pause());
  ipcMain.handle("sync:resume", () => {
    if(syncCoordinator.installingUpdate)return syncCoordinator.snapshot();
    const status=syncCoordinator.resume();
    scheduleAutomaticSync(250);
    return status;
  });
  const syncReadContext = {
    ipcMain, manager: databaseManager, session: adminSession,
    isPosSender: event => event.sender === mainWindow?.webContents && event.senderFrame === event.sender.mainFrame,
    canCheck: () => {
      const state = databaseService.snapshot();
      return !quitting && state.enabled && state.connected && !state.localRecoveryPending;
    },
    readScope: () => {
      const terminal = activationBoundary.binding(terminalStore.read());
      if (terminal?.platform !== "pc" || terminal.mode !== "operations") return null;
      return { branchId: authorizedLocalBranch(), terminalId: terminal.id, fingerprint: syncCloud.requestContext().fingerprint };
    },
  };
  require("./sync/recovery-evidence.cjs").installRecoveryEvidenceIpc(syncReadContext);
  require("./sync/daily-progress.cjs").installDailyProgress({...syncReadContext,registry:syncRegistry,coordinator:syncCoordinator});
  ipcMain.handle("sync:get-failures", async event => {
    const epoch=adminSession.epoch(), management=isManagementDevice(), branchId=management?null:authorizedLocalBranch();
    const current=()=>syncReadContext.isPosSender(event) && adminSession.epoch()===epoch &&
      adminSession.hasPosAuthority() && (adminSession.hasLevel("admin")||adminSession.hasPermission("can_manage_sync_backup")) &&
      management===isManagementDevice() && (management || !!branchId && branchId===authorizedLocalBranch());
    return require("./sync/database-issues.cjs").databaseIssues({
      diagnostics,jobs:jobRepository,reader:changeReader,manager:databaseManager,branchId,current,
      mirror:()=>syncCoordinator.snapshot().mirrorRecovery,
    });
  });
  ipcMain.handle("sync:reconcile", (_e, options) => guard.guarded(async()=>{try{const input=guard.options(options,{name:"reconciliation options"});const branchId=localBranchId();if(!branchId)throw Object.assign(new Error("A branch is required for reconciliation."),{code:"EBRANCH"});const historyDays=Number(databaseConfig.profile()?.retentionDays)||90;if(input.deep===true){const report=await localDataLifecycle.verify(branchId,historyDays,Array.isArray(input.tables)?input.tables:[]);return{ok:true,verified:report.verified,differences:report.tables.filter(table=>!table.verified),verification:report.tables,lastVerifiedAt:report.verifiedAt};}const differences=input.repair===true?await localDataLifecycle.repair(branchId,historyDays,Array.isArray(input.tables)?input.tables:[]):await localDataLifecycle.reconcile(branchId,historyDays);const historyPending=localDataLifecycle.historyPending(branchId);return{ok:true,matched:differences.length===0&&!historyPending,differences,...(historyPending?{historyPending}:{}),verification:syncCoordinator.snapshot().tables,lastComparedAt:syncCoordinator.snapshot().lastComparedAt};}catch(error){return{ok:false,code:error?.code??"ERECONCILE",error:String(error?.message??error)};}}));
  ipcMain.handle("telemetry:presence", (_e, value) => guard.guarded(() => {
    const input = guard.options(value, { name: "telemetry presence", max: 3 });
    return mainTelemetry.setPresence({
      sessionStatus: input.sessionStatus === "signed_in" ? "signed_in" : "idle",
      staffName: input.staffName ? guard.text(input.staffName, { name: "staff name", max: 160 }) : null,
      staffRole: input.staffRole ? guard.text(input.staffRole, { name: "staff role", max: 64 }) : null,
    });
  }));
  ipcMain.handle("staff:roster", async (_e, storeId) => {
    const branchId=localBranchId()??String(storeId??"").trim();
    try {
      return await listSyncedStaff(databaseManager.pool,branchId);
    } catch (error) {
      return {ok:false,reason:"unavailable",rows:[],error:String(error?.message??error)};
    }
  });
  // Compatibility IPCs remain while older renderer bundles are upgraded.
  // Staff rows and PIN verifiers are written only by the cloud-to-SQL sync.
  ipcMain.handle("staff:cache-roster", () => ({ok:true,written:0,source:"sql-sync"}));
  ipcMain.handle("staff:enroll", () => ({ok:true,written:0,source:"sql-sync"}));
  ipcMain.handle("staff:verify-pin", async (_e, username, pin) => {
    try { return await verifySyncedStaffPin(databaseManager.pool, username, pin, localBranchId()); }
    catch (error) { return {ok:false,reason:"unavailable",error:String(error?.message??error)}; }
  });
  ipcMain.handle("staff:sign-in", async (_e, username, pin) => {
    try {
      const current=captureSessionAdoption();
      const result = await verifySyncedStaffPin(databaseManager.pool, username, pin, localBranchId());
      if(!current())return{ok:false,reason:"unavailable",error:"The sign-in context changed. Sign in again."};
      if (result.ok && result.staff) {
        const staff = result.staff;
        const role = staff.role || staff.role_slug;
        const level = role === "admin" ? "admin" : ["manager", "supervisor"].includes(role) ? "supervisor" : "staff";
        offlineStaffLoginWitness = null;
        adminSession.grant(level, staff.username, staff.permissions ?? {}, "pos", staff.store_id ?? localBranchId());
        // verifySyncedStaffPin selects a.user_id, independent of the login alias.
        adminSession.bindVerifiedAuthor(staff.id,staff.username);
      }
      return result;
    } catch (error) {
      return {ok:false,reason:"unavailable",error:String(error?.message??error)};
    }
  });
  ipcMain.handle("approval:own-token-vault", (event, operation, key, value) => guard.guarded(() => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error("Approval storage is limited to the POS window");
    try {
      return { ok: true, ...ownApprovalTokenVault(operation, key, value) };
    } catch (error) {
      // No enrolled token is a normal first-run state. Return the same
      // not-found result without flooding Electron's handler error log.
      if (operation === "get" && error?.message === "not found")
        return { ok: false, error: "not found" };
      throw error;
    }
  }));
  ipcMain.handle("approval:enroll-verifier", async (_e, proof) => guard.guarded(async () => {
    if (!adminSession.hasPosAuthority() || !adminSession.hasPermission("can_manage_staff"))
      return { ok: false, error: "Staff management permission is required" };
    const input = guard.options(proof, { name: "approval verifier proof", max: 4 });
    const data = {};
    for (const key of ["sessionToken", "cashierToken", "accessToken"])
      if (input[key]) data[key] = guard.text(input[key], { name: key, max: 4000 });
    const url = authorizationServerUrl(); if (!url) return { ok: false, error: "Backend is not configured" };
    const abort = new AbortController(); const timer = setTimeout(() => abort.abort(), 10000);
    try {
      const response = await fetch(`${url}/api/v1/pos/sync?operation=authorization`, {
        method: "POST", signal: abort.signal, headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "approval_credentials", data: { action: "register_verifier", data: {
          ...data, terminalToken: terminalStore.read()?.tokenId, deviceBindingProof:terminalStore.read()?.deviceBindingProof, publicKey: approvalVerifierKey.publicKey(),
        } } }),
      });
      const result = await response.json();
      if (result.ok) void approvalTokenVerifier.refresh(true);
      return result;
    } finally { clearTimeout(timer); }
  }));
  ipcMain.handle("staff:verify-approval-pin", async (_e, username, pin) => {
    try {
      if (!adminSession.hasPosAuthority()) return { ok: false, reason: "unavailable", error: "Sign in before authorizing an action" };
      return await verifySyncedApprovalPin(databaseManager.pool, username, pin, localBranchId(), { verifyTotp: approvalTokenVerifier.verify, identifyTotp: approvalTokenVerifier.identify, prepareTotp: approvalTokenVerifier.prepare });
    } catch (error) {
      return {ok:false,reason:"unavailable",error:String(error?.message??error)};
    }
  });
  ipcMain.handle("approval:authorize-refund", require("./offline-approval-service.cjs").createOfflineApprovalHandler({
    isPosSender: event => event.sender === mainWindow?.webContents && event.senderFrame === event.sender.mainFrame,
    authorize: async value => {
      try { const result = await closeWriteBarrier.run(() => refundApprovalService.authorize(value)); scheduleLocalChanges([{ table: "authorization_log" }]); return result; }
      catch (error) {
        const known = new Set(["EONLINE_REQUIRED", "EAPPROVAL_REQUIRED", "EAPPROVAL_EXPIRED", "EAPPROVAL_CONTEXT", "EAPPROVAL_POLICY", "EAPPROVAL_DENIED", "EAPPROVAL_CREDENTIAL", "EPRIVILEGE", "SYNC_BRANCH_FORBIDDEN", "EREFUND_AMOUNT", "EALREADY", "EIDEMPOTENCY"]);
        return { ok: false, code: known.has(error?.code) ? error.code : "EAPPROVAL_UNAVAILABLE", error: known.has(error?.code) ? error.message : "The local refund authorization could not be verified. No refund was saved." };
      }
    },
  }));
  ipcMain.handle("approval:authorize-offline-discount", require("./offline-approval-service.cjs").createOfflineApprovalHandler({
    isPosSender: event => event.sender === mainWindow?.webContents && event.senderFrame === event.sender.mainFrame,
    authorize: value => guard.guarded(async () => {
    try {
      const result = await closeWriteBarrier.run(() => offlineApprovalService.authorize(value));
      scheduleLocalChanges([{ table: "authorization_log" }]);
      return result;
    } catch (error) {
      recordFault("approval.offline-save", error);
      const allowed = new Set(["EAPPROVAL", "EAPPROVAL_POLICY", "EAPPROVAL_BUSY", "EAPPROVAL_CONTEXT", "EIDEMPOTENCY", "EPRIVILEGE", "SYNC_BRANCH_FORBIDDEN"]);
      return { ok: false, code: allowed.has(error?.code) ? error.code : "EAPPROVAL_SAVE", error: allowed.has(error?.code) ? error.message : "The approval could not be saved locally. Its bill remains unpaid." };
    }
    }),
  }));
  ipcMain.handle("auth:cashier-login", (_e, value) => guard.guarded(async () => {
    const current=captureSessionAdoption();
    offlineStaffLoginWitness = null;
    const input = guard.options(value, { name: "cashier sign in", max: 2 });
    const username = guard.text(input.username, { name: "username", max: 120 });
    const pin = guard.text(input.pin, { name: "PIN or passcode", max: 32 });
    const authorizationUrl = authorizationServerUrl();
    if (!authorizationUrl)
      return { ok: false, status: 503, code: "no_server", error: "The hosted POS backend is not configured." };
    const terminal = terminalStore.read() ?? {};
    const abort = new AbortController();
    // Match the browser PIN request budget: verification also prepares Auth
    // and the device session. Six seconds abandoned valid slow sign-ins.
    const timer = setTimeout(() => abort.abort(), 30_000);
    let response;
    let result;
    try {
      response = await fetch(`${authorizationUrl}/api/public/cashier-login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: abort.signal,
        body: JSON.stringify({
          username,
          pin,
          platform: "electron",
          terminalId: terminal.tokenId ?? null,
          deviceBindingProof: terminal.deviceBindingProof ?? null,
          branchId: localBranchId(),
        }),
      });
      result = await response.json().catch(() => ({
        ok: false,
        error: "The sign-in service returned an invalid response.",
      }));
    } finally { clearTimeout(timer); }
    // The hosted endpoint has verified the PIN and re-read this account's
    // current permission matrix. Adopt that proof in the desktop process now,
    // before the renderer can submit its first sale. Requiring the separate
    // database-maintenance permission here made ordinary cashier checkouts
    // fail with EPRIVILEGE even though can_process_sale was granted.
    if (response.ok && result?.ok && result.cashier) {
      if(!current())return{ok:false,status:409,code:"EAUTH_CHANGED",error:"The sign-in context changed. Sign in again."};
      const cashier = result.cashier;
      const role = String(cashier.role ?? cashier.role_slug ?? "staff").toLowerCase();
      const level = role === "admin" ? "admin" : role === "manager" || role === "supervisor" ? "supervisor" : "staff";
      const branchId = cashier.store_id ?? localBranchId();
      adminSession.grant(level, cashier.username ?? username, cashier.permissions ?? {}, "pos", branchId);
      adminSession.bindVerifiedAuthor(cashier.id,cashier.username);
      const proof = {
        ...(typeof result.sessionToken === "string" ? { sessionToken: result.sessionToken } : {}),
        ...(typeof result.cashierToken === "string" ? { cashierToken: result.cashierToken } : {}),
      };
      syncCloud.setAuthorizationProof(proof);
      enrollCurrentShiftAuthor(proof);
      rememberVerifiedBranch(branchId);
      // The ordinary feed may be waiting for an unrelated pending transaction.
      // Reuse its scoped app_users projection for this freshly verified staff row.
      if (!response.redirected && response.url === `${authorizationUrl}/api/public/cashier-login`) {
        void (async () => {
          const scope = captureOfflineStaffReplica(cashier, authorizationUrl, proof, level);
          if (!scope) return false;
          return refreshAfterPreparation(scope, pin, localDataPreparePromise, refreshOfflineStaff, code => {
            diagnostics.logConnection("staff.offline-replica-refresh.deferred",
              {category:"synchronization", table:"app_users", stage:"refresh", code});
            requestRegisteredRefresh();
          });
        })()
          .then(refreshed => {
            if (refreshed) diagnostics.logConnection("staff.offline-replica-refresh.succeeded",
              { category: "synchronization", table: "app_users", stage: "refresh" });
          })
          .catch(error => diagnostics.logConnection("staff.offline-replica-refresh.failed", {
            category: "synchronization", table: "app_users", stage: "refresh",
            code: typeof error?.code === "string" && /^[A-Z][A-Z0-9_]{1,59}$/.test(error.code)
              ? error.code : "EOFFLINE_STAFF_REFRESH",
            ...diagnostics.bootstrapDiagnostic(error, ["app_users"]),
            ...diagnostics.sqlErrorDiagnostic(error), message: "The offline staff row could not be refreshed.",
          }));
      }
    }
    return { ...result, status: response.status };
  }));
  ipcMain.handle("app:ready", () => {
    markStartupSettled();
    const state = health.markHealthy();
    const resumed = updater.resume();
    return { ok: true, health: state, updatesResumed: resumed.resumed };
  });
  ipcMain.handle("health:state", () => ({ ...health.read(), version: app.getVersion(), safeMode }));
  let recoveryOperation = null;
  const safelyRecover = (event, action) => {
    if (!safeMode || !recovery.isOwn(BrowserWindow.fromWebContents(event.sender)) || event.senderFrame !== event.sender.mainFrame)
      return { ok: false, error: "Open the recovery window before using this maintenance action." };
    if (recoveryOperation) return recoveryOperation;
    recoveryOperation = (async () => {
      if (closeWriteBarrier.active.size || jobManager.running || localDataPreparePromise)
        return { ok: false, error: "Please finish the current transaction before updating." };
      const prepared = await prepareApplicationClose(true);
      if (!prepared.ok) return prepared;
      shutdownFlushComplete = true;
      allowMainWindowClose = true;
      const result = await action();
      if (!result?.ok) {
        shutdownFlushComplete = false; allowMainWindowClose = false;
        closePreparation = null; closeWriteBarrier.reopen();
      }
      return result;
    })().catch(error => {
      shutdownFlushComplete = false; allowMainWindowClose = false;
      closePreparation = null; closeWriteBarrier.reopen();
      return { ok: false, error: String(error?.message ?? error) };
    }).finally(() => { recoveryOperation = null; });
    return recoveryOperation;
  };
  ipcMain.handle("health:rollback", (event) => safelyRecover(event, async () => {
    const { lastGoodVersion } = health.read();
    updater.pause();
    return updater.rollback(lastGoodVersion, (percent) => recovery.progress({ percent }));
  }));
  ipcMain.handle("health:resume-updates", () => { health.reset(); return updater.resume(true); });
  ipcMain.handle("health:retry", (event) => safelyRecover(event, async () => { health.reset(); app.relaunch(); app.quit(); return { ok: true }; }));
  ipcMain.handle("health:open-logs", () => shell.openPath(app.getPath("userData")));
  ipcMain.handle("health:collect-diagnostics", () => {
    const result = diagnostics.writeReport({ appVersion: app.getVersion(), storage: "sqlserver-local-first" });
    if (result.ok) shell.showItemInFolder(result.file);
    return result;
  });
  ipcMain.handle("health:log-connection", (_event, event, detail) => {
    diagnostics.logConnection(
      guard.text(event, { name: "connection event", max: 100 }),
      guard.options(detail, { name: "connection detail", max: 8 }),
    );
    return { ok: true };
  });
  ipcMain.handle("cache:status", () => ({ ok: true, ...storageHygiene.usage(app.getPath("userData")) }));
  ipcMain.handle("cache:clear", async () => {
    await session.defaultSession.clearCache();
    await session.defaultSession.clearStorageData({ storages: ["serviceworkers", "cachestorage", "shadercache"] });
    session.defaultSession.flushStorageData();
    const removedEntries = storageHygiene.pruneCaches(app.getPath("userData"));
    const removedInstallers = updater.cleanupFallbackInstallers(updater.status().installerFile);
    return { ok: true, removedEntries, removedInstallers, ...storageHygiene.usage(app.getPath("userData")) };
  });
  ipcMain.handle("health:quit", () => app.quit());

  ipcMain.handle("print:silent", async (_e, html, options) => guard.guarded(async () => {
    const body = guard.text(html, { name: "receipt", max: 2 * 1024 * 1024 });
    const opts = guard.plainObject(options, { name: "print options" });
    try { return await printSilent(body, guard.shellSafeText(opts.deviceName, { name: "printer name" }) || undefined, guard.text(opts.paper, { name: "paper size", max: 32, allowEmpty: true }) || undefined, !!opts.dialog); }
    catch (err) { return fail(err); }
  }));
  ipcMain.handle("print:raw", async (_e, bytes, options) => guard.guarded(async () => {
    const opts = guard.plainObject(options, { name: "print options" });
    const checked = guard.bytes(bytes);
    if (containsDrawerPulse(checked)) return {
      ok: false,
      code: "EDRAWER_CHANNEL",
      error: "Cash drawer pulses must use the protected drawer command.",
    };
    return printRaw(checked, {
      deviceName: guard.shellSafeText(opts.deviceName, { name: "printer name" }),
      share: guard.shellSafeText(opts.share, { name: "printer share" }),
    });
  }));
  ipcMain.handle("drawer:open", async (_e, value) => guard.guarded(async () => {
    const input = guard.options(value, { name: "drawer request", max: 5 });
    const reason = guard.text(input.reason, { name: "drawer reason", max: 400 });
    if (reason.trim().length < 3) return { ok: false, code: "EREASON", error: "A drawer-opening reason is required." };
    const branchId = localBranchId();
    if (!branchId) return { ok: false, code: "EBRANCH", error: "The terminal branch is not configured." };
    if (!databaseManager.isConnected()) return { ok: false, code: "EDATABASE", error: "The local SQL database must be connected before the drawer can open." };
    const identity = adminSession.identity();
    if (!identity) return { ok: false, code: "EAUTH", error: "A verified signed-in user is required." };
    const terminal = terminalStore.read() ?? {};
    const eventId = randomUUID();
    const terminalId = String(terminal.tokenId ?? terminal.terminalId ?? "").trim() || null;
    const shiftId = input.shiftId ? guard.uuid(input.shiftId, { name: "shift id" }) : null;
    const printer = guard.plainObject(input.printer, { name: "printer options" });
    await operationsRepository.apply("Recording cash drawer request", [{
      kind: "insert", table: "drawer_events", rows: [{
        id: eventId,
        store_id: branchId,
        terminal_id: terminalId,
        shift_id: shiftId,
        staff_id: identity.subject,
        staff_name: identity.subject,
        role: identity.level,
        reason: reason.trim(),
        note: "OPEN_REQUESTED",
        approved_by: null,
        created_at: new Date().toISOString(),
      }],
    }], { branchId, terminalId });
    const result = await printRaw([0x1b, 0x70, Number(input.pin) === 5 ? 1 : 0, 0x19, 0xfa], {
      deviceName: guard.shellSafeText(printer.deviceName, { name: "printer name" }),
      share: guard.shellSafeText(printer.share, { name: "printer share" }),
    });
    await operationsRepository.apply("Recording cash drawer result", [{
      kind: "update", table: "drawer_events", match: { id: eventId },
      values: { note: result.ok ? "OPENED" : `FAILED: ${String(result.error ?? "Printer refused the drawer pulse").slice(0, 300)}` },
    }], { branchId, terminalId });
    publishBusinessChange({ kind: "drawer", branchId, operationId: eventId });
    scheduleAutomaticSync(250);
    return { ...result, eventId };
  }));
  ipcMain.handle("print:list", async () => {
    try {
      const target = mainWindow ?? BrowserWindow.getAllWindows()[0];
      const printers = target ? await target.webContents.getPrintersAsync() : [];
      return { ok: true, printers: printers.map((p) => ({ name: p.name, displayName: p.displayName || p.name, isDefault: Boolean(p.isDefault) })) };
    } catch (err) { return { ok: false, printers: [], error: fail(err).error }; }
  });

  const recoverUpdate = () => {
    shutdownFlushStarted = false;
    quitting = false;
    shutdownFlushComplete = false;
    allowMainWindowClose = false;
    closePreparation = null;
    closeWriteBarrier.reopen();
    if (syncCoordinator.cancelInstall() && !syncCoordinator.paused && !terminalIdentityPausedSync)
      scheduleAutomaticSync(250);
    reportCloseProgress({ active: false });
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setEnabled(true);
  };
  updater.onInstallFailure(recoverUpdate);
  ipcMain.handle("update:status", () => updater.status());
  ipcMain.handle("update:history", () => updater.history());
  ipcMain.handle("update:check", () => updater.check());
  ipcMain.handle("update:download", () => updater.downloadUpdate());
  installUpdateAfterSync = require("./update-install.cjs").createUpdateInstall({
    updater,
    isBusy: () => closeWriteBarrier.active.size > 0 || Boolean(closePreparation || jobManager.running || localDataPreparePromise) || ["enabled_connecting", "enabled_validating", "enabled_bootstrapping"].includes(databaseService.snapshot().state),
    prepare: prepareApplicationClose,
    allowQuit: () => {
      // Local saves have completed. Do not intercept electron-updater's quit and
      // replace its installation handoff with the ordinary app.exit path.
      shutdownFlushComplete = true;
      allowMainWindowClose = true;
      reportCloseProgress({ active: true, purpose: "update", message: "Starting the Windows installer…" });
    },
    recover: recoverUpdate,
  });
  const updateFromWindow = (event, download) => event.sender === mainWindow?.webContents && event.senderFrame === event.sender.mainFrame
    ? installUpdateAfterSync(download)
    : {ok:false,error:"Only the POS window can request an update restart."};
  ipcMain.handle("update:download-install", (event) => updateFromWindow(event, true));
  ipcMain.handle("update:install", (event) => updateFromWindow(event, false));
  ipcMain.handle("update:diagnose", () => updater.diagnose());
  ipcMain.handle("update:download-page", () => updater.downloadPage());
  ipcMain.handle("app:version", () => app.getVersion());
  ipcMain.handle("app:name", () => require("../package.json").build?.productName || "Retail");
  ipcMain.handle("net:get-json", (_e, url) => netHttp.getJson(String(url)));
  ipcMain.handle("cloud:request", (_e, request) => require("./supabase-http.cjs").supabaseRequest(request, cloudCredentials.read()));
  ipcMain.handle("net:head", (_e, url) => netHttp.head(String(url)));
  ipcMain.handle("net:get-binary", (_e, url) => netHttp.getBinary(String(url)));

  ipcMain.handle("terminal:read", () => {
    try {
      const config=terminalStore.read({strict:true});
      const previous=config?null:terminalStore.lastBinding({strict:true});
      return {ok:true,config,...(!config?{recoveryRequired:Boolean(terminalStore.wasProvisioned()||previous)}:{})};
    }
    catch { return { ok: false, code: "EACTIVATION_STORE", error: "Could not restore the saved terminal registration. Your registration has not been removed. Retry opening the app." }; }
  });
  ipcMain.handle("terminal:write", async (_e, raw) => {
    try {
      const before=terminalStore.read({strict:true});
      const config=await verifiedTerminalMirror(guard.terminalConfig(raw),{strictProject:terminalOnlineRecovery.pending()});
      const after=terminalStore.read({strict:true});
      if(Boolean(before)!==Boolean(after)||(before&&!activationBoundary.sameBinding(activationBoundary.binding(before),activationBoundary.binding(after))))throw new Error("The terminal registration changed during verification.");
      if(!before){
        if(!terminalRepair.authorizeOnlineReplacement(config)){
          await assertSafeRegistrationChange(config);
          const previous=activationBoundary.binding(terminalStore.lastBinding({strict:true}));
          if(previous&&!activationBoundary.sameBinding(previous,activationBoundary.binding(config)))await terminalRepair.assertReady();
        }
      }
      const activationBackend=String(config?.backendUrl??"").trim().replace(/\/+$/,"");
      const savedBackend=String(configStore.get("backendUrl")??"").trim().replace(/\/+$/,"");
      // The connection page is authoritative. Older activation payloads may
      // have no backend, while a development activation may contain a local
      // http origin; neither may erase a proven HTTPS deployment address.
      const backend=/^https:\/\/.+/i.test(savedBackend)?savedBackend:/^https:\/\/.+/i.test(activationBackend)?activationBackend:"";
      if(backend)configStore.set("backendUrl",backend);
      const previous=before??terminalStore.lastBinding({strict:true});
      const saved=terminalStore.write(config?{...config,...(backend?{backendUrl:backend}:{})}:config);
      if(saved?.ok){terminalRepair.complete();recordRegistrationChange(previous,config);}
      if(saved?.ok&&isManagementDevice()){managementReplica.resetRetry();terminalIdentityPausedSync=false;syncCoordinator.resume();scheduleAutomaticSync(250);}
      else if(saved?.ok&&config&&terminalIdentityPausedSync){terminalIdentityPausedSync=false;syncCoordinator.resume();scheduleAutomaticSync(250);}
      return saved;
    }
    catch (err) { return guard.refuse(err.message); }
  });
  ipcMain.handle("terminal:repair-status", (event) => {
    if(event.sender!==mainWindow?.webContents||event.senderFrame!==event.sender.mainFrame)
      return {ok:false,ready:false,code:"EPRIVILEGE",error:"Terminal registration repair is available only from the POS window."};
    return terminalRepair.status();
  });
  ipcMain.handle("terminal:repair-connect-database", (event) => {
    if(event.sender!==mainWindow?.webContents||event.senderFrame!==event.sender.mainFrame)
      return {ok:false,ready:false,code:"EPRIVILEGE",error:"Terminal registration repair is available only from the POS window."};
    return terminalRepair.connect();
  });
  ipcMain.handle("terminal:repair-continue-online", (event, evidence) => {
    if(event.sender!==mainWindow?.webContents||event.senderFrame!==event.sender.mainFrame)
      return {ok:false,ready:false,code:"EPRIVILEGE",error:"Terminal registration repair is available only from the POS window."};
    return terminalRepair.continueOnline(evidence);
  });
  ipcMain.handle("terminal:restore", (event, raw) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) {
      diagnostics.logConnection("activation.restore.refused", { category: "activation", stage: "authorize", code: "EPRIVILEGE" });
      return { ok: false, code: "EPRIVILEGE", error: "Saved terminal registration can be restored only from the POS window." };
    }
    return require("./terminal-restore.cjs").restoreTerminalConfig(raw, {
      terminalStore, cloudCredentials, configStore, fetchImpl: fetch,
      log: (event, detail) => diagnostics.logConnection(event, detail),
    });
  });
  ipcMain.handle("terminal:clear", (_e, raw) => {
    const reason = ["revoked", "missing", "unpair"].includes(raw?.reason) ? raw.reason : null;
    const log = (outcome, code) => diagnostics.logConnection(`activation.clear.${outcome}`, {
      category: "activation", stage: "clear", ...(reason ? { reason } : {}), ...(code ? { code } : {}),
    });
    const changed = () => {
      log("refused", "EACTIVATION_CONTEXT_CHANGED");
      return { ok: false, code: "EACTIVATION_CONTEXT_CHANGED", error: "The terminal registration or database connection changed. Retry with the current registration." };
    };
    const project = value => {
      if (typeof value !== "string" || value.length > 2048) return "";
      try {
        const url = new URL(value.trim());
        if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return "";
        return url.href.replace(/\/+$/, "");
      } catch { return ""; }
    };
    try {
      const active = terminalStore.read({ strict: true });
      if (!active) {
        log("skipped");
        return { ok: true };
      }
      const registeredProject = project(active.supabaseUrl);
      if (!raw || Array.isArray(raw) || typeof raw !== "object" || !reason ||
          typeof raw.tokenId !== "string" || !raw.tokenId.trim() ||
          recordId(raw.tokenId.trim()) !== recordId(String(active.tokenId ?? "").trim()) ||
          !registeredProject || project(raw.projectUrl) !== registeredProject) return changed();
      if (reason !== "unpair" &&
          (project(raw.verificationProjectUrl) !== registeredProject ||
           project(cloudCredentials.read({ strict: true })?.url) !== registeredProject)) return changed();
      // A delayed revocation must never erase a replacement registration or
      // stop its sync. Check the native identity and connection synchronously,
      // then pause cloud movement only after the matching store was cleared.
      const saved = terminalStore.write(null);
      if (!saved?.ok) {
        log("failed", "EACTIVATION_STORE");
        return { ok: false, code: "EACTIVATION_STORE", error: "Could not clear the saved terminal registration. Retry with the current registration." };
      }
      terminalIdentityPausedSync=true;
      stopAutomaticSync();
      syncCoordinator.pause();
      log("succeeded");
      return saved;
    } catch {
      log("failed", "EACTIVATION_STORE");
      return { ok: false, code: "EACTIVATION_STORE", error: "Could not restore the saved terminal registration or database connection. Your registration has not been removed. Retry opening the app." };
    }
  });

  ipcMain.handle("config:read", () => ({ ok: true, config: configStore.readAll(), path: configStore.filePath(), sealed: configStore.encryptionAvailable() }));
  ipcMain.handle("config:write", (_e, patch) => guard.guarded(() => configStore.merge(guard.plainObject(patch, { name: "settings" }))));
  ipcMain.handle("config:get", (_e, key) => guard.guarded(() => ({ ok: true, value: configStore.get(guard.key(key)) })));
  ipcMain.handle("config:set", (_e, key, value) => guard.guarded(() => configStore.set(guard.key(key), value)));
  ipcMain.handle("config:reset", () => configStore.reset());
  ipcMain.handle("business:reserve-bill", (_e, prefix, minimum) =>
    require("./bill-counter.cjs").reserveBillCounter(configStore, prefix, minimum));
  ipcMain.handle("business:reserve-stock", async (_e, prefix, minimum) => {
    if (!adminSession.hasPosAuthority()) return { ok: false, code: "PERMISSION_DENIED", error: "Sign in to reserve a stock document number." };
    try { return await require("./bill-counter.cjs").reserveStockCounter(databaseManager.sql(), operationsRepository.pool(), localBranchId(), prefix, minimum); }
    catch { return { ok: false, code: "ESTOCK_COUNTER", error: "Connect the local database before reserving a stock document number." }; }
  });
  ipcMain.handle("settings:get", (_e, key) => ({ ok: true, value: configStore.get(`setting:${String(key)}`) }));
  ipcMain.handle("settings:set", (_e, key, value) => configStore.set(`setting:${String(key)}`, value));

  ipcMain.handle("server-keys:status", () => ({ ok: true, ...serverKeys.status() }));
  ipcMain.handle("backend:get", () => ({ ok: true, url: String(configStore.getStrict("backendUrl") ?? "").trim() }));
  ipcMain.handle("backend:set", (_e, value) => {
    const next = String(value ?? "").trim().replace(/\/+$/, "");
    if (next && !/^https:\/\/.+/i.test(next)) return { ok: false, error: "Enter a full address starting with https://" };
    const saved = configStore.set("backendUrl", next || null);
    if(saved?.ok===false)return saved;
    // Keep the native synchronization identity self-contained as a recovery
    // copy. Both files are protected by the same Windows DPAPI user profile.
    const terminal=terminalStore.read();
    if(terminal){
      const mirroredConfig={...terminal};
      if(next)mirroredConfig.backendUrl=next;else delete mirroredConfig.backendUrl;
      const mirrored=terminalStore.write(mirroredConfig);
      if(mirrored?.ok===false)return mirrored;
    }
    return { ok: true, url: next };
  });
  ipcMain.handle("cloud:status", () => guard.guarded(() => ({ ok: true, ...cloudCredentials.status() })));
  ipcMain.handle("cloud:bootstrap", () => guard.guarded(() => {
    const saved = cloudCredentials.read({ strict: true });
    return saved ? { ok: true, url: saved.url, key: saved.key } : { ok: false };
  }));
  ipcMain.handle("cloud:set", (_e, value) => {
    const saved = cloudCredentials.write(value);
    if (saved.ok === false) return saved;
    scheduleCloudServerRestart();
    return { ok: true, ...cloudCredentials.status() };
  });
  ipcMain.handle("cloud:remove", () => {
    const removed = cloudCredentials.remove();
    if (removed.ok !== false) scheduleCloudServerRestart();
    return removed;
  });
  ipcMain.handle("branding:read", () => ({ ok: true, branding: brandingStore.read() }));
  ipcMain.handle("branding:write", (_e, branding) => brandingStore.write(branding));

  const owner = (event) => BrowserWindow.fromWebContents(event.sender) ?? mainWindow;
  ipcMain.handle("window:minimize", (e) => { owner(e)?.minimize(); return { ok: true }; });
  ipcMain.handle("window:maximize", (e) => { const win = owner(e); if (!win) return { ok: false, maximized: false }; win.isMaximized() ? win.unmaximize() : win.maximize(); return { ok: true, maximized: win.isMaximized() }; });
  ipcMain.handle("window:close", (e) => { owner(e)?.close(); return { ok: true }; });
  ipcMain.handle("window:is-maximized", (e) => ({ maximized: !!owner(e)?.isMaximized() }));
}

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const headers = { ...details.responseHeaders };
    // Cloudflare challenge/RUM responses can include their own report-only
    // policy. Keeping it beside the shell policy produces hundreds of false
    // violations for same-origin challenge scripts and telemetry requests.
    // Remove every casing of both upstream CSP headers, then install the one
    // enforced desktop policy below.
    for (const name of Object.keys(headers)) {
      if (["content-security-policy", "content-security-policy-report-only"].includes(name.toLowerCase())) delete headers[name];
    }
    const devSocket = DEV_URL ? " ws://127.0.0.1:* ws://localhost:*" : "";
    headers["Content-Security-Policy"] = [["default-src 'self' data: blob:", "script-src 'self' 'unsafe-inline' blob:", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob: https:", "font-src 'self' data:", `connect-src 'self' https: wss: http://127.0.0.1:* http://localhost:*${devSocket}`, "frame-ancestors 'none'", "object-src 'none'", "base-uri 'self'"].join("; ")];
    callback({ responseHeaders: headers });
  });
  try { storageHygiene.runOnLaunch(app.getPath("userData"), app.getVersion()); } catch (error) { if (DEBUG) console.warn("[pos] storage hygiene skipped:", fail(error).error); }
  registerIpc();
  mainTelemetry.start();
  const boot = health.beginBoot();
  if (health.shouldEnterSafeMode(boot)) { safeMode = true; health.beginRecovery(boot.reason ?? "Repeated failed launches"); updater.pause(); recovery.open(); return; }
  updater.start();
  const splash = new BrowserWindow({ width: 360, height: 240, frame: false, resizable: false, show: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  const initialDatabase = databaseService.snapshot();
  const initialRoute = initialDatabase.enabled && initialDatabase.configured
    ? "/database-startup"
    : "/";
  // Once the small window is visible, overlap the saved SQL connection with
  // server startup. No migration, bootstrap or business read runs early.
  let startingServer = !baseUrl;
  splash.webContents.once("did-finish-load", () => {
    if (startingServer && !quitting && !safeMode && initialRoute === "/database-startup")
      startupDatabaseRestore = databaseService.preconnect() ?? null;
  });
  void splash.loadFile(path.join(__dirname, "splash.html"), {
    hash: initialRoute === "/database-startup" ? "database" : "",
  });
  try { if (!baseUrl) baseUrl = await startAppServer(); }
  catch (err) {
    enterSafeMode(err instanceof Error ? err.message : String(err));
    await databaseManager.discardPreconnect();
    return;
  } finally { startingServer = false; }
  if (quitting || safeMode) {
    await databaseManager.discardPreconnect();
    return;
  }

  // Always put a window on screen before touching SQL Server. Validation and
  // an additive schema repair can legitimately take minutes after an update;
  // awaiting them first left a healthy Electron process looking invisible and
  // gave the operator no window to close. A configured till starts on the
  // recovery-safe route and moves to the register when the state subscription
  // reports tradingReady.
  readyWatchdog = setTimeout(() => enterSafeMode("Startup timed out"), 60_000);
  createWindows(initialRoute);
  startupWindow = require("./startup-window.cjs").coordinateStartup({
    splash, win: mainWindow, held: initialRoute === "/database-startup",
    onFinish: () => { startupWindow = null; },
  });
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length !== 0) return;
    const database = databaseService.snapshot();
    createWindows(database.enabled && database.configured && !database.tradingReady ? "/database-startup" : "/");
  });

  let restoredDatabase;
  startupDatabaseRestore = (async () => {
    const restored = await databaseService.restore();
    if (!quitting && !safeMode)
      await restoreShiftCloseGuard().catch((error) => recordFault("shift-close.guard-restore", error));
    return restored;
  })();
  try {
    restoredDatabase = await startupDatabaseRestore;
  } catch (error) {
    recordFault("database.startup-restore", error);
    if (!quitting) enterSafeMode("The local database startup check failed unexpectedly");
    return;
  } finally {
    await databaseManager.discardPreconnect();
    startupDatabaseRestore = null;
  }
  if (closePreparation && (await closePreparation).ok) return;
  if (quitting || safeMode) return;
  if (restoredDatabase.state === "enabled_bootstrapping")
    void prepareLocalData().catch(error=>{
      // The lifecycle already recorded this scoped outcome. A pause or
      // retained review isn't a second application crash.
      const diagnostic=diagnostics.bootstrapDiagnostic(error,syncRegistry.tables.map(t=>t.cloudTable));
      if(diagnostic.bootstrapOrigin==="gap_recovery" && diagnostic.table &&
          ["ESYNC_PAUSED","ESYNC_GAP_REVIEW","ELOCAL_PENDING_UNVERIFIED","ELOCAL_UPLOAD_PENDING","SYNC_BRANCH_FORBIDDEN"].includes(error?.code))return;
      recordFault("local-data.prepare",error);
    });
  scheduleAutomaticSync(5_000);
});

let shutdownFlushStarted = false;
let shutdownFlushComplete = false;
app.on("before-quit", (event) => {
  if (shutdownFlushComplete) return;
  event.preventDefault();
  if (syncCoordinator.installingUpdate) return;
  if (shutdownFlushStarted) return;
  shutdownFlushStarted = true;
  quitting = true;
  stopAutomaticSync();
  void (async () => {
    let result;
    try {
      result = await prepareApplicationClose();
    } catch (error) {
      result = { ok: false, error: String(error?.message ?? error) };
    }
    if (result?.ok === false) {
      recordFault("shutdown.shift-sync", Object.assign(new Error(result.error ?? "Mandatory shift synchronization failed."), diagnostics.sqlErrorDiagnostic?.(result)));
      quitting = false;
      shutdownFlushStarted = false;
      scheduleAutomaticSync(250);
      await showMandatorySyncFailure(result);
      mainWindow?.show();
      mainWindow?.focus();
      return;
    }
    mainTelemetry.stop();
    updater.stop();
    closeCustomerDisplay();
    const serverStop = await settleWithin(() => stopAppServer());
    if (serverStop.timedOut) recordFault("shutdown.app-server-timeout", new Error("The local app server did not stop before the shutdown deadline."));
    else if (!serverStop.ok) recordFault("shutdown.app-server", serverStop.error);
    const databaseClose = await settleWithin(() => databaseManager.close());
    if (databaseClose.timedOut) recordFault("shutdown.database-close-timeout", new Error("SQL Server did not close before the shutdown deadline."));
    else if (!databaseClose.ok) recordFault("shutdown.database-close", databaseClose.error);
    shutdownFlushComplete = true;
    if (!safeMode) health.markClosed();
    // Cleanup above is bounded and every pending write is durable. app.exit is
    // intentional here: native ODBC work that began during startup must not
    // leave a headless Electron process after the operator chose Exit.
    app.exit(0);
  })();
});
app.on("window-all-closed", () => {
  if (recovery.isOpen()) return;
  markStartupSettled();
  if (process.platform !== "darwin") app.quit();
});
