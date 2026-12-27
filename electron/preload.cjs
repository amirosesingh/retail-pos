const { contextBridge, ipcRenderer } = require("electron");

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);
const beforeCloseCallbacks = new Set();
let updateSafety = null;
ipcRenderer.on("sync:prepare-close", async (_event, request) => {
  const nonce = typeof request === "object" ? request.nonce : request;
  try {
    if (request?.forUpdate && (!updateSafety || !(await updateSafety())))
      throw new Error("Please finish the current transaction before updating.");
    for (const flush of beforeCloseCallbacks) await flush();
    ipcRenderer.send("sync:renderer-flushed", {nonce,ok:true});
  } catch(error) {
    ipcRenderer.send("sync:renderer-flushed", {nonce,ok:false,error:String(error?.message ?? error)});
  }
});

contextBridge.exposeInMainWorld("sqlAdmin", {
  unlock: (username, pin) => invoke("admin:unlock", username, pin),
  lockAdmin: () => invoke("admin:lock"),
  adoptSession: (proof, terminalConfig) => invoke("admin:adopt-session", proof, terminalConfig),
  status: () => invoke("admin:status"),
  adminStatus: () => invoke("admin:status"),
  recoveryUnlock: (username, pin) => invoke("admin:recovery-unlock", username, pin),
  recoveryLock: () => invoke("admin:recovery-lock"),
});

/**
 * Electron business bridge. Operational reads and writes use local SQL
 * Server; Supabase synchronization stays in the main process background.
 */
