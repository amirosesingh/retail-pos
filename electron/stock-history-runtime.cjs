"use strict";

const { createHash } = require("node:crypto");
const { performance } = require("node:perf_hooks");
const { StockHistoryStore } = require("./db/stock-history.cjs");
const { StockHistoryOutbox } = require("./db/stock-history-outbox.cjs");
const { createStockHistoryInstaller } = require("./db/stock-history-download.cjs");
const { createStockHistoryDownloader } = require("./sync/stock-history-download.cjs");
const { StockHistoryUploader } = require("./sync/stock-history-uploader.cjs");
const { StockEventAuthority } = require("./stock-event-authority.cjs");
const { createStockCoverageFrontierRuntime } = require("./stock-coverage-frontier-runtime.cjs");
const { operationsScope, pilotEnrollment } = require("./sync/grouped-store-settings.cjs");
const { recordId } = require("./sync/uuid-fields.cjs");
const { fail, identifier } = require("./db/stock-history-contract.cjs");

const table = "stock_history_movements";
const unsignedErrors = new Set([
  "PERMISSION_DENIED", "ESTOCK_AUTHOR_INVALID", "ESYNC_SHIFT_AUTHOR_IDENTITY_PENDING", "ESYNC_SHIFT_AUTHOR_SETUP_PENDING",
  "ESYNC_SHIFT_AUTHOR_ENROLLMENT_PENDING", "ESYNC_SHIFT_AUTHOR_KEY_MISSING", "ESYNC_SHIFT_AUTHOR_KEY_UNAVAILABLE",
  "ESYNC_SHIFT_AUTHOR_VAULT_UNAVAILABLE", "ESYNC_SHIFT_AUTHOR_KEY_MISMATCH", "ESTOCK_AUTHOR_PERMISSION_REVOKED",
]);

function installedStockHistoryEnrollment(env) {
  const raw = env.POS_STOCK_HISTORY_PILOT_ENROLLMENT;
  if (typeof raw !== "string" || raw.length > 1024) return null;
  try {
    const value = pilotEnrollment(JSON.parse(raw));
    return value && Object.keys(value).length === 5 ? value : null;
  } catch { return null; }
}

function supportedAction(kind, operations) {
  if (kind === "stock" && operations.some(op => op.table === "stock_adjustments")) return "ADJUST";
  if (kind === "receiving" && operations.some(op => op.table === "purchase_orders")) return "RECEIVE";
  if (kind === "product" && operations.some(op => op.table === "products" && ["insert", "upsert"].includes(op.kind)))
    return "PRODUCT_CREATE";
  return null;
}

function matchesFinalizedSale(sale, operationId, author) {
  const proof = sale?.proof;
  if (!author || !proof || sale.operationId !== operationId || proof.operationId !== operationId || proof.action !== "SALE" ||
      proof.projectOrigin !== author.binding.projectOrigin || proof.terminalId !== author.binding.terminalId ||
      proof.authorId !== author.binding.authorId || proof.subject !== author.subject || proof.branchId !== author.branchId ||
      proof.keyId !== author.keyId || typeof sale.payloadJson !== "string" || proof.payloadHash !== sale.payloadHash ||
      createHash("sha256").update(sale.payloadJson).digest("hex") !== sale.payloadHash) return false;
  // Only finalizeMutation can supply this event, after persisting it in the
  // same transaction as stock. Require its exact single original sale birth.
  let event;
  try { event = JSON.parse(sale.payloadJson); } catch { return false; }
  const birth = Array.isArray(event?.changes) && event.changes.length === 1 ? event.changes[0] : null;
  return event?.action === "SALE" && event.operationId === operationId && event.branchId === author.branchId &&
    event.terminalId === author.binding.terminalId && typeof event.shiftId === "string" && birth?.before === null &&
    typeof birth.saleId === "string" && birth.after?.id === birth.saleId && birth.after.branchId === event.branchId &&
    birth.after.shiftId === event.shiftId;
}

function createStockHistoryRuntime({ enrollment, manager, cloud, keys, session, terminal, branch, project, ready, stocktakeBackend,
  allowPreopening = false }) {
  const active = pilotEnrollment(enrollment);
  const operationsSource = () => {
    if (!ready()) return null;
    try {
      const source = cloud.requestContext(false);
      return source.pool === manager.pool ? { ...source, branchId: operationsScope(source) } : null;
    } catch { return null; }
  };
  const sourceContext = () => {
    if (!active) return null;
    const source = operationsSource();
    return source && source.branchId === active.branchId && recordId(source.terminal.tokenId) === active.terminalId &&
      source.base === active.backendOrigin && source.project.projectOrigin === active.projectOrigin ? source : null;
  };
  const sourceGuard = source => () => {
    const current = sourceContext();
    if (!current || current.pool !== source.pool || current.fingerprint !== source.fingerprint)
      fail("ESTOCK_HISTORY_CONTEXT_CHANGED");
    cloud.assertRequestContext(source, false);
  };

  const authority = active ? new StockEventAuthority({
    keys, session, connectionManager: manager, terminal, project, branch, context: () => sourceContext()?.fingerprint,
  }) : null;

  async function prepareAuthor(action, transaction) {
    if (!action || !session.identity()?.authorId) return null;
    try { return await authority.prepare(authority.capture(action), transaction); }
    catch (error) {
      if (unsignedErrors.has(error?.code)) return null;
      throw error;
    }
  }

  const capture = active ? new StockHistoryStore(manager, {
    expectedDatabaseGuid: active.databaseGuid,
    canCapture: () => Boolean(sourceContext()),
    // ReceiptRepository uses this only as the original terminal hint. The
    // transaction separately rechecks source and actor before any evidence.
    readContext: () => sourceContext() ? { terminalId: active.terminalId } : null,
    prepareWrite: async (tx, operations, input) => {
      const source = sourceContext();
      if (!source || recordId(input.branchId) !== active.branchId || recordId(input.terminalId) !== active.terminalId) return null;
      const assertSource = sourceGuard(source);
      const actor = session.identity(), epoch = session.epoch();
      const authorId = actor?.source === "pos" && (!actor.branchId || recordId(actor.branchId) === active.branchId)
        ? recordId(actor.authorId) || null : null;
      const assertCurrent = () => {
        assertSource();
        const current = session.identity();
        if (session.epoch() !== epoch || current?.authorId !== actor?.authorId || current?.canonicalSubject !== actor?.canonicalSubject)
          fail("ESTOCK_HISTORY_CONTEXT_CHANGED");
      };
      const refundAuthor = input.kind === "refund" ? input.refundStockAuthor : null;
      const protectedRefund = refundAuthor?.action === "REFUND" && refundAuthor.operationId === input.operationId &&
        refundAuthor.projectOrigin === active.projectOrigin && refundAuthor.terminalId === active.terminalId &&
        refundAuthor.branchId === active.branchId && refundAuthor.authorId === authorId && refundAuthor.subject === actor?.canonicalSubject;
      const groupedCash = input.kind === "sale" && input.groupedCashOrigin === true;
      const financialSale = input.kind === "sale" && input.financialSaleOrigin === true && !groupedCash;
      const directAction = groupedCash || financialSale ? "SALE" : protectedRefund ? "REFUND" : null;
      const action = directAction ?? supportedAction(input.kind, operations);
      const prepared = authorId ? await prepareAuthor(action, tx) : null;
      const author = !protectedRefund || prepared?.keyId === refundAuthor.keyId ? prepared : null;
      assertCurrent();
      return { key: source.fingerprint, branchId: active.branchId, terminalId: active.terminalId, actorId: authorId,
        clockState: "unverified", assertCurrent, author, writerKnown: Boolean(action) && (!protectedRefund || Boolean(author)),
        ...(financialSale ? { verifyFinancialSale: sale => matchesFinalizedSale(sale, input.operationId, author) } : {}),
        requireSourceManifests: directAction === null };
    },
  }) : null;
  let currentUploader;
  function scopedUploader(branchId, terminalId) {
    if (!active || recordId(branchId) !== active.branchId || recordId(terminalId) !== active.terminalId) return null;
    const source = sourceContext();
    if (!source) return null;
    if (currentUploader?.source.pool === source.pool && currentUploader.source.fingerprint === source.fingerprint)
      return currentUploader.uploader;
    const assertCurrent = sourceGuard(source);
    const outbox = new StockHistoryOutbox(manager, { assertCurrent, expectedDatabaseGuid: active.databaseGuid });
    const uploader = new StockHistoryUploader({ outbox, cloud, assertCurrent });
    currentUploader = { source, uploader };
    return uploader;
  }

  const pendingSourceAcks = new WeakMap();
  const routeUnavailable = () => ({ held: { code: "ESTOCK_HISTORY_ROUTE_UNAVAILABLE", fresh: false,
    message: "Stock history is outside the verified pilot connection. Saved evidence remains pending." } });
  const uploader = {
    accepts: aggregate => aggregate?.changes?.some(change => change.entity_type === table) === true,
    async prepareBusiness(operationId, branchId, terminalId, batchId) {
      const route = scopedUploader(branchId, terminalId);
      const batch = await route?.prepareBusiness(operationId, branchId, terminalId, batchId);
      if (batch) pendingSourceAcks.set(batch, route);
      return batch ?? null;
    },
    async acknowledgeBusiness(batch, response) {
      const route = pendingSourceAcks.get(batch);
      if (!route) return;
      pendingSourceAcks.delete(batch);
      await route.acknowledgeBusiness(batch, response);
    },
    async reviewHeldCount(remaining, branchId, terminalId) {
      return await scopedUploader(branchId, terminalId)?.reviewHeldCount(remaining, branchId, terminalId) ?? 0;
    },
    async upload(aggregate, branchId, terminalId) {
      if (!this.accepts(aggregate) || aggregate.originals || aggregate.changes.some(change => change.entity_type !== table))
        fail("ESTOCK_HISTORY_ACK_UNCONFIRMED");
      const route = scopedUploader(branchId, terminalId);
      if (!route) return routeUnavailable();
      try { return await route.upload(aggregate, branchId, terminalId); }
      catch (error) {
        if (error?.code === "ESTOCK_HISTORY_SCHEMA_UNAVAILABLE" || error?.code === "ESTOCK_HISTORY_CONTEXT_CHANGED")
          return routeUnavailable();
        throw error;
      }
    },
  };

  const frontier = active ? createStockCoverageFrontierRuntime({
    manager, keys, session, terminal, branch, project, cloud, expectedDatabaseGuid: active.databaseGuid,
    context: () => sourceContext()?.fingerprint,
    stocktakeBackend,
  }) : null;
  const downloader = active ? createStockHistoryDownloader({
    ...createStockHistoryInstaller(manager, active.databaseGuid), request: input => cloud.downloadStockHistory(input),
  }) : null;
  let downloading = null;
  let preopeningScope = null;
  let openingAttempt = null;
  const sameSource = (a, b) => Boolean(a && b && a.pool === b.pool && a.fingerprint === b.fingerprint);

  // Discover the scope on the existing post-sync download lane, outside the
  // trading lease. The stock observation still runs under that lease.
  async function refreshPreopeningScope(branchId) {
    if (!allowPreopening || !session.hasPosAuthority()) return;
    const source = operationsSource();
    if (!source || source.branchId !== branchId) return;
    if (!sameSource(preopeningScope?.source, source))
      preopeningScope = { source, checkAfter: 0, approvedUntil: 0, observer: null };
    const state = preopeningScope;
    if (performance.now() < state.checkAfter) return state;
    state.checkAfter = performance.now() + 30000;
    state.approvedUntil = 0;
    const approved = await cloud.stockPreopeningScope({
      branchId, terminalId: recordId(source.terminal.tokenId), ...(!active ? { discoverLocation: true } : {}),
    });
    if (preopeningScope !== state || !session.hasPosAuthority() || !sameSource(source, operationsSource())) return;
    // A terminal configured to capture stock may participate in the opening
    // only for the same SQL database as its installed writer.
    const scope = active && approved?.databaseId !== active.databaseGuid ? null : approved;
    state.checkAfter = performance.now() + 300000;
    state.approvedUntil = scope ? state.checkAfter : 0;
    state.automaticRollout = scope?.automaticRollout === true;
    state.coordinatedRollout = scope?.coordinatedRollout === true;
    state.rolloutCoordinator = scope?.rolloutCoordinator === true;
    const observationOnly = scope?.observationOnly === true;
    if (scope?.databaseId !== state.databaseId || observationOnly !== state.observationOnly) {
      state.databaseId = scope?.databaseId;
      state.observationOnly = observationOnly;
      state.openingComplete = false;
      state.localOpeningPresent = false;
      state.downloader = !downloader && scope ? createStockHistoryDownloader({
        ...createStockHistoryInstaller(manager, scope.databaseId), request: input => cloud.downloadStockHistory(input),
      }) : null;
      state.observer = scope && createStockCoverageFrontierRuntime({
        manager, keys, session, terminal, branch, project, cloud,
        context: () => operationsSource()?.fingerprint,
        expectedDatabaseGuid: scope.databaseId,
        stocktakeBackend: observationOnly ? null : stocktakeBackend,
        preopening: true,
      });
    }
    return state;
  }

  async function observeBeforeOpening(branchId, assertLease) {
    const state = preopeningScope;
    if (!state?.observer || state.openingComplete || state.localOpeningPresent || state.source.branchId !== branchId) return;
    const stillCurrent = () => assertLease() === true && session.hasPosAuthority() && preopeningScope === state &&
      performance.now() < state.approvedUntil && sameSource(state.source, operationsSource());
    if (!stillCurrent()) return;
    const result = await state.observer.run({ assertLease: stillCurrent });
    if (!stillCurrent()) return;
    if (result?.reason === "OPENING_ALREADY_PRESENT") {
      state.localOpeningPresent = true;
      return;
    }
    return result;
  }

  async function resumeConfiguredOpening(branchId, runInstall, assertCurrent) {
    const state = await refreshPreopeningScope(branchId);
    const databaseId = state?.databaseId ?? active?.databaseGuid;
    if (!databaseId) return;
    const { hasVerifiedOpening } = createStockHistoryInstaller(manager, databaseId);
    const retained = () => {
      if (state) state.localOpeningPresent = true;
      return { state: "retained", reason: "HOSTED_OPENING_NOT_EXPORTED" };
    };
    if (await hasVerifiedOpening(branchId, assertCurrent)) return retained();
    if (!state?.automaticRollout || !state.observer?.stocktake || state.openingComplete || state.localOpeningPresent || openingAttempt ||
        !session.hasLevel("admin") || performance.now() < (state.nextOpeningAttempt ?? 0)) return;
    const epoch = session.epoch();
    state.nextOpeningAttempt = performance.now() + 30_000;
    openingAttempt = runInstall(async assertLease => {
      const current = () => assertLease() === true && session.epoch() === epoch && session.hasLevel("admin") &&
        preopeningScope === state && performance.now() < state.approvedUntil && sameSource(state.source, operationsSource());
      if (!current()) return;
      const guard = () => {
        assertCurrent();
        if (!current()) fail("ESTOCK_HISTORY_CONTEXT_CHANGED");
      };
      if (await hasVerifiedOpening(branchId, guard)) return retained();
      // A missing export is not proof of absence. The existing hosted
      // rollout transaction still decides eligibility and recovers its receipt.
      guard();
      return state.observer.stocktake.finishOpening({ assertLease: current,
        coordinated: state.coordinatedRollout, coordinator: state.rolloutCoordinator });
    });
    try {
      const result = await openingAttempt;
      if (result?.state === "retained") return result;
      if (result?.state === "verified") state.openingComplete = true;
      else if (result?.reason === "ROLLOUT_WINDOW_CLOSED" || result?.reason === "ROLLOUT_LEASE_ENDED")
        state.nextOpeningAttempt = performance.now() + 300_000;
    } finally { openingAttempt = null; }
  }

  async function releasePublishedOpening(manifest, scope, runInstall, assertCurrent) {
    const [openingId, , , , , , , , rawWatermarks] = manifest.baseline;
    const evidence = JSON.parse(rawWatermarks);
    if (evidence.kind !== "fenced_rollout_snapshot" || evidence.projectOrigin !== scope.projectOrigin ||
        !Array.isArray(evidence.proofs)) return;
    const proof = evidence.proofs.find(item => item?.terminalId === scope.terminalId);
    if (!proof || identifier(proof.fenceGeneration, true) !== proof.fenceGeneration) return;
    const state = await refreshPreopeningScope(scope.branchId);
    if (!state?.observer?.stocktake || state.databaseId !== proof.databaseId || state.openingComplete) return;
    await runInstall(async assertLease => {
      function current() {
        assertCurrent();
        return assertLease() === true && session.hasLevel("admin") && preopeningScope === state &&
          performance.now() < state.approvedUntil && sameSource(state.source, operationsSource());
      }
      if (!current()) return;
      // The exact existing release receipt can remove a retained fence.
      // This path never calls the endpoint that can start a new rollout.
      await state.observer.stocktake.release({ assertLease: current, stocktakeId: openingId, fenceGeneration: proof.fenceGeneration });
      if (current()) state.openingComplete = true;
    });
  }

  return Object.freeze({
    capture, uploader,
    async stocktake(action, request) {
      if (!session.hasLevel("admin")) fail("ESTOCK_STOCKTAKE_UNAVAILABLE");
      if (frontier?.stocktake && sourceContext()) {
        if (action === "opening-absence") return frontier.stocktake.openingAbsence(request);
        if (action === "enroll") return frontier.stocktake.enroll(request);
        if (action === "approve-financial") return frontier.stocktake.approveFinancial(request);
        if (action === "arm") return frontier.stocktake.arm(request);
        if (action === "prove") return frontier.stocktake.prove(request);
        if (action === "release") return frontier.stocktake.release(request);
        fail("ESTOCK_STOCKTAKE_INVALID");
      }
      const state = preopeningScope;
      const existing = state?.observer?.stocktake;
      if (!existing || performance.now() >= state.approvedUntil || !sameSource(state.source, operationsSource()))
        fail("ESTOCK_STOCKTAKE_UNAVAILABLE");
      if (action === "opening-absence") return existing.openingAbsence(request);
      if (action === "arm") return existing.arm(request);
      if (action === "prove") return existing.prove(request);
      if (action === "release") return existing.release(request);
      fail("ESTOCK_STOCKTAKE_INVALID");
    },
    async captureReady({ pool, branchId, terminalId, authorId }) {
      const source = sourceContext();
      if (!source || source.pool !== pool || active.branchId !== recordId(branchId) || active.terminalId !== recordId(terminalId) ||
          recordId(session.identity()?.authorId) !== recordId(authorId)) return false;
      const assertCurrent = sourceGuard(source);
      const store = new StockHistoryStore(manager, { assertCurrent, expectedDatabaseGuid: active.databaseGuid });
      if (!(await store.capability(pool)).available) return false;
      const author = await prepareAuthor("RECEIVE");
      assertCurrent();
      return Boolean(author);
    },
    async observe({ branchId, assertLease }) {
      if (!session.hasPosAuthority() || assertLease() !== true) return;
      if (!frontier) return observeBeforeOpening(branchId, assertLease);
      if (active.branchId !== branchId) return;
      const source = sourceContext();
      if (!source) return;
      // The normal frontier requires an installed verified opening. A till
      // already configured to capture movements needs the separate first
      // opening proof until that opening exists.
      const openingProof = await observeBeforeOpening(branchId, assertLease);
      if (openingProof) return openingProof;
      if (assertLease() !== true || !session.hasPosAuthority() || !sameSource(source, sourceContext())) return;
      const store = new StockHistoryStore(manager, { assertCurrent: sourceGuard(source), expectedDatabaseGuid: active.databaseGuid });
      if (!(await store.capability(source.pool)).available) return;
      return frontier.run({ assertLease: () => assertLease() === true && sourceContext()?.fingerprint === source.fingerprint });
    },
    download({ branchId, runInstall }) {
      if ((active && active.branchId !== branchId) || downloading || !session.hasPosAuthority()) return;
      const epoch = session.epoch();
      downloading = (async () => {
        const observed = downloader ? null : await refreshPreopeningScope(branchId);
        const reader = downloader ?? observed?.downloader;
        const source = downloader ? sourceContext() : observed?.source;
        if (!reader || !source) return;
        const guard = () => {
          if (downloader) sourceGuard(source)();
          else if (preopeningScope !== observed || observed.downloader !== reader ||
              performance.now() >= observed.approvedUntil || !sameSource(source, operationsSource()))
            fail("ESTOCK_HISTORY_CONTEXT_CHANGED");
          if (session.epoch() !== epoch || !session.hasPosAuthority()) fail("ESTOCK_HISTORY_CONTEXT_CHANGED");
        };
        const scope = { branchId, terminalId: recordId(source.terminal.tokenId), projectOrigin: source.project.projectOrigin };
        return reader(scope, guard, work => runInstall(assertLease => work(() => {
          guard();
          if (assertLease() !== true) fail("ESTOCK_HISTORY_CONTEXT_CHANGED");
        })), {
          onMissing: async () => {
            if (observed?.observationOnly || !session.hasLevel("admin")) return;
            try { return await resumeConfiguredOpening(branchId, runInstall, guard); }
            catch (error) {
              if (error?.code !== "ESTOCK_STOCKTAKE_FENCE_UNAVAILABLE") throw error;
            }
          },
          onPublished: async manifest => {
            if (observed?.observationOnly || !session.hasLevel("admin")) return;
            try { await releasePublishedOpening(manifest, scope, runInstall, guard); }
            catch (error) {
              if (!["ESTOCK_STOCKTAKE_FENCE_UNAVAILABLE", "ESTOCK_STOCKTAKE_FENCE_CLOSED",
                "STOCK_CUTOVER_LEASE_CLOSED"].includes(error?.code)) throw error;
            }
          },
        });
      })().finally(() => { downloading = null; });
      return downloading;
    },
  });
}

module.exports = { installedStockHistoryEnrollment, createStockHistoryRuntime };