contextBridge.exposeInMainWorld("pos", {
  onUpdateSafety: (check) => {
    updateSafety = check;
    return () => { if (updateSafety === check) updateSafety = null; };
  },
  onBeforeClose: (flush) => {
    beforeCloseCallbacks.add(flush);
    return () => beforeCloseCallbacks.delete(flush);
  },
  supabaseRequest: (request) => invoke("cloud:request", request),
  write: (context, op) => invoke("business:write-batch", context, [op]),
  writeBatch: (context, ops) => invoke("business:write-batch", context, ops),
  ...(process.env.POS_WHOLESALE_TILL_ENROLLMENT ? { wholesale: input => invoke("business:wholesale", input) } : {}),
  commitAggregate: (aggregate) => invoke("business:commit-aggregate", aggregate),
  authorizeOfflineDiscount: (value) => invoke("approval:authorize-offline-discount", value),
  authorizeRefund: (value) => invoke("approval:authorize-refund", value),
  prepareCentralTransfer: (value) => invoke("transfers:prepare-central", value),
  snapshot: (options) => invoke("business:snapshot", options),
  inventoryCatalogueTotals: (branch) => invoke("business:catalogue-totals", branch),
  analytics: (from, to, timeZone) => invoke("business:analytics", from, to, timeZone),
  managementReport: (options) => invoke("business:management-report", options),
  managementInventory: (request) => invoke("business:management-inventory", request),
  stockHistory: (request) => invoke("business:stock-history", request),
  stockHistoryMovements: (request) => invoke("business:stock-history-movements", request),
  stockActivity: (request) => invoke("business:stock-activity", request),
  stockActivityBalances: (request) => invoke("business:stock-activity-balances", request),
  productMergeCapability: (request) => invoke("business:product-merge-capability", request),
  mergeProducts: (request) => invoke("business:merge-products", request),
  stocktakeControl: (request) => invoke("business:stocktake-control", request),
  stockArrivalCapability: () => invoke("business:stock-arrival-capability"),
  query: (table, options) => invoke("business:query", table, options),
  saveAuthorizationRule: (value) => invoke("business:save-authorization-rule", value),
  queueStoreSettingsEdit: (value) => invoke("business:queue-store-settings-edit", value),
  reviewStoreSettingsEdit: (value) => invoke("business:review-store-settings-edit", value),
  shiftExpectedTotals: (shiftId) => invoke("business:shift-expected", shiftId),
  shiftCloseStart: (value) => invoke("business:shift-close-start", value),
  shiftCloseCount: (value) => invoke("business:shift-close-count", value),
  shiftRecount: (value) => invoke("business:shift-recount", value),
  shiftVarianceApprove: (value) => invoke("business:shift-variance-approve", value),
  shiftReconciliationView: (shiftId) => invoke("business:shift-reconciliation-view", shiftId),
  onReadProgress: (cb) => {
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on("business:read-progress", handler);
    return () => ipcRenderer.removeListener("business:read-progress", handler);
  },
  onBusinessChanged: (cb) => {
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on("business:changed", handler);
    return () => ipcRenderer.removeListener("business:changed", handler);
  },
  findReceipt: (value, branchId, proof) => invoke("receipts:find-exact", value, branchId, proof),
  refundReceipt: (value) => invoke("receipts:refund", value),
  getRefundApprovalStatus: (value) => invoke("receipts:refund-approval-status", value),
  recoverRefundApproval: (value) => invoke("receipts:recover-refund-approval", value),
  database: {
    getState: () => invoke("database:get-state"),
    retryStartup: () => invoke("database:retry-startup"),
    authorizeSettings: () => invoke("database:authorize-settings"),
    setEnabled: (enabled) => invoke("database:set-enabled", enabled),
    listServers: () => invoke("database:list-servers"),
    testServer: (profile) => invoke("database:test-server", profile),
    listDatabases: (profile) => invoke("database:list-databases", profile),
    validateDatabase: (profile) => invoke("database:validate", profile),
    migrateDatabase: (profile) => invoke("database:migrate", profile),
    migrateSavedDatabase: () => invoke("database:migrate-saved"),
    provisionAndConnect: (profile) => invoke("database:provision-connect", profile),
    exportMigrationSql: () => invoke("database:export-migrations"),
    saveAndConnect: (profile) => invoke("database:save-connect", profile),
    disconnect: () => invoke("database:disconnect"),
    removeConfiguration: () => invoke("database:remove-configuration"),
    health: () => invoke("database:health"),
    schemaStatus: () => invoke("database:schema-status"),
    backup: (file) => invoke("database:backup", file),
    restore: (file) => invoke("database:restore", file),
    subscribe: (cb) => {
      const handler = (_event, payload) => cb(payload);
      ipcRenderer.on("database:state", handler);
      return () => ipcRenderer.removeListener("database:state", handler);
    },
    onStartupActivity: (cb) => {
      const handler = (_event, activity) => cb(activity);
      ipcRenderer.on("database:startup-activity", handler);
      return () => ipcRenderer.removeListener("database:startup-activity", handler);
    },
  },
  jobs: {
    getActive: () => invoke("jobs:get-active"),
    getHistory: (limit) => invoke("jobs:get-history", limit),
    subscribe: (cb) => { const handler=(_event,payload)=>cb(payload); ipcRenderer.on("jobs:state",handler); return()=>ipcRenderer.removeListener("jobs:state",handler); },
  },
  sync: {
    getStatus: () => invoke("sync:get-status"),
    runNow: (options) => invoke("sync:run-now", options),
    finalizeShiftClose: (shiftId) => invoke("sync:finalize-shift-close", shiftId),
    auto: () => invoke("sync:auto"),
    refreshApprovalActivity: () => invoke("approval:refresh-activity"),
    pause: () => invoke("sync:pause"),
    resume: () => invoke("sync:resume"),
    getFailures: () => invoke("sync:get-failures"),
    getRecoveryEvidence: (request) => invoke("sync:recovery-evidence", request),
    getDailyProgress: (before, zone) => invoke("sync:daily-progress", before ?? null, zone ?? ""),
    reconcile: (options) => invoke("sync:reconcile", options),
    legacyRecovery: {
      list: (options) => invoke("sync:legacy-recovery-list", options),
      amounts: (options) => invoke("sync:legacy-recovery-list", options),
      records: (options) => invoke("sync:legacy-recovery-list", options),
      preview: (shiftId) => invoke("sync:legacy-recovery-preview", shiftId),
      approve: (value) => invoke("sync:legacy-recovery-approve", value),
      acceptCloud: (value) => invoke("sync:legacy-recovery-accept-cloud", value),
      saveReviews: (value) => invoke("sync:legacy-recovery-save-reviews", value),
    },
    heldRecovery: {
      list: (options) => invoke("sync:held-sale-review-list", options),
      preview: (ticketId) => invoke("sync:held-sale-review-preview", ticketId),
      resolve: (value) => invoke("sync:held-sale-review-resolve", value),
    },
    subscribe: (cb) => { const handler=(_event,payload)=>cb(payload); ipcRenderer.on("sync:state",handler); return()=>ipcRenderer.removeListener("sync:state",handler); },
  },
  staffRoster: (storeId) => invoke("staff:roster", storeId),
  cacheStaffRoster: (rows) => invoke("staff:cache-roster", rows),
  rememberStaffPin: (username, pin) => invoke("staff:enroll", username, pin),
  signInStaffPin: (username, pin) => invoke("staff:sign-in", username, pin),
  verifyStaffPin: (username, pin) => invoke("staff:verify-pin", username, pin),
  approvalTokenVault: (operation, key, value) => invoke("approval:own-token-vault", operation, key, value),
  enrollApprovalVerifier: (proof) => invoke("approval:enroll-verifier", proof),
  verifyApprovalPin: (username, pin) => invoke("staff:verify-approval-pin", username, pin),
  cashierLogin: (username, pin) => invoke("auth:cashier-login", { username, pin }),
  telemetry: {
    presence: (value) => invoke("telemetry:presence", value),
  },
  print: (html, options) => invoke("print:silent", html, options),
  printRaw: (bytes, options) => invoke("print:raw", bytes, options),
  openDrawer: (value) => invoke("drawer:open", value),
  listPrinters: () => invoke("print:list"),
  appVersion: () => invoke("app:version"),
  appName: () => invoke("app:name"),
  netGetJson: (url) => invoke("net:get-json", url),
  netHead: (url) => invoke("net:head", url),
  netGetBinary: (url) => invoke("net:get-binary", url),
  updateStatus: () => invoke("update:status"),
  onClosingSync: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on("sync:closing", handler);
    return () => ipcRenderer.removeListener("sync:closing", handler);
  },
  updateHistory: () => invoke("update:history"),
  checkForUpdates: () => invoke("update:check"),
  downloadUpdate: () => invoke("update:download"),
  downloadAndInstallUpdate: () => invoke("update:download-install"),
  installUpdate: () => invoke("update:install"),
  diagnoseUpdates: () => invoke("update:diagnose"),
  updateDownloadPage: () => invoke("update:download-page"),
  onUpdateStatus: (cb) => {
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on("update:status", handler);
    return () => ipcRenderer.removeListener("update:status", handler);
  },
  readTerminalConfig: () => invoke("terminal:read"),
  writeTerminalConfig: (config) => invoke("terminal:write", config),
  restoreTerminalConfig: (config) => invoke("terminal:restore", config),
  terminalRepairStatus: () => invoke("terminal:repair-status"),
  terminalRepairConnectDatabase: () => invoke("terminal:repair-connect-database"),
  terminalRepairContinueOnline: (evidence) => invoke("terminal:repair-continue-online", evidence),
  clearTerminalConfig: (context) => invoke("terminal:clear", context),
  reserveStockCounter: (prefix, minimum) => invoke("business:reserve-stock", prefix, minimum),
  reserveBillCounter: (prefix, minimum) => invoke("business:reserve-bill", prefix, minimum),
  getSetting: (key) => invoke("settings:get", key),
  setSetting: (key, value) => invoke("settings:set", key, value),
  readConfig: () => invoke("config:read"),
  writeConfig: (patch) => invoke("config:write", patch),
  getConfig: (key) => invoke("config:get", key),
  setConfig: (key, value) => invoke("config:set", key, value),
  resetConfig: () => invoke("config:reset"),
  serverKeyStatus: () => invoke("server-keys:status"),
  backendUrl: () => invoke("backend:get"),
  setBackendUrl: (value) => invoke("backend:set", value),
  cloudKeyStatus: () => invoke("cloud:status"),
  bootstrapCloudCredentials: () => invoke("cloud:bootstrap"),
  setCloudCredentials: (value) => invoke("cloud:set", value),
  removeCloudCredentials: () => invoke("cloud:remove"),
  onCloudSetupRequired: (cb) => {
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on("cloud:setup-required", handler);
    return () => ipcRenderer.removeListener("cloud:setup-required", handler);
  },
  readBranding: () => invoke("branding:read"),
  writeBranding: (branding) => invoke("branding:write", branding),
  minimizeWindow: () => invoke("window:minimize"),
  toggleMaximizeWindow: () => invoke("window:maximize"),
  closeWindow: () => invoke("window:close"),
  isWindowMaximized: () => invoke("window:is-maximized"),
  onWindowState: (cb) => {
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on("window:state", handler);
    return () => ipcRenderer.removeListener("window:state", handler);
  },
  reportReady: () => invoke("app:ready"),
  healthState: () => invoke("health:state"),
  rollbackNow: () => invoke("health:rollback"),
  openLogFolder: () => invoke("health:open-logs"),
  collectDiagnostics: () => invoke("health:collect-diagnostics"),
  logConnection: (event, detail) => invoke("health:log-connection", event, detail),
  cacheStatus: () => invoke("cache:status"),
  clearAppCache: () => invoke("cache:clear"),
  onFatal: (cb) => {
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on("app:fatal", handler);
    return () => ipcRenderer.removeListener("app:fatal", handler);
  },
});
