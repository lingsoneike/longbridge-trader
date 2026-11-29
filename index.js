// Longbridge trading assistant for DeepSeek Harness.
// Quotes, portfolio, paper trading and (explicitly gated) live orders through the
// official Longbridge OpenAPI. Default mode is a local simulation.
import { randomUUID } from 'node:crypto'
import { loadSdk, getContexts, resolveCredentials, explainError, tokenAudience, readCredentialsFile } from './lib/sdk.js'
import {
  num,
  money,
  price,
  signed,
  pct,
  qty,
  ts,
  table,
  audit,
  auditStrict,
  defaultAuditFile,
  defaultPaperFile,
  defaultEvidenceFile,
  defaultForecastsFile,
  defaultStateFile,
  defaultBacktestFile,
  defaultPipelinesFile,
  defaultLearningFile,
  defaultCrewsFile,
  readAudit,
  auditHealth,
  truncateList,
  truncationNote,
  MAX_TOOL_BYTES,
} from './lib/format.js'
import { filterOrderRows, filterQuoteRows, positionsTable } from './lib/rows.js'
import { isOurLiveOrder, liveIntentFor, orphanLiveIntents } from './lib/live-intent-view.js'
import { cancelShape, releaseUnfilledNotional } from './lib/order-shape.js'
import { pendingCommitments as collectPendingCommitments, pendingTicketsForPipeline as collectPendingTickets } from './lib/pending-commitments.js'
import { createPoolQuotaHint } from './lib/pool-quota.js'
import { evidenceCountLine, evidenceTableRows, selectEvidence, strongestTier } from './lib/evidence-view.js'
import { createPerformanceReport } from './lib/performance-report.js'
import { createOutlookReport } from './lib/outlook-report.js'
import { createLearningReport } from './lib/learning-report.js'
import { pendingTicketsFor as collectPendingTicketsFor } from './lib/pending-tickets.js'
import { prospectiveNotionalOf } from './lib/order-notional.js'
import { pipelineTimeline as buildPipelineTimeline } from './lib/pipeline-timeline.js'
import { crewsView, ticketsView } from './lib/panel-rows.js'
import { pipelineView as buildPipelineView } from './lib/pipeline-view.js'
import { poolAllowance as buildPoolAllowance, poolView as buildPoolView } from './lib/pool-view.js'
import { sourceLabel } from './lib/quote-source.js'
import { humanOnly, uiError } from './lib/ui-errors.js'
import { brokerStatusName } from './lib/broker-status.js'
import { liveFillSummary } from './lib/fill-summary.js'
import { clampLimit, confirmPhraseMatches } from './lib/tool-args.js'
import { poolLabelFor, pipelineLabel } from './lib/labels.js'
import { formatLiveOrderDetail, formatPaperOrderDetail } from './lib/order-format.js'
import { sessionFor } from './lib/session.js'
import { limitLine, usageLine } from './lib/limits-format.js'
import { quoteMap } from './lib/quote-map.js'
import { splitRefusal } from './lib/refusal.js'
import { ledgerStrengths, ledgerSummary } from './lib/ledger-view.js'
import { confidenceLines } from './lib/confidence-lines.js'
import { sizingLines } from './lib/sizing-lines.js'
import { proposalTradePlan } from './lib/trade-plan.js'
import { isRiskReducing } from './lib/risk-reduction.js'
import { watchdogSymbols as collectWatchdogSymbols } from './lib/watchdog-symbols.js'
import { FEED_SOURCE, fetchPublicQuotes, quoteAgeMs } from './lib/feed.js'

// Line separator kept as a constant so multi-line tool output stays readable
// without escape-heavy literals all over the file.
const NL = String.fromCharCode(10)
import { PaperLedger, currencyOf, SHORT_MARGIN_RATIO } from './lib/paper.js'
import { validateOrder, describeOrder, marketOf, currencyOfSymbol, limitFor } from './lib/risk.js'
// Kelly / payoff-math cross-check. Pure functions: they never place or size an
// order by themselves; lb_propose only uses them to flag a size that is out of
// line with the stated edge.
import { sizingCheck } from './lib/quant.js'
import {
  createTicket,
  reviewTicket,
  consumeTicket,
  getTicket,
  listTickets,
  ticketSummary,
  formatConfidence,
  releaseTicket,
  expireOpenTickets,
  ticketModeMismatch,
  confirmMatches,
  confirmCodeFor,
  hashNonce,
  markTicketUnconfirmed,
} from './lib/tickets.js'
import { ticketStateToken } from './lib/ticket-state.js'
import { createIdempotency } from './lib/idempotency.js'
import { cashCheck, describeCashCheck } from './lib/cash-check.js'
import { createAuditLedger } from './lib/audit.js'
import {
  POOL_IDS,
  POOL_LABEL,
  MAX_STEP,
  MIN_WEIGHT,
  MAX_WEIGHT,
  MAX_WEIGHT_CHANGES_PER_DAY,
  allocate,
  availableFor,
  availableInCurrency,
  checkDirectives,
  loadPools,
  localDay,
  openPositionsIn,
  savePools,
} from './lib/pools.js'
import { describeFx, equityInBase } from './lib/fx.js'
import { describeFillLimits } from './lib/fill-model.js'
import {
  WATCHDOG_FAILURE_THRESHOLD,
  describeScheduler,
  describeWatchdog,
  normalizeWatchdog,
  nextRunState,
  planGuardActions,
} from './lib/watchdog.js'
import { reconcileGateRefusal } from './lib/reconcile.js'
import { describePreTrade, preTradeCheck, preTradeMessage } from './lib/pre-trade.js'
import { createProposalGate } from './lib/proposal-gate.js'
import { createWatchdogBlock } from './lib/watchdog-block.js'
import { brokerExposure, describeExposure, exposureGate } from './lib/exposure.js'
import { modeState, transition } from './lib/mode.js'
import {
  MIN_CONFIDENCE,
  TARGET_CONFIDENCE,
  addEvidence,
  addVerifiedEvidence,
  aggregate,
  dropEvidence,
  hostOf,
  loadEvidence,
  resolveConfidence,
  saveEvidence,
  scoreEvidence,
  capFromSnapshot,
  scopeCounts,
  resolveIds,
} from './lib/evidence.js'
import { normalizeConfig, initialCashSetting } from './lib/config.js'
import { tool, TEXT_OUTPUT, enumName, withTimeout, isNetworkError, setToolAudit } from './lib/tooling.js'
import { createBurnJournal } from './lib/burn-journal.js'
import { createUsage } from './lib/usage.js'
import { TOOL_CATALOG, visibleToolNames, paperOnlyRefusal } from './lib/tool-catalog.js'
import { saveOrThrow, stateSnapshot, restoreSnapshot, commitPanelState } from './lib/persistence.js'
import {
  confidenceAudit,
  createForecast,
  forecastStats,
  loadForecasts,
  saveForecasts,
  settleForecast,
} from './lib/outlook.js'
import { performanceOf, calibrationFromTrades, pipelineLedger } from './lib/perf.js'
import { sealCredentials, readPlainCredentials, quarantinePlainFile, isVaultAvailable } from './lib/vault.js'
import {
  CLI_SOURCE,
  cliKlineHistory,
  cliKlines,
  cliQuotes,
  findCli,
  cliCheck,
  cliPositions,
  cliAssets,
  cliStatic,
  cliOrderPreview,
  cliOrderExecute,
} from './lib/cli.js'
import { loadState, saveState } from './lib/state.js'
import {
  isPendingOrderStatus,
  newLiveIntent,
  orderStatusName,
  pruneLiveIntents,
  upsertLiveIntent,
} from './lib/live-journal.js'
import { credentialsHint } from './lib/credentials-hint.js'
import { matchUnresolvedIntents, isUnresolvedIntent } from './lib/live-sync.js'
import { marketClock, marketOfCurrency, normalizeMarket, sessionState, tradingDayKey, boardLot, describeSession } from './lib/market.js'
import { estimateFees } from './lib/costs.js'
import { guardScanDetailed, rebalancePlan, describeGuardRow, GUARD_REASONS } from './lib/guard.js'
import { evaluateProtections } from './lib/protections.js'
import { scopedTradePerf, tradeDeltaOf } from './lib/confidence-trade.js'
import { createConfidenceFor } from './lib/confidence-eval.js'
import { createMarketPriceOf } from './lib/market-price.js'
import { buildBrokerRemark, liveIntentMarker } from './lib/broker-remark.js'
import { pollOrderDetail } from './lib/order-tracking.js'
import { createCachedFetcher } from './lib/broker-cache.js'
import {
  channelPositions,
  countOpenHoldings,
  selectBuyingPower,
  sumHeldQuantity,
} from './lib/broker-holdings.js'
import { priceLivePositions } from './lib/position-pricing.js'
import { createLiveAccountReader } from './lib/live-account.js'
import { createBrokerViews } from './lib/broker-views.js'
import { paperOrderRow, paperRestingRow } from './lib/paper-orders.js'
import { marketSessions } from './lib/market-sessions.js'
import { learningView } from './lib/learning-view.js'
import { limitsView } from './lib/limits-view.js'
import { fxView } from './lib/fx-view.js'
import { guardView } from './lib/guard-view.js'
import { modeSwitchRefusal } from './lib/mode-switch.js'
import { guardEmptyMessage, guardSkippedLines, guardThresholds, maxHoldDaysOf } from './lib/guard-params.js'
import { rebalanceRows, rebalanceTitle } from './lib/rebalance-view.js'
import { createQuoteFeed } from './lib/quote-feed.js'
import { createSymbolNames } from './lib/symbol-names.js'
import { pickPanelAction } from './lib/panel-actions.js'
import { exposureBlock as buildExposureBlock, exposureBudgets } from './lib/exposure-view.js'
import { reconcileStep } from './lib/snapshot-reconcile.js'
import { buyingPowerRefusal, submitPayload } from './lib/live-submit.js'
import { resetPaperCounters } from './lib/paper-limits-reset.js'
import { commitMode } from './lib/mode-commit.js'
import { allocateClaimed, allocateInput } from './lib/allocate-input.js'
import { localAccountView } from './lib/account-view.js'
import { performancePanelView } from './lib/performance-panel.js'
import { poolsPanelView } from './lib/pools-panel-view.js'
import { pendingSummary, pipelineDecisionRows, pipelinePositionRows, pipelineRestingRows } from './lib/pipeline-detail-parts.js'
import { pipelinePatch, pipelineLimitWarning } from './lib/pipeline-patch.js'
import { pipelineDeleteRefusal } from './lib/pipeline-delete.js'
import { positionCloseTarget, positionCloseSessionRefusal } from './lib/position-close.js'
import { cancelTarget, brokerCancelMessage } from './lib/panel-cancel.js'
import { basePriceChoice, settlePriceChoice, forecastBaseLine, settleSkewNote } from './lib/forecast-pricing.js'
import { evidenceSummary, forecastSummary, settingsView } from './lib/panel-summaries.js'
import { classifySubmitError, isUnknownSubmitOutcome } from './lib/live-outcome.js'
import {
  closedTradesFromOrders,
  entryLocks,
  lockReason,
  protectionBlock,
  protectionRules,
  protectionStatus,
} from './lib/protection-view.js'
import { capabilitiesFor } from './lib/capabilities.js'
import { brokerGuardRows } from './lib/broker-guard.js'
import { brokerPerformanceFromOrders } from './lib/broker-perf.js'
import { brokerOrderRow as normalizeBrokerOrder, brokerStatusName as brokerStatusFrom, mergeBrokerOrders } from './lib/broker-orders.js'
import { runBacktest, RULE_IDS, loadBacktests, saveBacktest } from './lib/backtest.js'
import { exportTickets } from './lib/tickets.js'
import { registerApiRoutes } from './lib/server.js'
import {
  BRIER_MARGIN,
  DEFAULT_MODEL,
  MAX_L1_DRIFT,
  MAX_SAMPLES,
  MIN_HOLDOUT,
  MIN_SAMPLES,
  appendSample,
  applyModel,
  cloneModel,
  describeModel,
  evaluateLearning,
  fitSamples,
  loadLearning,
  modelDiff,
  normalizeSample,
  saveLearning,
  sampleFromForecast,
  revertModel,
} from './lib/learning.js'
import {
  CREW_ROLES,
  closeCrew,
  deleteCrew,
  crewBrief,
  crewById,
  crewForPipeline,
  crewByToken,
  crewScope,
  defaultCrews,
  loadCrews,
  openCrew,
  rotateCrew,
  saveCrews,
} from './lib/crews.js'
import {
  DEFAULT_CAPS,
  KINDS,
  KIND_LABEL,
  MARKETS,
  MAX_SYMBOLS,
  RISK_LEVELS,
  RISK_LABEL,
  capsByPool,
  capsText,
  checkPipeline,
  capitalText,
  createPipeline,
  deriveCaps,
  describeChange,
  describeDirection,
  loadPipelines,
  normalizeCurrency,
  pipelineById,
  pipelineExposure,
  pipelinesOf,
  recentDecisions,
  removePipeline,
  savePipelines,
  setPipelineEnabled,
  updatePipeline,
} from './lib/pipelines.js'

// The panel is mounted on the host's web server and admits requests through the
// host connection. Declaring them makes Cordis apply this plugin only once both
// services exist; `ctx.get()` alone raced the web server and left a permanent 404.
export const inject = ['tools', 'webServer', 'connection']

const PERIODS = {
  day: 14,
  week: 15,
  month: 16,
  min1: 1,
  min5: 4,
  min15: 6,
  min30: 8,
  min60: 10,
  min120: 11,
}



export function apply(ctx, config) {
  const settings = normalizeConfig(config)
  // One clock for market-session checks; tests can pin it via config.testNow.
  const sessionNow = () => (Number.isFinite(settings.testNow) ? settings.testNow : Date.now())
  // Paper-only is a restriction, never a permission: config or the environment
  // can turn it on, and nothing can turn it back off at runtime.
  const paperOnly = settings.paperOnly || process.env.LONGBRIDGE_TRADER_PAPER_ONLY === '1'
  // Registered tool names follow the exposure setting. Hidden tools are simply
  // absent from the surface; a half-alive stub would still tell the model the
  // tool exists and invite retries that can only fail.
  const visibleTools = visibleToolNames(settings.toolExposure, settings.toolsets)
  const hiddenToolCount = TOOL_CATALOG.length - visibleTools.size
  const seedCash =
    settings.paperInitialCash && typeof settings.paperInitialCash === 'object'
      ? settings.paperInitialCash
      : { HKD: settings.paperInitialCash }
  const paper = new PaperLedger(settings.paperFile || defaultPaperFile(), seedCash)
  const loadedPools = loadPools(settings.poolsFile)
  let pools = loadedPools.state
  const loadedEvidence = loadEvidence(settings.evidenceFile || defaultEvidenceFile())
  let evidenceState = loadedEvidence.state
  const loadedForecasts = loadForecasts(settings.forecastsFile || defaultForecastsFile())
  let forecastsState = loadedForecasts.state

  // Tickets, the signing key and today's counters survive a restart. Without
  // this a crash silently re-arms the daily order cap and voids approved tickets.
  const stateFile = settings.stateFile || defaultStateFile()
  const loadedState = loadState(stateFile)
  const persisted = loadedState.state
  const stateNotes = [...loadedState.notes]
  // Pipelines: named sub-budgets inside a pool. They are their own file so a
  // corrupted pipeline list cannot take tickets or the paper ledger with it.
  const pipelineFile = settings.pipelinesFile || defaultPipelinesFile()
  const loadedPipelines = loadPipelines(pipelineFile)
  const pipelines = loadedPipelines.state
  stateNotes.push(...loadedPipelines.notes)
  // Crews: one agent team per pipeline. The token is what keeps two teams in
  // the same conversation from touching each other's book.
  const crewFile = settings.crewsFile || defaultCrewsFile()
  const loadedCrews = loadCrews(crewFile)
  const crews = loadedCrews.state
  stateNotes.push(...(loadedCrews.notes || []))
  const activeCrews = (crews?.items || []).filter((crew) => crew && crew.enabled !== false)
  if (activeCrews.length) {
    const names = activeCrews.map((crew) => crew.pipeline).slice(0, 3).join('、')
    stateNotes.push(
      `团队管控：${activeCrews.length} 条管线开着团队（${names}${activeCrews.length > 3 ? ' 等' : ''}），这些管线下单必须带对应管线的 crew 凭证。`,
    )
  }
  // The UI flips this at runtime. Writing the config instead would restart the
  // plugin and void every in-flight ticket, so the mode lives in state.json.
  //
  // But config must still be able to demote: if the operator edits mode back to
  // paper, a stale `live` in state.json must not resurrect real trading after a
  // restart. Config paper wins; config live lets the panel's choice decide.
  let mode = settings.mode === 'paper'
    ? 'paper'
    : settings.mode === 'broker-paper'
      ? 'broker-paper'
      : ['live', 'broker-paper', 'paper'].includes(persisted.mode)
        ? persisted.mode
        : settings.mode
  // One place decides the capability set: PAPER and BROKER_PAPER have no money
  // or count caps, LIVE enforces every cap. Call sites ask `limitsEnforced`,
  // not `mode`, so a new venue cannot silently inherit the wrong limits.
  function currentState() {
    return modeState(mode)
  }
  function limitsEnforced() {
    return currentState().limits
  }
  if (persisted.mode && persisted.mode !== settings.mode) {
    const reason = settings.mode === 'paper'
      ? '配置要求模拟盘，已忽略 state.json 的券商模式记录'
      : `按 state.json 恢复为 ${mode === 'live' ? '实盘' : mode === 'broker-paper' ? '长桥模拟盘' : '插件模拟盘'}`
    stateNotes.push(`${reason}（配置里写的是 ${settings.mode}）。`)
  }
  // Tools snapshot the mode once per call. This helper exists because
  // `const mode = mode === 'live' ...` would be a self-reference (TDZ).
  function effectiveMode() {
    return mode === 'live' ? 'live' : mode === 'broker-paper' ? 'broker-paper' : 'paper'
  }
  // Duplicate-order fingerprints are short-lived (2 minutes) but survive a restart:
  // otherwise a crash between proposal and execution re-opens the double-submit
  // window that the fingerprint exists to close.
  const recentOrders = Array.isArray(persisted.recentOrders)
    ? persisted.recentOrders
        .filter((row) => row && typeof row.fingerprint === 'string' && Number.isFinite(Number(row.at)))
        .slice(-200)
    : []
  function reducesRisk(order, opts = {}) {
    return isRiskReducing(order, {
      mode: opts.mode || effectiveMode(),
      liveHeld: opts.liveHeld,
      paperHeld: paper.state.positions?.[order?.symbol]?.quantity,
      allowShort: settings.allowShort,
    })
  }



  // Durable "this ticket is spent" journal. state.json is the normal record, but a
  // disk failure right after consume/PRICE_DRIFT used to leave the approved ticket
  // armed on disk; a restart could then execute it a second time. The journal is a
  // separate append so it survives even when the JSON state cannot be written.
  const burnJournal = createBurnJournal(`${stateFile}.burned`)
  // ---- Watchdog protections ------------------------------------------------
  // Entry locks are derived from the paper book's realised closes and a coarse
  // equity curve the watchdog appends to state.json. Evaluating is pure; this
  // wrapper only loads the persisted lock list and stores the surviving locks.
  function protectionsState() {
    if (!persisted.protections || typeof persisted.protections !== 'object') {
      persisted.protections = { active: [], lastCloseAt: {}, equityCurve: [] }
    }
    const state = persisted.protections
    if (!Array.isArray(state.active)) state.active = []
    if (!state.lastCloseAt || typeof state.lastCloseAt !== 'object') state.lastCloseAt = {}
    if (!Array.isArray(state.equityCurve)) state.equityCurve = []
    return state
  }

  function protectionClosedTrades() {
    return closedTradesFromOrders(paper.state?.orders)
  }

  /** @returns {{active:Array<object>, state:object}} locks that block new entries now. */
  function protectionSnapshot(now = Date.now()) {
    const state = protectionsState()
    const result = evaluateProtections({
      now,
      closedTrades: protectionClosedTrades(),
      equityCurve: state.equityCurve,
      config: settings.watchdog.protections,
      state,
    })
    const before = JSON.stringify(state.active)
    const priorKeys = new Set(state.active.map((lock) => `${lock.scope}:${lock.code}`))
    state.active = result.nextState.active
    if (JSON.stringify(state.active) !== before) {
      persistState()
      for (const lock of state.active) {
        if (priorKeys.has(`${lock.scope}:${lock.code}`)) continue
        audit(auditFile, {
          event: 'protection.open',
          scope: lock.scope,
          code: lock.code,
          reason: lock.reason,
          until: new Date(lock.until).toISOString(),
        })
      }
    }
    return { active: result.active, state }
  }

  function entryProtections(symbol) {
    const { active } = protectionSnapshot()
    return entryLocks(active, symbol)
  }

  function persistState() {
    persisted.recentOrders = recentOrders.slice(-200)
    return saveState(stateFile, persisted)
  }

  // The local paper book keeps its own counters: a sandbox order must not eat the
  // broker's daily cap, and resetting the sandbox must not refill a live day.
  const usage = createUsage({
    persisted,
    settings,
    persistState,
    venueOf: () => (mode === 'paper' ? 'paper' : 'broker'),
  })
  const {
    dailyFor,
    dailyUsage,
    bumpDaily,
    dailyCount,
    unbumpDaily,
    dailyNotionalToday,
    pipelineDailyOf,
    bumpPipelineDaily,
    unbumpPipelineDaily,
  } = usage

  function persistPipelines() {
    return savePipelines(pipelineFile, pipelines)
  }

  function persistCrews() {
    return saveCrews(crewFile, crews)
  }

  function pipelineCrew(pipelineId) {
    return crewForPipeline(crews, pipelineId)
  }

  /** Case-insensitive token check that never treats an id or a prefix as a credential. */
  function crewByExactToken(token) {
    const raw = String(token || '').trim().toUpperCase()
    if (!raw) return null
    return crewByToken(crews, raw)
  }

  /**
   * Scope for a record that can belong to one pipeline (evidence, forecasts).
   * A crew token pins the pipeline; otherwise an explicit id must exist; no
   * reference at all means account-level — visible to, and countable by, every
   * pipeline.
   */
  function scopePipeline(raw, crewToken) {
    const token = String(crewToken || '').trim()
    if (token) {
      const scoped = crewScope(crews, { token })
      if (!scoped.ok) throw new Error(`[${scoped.code}] ${scoped.message}`)
      return scoped.pipeline
    }
    const id = String(raw || '').trim().toUpperCase()
    if (!id) return null
    const pipeline = pipelineById(pipelines, id)
    if (!pipeline) {
      throw new Error(`[PIPELINE_UNKNOWN] 没有管线 ${id}；不填 pipeline 就记为全账户级（所有管线都能用）。`)
    }
    return pipeline.id
  }

  /** Marking a pipeline as crew-owned is what makes the token mandatory. */
  function setCrewRequired(pipeline, required) {
    if (!pipeline) return false
    if (Boolean(pipeline.crewRequired) === Boolean(required)) return true
    const before = Boolean(pipeline.crewRequired)
    pipeline.crewRequired = Boolean(required)
    pipeline.updatedAt = new Date().toISOString()
    // If the write fails the flag must not survive in memory: the next restart would
    // silently reverse the control (memory says true, disk says false).
    if (!persistPipelines()) {
      pipeline.crewRequired = before
      return false
    }
    return true
  }

  // Calibration state: the evidence model that turns a frozen evidence profile
  // into a confidence cap, plus every settled outcome used to refit it. It is a
  // separate file so a broken model can never take tickets down with it.
  const learningFile = settings.learningFile || defaultLearningFile()
  const loadedLearning = loadLearning(learningFile)
  const learning = loadedLearning.state
  stateNotes.push(...(loadedLearning.notes || []))

  function persistLearning() {
    return saveLearning(learningFile, learning)
  }

  function currentModel() {
    return learning.model || DEFAULT_MODEL
  }

  /** Freeze the evidence profile a decision was made on, for later re-scoring. */
  function evidenceSnapshotOf(agg) {
    return (agg?.used || []).slice(0, 6).map((item) => ({
      tier: item.tier,
      freshness: item.freshness,
      site: item.site,
      direction: item.direction,
      verified: item.verified === true,
    }))
  }

  /** Append one settled trade (a sell fill) to the calibration ledger. */
  function recordTradeSample(order) {
    const claimed = Number.isFinite(Number(order.heldConfidence))
      ? Number(order.heldConfidence)
      : Number(order.claimedConfidence)
    const snapshot = order.heldEvidenceSnapshot || order.evidenceSnapshot || []
    if (!Number.isFinite(Number(order.realizedPnl))) return null
    const sample = appendSample(learning, {
      at: new Date(order.filledAt || Date.now()).getTime(),
      source: 'trade',
      role: order.role,
      pipelineId: order.pipeline || null,
      symbol: order.symbol,
      claimed,
      snapshot,
      win: Number(order.realizedPnl) > 0,
      pnl: Number(order.realizedPnl),
      ref: order.id,
    })
    persistLearning()
    return sample
  }

  /** Pull in forecast outcomes that were settled but not yet sampled. */
  function recordForecastSamples() {
    const known = new Set(learning.samples.filter((s) => s.source === 'forecast').map((s) => s.ref))
    let added = 0
    for (const item of forecastsState.items || []) {
      if (!item.outcome || known.has(item.id)) continue
      const sample = sampleFromForecast(item)
      if (!sample) continue
      appendSample(learning, sample)
      added += 1
    }
    if (added) persistLearning()
    return added
  }

  function rememberOrder(order) {
    const now = Date.now()
    for (let i = recentOrders.length - 1; i >= 0; i -= 1) {
      if (now - recentOrders[i].at > 120000) recentOrders.splice(i, 1)
    }
    // Update the reservation made at proposal time instead of pushing a second row:
    // the dedupe window should start when the order was proposed, not when it filled.
    const existing = recentOrders.find((row) => row.fingerprint === order.fingerprint)
    if (existing) {
      existing.at = now
      if (order.ticketId) {
        // Never overwrite the original reservation's ticket: another proposal
        // with the same fingerprint must not brick a ticket that is already
        // approved. Keep every ticket id so the dedupe check can exempt the one
        // currently executing.
        const ids = Array.isArray(existing.ticketIds)
          ? existing.ticketIds
          : existing.ticketId
            ? [existing.ticketId]
            : []
        if (!ids.includes(order.ticketId)) ids.push(order.ticketId)
        existing.ticketIds = ids.slice(-20)
        existing.ticketId = existing.ticketId || order.ticketId
      }
      return
    }
    recentOrders.push({
      fingerprint: order.fingerprint,
      at: now,
      ...(order.ticketId ? { ticketId: order.ticketId, ticketIds: [order.ticketId] } : {}),
    })
  }
  /**
   * An open ticket for the very same order makes a second proposal pointless and
   * dangerous: the dedupe exemption that lets a ticket vouch for itself would let
   * both tickets vouch for each other, and both could execute. Name the open
   * ticket instead of minting a duplicate.
   */
  function openDuplicateTicket(order) {
    if (!order?.fingerprint) return null
    const now = Date.now()
    return (
      listTickets().find(
        (ticket) =>
          (ticket.status === 'proposed' || ticket.status === 'approved') &&
          now <= ticket.expiresAt &&
          ticket.fields?.fingerprint === order.fingerprint,
      ) || null
    )
  }

  const auditFile = settings.auditFile || defaultAuditFile()
  // Tool-call ledger: business audit() stays event-shaped; this one is call-shaped
  // so lb_status and the panel can answer "what just failed, how slowly".
  const auditLedger = createAuditLedger({ file: `${auditFile}.calls` })
  setToolAudit((entry) => auditLedger.record({ ...entry, mode }))
  const watchdogBlock = createWatchdogBlock({
    settings,
    describeScheduler,
    describeWatchdog,
    protectionBlock,
    protectionSnapshot,
    auditSummary: () => auditLedger.summary(),
  })
  // Remembers the last reconcile so an unchanged "unknown" is not audited every poll.
  let lastReconcile = { unknown: 0, at: 0 }
  // Startup gate: until one reconcile has actually run in a broker mode, opening
  // proposals stay closed. Paper mode has no broker rows to reconcile.
  let reconcileGate = { checked: false, unknown: 0, at: null }
  const idempotency = createIdempotency()

  /** Persist an intent before the broker call; returns false if state.json failed. */
  function rememberLiveIntent(intent) {
    persisted.liveOrders = pruneLiveIntents(upsertLiveIntent(persisted.liveOrders, intent))
    return persistState()
  }

  /** Backfill the broker id / final state on an intent that already exists. */
  function markLiveIntent(clientRequestId, patch) {
    persisted.liveOrders = pruneLiveIntents(
      upsertLiveIntent(persisted.liveOrders, {
        clientRequestId,
        ...patch,
      }),
    )
    return persistState()
  }

  /** Remember a broker order so lb_cancel_order can tell ours from everyone else's. */
  function rememberLiveOrder({ orderId, symbol, pipeline, clientRequestId, ticketId, venue }) {
    const id = String(orderId || '').trim()
    if (!id) return false
    const patch = {
      orderId: id,
      symbol: symbol || null,
      pipeline: pipeline || null,
      ticketId: ticketId || null,
      venue: venue === 'broker-paper' ? 'broker-paper' : 'live',
      state: 'accepted',
    }
    if (clientRequestId) patch.clientRequestId = String(clientRequestId)
    persisted.liveOrders = pruneLiveIntents(upsertLiveIntent(persisted.liveOrders, patch))
    return true
  }

  /** Reconcile intents whose submit result was unknown with today's broker orders.
   * OrderDetail does not expose clientRequestId, so the remark marker is the only
   * durable join key available to both sides. The join itself is pure and lives in
   * lib/live-sync.js; this wrapper only fetches and persists. */
  async function syncLiveIntents(trade, orders = null) {
    const liveOrders = persisted.liveOrders || []
    if (!liveOrders.some(isUnresolvedIntent)) return 0
    let rows = orders
    if (!rows) {
      try {
        rows = await withTimeout(trade.todayOrders({}), settings.quoteTimeoutMs, '对账今日订单')
      } catch {
        return 0
      }
    }
    const result = matchUnresolvedIntents(liveOrders, rows, { upsertLiveIntent })
    persisted.liveOrders = result.liveOrders
    if (result.changed) persistState()
    return result.changed
  }

  /**
   * An exit sell should not be throttled by the entry budget: refusing a stop
   * loss because "10 orders are used today" is the wrong failure direction.
   * Opening a short is still an entry and still counts.
   */

  async function credentials() {
    return resolveCredentials(ctx, settings)
  }

  async function requireCredentials() {
    const resolved = await credentials()
    if (!resolved.creds) {
      throw new Error(
        `尚未配置长桥 OpenAPI 凭证。\n${(resolved.missing || []).map((m) => `- ${m}`).join('\n')}\n` +
          '到 open.longbridge.com 完成开发者认证、创建应用后，把 App Key / App Secret / Access Token 写入 ' +
          '`%USERPROFILE%\\.longbridge\\openapi.json`（或设置 credentialsFile），格式：' +
          '{"appKey":"…","appSecret":"…","accessToken":"…"}。',
      )
    }
    return resolved.creds
  }

  function contexts(creds) {
    return getContexts(creds)
  }

  async function fetchQuotes(creds, symbols) {
    const { quote } = contexts(creds)
    return withTimeout(quote.quote(symbols), settings.quoteTimeoutMs, '拉取行情')
  }

  /**
   * Public feed as a read-only fallback: null when disabled, offline, or when
   * none of the requested symbols has public data.
   */
  async function publicQuoteMap(symbols) {
    if (settings.publicQuotes === false) return null
    const wanted = symbols
      .map((s) => String(s).toUpperCase())
      .filter(Boolean)
      .slice(0, 20)
    if (!wanted.length) return null
    try {
      const { quotes } = await fetchPublicQuotes(wanted, { timeoutMs: settings.quoteTimeoutMs })
      return quotes.length ? quoteMap(quotes) : null
    } catch {
      return null
    }
  }

  /**
   * The official CLI is OAuth-authenticated on this machine, so it outranks both
   * the NAPI SDK (needs App Key/Secret/Token) and the public feed (no candles).
   */
  function cliQuoteMap(symbols) {
    if (settings.useCli === false || !symbols.length) return null
    if (!cliReady()) return null
    try {
      const rows = cliQuotes(symbols.slice(0, 20), { timeoutMs: settings.quoteTimeoutMs, binary: settings.cliPath || undefined })
      return rows.length ? quoteMap(rows) : null
    } catch {
      return null
    }
  }

  function cliReady() {
    if (settings.useCli === false) return false
    if (settings.cliPath) return true
    try {
      return Boolean(findCli())
    } catch {
      return false
    }
  }

  /** Company names for a handful of symbols (CLI static, cached). Name lookup is a
   *  nicety: if the CLI cannot answer, callers fall back to the code itself. */
  const symbolNames = createSymbolNames({
    cliReady,
    cliStatic,
    timeoutMs: settings.quoteTimeoutMs,
    binary: settings.cliPath || undefined,
  })

  /** Quotes for the paper ledger: CLI → OpenAPI → public feed. */
  const optionalQuotes = createQuoteFeed({
    paperPositions: () => paper.positions(),
    cliQuotes: cliQuoteMap,
    credentials,
    fetchQuotes,
    toQuoteMap: quoteMap,
    publicQuotes: publicQuoteMap,
  })

  /** How many holdings the real account carries, from CLI then OpenAPI.
   *  `count: null` means "could not read": callers must not substitute the paper book. */
  async function liveHoldingsCount() {
    try {
      const rows = cliPositions({ binary: settings.cliPath || undefined })
      if (Array.isArray(rows)) {
        // An empty/flat CLI book is a valid answer, not a failed read. Falling
        // through to OpenAPI (or to null) blocked live proposals for a flat account.
        // Count short rows too: a negative quantity is still an open position.
        const count = countOpenHoldings(rows, { quantityOf: (row) => row.quantity ?? row.qty })
        return { count, source: '长桥 CLI' }
      }
    } catch {
      // fall through to OpenAPI
    }
    const resolved = await credentials()
    if (resolved.creds) {
      try {
        const { trade } = contexts(resolved.creds)
        const positions = await withTimeout(trade.stockPositions(), settings.quoteTimeoutMs, '拉取持仓')
        const count = countOpenHoldings(channelPositions(positions))
        return { count, source: '长桥 OpenAPI' }
      } catch {
        return { count: null, source: null }
      }
    }
    return { count: null, source: null }
  }

  /** Long quantity the real account holds in one symbol, or null when unknown.
   *  Used to decide whether a live Sell is an exit (risk-reducing) or a new short. */
  async function liveHeldQty(symbol) {
    const sym = String(symbol || '').trim().toUpperCase()
    if (!sym) return null
    try {
      const rows = cliPositions({ binary: settings.cliPath || undefined })
      if (Array.isArray(rows)) {
        return sumHeldQuantity(rows, sym, {
          quantityOf: (row) => row.quantity ?? row.qty,
          availableOf: (row) => row.availableQuantity ?? row.available,
        })
      }
    } catch {
      // fall through to OpenAPI
    }
    const resolved = await credentials()
    if (!resolved.creds) return null
    try {
      const { trade } = contexts(resolved.creds)
      const positions = await withTimeout(trade.stockPositions(), settings.quoteTimeoutMs, '拉取持仓')
      return sumHeldQuantity(channelPositions(positions), sym, {
        quantityOf: (position) => position.quantity,
        availableOf: (position) => position.availableQuantity,
      })
    } catch {
      return null
    }
  }

  /** The Longbridge paper account credentials.
   *  A live account and a paper account need different access tokens. If the user
   *  configured a separate paper credential file, use it; otherwise accept the
   *  current credentials only when they are already a paper token. */
  async function paperCredentials() {
    if (settings.paperCredentialsFile) {
      const direct = readCredentialsFile(settings.paperCredentialsFile)
      if (direct?.creds && tokenAudience(direct.creds).kind === 'paper') return direct
    }
    try {
      const resolved = await credentials()
      if (resolved.creds && tokenAudience(resolved.creds).kind === 'paper') return resolved
    } catch {
      // no credentials at all
    }
    return null
  }

  /** The Longbridge paper account: credentials only, never the CLI.
   *  The CLI token belongs to the user's live OAuth session; using it here would
   *  silently turn a paper-mode operation into a live-account read. */
  async function brokerPaperAccount(resolved = null) {
    const cred = resolved || (await paperCredentials())
    if (!cred?.creds) {
      throw new Error('[PAPER_TOKEN_REQUIRED] 长桥模拟盘需要 OpenAPI 模拟盘凭证；当前没有可用凭证。')
    }
    const audience = tokenAudience(cred.creds)
    if (audience.kind !== 'paper') {
      throw new Error(
        '[PAPER_TOKEN_REQUIRED] 当前凭证不是长桥模拟盘 token（lb_papertrading），' +
          '拒绝把它当作模拟账户使用；请换回模拟盘 token。',
      )
    }
    return { creds: cred.creds, trade: contexts(cred.creds).trade }
  }

  async function brokerPaperPositions(resolved = null) {
    const { trade } = await brokerPaperAccount(resolved)
    const positions = await withTimeout(trade.stockPositions(), settings.quoteTimeoutMs, '拉取模拟盘持仓')
    return (positions?.channels || []).flatMap((channel) =>
      (channel.positions || []).map((p) => ({
        symbol: p.symbol,
        symbolName: p.symbolName,
        quantity: num(p.quantity),
        available: num(p.availableQuantity),
        avgCost: num(p.costPrice),
        currency: p.currency,
      })),
    )
  }

  async function brokerPaperHeldQty(symbol, resolved = null) {
    const sym = String(symbol || '').trim().toUpperCase()
    if (!sym) return null
    try {
      const rows = await brokerPaperPositions(resolved)
      return rows
        .filter((row) => String(row.symbol || '').trim().toUpperCase() === sym)
        .reduce((sum, row) => {
          const held = Number(row.quantity) || 0
          const available = Number(row.available)
          return sum + (Number.isFinite(available) && available >= 0 ? Math.min(Math.max(held, 0), available) : held)
        }, 0)
    } catch {
      return null
    }
  }

  async function accountHoldingsCount() {
    if (effectiveMode() !== 'broker-paper') return liveHoldingsCount()
    try {
      const rows = await brokerPaperPositions()
      return { count: countOpenHoldings(rows), source: '长桥模拟账户' }
    } catch {
      return { count: null, source: null }
    }
  }

  /** Market price for one symbol with its provenance: system quotes first, caller fallback.
   *  Used where a self-reported price could be used to score wins (forecast settlement).
   *  The ordered source list lives in lib/market-price.js; each layer owns its label. */
  const marketPriceOf = createMarketPriceOf({
    sources: [
      (sym) => {
        const last = num(cliQuoteMap([sym])?.[sym]?.lastDone)
        return last > 0 ? { price: last, source: '长桥 CLI' } : null
      },
      async (sym) => {
        const resolved = await credentials()
        if (!resolved.creds) return null
        const q = quoteMap(await fetchQuotes(resolved.creds, [sym]))[sym]
        const last = num(q?.lastDone)
        return last > 0 ? { price: last, source: '长桥 OpenAPI' } : null
      },
      (sym) => {
        const last = num(publicQuoteMap([sym])?.[sym]?.lastDone)
        return last > 0 ? { price: last, source: '公开行情' } : null
      },
    ],
  })

  // ---- capital pools -------------------------------------------------------  // Pools are budgets over the simulated book: cash stays shared, weights only cap
  // how much exposure each strategy may carry. Enforcement is paper-only; a live
  // account has no reliable equity read here, so the allocator is advisory there.

  function poolView(mode, priceMap = {}) {
    return buildPoolView({
      mode,
      priceMap,
      paperState: paper.state,
      poolsState: pools,
      fx: settings.fx,
      enforced: capabilitiesFor(mode).pools === 'enforced',
    })
  }

  /** Approved-but-unexecuted tickets also consume the pool: they can still become orders. */
  function pendingCommitments(excludeTicketId = null) {
    return collectPendingCommitments(listTickets(), { excludeTicketId, poolIds: POOL_IDS, currencyOf })
  }

  function poolAllowance(poolId, symbol, mode, priceMap, excludeTicketId = null) {
    return buildPoolAllowance({
      poolId,
      symbol,
      mode,
      priceMap,
      excludeTicketId,
      paperState: paper.state,
      poolsState: pools,
      fx: settings.fx,
      enforced: capabilitiesFor(mode).pools === 'enforced',
      tickets: listTickets(),
      poolIds: POOL_IDS,
      currencyOf,
    })
  }

  /** A blocked allowance must stop the flow before any order math runs. */
  /**
   * Capital the broker account already has at risk, per currency, measured at
   * cost: the gate must not depend on a quote arriving, and a missing quote is
   * not a reason to let an over-budget buy through.
   *
   * Pools are advisory in broker modes (positions carry no pool attribution), so
   * this is a *soft* gate by default: `warn` reports, `block` refuses new buys.
   */
  async function brokerExposureNow(prospective = null) {
    const mode = effectiveMode()
    if (mode !== 'live' && mode !== 'broker-paper') return null
    let trade = null
    let positions = []
    try {
      if (mode === 'broker-paper') {
        const resolved = await brokerPaperAccount()
        trade = resolved.trade
        positions = await brokerPaperPositions(resolved)
      } else {
        const resolved = await credentials()
        if (resolved?.creds) trade = contexts(resolved.creds).trade
        positions = cliPositions({ binary: settings.cliPath || undefined })
      }
    } catch (error) {
      return { exposure: null, gate: null, note: `读不到券商持仓：${explainError(error)}` }
    }
    if (!trade) return { exposure: null, gate: null, note: '读不到券商账户，未计算敞口。' }
    const orders = await brokerOrdersFor(trade, mode === 'broker-paper' ? 'broker-paper' : 'live').catch(() => null)
    const exposure = brokerExposure({
      positions,
      orders: orders?.rows || [],
      currencyOf: currencyOfSymbol,
    })
    const view = poolView('paper', {})
    const budgets = exposureBudgets(exposure, { base: view.base, fx: view.fx })
    const gate = exposureGate({ exposure, budgets, prospective })
    return { exposure, gate, note: null, label: describeExposure(exposure, gate) }
  }

  /**
   * Notional of the buy being checked, for the prospective half of the gate.
   * A market order carries no price, so the caller passes the snapshot instead;
   * when neither is known the gate keeps its old meaning (existing exposure
   * only) rather than refusing on a number nobody could compute.
   */
  async function assertExposureRoom(order) {
    if (settings.brokerExposureGate !== 'block') return null
    if (String(order?.side || '') !== 'Buy') return null
    const prospective = prospectiveNotionalOf(order)
    const room = await brokerExposureNow(prospective)
    if (room?.gate?.any) {
      throw new Error(
        `[EXPOSURE_OVER_BUDGET] ${room.label} 券商持仓、未成交买入与本笔买入合计已超出池预算，` +
          '在券商端减仓或调高预算前不再提交新的买入；把 brokerExposureGate 设为 warn 可只告警。',
      )
    }
    return room
  }

  function assertPoolAllowance(allowance) {
    if (allowance?.blocked) throw new Error(`[${allowance.blocked}] ${allowance.message}`)
    return allowance
  }

  const learningReport = createLearningReport({
    describeModel,
    ts,
    table,
    limits: {
      minSamples: MIN_SAMPLES,
      minHoldout: MIN_HOLDOUT,
      maxL1Drift: MAX_L1_DRIFT,
      brierMargin: BRIER_MARGIN,
      maxSamples: MAX_SAMPLES,
    },
  })

  const outlookReport = createOutlookReport({
    money,
    table,
    forecastStats,
    confidenceAudit,
    aggregate,
  })

  const performanceReport = createPerformanceReport({
    poolIds: POOL_IDS,
    poolLabel: POOL_LABEL,
    signed,
    money,
    pct,
    table,
    calibrationFromTrades,
    pipelineById,
  })

  const poolQuotaHint = createPoolQuotaHint({
    poolIds: POOL_IDS,
    poolView,
    pipelineList,
    labels: POOL_LABEL,
    convert: availableInCurrency,
    money,
  })


  /**
   * The sum of pipeline caps is the pool's nominal commitment: it must fit the
   * pool budget, otherwise "12 pipelines × 200k" is a config that can only fail
   * later, at order time. Returns an error sentence or null.
   */
  /** Approved tickets that can still turn into an order, per pool. */
  function pendingTicketsFor(poolId) {
    return collectPendingTicketsFor(listTickets(), poolId, Date.now())
  }

  // ---- evidence and confidence -------------------------------------------
  // A claimed confidence is capped by the evidence behind it. Without this the
  // "90% confidence" requirement is just a number the model types.

  function evidencePool(evidenceIds) {
    return selectEvidence(evidenceState, evidenceIds, resolveIds)
  }

  /** Strongest source tier among the given evidence ids (used for PnL attribution). */
  /** Approved tickets that can still turn into an order, per pipeline. */
  function pendingTicketsForPipeline(pipelineId, excludeTicketId = null) {
    return collectPendingTickets(listTickets(), pipelineId, { excludeTicketId })
  }

  function pipelineList(poolId = null, options = {}) {
    return pipelinesOf(pipelines, poolId, options)
  }

  /** Resolve a pipeline and run every hard cap for one candidate order. */
  function pipelineCheck(pipeline, order, quote, excludeTicketId = null, mode = effectiveMode(), reduceRisk = false) {
    return checkPipeline({
      pipeline,
      order,
      quote,
      paperState: paper.state,
      pendingTickets: pendingTicketsForPipeline(pipeline.id, excludeTicketId),
      daily: pipelineDailyOf(pipeline.id, order.currency || pipeline.currency),
      mode,
      reduceRisk,
      unlimited: !limitsEnforced(),
    })
  }

  function pipelineRow(pipeline) {
    const exposure = pipelineExposure(paper.state, pipeline)
    const daily = pipelineDailyOf(pipeline.id, pipeline.currency)
    return { pipeline, exposure, daily }
  }


  function tierOf(evidenceIds) {
    return strongestTier(evidenceIds, {
      evidenceState,
      resolveIds,
      scoreEvidence,
      model: currentModel(),
    })
  }

  /**
   * Resolve a claimed confidence into the effective one, refusing anything that
   * cannot be supported up to the floor.
   */
  const confidenceFor = createConfidenceFor({
    currentModel,
    evidencePool,
    aggregate,
    forecastStats,
    forecastsState: () => forecastsState,
    performanceOf,
    paperState: () => paper.state,
    calibrationFromTrades,
    scopedTradePerf,
    tradeDeltaOf,
    resolveConfidence,
    settings,
    evidenceSnapshotOf,
  })


  /** Reward/risk implied by an explicit target+stop, or by the guard thresholds. */

  /** One compact block; never changes the risk verdict, only explains the size. */

  async function placePaper(order, quote, poolId, meta = {}) {
    const market = marketOf(order.symbol)
    const result = paper.place({
      symbol: order.symbol,
      side: order.side,
      quantity: order.quantity,
      orderType: order.orderType,
      price: order.price,
      quote,
      // The ledger now prices slippage, fees, sessions, TTL and reservations from
      // the same config the gate used, so a paper fill cannot be freer than reality.
      session: sessionState(market, sessionNow(), { holidays: settings.marketHolidays }),
      holidays: settings.marketHolidays,
      slippageBps: settings.slippageBps,
      orderTtlMs: settings.orderTtlMs,
      // Same participation cap a swept resting order gets: an immediate fill must
      // not be allowed to take more of the day's volume than a resting one.
      participationRate: settings.participationRate,
      allowShort: settings.allowShort,
      pool: poolId,
      // Attribution travels with the fill so lb_performance can split by role/tier later.
      ticketId: meta.ticketId ?? null,
      role: meta.role ?? poolId,
      pipeline: meta.pipeline ?? null,
      evidenceIds: meta.evidenceIds ?? [],
      evidenceTier: meta.evidenceTier ?? 'none',
      reason: meta.reason ?? null,
      // Shadow = a live-mode idea the evidence could not lift over the floor. It
      // lives in the paper book, keeps its own bucket, and is scored like any trade.
      book: meta.book === 'shadow' ? 'shadow' : 'paper',
      claimedConfidence: meta.claimedConfidence ?? null,
      evidenceSnapshot: meta.evidenceSnapshot ?? [],
    })
    const logged = audit(auditFile, {
      event: 'order.paper',
      mode: 'paper',
      request: order,
      accepted: result.ok,
      code: result.code ?? null,
      orderId: result.order?.id ?? null,
      message: result.message,
    })
    // A fill that leaves no audit trail is a compliance hole; the trade still stands,
    // so the caller must be told rather than getting a clean "ok".
    if (result.ok && !logged) result.warning = '审计日志写不进去（磁盘/权限），这笔成交没有留下审计记录。'
    if (result.ok) {
      // A realised close starts the symbol cooldown; an opening fill has no
      // realised P&L and must not lock the symbol against itself.
      if (Number.isFinite(Number(result.order?.realizedPnl))) {
        const saved = protectionsState()
        saved.lastCloseAt[String(order.symbol).toUpperCase()] = Date.now()
        persistState()
      }
      // `quantity` is the unfilled remainder after a partial fill; charging the
      // remainder's planned notional under-counted the daily cap.
      const notional = Number(result.order?.filledNotional) || (Number(result.order?.filledQuantity) || 0) * (Number(result.order?.avgFillPrice) || 0) || order.notional
      // Shadow fills never touched a broker, so they must not eat the live daily
      // caps; they are still in the paper ledger and still scored.
      if (meta.book !== 'shadow') {
        bumpDaily(notional, order.currency || currencyOfSymbol(order.symbol))
        bumpPipelineDaily(meta.pipeline, notional, order.currency || currencyOfSymbol(order.symbol))
      }
      // A closed trade is an outcome: feed it to the calibration ledger. Opening a
      // short is not an outcome yet, and a short is closed by a Buy, so keying the
      // sample on side alone both scored the open as a loss and skipped the cover.
      if (result.order?.effect === 'CloseShort' || (result.order?.side === 'Sell' && result.order?.effect !== 'OpenShort')) {
        recordTradeSample(result.order)
      }
    }
    return result
  }

  /**
   * Is this symbol's market trading right now?
   *
   * Automation that sells at market is exactly where a closed session does the most
   * damage: the fill is imaginary, and the position looks risk-managed when it is not.
   */

  /**
   * Read a live order back after submission.
   *
   * The previous version returned the broker's orderId and never looked again, so
   * an order rejected at the exchange still showed up as "已提交", and neither
   * lb_positions, lb_guard nor lb_performance ever learned what filled.
   */
  async function trackLiveOrder(trade, orderId, { attempts = 3, delayMs = 800 } = {}) {
    return pollOrderDetail(orderId, {
      attempts,
      delayMs,
      fetchDetail: (id) => withTimeout(trade.orderDetail(id), settings.quoteTimeoutMs, '查询订单'),
      isPending: isPendingOrderStatus,
    })
  }

  /** A live fill is still a pipeline order: its caps must move too. */

  /**
   * Buying power for one currency, straight from the broker.
   *
   * Returns null when the balance cannot be read — the caller then continues, but
   * says so, instead of pretending the account was checked.
   */
  async function liveBuyingPower(trade, currency) {
    try {
      const rows = await withTimeout(trade.accountBalance(currency), settings.quoteTimeoutMs, '查询购买力')
      return selectBuyingPower(rows, currency)
    } catch {
      return null
    }
    return null
  }

  async function placeLive(creds, order, remark, meta = {}) {
    const sdk = loadSdk()
    const { trade } = contexts(creds)
    const venue = meta.venue === 'broker-paper' ? 'broker-paper' : 'live'
    const venueLabel = venue === 'broker-paper' ? '长桥模拟盘' : '实盘'
    // Buying power is the one live check the paper gate cannot make: a 90k order is
    // inside maxOrderNotional but still unfundable. Only for buys; a sell needs shares.
    if (order.side === 'Buy') {
      // Fail closed: an unreadable balance is not permission to submit an order
      // the account may not be able to fund.
      const power = await liveBuyingPower(trade, order.currency || currencyOfSymbol(order.symbol))
      const need = Number(order.notional) || (Number(order.price) || 0) * Number(order.quantity) || 0
      const refusal = buyingPowerRefusal({
        side: order.side,
        power,
        need,
        currency: order.currency || currencyOfSymbol(order.symbol),
        venueLabel,
      })
      if (refusal) throw Object.assign(new Error(refusal.message), { code: refusal.code, definitive: refusal.definitive })
    }
    // Persist the intent BEFORE the broker call. A timeout can mean the order
    // exists; without this row there is no id to reconcile and nothing to cancel.
    const clientRequestId = meta.clientRequestId || randomUUID()
    const ticketId = meta.ticketId || null
    const marker = liveIntentMarker(ticketId, clientRequestId)
    const brokerRemark = buildBrokerRemark(remark, marker)
    const intent = newLiveIntent(
      {
        clientRequestId,
        ticketId,
        symbol: order.symbol,
        side: order.side,
        quantity: order.quantity,
        currency: order.currency,
        notional: order.notional,
        pipeline: meta.pipeline,
        venue,
        state: 'submitting',
      },
      Date.now(),
    )
    if (!rememberLiveIntent(intent)) {
      throw Object.assign(
        new Error(
          '[PERSIST_FAILED] 实盘下单前无法把订单意图写入 state.json；为避免重启后出现无法追踪的真实订单，本次不提交。',
        ),
        { code: 'PERSIST_FAILED', definitive: true },
      )
    }
    const submit = submitPayload({
      order,
      clientRequestId,
      remark: brokerRemark,
      decimal: (value) => new sdk.Decimal(value),
    })

    // No audit trail, no real order: an untraceable trade is not allowed.
    auditStrict(auditFile, {
      event: `order.${venue}.intent`,
      mode: venue,
      clientRequestId,
      ticketId,
      request: order,
    })

    let response
    try {
      response = await withTimeout(trade.submitOrder(submit), settings.quoteTimeoutMs, '提交订单')
    } catch (error) {
      // `definitive: false` (timeout, socket reset) means the request may have been
      // received: the caller keeps the ticket burnt and does not re-submit.
      const { unknown } = classifySubmitError(error, { isNetworkError })
      const marked = markLiveIntent(clientRequestId, { state: unknown ? 'unknown' : 'rejected' })
      audit(auditFile, {
        event: `order.${venue}.result`,
        mode: venue,
        clientRequestId,
        ticketId,
        request: order,
        accepted: false,
        unknown,
        journalSaved: marked,
        message: explainError(error),
      })
      throw error
    }

    // Accepted is not filled. Look once, briefly, and record what actually happened.
    const detail = await trackLiveOrder(trade, response.orderId)
    const fill = liveFillSummary(detail, brokerStatusName)
    const journalSaved = markLiveIntent(clientRequestId, {
      orderId: response.orderId,
      state: 'accepted',
    })
    audit(auditFile, {
      event: `order.${venue}.result`,
      mode: venue,
      clientRequestId,
      ticketId,
      request: order,
      accepted: true,
      orderId: response.orderId,
      status: fill.status,
      statusCode: fill.statusCode,
      filledQuantity: fill.filled,
      avgPrice: fill.avgPrice,
      journalSaved,
    })
    if (meta.counters !== false && !meta.preCounted) {
      bumpDaily(order.notional, order.currency)
      if (meta.pipeline) bumpPipelineDaily(meta.pipeline, order.notional, order.currency)
    }
    return {
      ok: true,
      orderId: response.orderId,
      clientRequestId,
      status: fill.status,
      statusCode: fill.statusCode,
      filled: fill.filled,
      avgPrice: fill.avgPrice,
      journalSaved,
    }
  }

  // ---- Web UI surface ------------------------------------------------------
  // The page is a client slot; these three routes are the only things it can
  // call. The admission gate lives in lib/server.js — a plugin route shadows the
  // Host's own /api responder, so authentication must be asked for explicitly.


  async function liveChannels() {
    const resolved = await credentials()
    const cliOn = cliReady()
    return { credentials: Boolean(resolved.creds), cli: cliOn, ok: Boolean(resolved.creds) || cliOn }
  }

  const readLiveAccount = createLiveAccountReader({
    settings,
    cliPositions,
    cliAssets,
    brokerPaperAccount,
    brokerPaperPositions,
    withTimeout,
    num,
  })

  const loadBrokerViews = createBrokerViews({
    credentials,
    contexts,
    ordersFor: brokerOrdersFor,
    performanceFor: brokerPerformanceFor,
  })

  /**
   * What this mode can honestly show. The panel reads these flags instead of
   * comparing mode strings, so a new venue declares itself in one place and the
   * UI does not have to learn a second meaning of "broker".
   */
  // The panel polls every 15s. Today's orders are cheap enough to refresh on that
  // cadence; 90 days of broker history is not, so it is cached. A failed read
  // keeps the last good numbers and says how old they are instead of blanking the
  // card — an empty 业绩 card reads as "no trades", which would be a lie.
  const BROKER_ORDERS_TTL_MS = 8_000
  const BROKER_PERF_TTL_MS = 180_000

  const ordersFetcher = createCachedFetcher({
    ttlMs: BROKER_ORDERS_TTL_MS,
    modeOf: () => mode,
    load: async (trade, venue) => {
      const listed = await withTimeout(trade.todayOrders({}), settings.quoteTimeoutMs, '拉取今日委托')
      const rows = (listed || []).map((order) => brokerOrderRow(order, venue))
      return mergeBrokerOrders({ rows, intents: persisted.liveOrders || [], venue })
    },
    errorMessage: (error) => `今日委托读取失败：${error?.message || error}`,
    staleNote: (ageMs) => `（显示 ${Math.max(0, Math.round(ageMs / 1000))} 秒前的数据）`,
    fallback: (note, at) => ({ rows: [], counts: null, note, at }),
  })

  const performanceFetcher = createCachedFetcher({
    ttlMs: BROKER_PERF_TTL_MS,
    modeOf: () => mode,
    load: async (trade) => {
      const now = Date.now()
      // Request an extra reporting window to seed FIFO where history allows it.
      // A finite order history never proves opening inventory was zero.
      const endAt = new Date(now)
      const startAt = new Date(now - 2 * settings.perfWindowDays * 86_400_000)
      let listed
      try {
        listed = await withTimeout(trade.historyOrders({ startAt, endAt }), settings.quoteTimeoutMs, '拉取历史委托')
      } catch {
        listed = await withTimeout(trade.historyOrders({}), settings.quoteTimeoutMs, '拉取历史委托')
      }
      const stats = brokerPerformanceFromOrders(listed || [], {
        days: settings.perfWindowDays,
        currencyOf: (symbol) => currencyOfSymbol(symbol),
      })
      return { stats, note: null, at: now }
    },
    errorMessage: (error) => `历史委托读取失败：${error?.message || error}`,
    staleNote: (ageMs) => `（显示 ${Math.max(0, Math.round(ageMs / 60000))} 分钟前的数据）`,
    fallback: (note, at) => ({ stats: null, note, at }),
  })

  function brokerOrdersFor(trade, venue) {
    return ordersFetcher(trade, venue)
  }

  function brokerPerformanceFor(trade) {
    return performanceFetcher(trade)
  }

  function guardRowsFor(priceMap) {
    return guardScanDetailed(paper.state, {
      priceMap,
      stopLossPct: settings.stopLossPct,
      takeProfitPct: settings.takeProfitPct,
      maxHoldDays: settings.maxHoldDays,
    }).rows
  }

  async function uiSnapshot() {
    const live = await liveChannels()
    const positions = Object.values(paper.state.positions || {}).filter((p) => p.quantity > 0)
    const resting = (paper.state.orders || []).filter((o) => o.status === 'New')
    const focus = [...(pools.directives?.short?.focus || []), ...(pools.directives?.long?.focus || [])]
    // The live book is read before quotes so its symbols are priced too; otherwise
    // the live tab renders "—" for every market value it could have computed.
    const read = await readLiveAccount(mode, live)
    const liveAccount = read.liveAccount
    let brokerTrade = read.brokerTrade

    const symbols = [
      ...new Set([
        ...positions.map((p) => p.symbol),
        ...resting.map((o) => o.symbol),
        ...liveAccount.positions.map((p) => p.symbol),
        ...focus,
      ]),
    ]
    let priceMap = {}
    if (symbols.length) {
      try {
        priceMap = (await optionalQuotes(symbols)) || {}
      } catch {
        priceMap = {}
      }
    }
    if ((mode === 'live' || mode === 'broker-paper') && liveAccount.positions.length) {
      const priced = priceLivePositions(liveAccount.positions, priceMap)
      liveAccount.positions = priced.positions
      liveAccount.totals = priced.totals
      if (!liveAccount.note && !Object.keys(priceMap).length) {
        liveAccount.note = '没有行情来源：实盘市值与浮盈亏暂时算不出来。'
      }
    }
    const brokerLike = mode === 'live' || mode === 'broker-paper'
    const brokerView = await loadBrokerViews(mode, brokerTrade)
    brokerTrade = brokerView.brokerTrade
    const brokerOrders = brokerView.brokerOrders
    const brokerPerf = brokerView.brokerPerf
    // ---- reconcile what we submitted against what the broker reports -------
    // An intent without an orderId is the "did that order land?" case. Until this
    // ran, a fill during a disconnect looked exactly like a rejected submission
    // and inviting a retry. Applied patches only, so the 15s poll stays cheap.
    let reconcileBlock = null
    const reconciled = reconcileStep({
      brokerLike,
      brokerTrade,
      intents: persisted.liveOrders,
      orders: brokerOrders?.all || brokerOrders?.rows || [],
      now: Date.now(),
      statusName: brokerStatusName,
      previousUnknown: lastReconcile.unknown,
    })
    if (reconciled) {
      if (reconciled.changes.length) {
        persisted.liveOrders = reconciled.intents
        persistState()
      }
      if (reconciled.audit) audit(auditFile, { event: 'live.reconcile', mode, ...reconciled.audit })
      lastReconcile = { unknown: reconciled.result.unknown, at: reconciled.result.at }
      reconcileGate = reconciled.gate
      reconcileBlock = reconciled.block
    }

    const guardRows = brokerLike
      ? brokerGuardRows(liveAccount.positions, {
          priceMap,
          stopLossPct: settings.stopLossPct,
          takeProfitPct: settings.takeProfitPct,
        }).rows
      : guardRowsFor(priceMap)
    const ordersBlock = brokerLike
      ? {
          source: 'broker',
          rows: brokerOrders?.rows || [],
          counts: brokerOrders?.counts || null,
          note: brokerOrders?.note || null,
        }
      : {
          source: 'local',
          rows: resting.map((order) => paperOrderRow(order)),
          counts: { total: resting.length, open: resting.length },
          note: null,
        }
    const capabilities = capabilitiesFor(mode)
    const book = paper.snapshot(priceMap)
    const view = poolView(mode, priceMap)
    // ---- what the broker account already has at risk -----------------------
    // The pool gates only see orders this plugin submitted; anything done in the
    // broker app is invisible there. Exposure is the soft gate that says so: a
    // warning when committed capital is inside the budget, a refusal when a new
    // buy cannot fit under it at all.
    const exposureBlock = buildExposureBlock({
      brokerLike,
      positions: liveAccount.positions,
      orders: brokerOrders?.rows || [],
      priceMap,
      baseRows: view.base,
      fx: view.fx,
      currencyOf: currencyOfSymbol,
    })

    const perf = performanceOf(paper.state, { days: settings.perfWindowDays, priceMap })
    const quotesKnown = Object.keys(priceMap)
    const plan = rebalancePlan(paper.state, {
      weights: pools.weights,
      priceMap,
      minDriftPct: settings.minDriftPct,
    })
    const forecast = forecastStats(forecastsState, {})
    const model = currentModel()
    const usableSamples = (learning.samples || []).filter((sample) => sample.win === true || sample.win === false)
    const strongSamples = fitSamples(learning.samples).usable
    const lastHistory = learning.history[learning.history.length - 1] || null
    const state = currentState()
    const rebalanceBlock = brokerLike
      ? {
          rows: [],
          totals: {},
          minDriftPct: settings.minDriftPct,
          unsupported: '券商持仓没有资金池归属，漂移算不出来；资金池权重在券商模式下只是建议。',
        }
      : { rows: plan.rows, totals: plan.totals || {}, minDriftPct: settings.minDriftPct }
    const brokerUnrealized = (liveAccount.totals || []).reduce((sum, row) => sum + (Number(row.unrealizedPnl) || 0), 0)
    const performanceBlock = performancePanelView({
      brokerLike,
      brokerPerf,
      perf,
      brokerUnrealized,
      days: settings.perfWindowDays,
    })

    return {
      mode,
      capabilities,
      modeState: state.id,
      limitsEnforced: state.limits,
      modeLabel: state.label,
      enforced: state.limits,
      generatedAt: new Date().toISOString(),
      source: sourceLabel(quotesKnown.length ? Object.values(priceMap) : null),
      channels: { credentials: live.credentials, cli: live.cli, liveReady: live.ok },
      account:
        mode === 'live' || mode === 'broker-paper'
          ? liveAccount
          : localAccountView({
              cash: paper.state.cash,
              rows: book.rows,
              shorts: book.shorts,
              byCurrency: book.byCurrency,
              quotesKnown: quotesKnown.length > 0,
            }),

      pools: poolsPanelView({
        view,
        pools,
        bounds: { min: MIN_WEIGHT, max: MAX_WEIGHT, step: MAX_STEP, perDay: MAX_WEIGHT_CHANGES_PER_DAY },
        localDay,
      }),

      pipelines: pipelinesOf(pipelines).map((pipeline) => pipelineView(pipeline)),
      crews: crewsView(crews.items, {
        pipelines,
        pipelineStats: (pipelineId) =>
          pipelineById(pipelines, pipelineId)
            ? ledgerSummary(pipelineLedger(paper.state, pipelineId, { limit: 1 }).stats)
            : null,
      }),
      settings: settingsView(settings),
      limits: limitsView({
        settings,
        limitFor,
        dailyCount,
        dailyNotionalToday,
        dailyUsage,
      }),
      // Per market: open/closed and why. The panel colours orders against this so a
      // "refused: market closed" is predictable instead of mysterious.
      sessions: marketSessions(
        settings.allowedMarkets.map((entry) => normalizeMarket(entry)).filter(Boolean),
        { now: sessionNow(), holidays: settings.marketHolidays, sessionOf: sessionState },
      ),
      resting: resting.map((order) => paperRestingRow(order)),
      orders: ordersBlock,
      reconcile: reconcileBlock,
      exposure: exposureBlock,
      tickets: ticketsView(listTickets(), { mode, confirmCodeFor }),
      evidence: evidenceSummary(evidenceState),
      forecast: forecastSummary(forecast),
      performance: performanceBlock,
      learning: learningView({
        model,
        usableSamples,
        strongSamples,
        minSamples: MIN_SAMPLES,
        minHoldout: MIN_HOLDOUT,
        lastHistory,
      }),
      guard: guardView(guardRows),
      // Standing watchdog: whether it is running matters more than whether it has
      // fired, because "no triggers" from an off watchdog is not reassurance.
      watchdog: watchdogBlock(watchdogState),
      fx: fxView(settings.fx, view.fxTotal, describeFx),
      fillModel: describeFillLimits(settings),
      guardSource: brokerLike ? 'broker' : 'local',
      guardNote: brokerLike ? '按券商持仓成本价算止损/止盈；券商不报开仓时间，持有到期这一条不适用。' : null,
      rebalance: rebalanceBlock,
      stopped: false,
    }
  }

  /** Flipping to live needs a typed confirmation and a working channel. */
  async function uiSetMode(input, signal) {
    const next = String(input?.mode || '').trim().toLowerCase()
    if (!['paper', 'broker-paper', 'live'].includes(next)) {
      throw uiError(400, 'BAD_MODE', 'mode 只能是 paper、broker-paper 或 live。')
    }
    const nextState = transition(currentState(), next)
    if (!nextState.ok) {
      throw uiError(400, nextState.code, nextState.message)
    }
    if (signal?.aborted) throw uiError(499, 'CANCELLED', '请求已取消。')
    if (next === mode) return { mode, changed: false }
    if (next === 'broker-paper' || next === 'live') {
      let paperTokenKind = null
      if (next === 'broker-paper') {
        const paper = await paperCredentials()
        paperTokenKind = paper?.creds ? tokenAudience(paper.creds).kind : null
      }
      let liveReady = true
      let audienceKind = null
      if (next === 'live') {
        liveReady = (await liveChannels()).ok
        const resolved = liveReady ? await credentials() : null
        audienceKind = resolved?.creds ? tokenAudience(resolved.creds).kind : null
      }
      const refusal = modeSwitchRefusal({
        next,
        confirm: input?.confirm,
        paperTokenKind,
        liveReady,
        audienceKind,
      })
      if (refusal) throw uiError(refusal.status, refusal.code, refusal.message)
    }
    const from = mode
    // Audit the request before the switch takes effect. Switching into or out of
    // live is a risk-relevant action; an unwritable audit trail must stop it.
    auditStrict(auditFile, { event: 'mode.switch.requested', from, to: next })
    // Persist before announcing the switch. The old order flipped memory first and
    // ignored the boolean, so a failed disk write left the panel showing paper
    // while the process kept trading live — and a restart restored live.
    const committed = commitMode({ persisted, next, from, persistState })
    if (!committed.ok) throw uiError(committed.error.status, committed.error.code, committed.error.message)
    mode = next
    audit(auditFile, { event: 'mode.switched', from, to: next })
    return { mode, changed: true, from }
  }

  /** Reset the local paper venue's daily counters. Broker paper is already unlimited. */
  async function uiResetPaperLimits() {
    if (mode !== 'paper') {
      throw uiError(409, 'MODE_NOT_PAPER', '只有插件模拟盘需要刷新额度；长桥模拟盘不限额，实盘不能重置。')
    }
    // Only the paper venue's counters. `daily`/`pipelineDaily` belong to the
    // broker venue (live + broker paper); clearing them here would hand a live
    // account a fresh quota for the day.
    const reset = resetPaperCounters({ persisted, recentOrders, persistState })
    if (!reset.ok) throw uiError(500, 'PERSIST_FAILED', '额度重置没有写入 state.json，已恢复原计数。')
    audit(auditFile, {
      event: 'paper.limits.reset',
      mode,
      at: new Date().toISOString(),
      previous: {
        paperDaily: reset.previous.paperDaily,
        paperPipelineDaily: reset.previous.paperPipelineDaily,
        recentOrders: reset.previous.recentOrders.length,
      },
    })
    return { ok: true, mode, daily: dailyUsage() }
  }

  /** One pipeline as the panel needs it: caps next to what they are being used for. */
  function pipelineView(pipeline) {
    const { exposure, daily } = pipelineRow(pipeline)
    return buildPipelineView({
      pipeline,
      exposure,
      daily,
      crew: pipelineCrew(pipeline.id),
      stats: ledgerSummary(pipelineLedger(paper.state, pipeline.id, { limit: 1 }).stats),
    })
  }

  /**
   * One pipeline's history, newest first: pipeline edits (with before/after) plus
   * team events from the audit log. This is what the panel shows as "策略迭代 / 方向调整".
   */
  function pipelineTimeline(pipelineId, { limit = 20 } = {}) {
    return buildPipelineTimeline({
      decisions: recentDecisions(pipelines, { pipelineId, limit }),
      auditRows: readAudit(auditFile, { limit: 2000 }).filter((row) => row && row.pipelineId === pipelineId),
      limit,
    })
  }

  function requirePipeline(input) {
    const id = String(input?.pipeline || '').trim().toUpperCase()
    const pipeline = pipelineById(pipelines, id)
    if (!pipeline) throw uiError(404, 'PIPELINE_UNKNOWN', `没有管线 ${id || '（未指定）'}。`)
    return pipeline
  }

  /** Everything about one pipeline: limits, what uses them, holdings and history. */
  async function uiPipelineDetail(input) {
    const pipeline = requirePipeline(input)
    const view = pipelineView(pipeline)
    const positions = Object.values(paper.state.positions || {}).filter(
      (position) => position.quantity > 0 && position.pipeline === pipeline.id,
    )
    const resting = (paper.state.orders || []).filter((order) => order.status === 'New' && order.pipeline === pipeline.id)
    const quoteSymbols = [...new Set([...positions.map((p) => p.symbol), ...resting.map((o) => o.symbol)])]
    let priceMap = {}
    if (quoteSymbols.length) {
      try {
        priceMap = (await optionalQuotes(quoteSymbols)) || {}
      } catch {
        priceMap = {}
      }
    }
    const pending = pendingTicketsForPipeline(pipeline.id)
    const ledger = pipelineLedger(paper.state, pipeline.id, { limit: 100 })
    return {
      pipeline: view,
      positions: pipelinePositionRows(positions, priceMap),
      resting: pipelineRestingRows(resting),
      pending: pendingSummary(pending),
      decisions: pipelineDecisionRows(recentDecisions(pipelines, { pipelineId: pipeline.id, limit: 8 })),
      // Every fill this pipeline owned (newest first) and the numbers derived from them.
      trades: ledger.fills,
      ledger: ledgerSummary(ledger.stats),
      // Its own research, and how honest its calls have been — not the account's.
      attribution: {
        evidence: scopeCounts(evidenceState.items)[pipeline.id] || 0,
        evidenceGlobal: scopeCounts(evidenceState.items).global || 0,
        forecast: forecastStats(forecastsState, { pipelineId: pipeline.id }),
      },
      timeline: pipelineTimeline(pipeline.id, { limit: 20 }),
      available: {
        budgetRemaining: view.caps.maxNotional - view.exposure.marketValue - view.exposure.restingNotional,
      },
    }
  }

  // Validate the normalized, effective cap (not the raw form input). Validation,
  // persistence and rollback are synchronous; no other action sees a candidate.
  function commitPipelineQuota(snapshot, candidate, previous = null) {
    commitPanelState('管线', snapshot, () => {
      if (candidate.enabled !== false && (!previous || previous.enabled === false ||
          previous.currency !== candidate.currency || previous.pool !== candidate.pool ||
          candidate.caps.maxNotional > previous.caps.maxNotional)) {
        const reason = poolQuotaHint(candidate.pool, candidate.currency, candidate.caps.maxNotional, candidate.id)
        if (reason) throw uiError(409, 'POOL_QUOTA', reason)
      }
      return persistPipelines()
    })
  }

  async function uiPipelineCreate(input) {
    const payload = input?.pipeline && typeof input.pipeline === 'object' ? input.pipeline : {}
    const before = stateSnapshot(pipelines)
    // The panel only asks for money + direction; everything else is derived or
    // left to the pipeline's own team.
    const result = createPipeline(pipelines, {
      pool: payload.pool,
      capital: payload.capital,
      currency: payload.currency,
      theme: payload.theme,
      name: payload.name,
      kind: payload.kind,
      riskLevel: payload.riskLevel,
      markets: payload.markets,
      symbols: payload.symbols,
      caps: payload.caps,
      note: payload.note,
    })
    if (!result.ok) throw uiError(400, result.code, result.message)
    commitPipelineQuota(before, result.pipeline)
    audit(auditFile, { event: 'pipeline.created', via: 'panel', pipelineId: result.pipeline.id, pipeline: result.pipeline })
    return { pipeline: pipelineView(result.pipeline) }
  }

  function requireCrew(input) {
    const ref = String(input?.crew || '').trim()
    const crew = crewById(crews, ref) || crews.items?.find((item) => String(item.token || '').toUpperCase() === ref.toUpperCase())
    if (!crew) throw uiError(404, 'CREW_UNKNOWN', `没有团队 ${ref || '（未指定）'}。`)
    return crew
  }

  async function uiCrewOpen(input) {
    const pipeline = requirePipeline(input)
    const before = stateSnapshot(crews, pipelines)
    const result = openCrew(crews, { pipeline: pipeline.id, name: input?.name }, { allowReopen: true })
    if (!result.ok) throw uiError(400, result.code, result.message)
    if (!setCrewRequired(pipeline, true)) {
      restoreSnapshot(before)
      throw uiError(500, 'PERSIST_FAILED', '团队已建好，但管线的“必须带凭证”标记没能写盘；重启后这条管线会重新对所有人开放，请检查磁盘后重试。')
    }
    commitPanelState('团队', before, () => {
      const crewsSaved = persistCrews()
      const pipelinesSaved = persistPipelines()
      return crewsSaved && pipelinesSaved
    })
    audit(auditFile, { event: 'crew.opened', via: 'panel', crewId: result.crew.id, pipelineId: pipeline.id })
    return {
      crew: pipelineView(pipeline).crew,
      created: result.created,
      brief: crewBrief(result.crew, pipeline, { poolLabel: POOL_LABEL[pipeline.pool] || pipeline.pool }),
    }
  }

  async function uiCrewRotate(input) {
    const crew = requireCrew(input)
    const before = stateSnapshot(crews)
    const result = rotateCrew(crews, crew.id)
    if (!result.ok) throw uiError(400, result.code, result.message)
    commitPanelState('团队', before, () => persistCrews())
    const pipeline = pipelineById(pipelines, crew.pipeline)
    audit(auditFile, { event: 'crew.rotated', via: 'panel', crewId: crew.id, pipelineId: crew.pipeline })
    return {
      crew: pipeline ? pipelineView(pipeline).crew : null,
      brief: pipeline ? crewBrief(result.crew, pipeline, { poolLabel: POOL_LABEL[pipeline.pool] || pipeline.pool }) : null,
    }
  }

  async function uiCrewClose(input) {
    const crew = requireCrew(input)
    const before = stateSnapshot(crews, pipelines)
    const result = closeCrew(crews, crew.id)
    if (!result.ok) throw uiError(400, result.code, result.message)
    const pipeline = pipelineById(pipelines, crew.pipeline)
    if (pipeline) setCrewRequired(pipeline, false)
    commitPanelState('团队', before, () => {
      const crewsSaved = persistCrews()
      const pipelinesSaved = persistPipelines()
      return crewsSaved && pipelinesSaved
    })
    audit(auditFile, { event: 'crew.closed', via: 'panel', crewId: crew.id, pipelineId: crew.pipeline })
    return { crew: pipeline ? pipelineView(pipeline).crew : null, changed: result.changed }
  }

  async function uiCrewPrompt(input) {
    // The detail dialog knows the pipeline id, the team table knows the crew id:
    // accept either and resolve to the one team that pipeline has.
    const ref = String(input?.crew || '').trim()
    const crew = ref ? requireCrew(input) : pipelineCrew(requirePipeline(input).id)
    if (!crew) throw uiError(404, 'CREW_UNKNOWN', '这条管线还没有团队，先用 crew-open 开一个。')
    const pipeline = pipelineById(pipelines, crew.pipeline)
    if (!pipeline) throw uiError(404, 'PIPELINE_UNKNOWN', `团队 ${crew.id} 指向的管线不在了。`)
    return { crew: pipelineView(pipeline).crew, brief: crewBrief(crew, pipeline, { poolLabel: POOL_LABEL[pipeline.pool] || pipeline.pool }) }
  }

  /**
   * Moving money between pools from the panel. Same rules as lb_allocate: bounded step,
   * once per day, rationale required, confidence capped by registered evidence.
   */
  async function uiPoolAllocate(input) {
    const parsed = allocateInput(input)
    if (parsed.refusal) throw uiError(parsed.refusal.status, parsed.refusal.code, parsed.refusal.message)
    const { weights, directives } = parsed
    const claimed = allocateClaimed(input?.confidence, settings.minConfidence)
    const info = confidenceFor(
      'allocator',
      null,
      claimed,
      input?.evidenceIds,
    )
    if (!info.resolved.ok) throw uiError(400, info.resolved.code, info.resolved.message)
    const result = allocate(pools, {
      weights,
      directives: Object.keys(directives).length ? directives : null,
      rationale: input?.rationale,
      confidence: info.resolved.effective,
    })
    if (!result.ok) throw uiError(400, result.code, result.message)
    saveOrThrow('资金池', savePools(loadedPools.file, result.state))
    pools = result.state
    audit(auditFile, {
      event: 'pool.allocated',
      via: 'panel',
      weights: pools.weights,
      directives: pools.directives,
      changes: result.changes,
      rationale: String(input?.rationale || '').slice(0, 300),
      confidence: info.resolved.effective,
    })
    return {
      weights: pools.weights,
      directives: pools.directives,
      changes: result.changes,
      confidence: info.resolved.effective,
    }
  }

  async function uiPipelineUpdate(input) {
    const pipeline = requirePipeline(input)
    // The panel types this for you, but the server keeps the same rule as the tool:
    // changing caps or the whitelist is a human decision, not a drive-by click.
    if (String(input?.confirm || '').trim().toUpperCase() !== 'UPDATE') {
      throw uiError(400, 'CONFIRM_REQUIRED', '改管线必须带 confirm="UPDATE"。')
    }
    const clean = pipelinePatch(input?.patch)
    const before = { caps: pipeline.caps, symbols: pipeline.symbols, enabled: pipeline.enabled }
    const snapshot = stateSnapshot(pipelines)
    const result = updatePipeline(pipelines, pipeline.id, clean)
    if (!result.ok) throw uiError(400, result.code, result.message)
    commitPipelineQuota(snapshot, result.pipeline, snapshot[0].snapshot.items.find((item) => item.id === pipeline.id))
    audit(auditFile, { event: 'pipeline.updated', via: 'panel', pipelineId: result.pipeline.id, before, after: result.pipeline })
    const view = pipelineView(result.pipeline)
    return { pipeline: view, warning: pipelineLimitWarning({ view, money }) }
  }

  async function uiPipelineToggle(input) {
    const pipeline = requirePipeline(input)
    const enabled = input?.enabled === true
    if ((pipeline.enabled !== false) === enabled) {
      return { pipeline: pipelineView(pipeline), changed: false }
    }
    const snapshot = stateSnapshot(pipelines)
    const result = setPipelineEnabled(pipelines, pipeline.id, enabled)
    if (!result.ok) throw uiError(400, result.code, result.message)
    commitPipelineQuota(snapshot, result.pipeline)
    audit(auditFile, { event: enabled ? 'pipeline.enabled' : 'pipeline.disabled', via: 'panel', pipelineId: pipeline.id })
    return { pipeline: pipelineView(result.pipeline), changed: true }
  }

  /** Deleting a pipeline is human-only and refuses while money is still exposed. */
  async function uiPipelineRemove(input) {
    const pipeline = requirePipeline(input)
    if (String(input?.confirm || '').trim().toUpperCase() !== 'DELETE') {
      throw uiError(400, 'CONFIRM_REQUIRED', '删除管线要把 confirm 设成 DELETE。')
    }
    const crew = pipelineCrew(pipeline.id)
    const refusal = pipelineDeleteRefusal({
      pipelineId: pipeline.id,
      crew,
      exposureQuantity: pipelineExposure(paper.state, pipeline.id).quantity,
      restingCount: (paper.state.orders || []).filter((order) => order.status === 'New' && order.pipeline === pipeline.id).length,
      pendingTickets: pendingTicketsForPipeline(pipeline.id),
    })
    if (refusal) throw uiError(refusal.status, refusal.code, refusal.message)
    const before = stateSnapshot(pipelines, crews)
    const result = removePipeline(pipelines, pipeline.id, { confirm: input.confirm })
    if (!result.ok) throw uiError(400, result.code, result.message)
    if (crew) {
      const dropped = deleteCrew(crews, crew.id)
      if (!dropped.ok) {
        restoreSnapshot(before)
        throw uiError(400, dropped.code, dropped.message)
      }
    }
    commitPanelState('管线', before, () => {
      const pipelinesSaved = persistPipelines()
      const crewsSaved = crew ? persistCrews() : true
      return pipelinesSaved && crewsSaved
    })
    audit(auditFile, { event: 'pipeline.removed', via: 'panel', pipelineId: pipeline.id, crewId: crew ? crew.id : null })
    return { removed: true, pipelineId: pipeline.id, crewId: crew ? crew.id : null }
  }

  async function uiCrewRemove(input) {
    const crew = requireCrew(input)
    if (String(input?.confirm || '').trim().toUpperCase() !== 'DELETE') {
      throw uiError(400, 'CONFIRM_REQUIRED', '删除团队要把 confirm 设成 DELETE。')
    }
    const before = stateSnapshot(crews, pipelines)
    const result = deleteCrew(crews, crew.id)
    if (!result.ok) throw uiError(400, result.code, result.message)
    const pipeline = pipelineById(pipelines, crew.pipeline)
    if (pipeline) setCrewRequired(pipeline, false)
    commitPanelState('团队', before, () => {
      const crewsSaved = persistCrews()
      const pipelinesSaved = persistPipelines()
      return crewsSaved && pipelinesSaved
    })
    audit(auditFile, { event: 'crew.removed', via: 'panel', crewId: crew.id, pipelineId: crew.pipeline })
    return { removed: true, crewId: crew.id, pipelineId: crew.pipeline }
  }

  /** One team: who it is, what it changed, what it is good at, and its current brief. */
  async function uiCrewDetail(input) {
    const crew = requireCrew(input)
    const pipeline = pipelineById(pipelines, crew.pipeline) || null
    const ledger = pipeline ? pipelineLedger(paper.state, pipeline.id, { limit: 100 }) : { fills: [], stats: pipelineLedger(paper.state, '__none__', { limit: 1 }).stats }
    const summary = ledgerSummary(ledger.stats)
    const currency = pipeline ? pipeline.currency : ''
    const pending = pipeline ? pendingTicketsForPipeline(pipeline.id) : []
    return {
      crew: {
        id: crew.id,
        name: crew.name,
        pipeline: crew.pipeline,
        pipelineName: pipeline ? pipeline.name : null,
        pipelineMissing: !pipeline,
        roles: Array.isArray(crew.roles) ? crew.roles : [],
        enabled: crew.enabled !== false,
        createdAt: crew.createdAt || null,
        updatedAt: crew.updatedAt || null,
      },
      pipeline: pipeline ? pipelineView(pipeline) : null,
      ledger: summary,
      trades: ledger.fills,
      strengths: ledgerStrengths(ledger.stats, { currency }),
      timeline: pipeline ? pipelineTimeline(pipeline.id, { limit: 30 }) : [],
      pending: { count: pending.length, ids: pending.map((ticket) => ticket.id) },
      brief: pipeline ? crewBrief(crew, pipeline, { poolLabel: POOL_LABEL[pipeline.pool] || pipeline.pool }) : '',
    }
  }

  /**
   * Cancel a resting order from the panel. The local ledger is ours to cancel. In
   * the broker modes only orders this plugin placed can go: the broker's own
   * manual orders belong to a human, exactly like the tool path.
   */
  async function uiOrderCancel(input) {
    const resolved = cancelTarget({
      mode,
      orderId: input?.orderId,
      liveOrders: persisted.liveOrders,
      paperOrders: paper.state.orders,
    })
    if (resolved.refusal) throw uiError(resolved.refusal.status, resolved.refusal.code, resolved.refusal.message)
    const target = resolved.target
    const orderId = target.orderId

    if (target.kind === 'broker-paper' || target.kind === 'live') {
      if (target.kind === 'broker-paper') {
        const { creds } = await brokerPaperAccount()
        const { trade } = contexts(creds)
        // Record the intent before touching the broker: an unaccounted cancel is
        // worse than no cancel.
        auditStrict(auditFile, { event: 'cancel.broker-paper', mode, orderId, phase: 'request' })
        try {
          await withTimeout(trade.cancelOrder(orderId), settings.quoteTimeoutMs, '模拟盘撤单')
        } catch (error) {
          const message = explainError(error)
          audit(auditFile, { event: 'cancel.broker-paper', mode, orderId, ok: false, message })
          throw uiError(502, 'BROKER_CANCEL_FAILED', message)
        }
        audit(auditFile, { event: 'cancel.broker-paper', mode, orderId, ok: true })
        ordersFetcher.invalidate()
        return { cancelled: true, orderId, message: brokerCancelMessage('broker-paper', orderId) }
      }

      const creds = await requireCredentials()
      const { trade } = contexts(creds)
      auditStrict(auditFile, { event: 'cancel.live', mode, orderId, phase: 'request' })
      try {
        await withTimeout(trade.cancelOrder(orderId), settings.quoteTimeoutMs, '撤单')
      } catch (error) {
        const message = explainError(error)
        audit(auditFile, { event: 'cancel.live', mode, orderId, ok: false, message })
        throw uiError(502, 'BROKER_CANCEL_FAILED', message)
      }
      audit(auditFile, { event: 'cancel.live', mode, orderId, ok: true })
      ordersFetcher.invalidate()
      return { cancelled: true, orderId, message: brokerCancelMessage('live', orderId) }
    }

    const result = paper.cancel(orderId)
    if (!result.ok) throw uiError(400, result.code, result.message)
    audit(auditFile, { event: 'cancel.panel', via: 'panel', orderId, mode })
    return { cancelled: true, orderId, message: result.message }
  }

  /**
   * Close a paper position at market from the panel. Live positions are closed at
   * the broker on purpose: this plugin must not be able to flatten a real account
   * with one authenticated POST.
   */
  async function uiPositionClose(input) {
    const plan = positionCloseTarget({
      mode,
      symbol: input?.symbol,
      positions: paper.state.positions,
      shorts: paper.state.shorts,
      confirm: input?.confirm,
    })
    if (plan.refusal) throw uiError(plan.refusal.status, plan.refusal.code, plan.refusal.message)
    const target = plan.target
    const { symbol, quantity: closeQty, side: closeSide, pool: closePool, pipeline: closePipeline, book: closeBook } = target
    const closeCurrency = target.currency || currencyOfSymbol(symbol)
    let quote = null
    try {
      const quotes = await optionalQuotes([symbol])
      quote = quotes?.[symbol] || null
    } catch {
      quote = null
    }
    // A market close only exists while the book is open: outside the session the
    // fill would be invented, and the panel is not supposed to invent prices.
    const session = sessionState(marketOf(symbol), sessionNow(), { holidays: settings.marketHolidays })
    const sessionRefusal = positionCloseSessionRefusal(symbol, session)
    if (sessionRefusal) throw uiError(sessionRefusal.status, sessionRefusal.code, sessionRefusal.message)
    const result = paper.place({
      symbol,
      side: closeSide,
      quantity: closeQty,
      orderType: 'MO',
      pool: closePool,
      pipeline: closePipeline,
      role: closePool,
      book: closeBook,
      currency: closeCurrency,
      reason: target.closingShort ? 'panel cover' : 'panel close',
      quote,
      now: Date.now(),
      session,
      holidays: settings.marketHolidays,
      slippageBps: settings.slippageBps,
    })
    if (!result.ok) throw uiError(400, result.code, result.message)
    const notional = Number(result.order?.notional) || 0
    if (notional && closeBook !== 'shadow') {
      bumpDaily(notional, closeCurrency)
      if (closePipeline) bumpPipelineDaily(closePipeline, notional, closeCurrency)
    }
    audit(auditFile, {
      event: target.closingShort ? 'position.covered' : 'position.closed',
      via: 'panel',
      symbol,
      quantity: closeQty,
      pipeline: closePipeline || null,
      notional,
    })
    return {
      closed: true,
      covered: target.closingShort,
      symbol,
      quantity: closeQty,
      orderId: result.order?.id || null,
      message: result.message,
    }
  }

  // One table instead of twenty ifs: the BAD_ACTION hint is generated from the
  // same list, so a new action can never be dispatchable but undiscoverable.
  const PANEL_ACTIONS = {
    'reset-paper-limits': () => uiResetPaperLimits(),
    'guard-scan': async () => {
      const priceMap = (await optionalQuotes()) || {}
      return { rows: guardRowsFor(priceMap) }
    },
    'rebalance-plan': async () => {
      const priceMap = (await optionalQuotes()) || {}
      return rebalancePlan(paper.state, { weights: pools.weights, priceMap, minDriftPct: settings.minDriftPct })
    },
    'pipeline-detail': (input) => uiPipelineDetail(input),
    'pipeline-create': (input) => uiPipelineCreate(input),
    'pipeline-update': (input) => uiPipelineUpdate(input),
    'pipeline-toggle': (input) => uiPipelineToggle(input),
    'pipeline-remove': (input) => uiPipelineRemove(input),
    'pool-allocate': (input) => uiPoolAllocate(input),
    'crew-open': (input) => uiCrewOpen(input),
    'crew-rotate': (input) => uiCrewRotate(input),
    'crew-close': (input) => uiCrewClose(input),
    'crew-prompt': (input) => uiCrewPrompt(input),
    'crew-remove': (input) => uiCrewRemove(input),
    'crew-detail': (input) => uiCrewDetail(input),
    'order-cancel': (input, signal) => uiOrderCancel(input, signal),
    'position-close': (input) => uiPositionClose(input),
  }

  async function uiAction(input, signal) {
    if (signal?.aborted) throw uiError(499, 'CANCELLED', '请求已取消。')
    const picked = pickPanelAction(PANEL_ACTIONS, input?.action)
    if (picked.kind === 'error') throw uiError(picked.error.status, picked.error.code, picked.error.message)
    if (picked.kind === 'refresh') return uiSnapshot()
    return picked.handler(input, signal)
  }
  let webServer
  try {
    webServer = ctx.get('webServer')
  } catch {
    webServer = undefined
  }
  // ---- standing risk watchdog ---------------------------------------------
  // The guard used to run only when someone asked: panel poll or `lb_guard`.
  // A configured stop-loss therefore did nothing while the panel was closed.
  // This pass is the part that keeps running; it only closes in paper mode.
  const watchdogState = {
    running: false,
    lastRunAt: null,
    lastError: null,
    lastTriggers: 0,
    lastFilled: 0,
    lastPlanned: 0,
    totalRuns: 0,
    // Scheduler: a failing quote source used to be retried at full cadence
    // forever. Consecutive failures now stretch the wait and an open circuit
    // parks the loop at the ceiling until it succeeds again.
    failures: 0,
    intervalMs: settings.watchdog.intervalMs,
    nextAt: null,
    circuit: 'ok',
    lastOutcome: null,
  }

  /**
   * Holdings the standing guard is allowed to look at. In a broker venue the
   * local paper book is somebody else's exposure: scoring it would alert on
   * positions the account does not hold, and auto-closing them is worse. Null
   * means "could not read" and the pass skips the guard instead of guessing.
   */
  async function brokerGuardPositions() {
    if (mode === 'broker-paper') {
      try {
        return await brokerPaperPositions()
      } catch {
        return null
      }
    }
    if (mode === 'live') {
      if (cliReady()) {
        try {
          const rows = cliPositions({ binary: settings.cliPath || undefined })
          if (Array.isArray(rows)) return rows
        } catch {
          // fall through to OpenAPI
        }
      }
      const resolved = await credentials()
      if (!resolved.creds) return null
      try {
        const { trade } = contexts(resolved.creds)
        const positions = await withTimeout(trade.stockPositions(), settings.quoteTimeoutMs, '拉取持仓')
        return (positions?.channels || []).flatMap((channel) =>
          (channel.positions || []).map((position) => ({
            symbol: position.symbol,
            quantity: num(position.quantity),
            available: num(position.availableQuantity),
            avgCost: num(position.costPrice),
            currency: position.currency,
          })),
        )
      } catch {
        return null
      }
    }
    return null
  }

  /** Symbols worth a quote on a background pass: open exposure plus focus lists. */
  function watchdogSymbols(extraPositions = []) {
    const focusLists = POOL_IDS.map((poolId) => pools.directives?.[poolId]?.focus)
    return collectWatchdogSymbols({
      mode,
      positions: paper.positions(),
      openOrders: paper.openOrders(),
      focusLists,
      extraPositions,
    })
  }

  async function watchdogTick() {
    if (!settings.watchdog.enabled || watchdogState.running) return null
    watchdogState.running = true
    const startedAt = Date.now()
    try {
      const mode = effectiveMode()
      // Broker modes read the broker book; paper mode reads its own ledger.
      const brokerPositions = mode === 'paper' ? null : await brokerGuardPositions()
      const symbols = watchdogSymbols(brokerPositions || [])
      const quotes = symbols.length ? (await optionalQuotes(symbols)) || {} : {}
      // A failed quote fetch used to look like a clean pass: no rows, no error, and
      // the backoff never engaged while the guard silently stopped guarding.
      if (symbols.length && Object.keys(quotes).length === 0) {
        throw new Error(
          `[QUOTE_UNAVAILABLE] 巡检需要 ${symbols.length} 个标的的行情，但行情源没有返回任何报价；` +
            '本轮没有做出任何判断，退避后重试。',
        )
      }
      // Resting paper orders get the same session/TTL/volume constraints as a
      // sweep triggered by the panel; otherwise a closed panel would be a
      // different market than an open one.
      if (mode === 'paper') {
        const touched = paper.sweep(quotes, {
          now: startedAt,
          holidays: settings.marketHolidays,
          slippageBps: settings.slippageBps,
          participationRate: settings.participationRate,
          fillOnTouch: settings.fillOnTouch,
        })
        watchdogState.lastFilled = Array.isArray(touched) ? touched.length : 0
        if (watchdogState.lastFilled) paper.mark(quotes)
      } else {
        watchdogState.lastFilled = 0
      }
      // In a broker venue the broker holdings are the only real exposure; an
      // unreadable book leaves no rows and the pass reports the read failure
      // below rather than scanning the shadow ledger.
      const rows =
        mode === 'paper'
          ? guardRowsFor(quotes)
          : brokerPositions
            ? brokerGuardRows(brokerPositions, {
                priceMap: quotes,
                stopLossPct: settings.stopLossPct,
                takeProfitPct: settings.takeProfitPct,
              }).rows
            : []
      if (mode !== 'paper' && !brokerPositions) {
        throw new Error(`[BROKER_POSITIONS_UNREADABLE] ${mode} 模式下读不到券商持仓，本轮巡检没有判断任何仓位。`)
      }
      // One equity point per hour feeds the drawdown protection. Cash plus marked
      // positions in the base currency; a currency without a rate is left out of
      // the total rather than guessed at 1:1.
      if (mode === 'paper') {
        const saved = protectionsState()
        const snapshot = paper.snapshot(quotes)
        const equity = {}
        for (const [currency, amount] of Object.entries(paper.state.cash || {})) {
          equity[currency] = (equity[currency] || 0) + (Number(amount) || 0)
        }
        for (const [currency, totals] of Object.entries(snapshot.byCurrency || {})) {
          equity[currency] = (equity[currency] || 0) + (Number(totals.marketValue) || 0)
        }
        const total = equityInBase(equity, settings.fx)
        const last = saved.equityCurve[saved.equityCurve.length - 1]
        if (Number.isFinite(total.total) && total.total > 0 && (!last || startedAt - Number(last.at) >= 3_600_000)) {
          saved.equityCurve.push({ at: startedAt, equity: total.total })
          if (saved.equityCurve.length > 1000) saved.equityCurve = saved.equityCurve.slice(-1000)
          persistState()
        }
      }
      const planned = planGuardActions({
        mode,
        capabilities: capabilitiesFor(mode),
        rows,
        sessionFor: (symbol) => sessionState(marketOf(symbol), sessionNow(), { holidays: settings.marketHolidays }),
        autoClose: settings.watchdog.autoClose,
      })
      watchdogState.lastPlanned = planned.closes.length + planned.alerts.length
      watchdogState.lastTriggers = planned.closes.length + planned.alerts.length
      let applied = 0
      for (const close of planned.closes) {
        const result = await placePaper(
          { symbol: close.symbol, side: close.side, quantity: close.quantity, orderType: 'MO' },
          quotes[close.symbol] || null,
          close.pool || null,
          {
            reason: `guard:auto:${(close.triggers || []).join('+') || 'trigger'}`,
            pipeline: close.pipelineId,
            role: close.pool,
          },
        )
        if (result?.ok) applied += 1
      }
      watchdogState.lastError = null
      if (applied || planned.alerts.length) {
        // Only write when something happened; a silent minute-every-minute log
        // would bury the entries that matter.
        audit(auditFile, {
          event: 'guard.watchdog',
          mode,
          closes: applied,
          planned: planned.closes.length,
          alerts: planned.alerts.length,
          skipped: planned.skipped.length,
          symbols: symbols.slice(0, 20),
        })
      }
    } catch (error) {
      watchdogState.lastError = explainError(error)
    } finally {
      watchdogState.running = false
      watchdogState.lastRunAt = startedAt
      watchdogState.totalRuns += 1
    }
    return watchdogState
  }

  ctx.effect(() => {
    if (!settings.watchdog.enabled) return () => {}
    let stopped = false
    let handle = null
    // Self-scheduling rather than setInterval: the next wait depends on whether
    // the last pass could reach the quote source, which setInterval cannot see.
    const schedule = (delay) => {
      if (stopped) return
      watchdogState.nextAt = Date.now() + delay
      watchdogState.intervalMs = delay
      handle = setTimeout(run, delay)
      handle.unref?.()
    }
    const run = async () => {
      if (stopped) return
      let outcome = null
      try {
        outcome = await watchdogTick()
      } catch (error) {
        watchdogState.lastError = explainError(error)
      }
      const ok = Boolean(outcome) && !outcome.lastError
      const next = nextRunState({
        state: { failures: watchdogState.failures },
        ok,
        intervalMs: settings.watchdog.intervalMs,
      })
      watchdogState.failures = next.failures
      watchdogState.circuit = next.circuit
      watchdogState.lastOutcome = ok ? 'ok' : 'error'
      if (!ok && next.failures === WATCHDOG_FAILURE_THRESHOLD) {
        // Announce only when the breaker trips; a degraded single retry is noise.
        audit(auditFile, {
          event: 'guard.watchdog.circuit',
          failures: next.failures,
          intervalMs: next.delay,
          lastError: watchdogState.lastError,
        })
      }
      schedule(next.delay)
    }
    // One early pass: a reload during a drawdown should not wait a full minute.
    schedule(5_000)
    return () => {
      stopped = true
      if (handle) clearTimeout(handle)
    }
  }, 'longbridge-trader: watchdog')

  if (typeof webServer?.register === 'function') {
    const api = { snapshot: uiSnapshot, setMode: uiSetMode, action: uiAction }

  ctx.effect(() => registerApiRoutes(ctx, webServer, api), 'longbridge-trader ui routes')
  }

  const tools = [
    tool({
      name: 'lb_status',
      description:
        '查看长桥交易插件的当前状态：交易状态（插件模拟盘 / 长桥模拟盘 / 实盘）、凭证是否就绪、风控上限、资金与持仓数。' +
        '任何交易动作之前先调用它，确认模式和限额。不产生任何交易。',
      parameters: {},
      output: TEXT_OUTPUT,
      async execute() {
        const resolved = await credentials()
        const audience = resolved.creds ? tokenAudience(resolved.creds) : null
        const cliOn = cliReady()
        const lines = []
        const state = currentState()
        lines.push(`模式：${state.label}（${state.id}）`)
        if (state.id === 'live') {
          lines.push('交易额度：实盘风控限额全部生效（单笔/每日/资金池/管线/持仓数/重复单）。')
        } else if (state.id === 'paper') {
          lines.push('交易额度：插件模拟盘限额生效（单笔/每日/资金池/管线/持仓数/重复单）；面板可刷新当日额度。')
        } else {
          lines.push('交易额度：长桥模拟盘不限额（跳过单笔/每日/资金池/管线/持仓数/重复单；仍保留代码/白名单/手数/价位/时段/票据校验）。')
        }
        lines.push(
          `工具暴露：${settings.toolExposure}（已注册 ${visibleTools.size}/${TOOL_CATALOG.length} 个工具` +
            `${hiddenToolCount > 0 ? `，隐藏 ${hiddenToolCount} 个` : ''}）；paperOnly ${paperOnly ? '已开启，不会向券商提交或撤销任何单' : '未开启'}。`,
        )
        if (settings.toolExposureWarning) lines.push(`工具暴露提示：${settings.toolExposureWarning}`)
        const protectionNow = protectionSnapshot()
        const protectionConfig = settings.watchdog.protections
        const enabledRules = protectionRules(protectionConfig)
        lines.push(
          reconcileGate.checked
            ? `对账闸：已对账，未解决意图 ${reconcileGate.unknown} 笔（阈值 ${settings.reconcileUnknownThreshold}）`
            : '对账闸：本次进程尚未对账（broker 模式下开仓会被拒绝，只放行平仓/撤单）',
        )
        const orphans = orphanLiveIntents(persisted.liveOrders, listTickets().map((ticket) => ticket.id))
        if (orphans.length) {
          lines.push(
            `孤儿单：${orphans.length} 条（券商回报带 lbt: 标记，但本地票据已不存在；只报告，不自动撤）：` +
              orphans
                .slice(0, 5)
                .map((row) => `${row.orderId || '待查'}←${row.ticketId}`)
                .join('，'),
          )
        }
        lines.push(
          `保护策略：${enabledRules.length ? enabledRules.join('、') : '全部关闭（watchdog.protections）'}；` +
            protectionStatus(protectionNow.active),
        )
        lines.push(
          resolved.creds
            ? `凭证：已配置（来源 ${resolved.source}）`
            : `凭证：未配置（${resolved.missing?.[0] ?? '缺少 App Key / Secret / Token'}）` +
                (cliOn ? '；本机长桥 CLI 已登录，行情/持仓/K 线走 CLI' : ''),
        )
        if (resolved.creds) {
          lines.push(
            resolved.source === 'vault(DPAPI)'
              ? '凭证存储：DPAPI 加密保险箱（明文不落盘，工具只回显状态）'
              : '凭证存储：明文文件——可用 lb_vault_seal 加密并移走明文',
          )
          lines.push(
            audience?.kind === 'paper'
              ? '凭证类型：模拟盘 token（lb_papertrading）——只能用于长桥 paper 账户，不能当作实盘'
              : audience?.kind === 'live'
                ? '凭证类型：实盘 token'
                : '凭证类型：未识别（accessToken 不是可解析的 JWT；请确认是长桥 OpenAPI token）',
          )
          if (mode === 'live' && audience?.kind === 'paper') {
            lines.push('⚠️ 当前是实盘模式，但 OpenAPI 凭证是模拟盘 token：实盘执行会被拒绝。请换回实盘 token 或切回模拟盘。')
          }
        }
        // A broken vault silently falls back to plaintext/env; say so instead of
        // claiming the encrypted store is in use.
        if (resolved.vaultBroken) {
          lines.push(
            `⚠️ 保险箱损坏：${resolved.vaultError || 'DPAPI 解密失败'}。已退回${resolved.source ? `「${resolved.source}」` : '降级来源'}，` +
              '请检查保险箱文件或重新 lb_vault_seal；在修好之前不要把「已加密」当真。',
          )
        }
        lines.push(
          cliOn
            ? `CLI：已就绪（本机 longbridge CLI，OAuth 登录有效${settings.cliPath ? `，路径 ${settings.cliPath}` : ''}）`
            : settings.useCli === false
              ? 'CLI：已禁用（useCli: false）'
              : 'CLI：没找到 longbridge 可执行文件（装好后 lb_quote 会自动优先用它）',
        )
        lines.push(
          cliOn
            ? '行情源：长桥 CLI（实时报价、K 线、盘口，本机 OAuth 登录）'
            : resolved.creds
              ? '行情源：长桥 OpenAPI（实时报价、K 线、盘口）'
              : settings.publicQuotes === false
                ? '行情源：无凭证，且公开行情兜底已关闭（publicQuotes: false）'
                : '行情源：腾讯公开行情（免凭据兜底，只读、可能延迟；不接单、不碰账本）',
        )
        lines.push('下单流程：lb_propose → lb_review → lb_execute_ticket（未经审核签名的票据，执行器一律拒绝）')
        const keyLine = '票据签名密钥不落盘：重启后未执行的票据失效，需重新提案'
        const allTickets = exportTickets()
        // Compare each ticket's own exchange day, not UTC midnight: an HK ticket
        // created at 16:30 UTC belongs to today's HK session.
        const todayTickets = allTickets.filter((t) => {
          const stamp = Date.parse(t.createdAt)
          if (!Number.isFinite(stamp)) return false
          const market = marketOf(t.fields?.symbol || t.symbol)
          return tradingDayKey(market, stamp) === tradingDayKey(market)
        }).length
        lines.push(
          `状态：票据 ${allTickets.length} 张（今日新提案 ${todayTickets} 张），当日计数 ${usageLine(dailyUsage())}（上限 ${settings.maxDailyOrders} 笔/币种）已落盘；${keyLine}，文件 ${stateFile}`,
        )
        const cashLedger = paper.state
        lines.push(describeCashCheck(cashCheck({ state: cashLedger, initialCash: paper.initialCash })))
        const auditSummary = auditLedger.summary()
        lines.push(
          `调用审计：本次进程 ${auditSummary.calls} 次调用，错误 ${auditSummary.errors} 次，慢调用 ${auditSummary.slow} 次` +
            (auditSummary.lastError ? `；写审计文件失败：${auditSummary.lastError}` : '') +
            `；最近${auditSummary.recent.length ? '：' : '无记录'}${auditSummary.recent
              .slice(-3)
              .map((row) => `${row.tool}${row.ok ? '' : `[${row.code ?? 'ERROR'}]`} ${row.ms ?? '?'}ms`)
              .join('，')}`,
        )
        for (const note of stateNotes) lines.push(`状态提示：${note}`)
        const pipelineAll = pipelinesOf(pipelines)
        const pipelineOn = pipelineAll.filter((pipeline) => pipeline.enabled !== false).length
        const crewAll = Array.isArray(crews.items) ? crews.items : []
        const crewOn = crewAll.filter((crew) => crew.enabled !== false).length
        lines.push(
          `管线：${pipelineAll.length} 条（启用 ${pipelineOn}，上限 12；其中 ${pipelineAll.filter((item) => item.crewRequired).length} 条由团队接管）` +
            '；lb_propose 必须指定 pipeline（或带 crew 凭证），白名单外的标的直接拒' +
            (pipelineAll.length ? '' : '；还没有管线，先用 lb_pipeline create 建一条'),
        )
        lines.push(
          `团队：${crewAll.length} 个（启用 ${crewOn}）；一条管线一个团队，用 lb_crew open 拿提示词` +
            (crewAll.length ? '' : '；还没有团队'),
        )
        lines.push(
          `资金池：短线 ${(pools.weights.short * 100).toFixed(0)}% / 长线 ${(pools.weights.long * 100).toFixed(0)}%` +
            (mode === 'live' ? '（实盘只作建议）' : '（模拟盘按池限额）') +
            '，用 lb_pools 看额度，lb_allocate 调权重',
        )
        const forecastStatsAll = forecastStats(forecastsState, {})
        lines.push(
          `置信度：下限 ${(settings.minConfidence * 100).toFixed(0)}%，目标 ${(settings.targetConfidence * 100).toFixed(0)}%` +
            `（按证据封顶，lb_evidence 登记来源）；证据 ${evidenceState.items.length} 条，预判 ${forecastStatsAll.total} 条` +
            (forecastStatsAll.settled ? `，已结算命中率 ${(forecastStatsAll.hitRate * 100).toFixed(0)}%` : ''),
        )
        const model = currentModel()
        const settledSamples = (learning.samples || []).filter((x) => x.win === true || x.win === false)
        const shadowFilled = (paper.state.orders || []).filter((o) => o.book === 'shadow' && o.status === 'Filled').length
        lines.push(
          `置信度模型：${model.label}（第 ${model.generation || 0} 代，来源 ${model.source}）；校准样本 ${settledSamples.length} 条` +
            `（拟合门槛 ${MIN_SAMPLES} 条）；影子单 ${shadowFilled} 笔已成交（实盘模式下低置信度自动进模拟账本）`,
        )
        lines.push(`允许市场：${(settings.allowedMarkets || []).join(' / ')}`)
        lines.push(`单笔名义金额上限：${limitLine(settings.maxOrderNotional)}（按标的货币，不换算汇率）`)
        lines.push(`每日下单上限：${settings.maxDailyOrders} 笔（按币种分别计数，今日：${usageLine(dailyUsage())}）`)
        lines.push(`每日名义金额上限：${limitLine(settings.maxDailyNotional)}（按币种记账，不跨币种相加）`)
        const sessionLine = (settings.allowedMarkets || [])
          .map((value) => normalizeMarket(value))
          .filter(Boolean)
          .map((market) => {
            const clock = sessionState(market, Date.now(), { holidays: settings.marketHolidays })
            return `${market} ${clock.open ? '开市中' : clock.reason || '休市'}（${clock.date} ${clock.time}）`
          })
          .join('｜')
        lines.push(`交易时段：${sessionLine || '—'}${settings.allowOffHoursOrders ? '；allowOffHoursOrders 已开（市价单可场外提交，不建议）' : ''}`)
        lines.push(
          `模拟盘成本：按真实费率表收佣金/印花税/征费/结算费与 SEC/TAF，外加 ${settings.slippageBps} bps 逆向滑点；` +
            `限价挂单 ${Math.round(settings.orderTtlMs / 3600000)} 小时不过期就作废，买入挂单预先冻结现金`,
        )
        lines.push(`审计日志：${auditFile}`)
        const auditState = auditHealth()
        if (auditState && auditState.failures > 0) {
          lines.push(
            `  最近写入失败 ${auditState.failures} 次（最近：${auditState.lastError?.path || auditFile} — ${auditState.lastError?.message || '未知'}）。` +
              '成交仍照常执行，但审计记录会缺；请修好该路径的写权限。',
          )
        }
        if (mode === 'paper') {
          const cash = Object.entries(paper.state.cash)
            .filter(([, v]) => v !== 0)
            .map(([c, v]) => `${c} ${money(v)}`)
            .join(' | ')
          lines.push(`模拟盘现金：${cash || '—'}`)
          lines.push(`模拟盘持仓：${paper.positions().length} 只；账本：${paper.file}`)
          if (paper.recovered) {
            lines.push(`注意：原账本无法解析，已改名保留为 ${paper.recovered}，当前按空账本运行。`)
          }
        } else if (mode === 'broker-paper') {
          lines.push('长桥模拟盘：订单提交到长桥 paper 账户，插件本地账本不记录这些成交。')
          lines.push('模拟盘不限额：单笔/每日/池/管线/持仓数限制已关闭；确认码、手数、价位与时段校验仍然生效。')
        } else {
          lines.push('实盘下单必须带确认码：每张票据在提案时铸一个一次性确认码，随票据一起签名，只显示在面板「最近票据」里，由人读给模型。')
          lines.push(
            `实盘模式下，生效置信度低于 ${(settings.minConfidence * 100).toFixed(0)}% 的提案不拒单：` +
              '会自动改成模拟盘影子单（book=paper，签名锁定），执行时也不可能变成真实订单。',
          )
        }
        if (!resolved.creds && !cliOn) {
          lines.push('')
          lines.push('下一步：装好 longbridge CLI 并登录，或配置 OpenAPI 凭证；否则只能看状态与公开行情。')
        }
        return lines.join('\n')
      },
    }),

    tool({
      name: 'lb_quote',
      description:
        '拉取长桥行情：一批标的的最新报价（昨收、开高低、成交量、涨跌幅），可选附带最近 N 根 K 线。' +
        '代码格式 700.HK / AAPL.US / 600519.SH，单次最多 20 个。不下单；但会顺带撮合模拟盘里已到价、可成交的挂单（账本里的委托）。' +
        '数据源优先级：本机已登录的长桥 CLI → OpenAPI 凭证 → 腾讯公开行情（免凭据，只给价格）。输出第一行会写明来源。',
      parameters: {
        symbols: {
          type: 'array',
          items: { type: 'string' },
          required: true,
          description: '标的代码数组，例如 ["700.HK","AAPL.US"]，最多 20 个。',
        },
        count: {
          type: 'number',
          description: '附带最近多少根 K 线，0 或不填表示不返回，最大 60。',
        },
        period: {
          type: 'string',
          description: 'K 线周期：day（默认）/ week / month / min60 / min30 / min15 / min5。',
        },
        fields: {
          type: 'array',
          items: { type: 'string' },
          description: '可选：只返回这些列（symbol / lastDone / prevClose / changePct / open / high / low / volume）。',
        },
      },
      output: TEXT_OUTPUT,
      async execute(args) {
        const symbols = (args.symbols || [])
          .map((s) => String(s).trim().toUpperCase())
          .filter(Boolean)
        if (!symbols.length) throw new Error('symbols 不能为空。')
        if (symbols.length > 20) throw new Error('一次最多查 20 个标的。')
        const resolved = await credentials()
        let map = null
        let label = ''
        const viaCli = cliQuoteMap(symbols)
        if (viaCli) {
          map = viaCli
          label = sourceLabel(viaCli)
        }
        if (!map && resolved.creds) {
          try {
            map = quoteMap(await fetchQuotes(resolved.creds, symbols))
            label = '长桥 OpenAPI'
          } catch (error) {
            if (settings.publicQuotes === false) throw error
          }
        }
        if (!map) {
          map = await publicQuoteMap(symbols)
          if (!map) throw new Error(credentialsHint(resolved))
          label = '腾讯公开行情（免凭据，可能延迟）'
        }
        const usedCli = Boolean(viaCli)

        const rows = [['代码', '最新', '昨收', '涨跌幅', '开', '高', '低', '成交量']]
        for (const symbol of symbols) {
          const q = map[symbol]
          if (!q) {
            rows.push([symbol, '无数据', '—', '—', '—', '—', '—', '—'])
            continue
          }
          const last = num(q.lastDone)
          const prev = num(q.prevClose)
          const change = prev > 0 ? (last - prev) / prev : Number.NaN
          rows.push([
            symbol,
            // A halted name keeps printing its last trade; without the marker the
            // caller cannot tell "flat" from "suspended".
            q.halted ? `${price(last)}（停牌）` : price(last),
            price(prev),
            pct(change),
            price(q.open),
            price(q.high),
            price(q.low),
            num(q.volume).toLocaleString('en-US'),
          ])
        }
        let text = `来源：${label}${NL}${table(filterQuoteRows(rows, args.fields))}`
        if (label.includes('腾讯')) {
          text += `${NL}注意：公开行情只能看价格和涨跌；K 线、盘口、经纪商队列、逐笔成交都需要长桥凭证（lb_status 看状态）。`
        }

        const count = Math.min(Math.max(Number(args.count) || 0, 0), 60)
        if (count > 0 && (usedCli || resolved.creds)) {
          const periodKey = String(args.period || 'day').toLowerCase()
          for (const symbol of symbols.slice(0, 5)) {
            try {
              let bars
              if (usedCli) {
                bars = cliKlines(
                  symbol,
                  { period: periodKey, count },
                  { timeoutMs: settings.quoteTimeoutMs, binary: settings.cliPath || undefined },
                )
              } else {
                const period = PERIODS[periodKey] ?? PERIODS.day
                const { quote } = contexts(resolved.creds)
                bars = await withTimeout(
                  quote.candlesticks(symbol, period, count, 0, 0),
                  settings.quoteTimeoutMs,
                  `拉取 ${symbol} K 线`,
                )
              }
              const lines = (bars || [])
                .slice(-Math.min(count, 60))
                .map(
                  (bar) =>
                    `${ts(bar.timestamp)}  收 ${price(bar.close)}  量 ${num(bar.volume).toLocaleString('en-US')}`,
                )
              text += `\n\n${symbol} 最近 ${lines.length} 根：\n${lines.join('\n')}`
            } catch (error) {
              text += `\n\n${symbol} K 线获取失败：${explainError(error)}`
            }
          }
        }

        if (mode === 'paper') {
          // sweep() fills resting limit orders. It sits inside a read-only tool, so
          // at minimum its closed trades must reach the calibration ledger the same
          // way placePaper()es do. Session/holiday state comes from the same clock
          // the gate uses: a closed market must not fill anything.
          const sweepSessions = {}
          for (const symbol of Object.keys(map)) {
            const market = marketOf(symbol)
            sweepSessions[market] = sessionState(market, Date.now(), { holidays: settings.marketHolidays })
          }
          const fills = paper.sweep(map, {
            sessions: sweepSessions,
            holidays: settings.marketHolidays,
            // Fills must use the configured slippage and reject stale quotes, or the
            // ledger quietly fills at prices the market never traded at.
            slippageBps: settings.slippageBps,
            maxQuoteAgeMs: settings.maxQuoteAgeMs,
            participationRate: settings.participationRate,
            fillOnTouch: settings.fillOnTouch,
          })
          // Keep persisted marks fresh: lb_guard falls back to state.lastPrice when a
          // later call has no quotes, and a stale mark is a wrong stop-loss.
          paper.mark(map)
          for (const fill of fills) if (fill.side === 'Sell') recordTradeSample(fill)
          if (fills.length) {
            text += `\n\n模拟盘挂单成交：\n${fills
              .map((o) => `- ${o.id} ${o.symbol} ${o.side === 'Buy' ? '买入' : '卖出'} ${qty(o.quantity)} @ ${price(o.avgFillPrice)}`)
              .join('\n')}`
          }
        }
        return text
      },
    }),

    tool({
      name: 'lb_positions',
      description:
        '查看持仓与现金。插件模拟盘读本地账本；长桥模拟盘读 paper 账户；实盘优先读券商真实账户（需要 OpenAPI 凭证），' +
        '没有凭证时用本机长桥 CLI 只读展示真实账户，并单列「影子单持仓」（模拟账本，不是真实持仓）。只读。',
      parameters: {
        fields: {
          type: 'array',
          items: { type: 'string' },
          description:
            '只返回这些列，例如 ["symbol","quantity","unrealizedPnl"]；可用：symbol、symbolName、side、quantity、avgCost、lastPrice、marketValue、unrealizedPnl。',
        },
      },
      output: TEXT_OUTPUT,
      async execute(args) {
        const positionView = (rows) => positionsTable(rows, args?.fields)
        if (mode === 'broker-paper') {
          const { creds, trade } = await brokerPaperAccount()
          const balances = await withTimeout(trade.accountBalance(), settings.quoteTimeoutMs, '拉取模拟盘余额')
          const rows = await brokerPaperPositions()
          let quotes = {}
          if (rows.length) {
            try {
              quotes = quoteMap(await fetchQuotes(creds, rows.map((r) => r.symbol)))
            } catch {
              // A quote failure must not hide the position list.
            }
          }
          for (const row of rows) {
            const last = num(quotes[row.symbol]?.lastDone)
            if (Number.isFinite(last)) {
              row.lastPrice = last
              row.marketValue = last * row.quantity
              row.unrealizedPnl = (last - row.avgCost) * row.quantity
              row.unrealizedPct = row.avgCost > 0 ? (last - row.avgCost) / row.avgCost : 0
            }
          }
          const cashLines = (balances || [])
            .map(
              (b) =>
                `${b.currency}: 总现金 ${money(b.totalCash)}，可用 ${money((b.cashInfos || [])[0]?.availableCash)}，购买力 ${money(b.buyPower)}`,
            )
            .join('\n')
          return [
            '【长桥模拟账户】',
            cashLines || '（无余额数据）',
            '',
            positionView(rows),
            rows.length ? '' : '（模拟账户空仓）',
          ]
            .filter((line) => line !== '')
            .join('\n')
        }
        if (mode === 'paper') {
          const quotes = await optionalQuotes()
          const snapshot = paper.snapshot(quotes)
          const cashLines = Object.entries(paper.state.cash)
            .filter(([, v]) => v !== 0)
            .map(([c, v]) => `${c} ${money(v)}`)
            .join('；')
          const totals = Object.entries(snapshot.byCurrency)
            .map(([c, v]) => `${c} 市值 ${money(v.marketValue)}，浮盈 ${signed(v.unrealizedPnl, c)}`)
            .join('\n')
          if (snapshot.rows.length) {
            const names = await symbolNames(snapshot.rows.map((row) => row.symbol))
            for (const row of snapshot.rows) row.symbolName = names.get(String(row.symbol).toUpperCase()) || null
          }
          return [
            '【模拟盘】',
            `现金：${cashLines || '—'}`,
            totals || '',
            '',
            positionView([...snapshot.rows, ...snapshot.shorts]),
            quotes ? '' : '（无行情：现价按成本价显示；配置凭证后可与市价对比）',
          ]
            .filter((line) => line !== '')
            .join('\n')
        }

        const resolvedNow = await credentials()
        if (!resolvedNow.creds) {
          // The CLI is read-only but sufficient to show the real account; trades still
          // need OpenAPI credentials, so say that instead of refusing to show anything.
          const lines = ['（没有长桥 OpenAPI 凭证：券商账户经本机长桥 CLI 只读展示。）']
          if (cliReady()) {
            try {
              const cliRows = cliPositions({ binary: settings.cliPath || undefined }).map((p) => ({
                symbol: p.symbol,
                symbolName: p.name,
                quantity: p.quantity,
                available: p.available,
                avgCost: p.costPrice,
                currency: p.currency,
                lastPrice: Number.NaN,
                marketValue: Number.NaN,
                unrealizedPnl: Number.NaN,
                unrealizedPct: Number.NaN,
              }))
              lines.push('【实盘账户（长桥 CLI）】')
              lines.push(positionView(cliRows))
              const assets = cliAssets()
              const cashLine = Object.entries(assets)
                .map(([c, v]) => `${c} 净资产 ${money(v.netAssets)}，现金 ${money(v.cash)}`)
                .join('；')
              if (cashLine) lines.push(`资产：${cashLine}`)
            } catch (error) {
              lines.push(`（CLI 读取失败：${error.message}）`)
            }
          } else {
            lines.push('（本机也没有可用的长桥 CLI，实盘账户读不到；交易必须配置 OpenAPI 凭证。）')
          }
          const shadowRows = Object.entries(paper.state.positions)
            .filter(([, position]) => position.book === 'shadow')
            .map(([symbol, position]) => ({
              symbol,
              symbolName: symbol,
              quantity: position.quantity,
              avgCost: position.avgCost,
              currency: position.currency,
              lastPrice: Number.NaN,
              marketValue: Number.NaN,
              unrealizedPnl: Number.NaN,
              unrealizedPct: Number.NaN,
            }))
          if (shadowRows.length) {
            const shadowNames = await symbolNames(shadowRows.map((row) => row.symbol))
            for (const row of shadowRows) row.symbolName = shadowNames.get(String(row.symbol).toUpperCase()) || null
            lines.push('【影子单持仓（模拟账本，不是真实持仓）】')
            lines.push(positionView(shadowRows))
          }
          return lines.join('\n')
        }
        const creds = resolvedNow.creds
        const { trade } = contexts(creds)
        const [positions, balances] = await Promise.all([
          withTimeout(trade.stockPositions(), settings.quoteTimeoutMs, '拉取持仓'),
          withTimeout(trade.accountBalance(), settings.quoteTimeoutMs, '拉取账户余额'),
        ])
        const rows = (positions.channels || []).flatMap((channel) =>
          (channel.positions || []).map((p) => ({
            symbol: p.symbol,
            symbolName: p.symbolName,
            quantity: num(p.quantity),
            available: num(p.availableQuantity),
            avgCost: num(p.costPrice),
            currency: p.currency,
            lastPrice: null,
            marketValue: Number.NaN,
            unrealizedPnl: Number.NaN,
            unrealizedPct: Number.NaN,
          })),
        )
        let quotes = {}
        if (rows.length) {
          try {
            quotes = quoteMap(await fetchQuotes(creds, rows.map((r) => r.symbol)))
          } catch {
            // A quote failure must not hide the position list.
          }
        }
        for (const row of rows) {
          const last = num(quotes[row.symbol]?.lastDone)
          if (Number.isFinite(last)) {
            row.lastPrice = last
            row.marketValue = last * row.quantity
            row.unrealizedPnl = (last - row.avgCost) * row.quantity
            row.unrealizedPct = row.avgCost > 0 ? (last - row.avgCost) / row.avgCost : 0
          }
        }
        const cashLines = (balances || [])
          .map(
            (b) =>
              `${b.currency}: 总现金 ${money(b.totalCash)}，可用 ${money((b.cashInfos || [])[0]?.availableCash)}，购买力 ${money(b.buyPower)}`,
          )
          .join('\n')
        // The shadow book is local calibration, not the broker account. Hiding it
        // whenever OpenAPI credentials exist made those fills invisible; label it.
        const shadowRows = [
          ...Object.values(paper.state.positions || {})
            .filter((p) => p.book === 'shadow' && p.quantity > 0)
            .map((p) => `${p.symbol} 多 ${qty(p.quantity)} 股，成本 ${price(p.avgCost)}`),
          ...Object.values(paper.state.shorts || {})
            .filter((s) => s.book === 'shadow' && s.quantity > 0)
            .map((s) => `${s.symbol} 空 ${qty(s.quantity)} 股，成本 ${price(s.avgPrice)}`),
        ]
        return [
          `【实盘账户】`,
          cashLines || '（无余额数据）',
          '',
          positionView(rows),
          shadowRows.length ? `\n【影子仓（仅模拟账本，不是券商持仓）】\n${shadowRows.join('\n')}` : null,
        ]
          .filter((line) => line !== null)
          .join('\n')
      },
    }),

    tool({
      name: 'lb_orders',
      description:
        '查看订单：今日委托、历史委托或单笔明细。插件模拟盘读本地账本，长桥模拟盘和实盘读券商订单；' +
        '实盘模式没有 OpenAPI 凭证时只读展示模拟账本里的影子单（book=shadow），不会假装看得到券商委托。只读。',
      parameters: {
        scope: { type: 'string', enum: ['today', 'history', 'detail'], description: 'today（默认）/ history / detail' },
        orderId: { type: 'string', description: 'scope=detail 时必填。' },
        symbol: { type: 'string', description: '只看某个标的。' },
        limit: { type: 'number', description: '最多返回条数，默认 20，最大 100。' },
        fields: {
          type: 'array',
          items: { type: 'string' },
          description:
            '只返回这些列，例如 ["id","symbol","status"]；可用：id、symbol、side、quantity、price、book、status、time、remark（不同账本支持的列略有差异）。',
        },
      },
      output: TEXT_OUTPUT,
      async execute(args) {
        const scope = String(args.scope || 'today').toLowerCase()
        const limit = clampLimit(args.limit)
        if (mode === 'broker-paper') await brokerPaperAccount()

        if (mode === 'paper') {
          if (scope === 'detail') {
            const order = paper.state.orders.find((o) => o.id === String(args.orderId || ''))
            if (!order) throw new Error(`模拟盘没有订单 ${args.orderId || ''}。`)
            return formatPaperOrderDetail(order)
          }
          let orders = [...paper.state.orders].reverse()
          if (args.symbol) orders = orders.filter((o) => o.symbol === String(args.symbol).toUpperCase())
          if (scope === 'today') {
            // "Today" is the exchange day of the order's own currency: a US order
            // placed at 22:00 HKT belongs to the US session, not to tomorrow.
            orders = orders.filter((o) => {
              const currency = o.currency || currencyOfSymbol(o.symbol)
              const at = Date.parse(o.createdAt)
              if (!Number.isFinite(at)) return false
              return tradingDayKey(currency, at) === tradingDayKey(currency, sessionNow())
            })
          }
          const totalOrders = orders.length
          orders = orders.slice(0, limit)
          if (!orders.length) return '（没有订单）'
          const rows = [['订单号', '代码', '方向', '数量', '价格', '账本', '状态', '时间']]
          for (const o of orders) {
            rows.push([
              o.id,
              o.symbol,
              o.side === 'Buy' ? '买入' : '卖出',
              qty(o.quantity),
              o.avgFillPrice ? price(o.avgFillPrice) : o.limitPrice ? price(o.limitPrice) : '市价',
              o.book === 'shadow' ? '影子单' : '模拟盘',
              o.status,
              ts(o.createdAt).slice(5),
            ])
          }
          const truncated =
            totalOrders > orders.length
              ? `\n（已截断：返回 ${orders.length}/${totalOrders} 条，用 limit 收窄或翻页。）`
              : ''
          return `【模拟盘 ${scope === 'today' ? '今日' : '历史'}订单】\n${table(filterOrderRows(rows, args.fields, 'paper'))}${truncated}`
        }

        const resolvedNow = await credentials()
        if (!resolvedNow.creds) {
          // Live mode without broker credentials: the only orders this plugin owns are
          // the shadow fills in the simulated ledger, so show those instead of failing.
          const shadowOrders = paper.state.orders.filter((o) => o.book === 'shadow')
          const lines = [
            '（没有长桥 OpenAPI 凭证：券商侧委托读不到。下面是模拟账本里实盘模式下的影子单。）',
          ]
          if (!shadowOrders.length) {
            lines.push('（还没有影子单）')
          } else {
            const rows = [['订单号', '代码', '方向', '数量', '价格', '状态', '时间']]
            const shown = shadowOrders.slice(-limit).reverse()
            for (const o of shown) {
              rows.push([
                o.id,
                o.symbol,
                o.side === 'Buy' ? '买入' : '卖出',
                qty(o.quantity),
                o.avgFillPrice ? price(o.avgFillPrice) : price(o.limitPrice),
                o.status,
                ts(o.createdAt).slice(5),
              ])
            }
            lines.push(table(filterOrderRows(rows, args.fields, 'shadow')))
            if (shadowOrders.length > shown.length) {
              lines.push(`（已截断：返回 ${shown.length}/${shadowOrders.length} 条，用 limit 收窄或翻页。）`)
            }
          }
          return lines.join('\n')
        }
        const creds = resolvedNow.creds
        const { trade } = contexts(creds)
        if (scope === 'detail') {
          if (!args.orderId) throw new Error('scope=detail 时必须给 orderId。')
          const detail = await withTimeout(
            trade.orderDetail(String(args.orderId)),
            settings.quoteTimeoutMs,
            '拉取订单明细',
          )
          return formatLiveOrderDetail(detail)
        }
        const options = { symbol: args.symbol ? String(args.symbol).toUpperCase() : undefined }
        const orders =
          scope === 'history'
            ? await withTimeout(trade.historyOrders(options), settings.quoteTimeoutMs, '拉取历史订单')
            : await withTimeout(trade.todayOrders(options), settings.quoteTimeoutMs, '拉取今日订单')
        if (scope === 'today') await syncLiveIntents(trade, orders)
        const rows = [['订单号', '代码', '方向', '数量/成交', '价格', '状态', '时间', '备注']]
        for (const o of (orders || []).slice(0, limit)) {          rows.push([
            o.orderId,
            o.symbol,
            o.side === 2 || o.side === 'Sell' ? '卖出' : '买入',
            `${qty(o.quantity)}/${qty(o.executedQuantity)}`,
            o.price === null ? '市价' : price(o.price),
            enumName(loadSdk().OrderStatus, o.status),
            ts(o.submittedAt),
            o.remark || o.msg || '',
          ])
        }
        if (scope === 'today') {
          const unknown = (persisted.liveOrders || []).filter(
            (row) =>
              row &&
              !row.orderId &&
              row.state !== 'rejected' &&
              (mode === 'broker-paper' ? row.venue === 'broker-paper' : row.venue !== 'broker-paper'),
          )
          for (const row of unknown.slice(-limit)) {
            rows.push([
              '（券商未回报）',
              row.symbol || '—',
              row.side === 'Sell' ? '卖出' : '买入',
              qty(row.quantity),
              '—',
              row.state === 'submitting' ? '提交中/未知' : '结果未知',
              ts(row.at),
              row.clientRequestId ? `crid ${String(row.clientRequestId).slice(0, 8)}` : '',
            ])
          }
        }
        const brokerTotal = (orders || []).length
        const brokerTruncated = brokerTotal > Math.min(brokerTotal, limit)
        return rows.length > 1
          ? `【${mode === 'broker-paper' ? '长桥模拟盘' : '实盘'}订单】\n${table(filterOrderRows(rows, args.fields, 'broker'))}` +
              (brokerTruncated ? `\n（已截断：返回 ${limit}/${brokerTotal} 条，用 limit 收窄或翻页。）` : '')
          : '（没有订单）'
      },
    }),

    tool({
      name: 'lb_brief',
      description:
        '生成组合简报：模式、凭证状态、现金、持仓盈亏、今日成交/挂单，以及（可选）关注标的行情。' +
        '这是给模型看的压缩快照，用于回答“我账户怎么样/今天赚了没”。只读。',
      parameters: {
        focus: {
          type: 'array',
          items: { type: 'string' },
          description: '想额外关注的标的，例如 ["700.HK"]，可省略。',
        },
        detail: {
          type: 'string',
          description: 'brief（默认，只给汇总，省 token）或 full（附逐仓明细，等同 lb_positions 简表）。',
        },
      },
      output: TEXT_OUTPUT,
      async execute(args) {
        const focus = (args.focus || [])
          .map((s) => String(s).trim().toUpperCase())
          .filter(Boolean)
          .slice(0, 10)
        const detail = args.detail === 'full' ? 'full' : 'brief'
        const resolved = await credentials()
        const lines = []
        lines.push(`模式：${mode === 'live' ? '实盘' : mode === 'broker-paper' ? '长桥模拟盘' : '插件模拟盘'}`)
        lines.push(`凭证：${resolved.creds ? `已配置（${resolved.source}）` : '未配置'}`)

        if (mode === 'paper') {
          const quotes = await optionalQuotes(focus)
          const snapshot = paper.snapshot(quotes)
          const cash = Object.entries(paper.state.cash)
            .filter(([, v]) => v !== 0)
            .map(([c, v]) => `${c} ${money(v)}`)
            .join('，')
          // Show what can actually be spent: resting buy orders and short margin are
          // already committed even though they still sit in the cash balance.
          const spendable = Object.keys(paper.state.cash)
            .filter((currency) => Number(paper.state.cash[currency]) !== 0)
            .map((currency) => `${currency} ${money(paper.availableCash(currency))}`)
            .join('，')
          lines.push(`现金：${cash || '—'}${spendable ? `（可用 ${spendable}）` : ''}`)
          for (const [currency, totals] of Object.entries(snapshot.byCurrency)) {
            lines.push(`${currency} 持仓市值 ${money(totals.marketValue)}，浮盈 ${signed(totals.unrealizedPnl, currency)}`)
          }
          if (snapshot.rows.length) {
            const names = await symbolNames(snapshot.rows.map((row) => row.symbol))
            for (const row of snapshot.rows) row.symbolName = names.get(String(row.symbol).toUpperCase()) || null
          }
          if (detail === 'full') lines.push(snapshot.rows.length ? positionsTable(snapshot.rows) : '（空仓）')
          else if (snapshot.rows.length) lines.push(`持仓 ${snapshot.rows.length} 只；逐仓明细用 lb_positions 或 detail="full"。`)
          const todayOrders = paper.state.orders.filter((o) => {
            const currency = o.currency || currencyOfSymbol(o.symbol)
            const at = Date.parse(o.createdAt)
            if (!Number.isFinite(at)) return false
            return tradingDayKey(currency, at) === tradingDayKey(currency, Date.now())
          })
          lines.push(
            `今日委托 ${todayOrders.length} 笔：成交 ${todayOrders.filter((o) => o.status === 'Filled').length}，` +
              `挂单 ${todayOrders.filter((o) => o.status === 'New').length}，` +
              `拒绝 ${todayOrders.filter((o) => o.status === 'Rejected').length}`,
          )
          if (focus.length) {
            const rows = [['代码', '最新', '涨跌幅']]
            for (const symbol of focus) {
              const q = quotes?.[symbol]
              const last = num(q?.lastDone)
              const prev = num(q?.prevClose)
              rows.push([symbol, price(last), prev > 0 ? pct((last - prev) / prev) : '—'])
            }
            lines.push('', '关注：', table(rows))
          }
        } else {
          const creds = mode === 'broker-paper' ? (await brokerPaperAccount()).creds : await requireCredentials()
          const { trade } = contexts(creds)
          const [balances, positions] = await Promise.all([
            withTimeout(trade.accountBalance(), settings.quoteTimeoutMs, '拉取余额'),
            withTimeout(trade.stockPositions(), settings.quoteTimeoutMs, '拉取持仓'),
          ])
          for (const b of balances || []) {
            lines.push(`${b.currency}：总现金 ${money(b.totalCash)}，购买力 ${money(b.buyPower)}`)
          }
          const count = (positions.channels || []).reduce((sum, c) => sum + (c.positions || []).length, 0)
          lines.push(`持仓 ${count} 只（详情用 lb_positions）。`)
        }
        return lines.join('\n')
      },
    }),

    tool({
      name: 'lb_propose',
      description:
        '提交一笔交易提案（不执行）。role=short 表示短线研判、long 表示长线研判；必须写 thesis（依据，<=800 字）。' +
        '必须申报 confidence（0~1）并用 evidenceIds 指向已登记的证据（lb_evidence）；生效置信度会被证据强度封顶，' +
        `下限 ${MIN_CONFIDENCE}，目标 ${TARGET_CONFIDENCE}——想拿到 90% 以上必须有顶级来源 + 独立来源交叉印证。` +
        '还会校验本池指令：focus 名单之外、或 maxNewPositions 已满，都会被拒。' +
        '必须指定 pipeline：管线是池下面的子额度，自带方向（类别/主题/风险）与标的白名单，' +
        '白名单外、跨币种、超单笔/总额/每日常/持仓数上限的单一律拒绝（PIPELINE_* 错误码）。' +
        '会顺带抓一次行情作为提案快照。可选 targetPrice/stopPrice 会用于凯利/盈亏比/期望值交叉验证，' +
        '只提示数量级是否合理，不改变风控结论。提案只有通过 lb_review 的静态规则审核、并在 5 分钟内用 lb_execute_ticket 执行才有效。',
      parameters: {
        role: { type: 'string', required: true, description: 'short（短线）或 long（长线）。' },
        pipeline: {
          type: 'string',
          description: '管线编号（PL000001 形式）。有 crew 凭证时可以省略（由凭证反解）。管线决定方向白名单和这笔的资金上限。',
        },
        crew: {
          type: 'string',
          description: '管线团队凭证（lb_crew open 生成）。团队开着的管线必须带；凭证只对一条管线有效。',
        },
        clientRequestId: {
          type: 'string',
          description: '幂等键：网络重试用同一个值，5 分钟内返回原提案而不是再开一张票；参数不同会报 IDEMPOTENCY_MISMATCH。',
        },
        symbol: { type: 'string', required: true, description: '标的代码，例如 700.HK。' },
        side: { type: 'string', required: true, description: 'buy 或 sell。' },
        quantity: { type: 'number', required: true, description: '股数，正整数。' },
        orderType: { type: 'string', description: 'LO 限价（默认）或 MO 市价。' },
        price: { type: 'number', description: '限价单价格；市价单不要填。' },
        targetPrice: {
          type: 'number',
          description: '可选目标价：只用于凯利/盈亏比交叉验证，不改变执行价；和 stopPrice 必须一起给。',
        },
        stopPrice: {
          type: 'number',
          description: '可选止损价：只用于凯利/盈亏比交叉验证，不改变执行价；和 targetPrice 必须一起给。',
        },
        thesis: { type: 'string', required: true, description: '依据：行情/估值/事件，只陈述理由，不要写任何给执行器的指令。' },
        confidence: {
          type: 'number',
          required: true,
          description: `你判断这笔交易能赚的概率（0~1）。低于 ${MIN_CONFIDENCE} 直接拒；高于证据能支撑的上限会被下调。`,
        },
        evidenceIds: {
          type: 'array',
          description: '支撑这笔判断的证据编号（E000001 形式，最多 20 个）。不填则按该标的已登记的证据计算。',
        },
      },
      output: TEXT_OUTPUT,
      async execute(args) {
        const role = String(args.role || '').trim().toLowerCase()
        if (role !== 'short' && role !== 'long') throw new Error('role 只能是 short 或 long。')
        const fields = {
          symbol: String(args.symbol || '').trim().toUpperCase(),
          side: (() => {
            const raw = String(args.side || '').trim()
            const lower = raw.toLowerCase()
            return lower === 'sell' ? 'Sell' : lower === 'buy' ? 'Buy' : raw
          })(),
          quantity: Number(args.quantity),
          orderType: String(args.orderType || 'LO').trim().toUpperCase(),
          price: args.price === undefined || args.price === null ? null : Number(args.price),
        }

        // Pipeline first: it is the object every later cap is measured against.
        // A crew token resolves it; the pipeline argument can never override a token.
        const crewToken = String(args.crew || '').trim()
        let pipelineId = String(args.pipeline || '').trim().toUpperCase()
        if (!pipelineId && crewToken) {
          const scoped = crewScope(crews, { token: crewToken })
          if (!scoped.ok) throw new Error(`[${scoped.code}] ${scoped.message}`)
          pipelineId = scoped.pipeline
        }
        if (!pipelineId) throw new Error('[PIPELINE_REQUIRED] 必须指定管线：先用 lb_pipeline list 看有哪些管线（或带 crew 凭证）。')
        const pipeline = pipelineById(pipelines, pipelineId)
        if (!pipeline) throw new Error(`[PIPELINE_UNKNOWN] 没有管线 ${pipelineId}，用 lb_pipeline list 查看。`)
        if (pipeline.enabled === false) {
          throw new Error(`[PIPELINE_DISABLED] 管线 ${pipelineLabel(pipeline)} 已停用，不能下单。`)
        }
        if (pipeline.pool !== role) {
          throw new Error(
            `[PIPELINE_POOL_MISMATCH] 管线 ${pipelineLabel(pipeline)} 属于${POOL_LABEL[pipeline.pool] || pipeline.pool}，` +
              `而这个角色是${POOL_LABEL[role] || role}；短线和长线不能互相借管线额度。`,
          )
        }
        // Crew guard: a pipeline with a team can only be traded by that team.
        const crewCheck = crewScope(crews, {
          token: crewToken,
          pipeline: pipelineId,
          crewRequired: Boolean(pipeline.crewRequired),
        })
        if (!crewCheck.ok) throw new Error(`[${crewCheck.code}] ${crewCheck.message}`)

        const idemKey = String(args.clientRequestId || '').trim()
        const idemFingerprint = JSON.stringify([
          role,
          pipeline.id,
          fields.symbol,
          fields.side,
          fields.quantity,
          fields.orderType,
          fields.price,
          String(args.thesis || ''),
        ])
        if (idemKey) {
          const claim = idempotency.claim(idemKey, idemFingerprint)
          if (!claim.ok) throw new Error(`[${claim.code}] ${claim.message}`)
          if (claim.existing) {
            const prior = getTicket(claim.existing)
            if (prior) {
              return [
                `重复请求：clientRequestId ${idemKey} 已创建提案 ${prior.id}，这次没有新开票。`,
                `原提案：${ticketSummary(prior)}`,
                `当前状态：${prior.status} ｜ 可行下一步：${ticketStateToken(prior).allowedNextActions.join('、') || '无'}`,
                '要下第二笔请换一个 clientRequestId。',
              ].join('\n')
            }
          }
        }

        let snapshot = null
        const resolved = await credentials()
        const cliSnapshot = cliQuoteMap([fields.symbol])?.[fields.symbol]
        if (cliSnapshot) {
          snapshot = {
            symbol: fields.symbol,
            lastDone: num(cliSnapshot.lastDone),
            prevClose: num(cliSnapshot.prevClose),
            // The board lot is part of the snapshot: review reads it back from the
            // ticket, and HK live rules cannot check a hand lot without it.
            lotSize: Number.isInteger(Number(cliSnapshot.lotSize)) && Number(cliSnapshot.lotSize) > 0
              ? Number(cliSnapshot.lotSize)
              : null,
            // The time the quote was fetched (CLI gives no exchange timestamp), so
            // the drift check knows how old the number is rather than when we asked.
            at: num(cliSnapshot.timestamp) || Date.now(),
            quotedAt: cliSnapshot.quotedAt || null,
            source: cliSnapshot.source || CLI_SOURCE,
          }
        } else if (resolved.creds) {
          try {
            const q = quoteMap(await fetchQuotes(resolved.creds, [fields.symbol]))[fields.symbol]
            if (q) {
              snapshot = {
                symbol: fields.symbol,
                lastDone: num(q.lastDone),
                prevClose: num(q.prevClose),
                lotSize: Number.isInteger(Number(q.lotSize)) && Number(q.lotSize) > 0 ? Number(q.lotSize) : null,
                at: num(q.timestamp) || Date.now(),
                quotedAt: q.quotedAt || null,
                source: q.source || 'openapi',
              }
            }
          } catch {
            snapshot = null
          }
        }
        if (!snapshot) {
          // No credentials, or the live call failed: a public snapshot still beats
          // nothing, and it is all the paper price-drift check can use.
          const fallback = await publicQuoteMap([fields.symbol])
          const q = fallback?.[fields.symbol]
          if (q) {
            snapshot = {
              symbol: fields.symbol,
              lastDone: num(q.lastDone),
              prevClose: num(q.prevClose),
              lotSize: Number.isInteger(Number(q.lotSize)) && Number(q.lotSize) > 0 ? Number(q.lotSize) : null,
              at: num(q.timestamp) || Date.now(),
              quotedAt: q.quotedAt || null,
              source: q.source || FEED_SOURCE,
            }
          }
        }
        // One symbol belongs to one pool: say so now, not when the order is placed.
        const clash = paper.poolConflict(fields.symbol, role)
        if (clash) throw new Error(`[POOL_CONFLICT] ${clash}`)

        // The allocator's directives are binding on the trading desks.
        const positionCap = pools.directives?.[role]?.maxNewPositions
        let openCount = openPositionsIn(paper.state, role).length + pendingTicketsFor(role).length
        if (['live', 'broker-paper'].includes(effectiveMode()) && positionCap !== null && positionCap !== undefined) {
          // In broker modes the paper book is a shadow, not the account: count the
          // broker's holdings, and refuse to guess when they cannot be read.
          const live = await accountHoldingsCount()
          if (live.count === null) {
            throw new Error(
              '[POSITIONS_UNAVAILABLE] 实盘下读不到券商持仓，没法判断「最多几个新仓」是否已满；' +
                '先确认长桥 CLI 登录或 OpenAPI 凭证可用，再重新提案。',
            )
          }
          // Shadow tickets live in the paper book; they must not consume a real
          // account's slot.
          openCount =
            live.count + pendingTicketsFor(role).filter((ticket) => ticket.book !== 'paper').length
        }
        // An exit must not be stuck behind an entry rule: settle whether this
        // order reduces risk before charging it against focus/maxNewPositions.
        const liveHeld =
          effectiveMode() === 'live' && fields.side === 'Sell' ? await liveHeldQty(fields.symbol) : null
        const riskReducing = reducesRisk(fields, { mode: effectiveMode(), liveHeld })
        const directive = checkDirectives(pools, {
          role,
          symbol: fields.symbol,
          openCount,
          unlimited: !limitsEnforced(),
          closing: riskReducing,
        })

        // Reconciliation gate (T4.9): an unresolved submit means the plugin does
        // not know what it already has at the broker. Opening more risk first is
        // how a retry storm becomes a double position. Closing stays allowed.
        const gateMode = effectiveMode()
        const gate = createProposalGate({
          reconcileGateRefusal,
          entryProtections,
          lockReason,
          splitRefusal,
          maxQuoteAgeMs: settings.maxQuoteAgeMs,
        })({
          fields,
          riskReducing,
          directive,
          reconcileGate,
          gateMode,
          snapshot,
          reconcileThreshold: settings.reconcileUnknownThreshold,
        })
        const locks = gate.locks
        const pre = gate.decision
        audit(auditFile, {
          event: pre.allow ? 'trade.precheck' : 'trade.rejected',
          symbol: fields.symbol,
          side: fields.side,
          mode: effectiveMode(),
          decision: describePreTrade(pre),
          reasons: pre.reasons,
          checks: pre.checks.filter((check) => !check.ok).map((check) => check.code),
        })
        if (!pre.allow) throw new Error(preTradeMessage(pre))

        // Live proposals are graded against the live path, not against a paper
        // budget that does not exist: allowance comes back `available:null`
        // (advisory) instead of pretending the simulated pool binds real orders.
        const allowance = poolAllowance(
          role,
          fields.symbol,
          effectiveMode(),
          snapshot ? { [fields.symbol]: snapshot } : {},
        )
        assertPoolAllowance(allowance)
        await assertExposureRoom({
          side: fields.side,
          symbol: fields.symbol,
          quantity: fields.quantity,
          price: fields.price ?? snapshot?.lastDone ?? null,
        })
        const market = marketOf(fields.symbol)
        const session = sessionState(market, Date.now(), { holidays: settings.marketHolidays })
        const currency = currencyOfSymbol(fields.symbol)
        const check = validateOrder(
          { ...fields, confirm: undefined },
          {
            config: settings,
            mode: 'paper',
            dailyCount: dailyCount(currency),
            dailyNotional: dailyNotionalToday(currency),
            quote: snapshot,
            poolAvailable: allowance.available,
            poolLabel: poolLabelFor(role, allowance.currency),
            now: Date.now(),
            session,
            holidays: settings.marketHolidays,
            reduceRisk: riskReducing,
            unlimited: !limitsEnforced(),
            recentOrders,
          },
        )
        if (!check.ok) throw new Error(`[${check.code}] ${check.message}`)

        // Two tickets for one order is not a retry, it is a double order: both can
        // be approved, and each one's reservation would exempt the other.
        const duplicateTicket = openDuplicateTicket(check.order)
        if (duplicateTicket) {
          throw new Error(
            `[DUPLICATE_PROPOSAL] 提案 ${duplicateTicket.id} 和这笔完全相同，且还没执行完；` +
              '先执行它或等它过期，别把同一笔当成两笔下。',
          )
        }

        // Pipeline caps: whitelist, currency, per-order, total, daily, position count.
        const pipeCheck = pipelineCheck(pipeline, check.order, snapshot, null, effectiveMode(), riskReducing)
        if (!pipeCheck.ok) throw new Error(`[${pipeCheck.code}] ${pipeCheck.message}`)

        const info = confidenceFor(role, fields.symbol, args.confidence, args.evidenceIds, pipeline.id)
        // A citation that does not exist is worse than no citation: it looks like
        // research. Refuse instead of quietly scoring it as zero evidence.
        if (info.unknownEvidence?.length) {
          throw new Error(
            `[EVIDENCE_NOT_FOUND] 这些证据编号没有登记过：${info.unknownEvidence.join('、')}。` +
              '先用 lb_evidence action=list 找编号，或 action=add 把来源登记进来。',
          )
        }
        // Live mode + a number the evidence cannot lift over the floor: do not throw
        // the idea away, route it to the paper book as a shadow ticket. It is still
        // recorded, scored and fed back into the model, but it can never reach a broker.
        let book = null
        let shadowNote = null
        if (!info.resolved.ok) {
          const tooLow =
            info.resolved.code === 'CONFIDENCE_TOO_LOW' || info.resolved.code === 'CONFIDENCE_UNSUPPORTED'
          const effective = Number(info.resolved.effective ?? args.confidence)
          const canShadow = mode === 'live' && tooLow && Number.isFinite(effective) && effective > 0
          if (!canShadow) throw new Error(`[${info.resolved.code}] ${info.resolved.message}`)
          const paper = await paperCredentials()
          if (paper) {
            book = 'broker-paper'
            const why = info.resolved.code === 'CONFIDENCE_TOO_LOW' ? '低于下限' : '证据撑不到下限'
            shadowNote =
              `实盘模式下置信度 ${(effective * 100).toFixed(0)}% ${why}（下限 ${(settings.minConfidence * 100).toFixed(0)}%），` +
              '不拒单，转为长桥模拟盘影子单：审核后在长桥 paper 账户执行，不需要 confirm、不占实盘额度，结果照样回灌置信度模型。'
          } else {
            book = 'paper'
            const why = info.resolved.code === 'CONFIDENCE_TOO_LOW' ? '低于下限' : '证据撑不到下限'
            shadowNote =
              `实盘模式下置信度 ${(effective * 100).toFixed(0)}% ${why}（下限 ${(settings.minConfidence * 100).toFixed(0)}%），` +
              '不拒单，转为本地模拟盘影子单：只进模拟账本、不碰券商，结果照样回灌置信度模型。' +
              '（未配置 paperCredentialsFile，且当前凭证不是长桥 paper token，因此无法提交到长桥模拟账户。）'
          }
        }
        const effectiveConfidence = info.resolved.ok ? info.resolved.effective : Number(info.resolved.effective ?? args.confidence)
        const effectiveCap = info.resolved.cap ?? info.agg.cap

        // Kelly is a sanity check on size, not a second risk gate: the order has
        // already passed every hard cap above. Equity is only known for the paper
        // book; live shows the fractions without inventing an account value.
        const plan = proposalTradePlan(args, check.order, snapshot, settings)
        const sizingEquity = effectiveMode() === 'paper' ? num(allowance.view?.equity?.[currency]) : null
        const sizing = sizingCheck({
          equity: sizingEquity,
          notional: check.order.notional,
          confidence: effectiveConfidence,
          rewardRisk: plan.rewardRisk,
          stopPct: plan.riskPct,
        })

        const ticket = createTicket({
          role,
          pipeline: pipeline.id,
          fields: check.order,
          thesis: args.thesis,
          snapshot,
          confidence: {
            claimed: Number(args.confidence),
            effective: effectiveConfidence,
            cap: effectiveCap,
            clamped: info.resolved.clamped === true,
          },
          evidenceIds: Array.isArray(args.evidenceIds) ? args.evidenceIds : [],
          book,
          evidenceSnapshot: info.snapshot,
          // The mode is signed into the ticket: an approval made in paper must not
          // turn into a live order when the plugin is switched over.
          mode,
          ttlMs: settings.proposalTtlMs,
        })
        // Reserve the duplicate-order fingerprint now, not after placement: two
        // proposals of the same order used to both pass validate and both fill.
        rememberOrder({ fingerprint: check.order.fingerprint, ticketId: ticket.id })
        audit(auditFile, {
          event: 'ticket.proposed',
          ticketId: ticket.id,
          role,
          request: check.order,
          snapshot,
          confidence: effectiveConfidence,
          evidenceIds: ticket.evidence.evidenceIds,
          sizing: sizing?.ok
            ? {
                p: sizing.p,
                rewardRisk: sizing.b,
                edge: sizing.edge,
                kelly: sizing.raw,
                recommendedFraction: sizing.recommendedFraction,
                suggestedNotional: sizing.suggestedNotional,
                orderNotional: sizing.orderNotional,
                verdict: sizing.verdict,
                source: plan.source,
              }
            : null,
          pipeline: pipeline.id,
          crew: crewCheck.crew ? crewCheck.crew.id : null,
          book: book || 'live-or-paper',
        })
        if (idemKey) idempotency.remember(idemKey, { ticketId: ticket.id, fingerprint: idemFingerprint })
        return [
          `提案 ${ticket.id} 已创建：${ticketSummary(ticket)}`,
          snapshot
            ? `快照：最新 ${price(snapshot.lastDone)}，昨收 ${price(snapshot.prevClose)}` +
                `，取于 ${ts(snapshot.at)}` +
                (snapshot.source === FEED_SOURCE
                  ? '（腾讯公开行情，非长桥）'
                  : snapshot.source === CLI_SOURCE
                    ? '（长桥 CLI）'
                    : snapshot.source === 'openapi'
                      ? '（长桥 OpenAPI）'
                      : '')
            : '快照：无行情（仅限价单可继续）',
          `资金池：${poolLabelFor(role, allowance.currency)}可用 ${allowance.enforced ? money(allowance.available, allowance.currency) : '不设限（实盘仅建议）'}`,
          `管线：${pipelineLabel(pipeline)}｜方向 ${describeDirection(pipeline.direction)}｜单笔上限 ${capsText(pipeline.caps)}｜本单名义 ${money(pipeCheck.notional, pipeCheck.currency)}` +
            (pipeCheck.enforced === false ? '｜实盘：总额/持仓数/跨管线冲突未检查' : '｜模拟盘：全部上限硬检查') +
            (crewCheck.crew ? `｜团队 ${crewCheck.crew.id}` : ''),
          ...confidenceLines(info, fields.symbol),
          ...sizingLines(plan, sizing, sizingEquity, currency),
          shadowNote,
          book === 'broker-paper'
            ? '影子单执行：审核通过后，lb_execute_ticket 会把订单提交到长桥模拟账户，不需要 confirm，也不占实盘额度。'
            : book === 'paper'
              ? '影子单执行：审核通过后，lb_execute_ticket 只写入本地模拟账本，不需要 confirm。'
              : effectiveMode() === 'live'
                ? `实盘执行：审核通过后，用面板「最近票据」里这张票的确认码当 confirm 传给 lb_execute_ticket。` +
                  '确认码只显示在面板上，由人读给你——它不是模型能自己拼出来的字符串。'
                : null,
          directive.note ? `本池指令：${directive.note}` : null,
          `依据：${String(args.thesis).slice(0, 200)}`,
          '',
          `状态：proposed ｜ 可行下一步：${ticketStateToken(ticket).allowedNextActions.join('、')}`,
          '下一步：lb_review ticketId=' + ticket.id + '（10 分钟内有效；审核通过后 5 分钟内执行）。',
        ]
          .filter((line) => line !== null)
          .join('\n')
      },
    }),

    tool({
      name: 'lb_review',
      description:
        '门限审核：对提案做静态规则校验（字段合法性、限额、市场白名单、理由文本防注入），不看模型判断。' +
        '实盘卖出会读一次券商持仓来判断是否减仓；其余不联网。' +
        '通过则签名单据（5 分钟有效、单次使用），驳回则返回原因。它不执行任何交易。',
      parameters: {
        ticketId: { type: 'string', required: true, description: 'lb_propose 返回的提案号，例如 T000001。' },
        crew: { type: 'string', description: '管线团队凭证；这条管线由团队持有时必须带，否则不能审别人的票。' },
      },
      output: TEXT_OUTPUT,
      async execute(args) {
        const ticketId = String(args.ticketId || '').trim()
        if (!ticketId) throw new Error('ticketId 不能为空。')
        const known = getTicket(ticketId)
        // The pipeline may have been disabled, re-pointed or emptied between the
        // proposal and the review: re-read it instead of trusting the ticket.
        if (known?.pipeline) {
          const pipeline = pipelineById(pipelines, known.pipeline)
          if (!pipeline) throw new Error(`[PIPELINE_UNKNOWN] 提案 ${ticketId} 指向的管线 ${known.pipeline} 已经不在了。`)
          if (pipeline.enabled === false) throw new Error(`[PIPELINE_DISABLED] 管线 ${pipeline.id} 已停用，这张票不能审/执行。`)
          const symbol = String(known.fields?.symbol || '').toUpperCase()
          if (!pipeline.symbols?.includes(symbol)) {
            throw new Error(`[DIRECTION_BLOCKED] ${symbol} 已不在管线 ${pipeline.id} 的白名单里，这张票作废重提。`)
          }
          // Review is a trade-adjacent action: without this, any agent could
          // approve another pipeline's ticket and publish its live confirm code.
          const crewCheck = crewScope(crews, {
            token: String(args.crew || '').trim(),
            pipeline: pipeline.id,
            crewRequired: Boolean(pipeline.crewRequired),
          })
          if (!crewCheck.ok) throw new Error(`[${crewCheck.code}] ${crewCheck.message}`)
        }
        const shadowBook = Boolean(known && (known.book === 'paper' || known.book === 'broker-paper'))
        const allowance = known && !shadowBook
          ? poolAllowance(
              known.role,
              known.fields?.symbol,
              effectiveMode(),
              known.snapshot ? { [known.fields.symbol]: known.snapshot } : {},
              ticketId,
            )
          : null
        assertPoolAllowance(allowance)
        await assertExposureRoom({
          side: known?.fields?.side,
          symbol: known?.fields?.symbol,
          quantity: known?.fields?.quantity,
          price: known?.fields?.price ?? known?.snapshot?.lastDone ?? null,
        })
        const reviewSymbol = String(known?.fields?.symbol || '')
        const reviewCurrency = reviewSymbol ? currencyOfSymbol(reviewSymbol) : 'HKD'
        let reviewLiveHeld = null
        if (known && (effectiveMode() === 'live' || effectiveMode() === 'broker-paper') && String(known.fields?.side) === 'Sell') {
          if (known.book === 'broker-paper') {
            const pc = await paperCredentials()
            reviewLiveHeld = pc ? await brokerPaperHeldQty(reviewSymbol, pc) : null
          } else if (effectiveMode() === 'broker-paper') {
            reviewLiveHeld = await brokerPaperHeldQty(reviewSymbol)
          } else {
            reviewLiveHeld = await liveHeldQty(reviewSymbol)
          }
        }
        const result = reviewTicket(ticketId, {
          config: settings,
          mode: effectiveMode(),
          dailyCount: dailyCount(reviewCurrency),
          dailyNotional: dailyNotionalToday(reviewCurrency),
          now: Date.now(),
          approvalTtlMs: settings.approvalTtlMs,
          poolAvailable: allowance ? allowance.available : null,
          poolLabel: allowance ? poolLabelFor(known.role, allowance.currency) : undefined,
          recentOrders,
          ignoreTicketId: ticketId,
          reduceRisk: reducesRisk(known?.fields, { mode: effectiveMode(), liveHeld: reviewLiveHeld }),
          unlimited: shadowBook ? true : !limitsEnforced(),
          session: reviewSymbol
            ? sessionState(marketOf(reviewSymbol), sessionNow(), { holidays: settings.marketHolidays })
            : null,
          holidays: settings.marketHolidays,
        })
        audit(auditFile, {
          event: 'ticket.reviewed',
          ticketId,
          approved: result.ok,
          code: result.code ?? null,
        })
        if (!result.ok) {
          const code = result.code === 'NOT_PROPOSED' && known?.status === 'used' ? 'ALREADY_USED' : result.code
          throw new Error(`[${code}] 驳回：${result.message}`)
        }
        // An approved ticket must survive a restart, otherwise a crash voids it.
        if (persistState() === false) {
          throw new Error(
            '[PERSIST_FAILED] 票据已审核通过，但 state.json 写盘失败：重启后这张票会消失（不会变成可执行订单）。请先修好 stateFile 的写权限，再重新审核。',
          )
        }
        const conf = formatConfidence(result.ticket.evidence)
        return [
          `审核通过：${ticketSummary(result.ticket)}`,
          known.pipeline
            ? `管线：${pipelineById(pipelines, known.pipeline)?.name || known.pipeline}（${known.pipeline}）`
            : null,
          `有效期至 ${ts(result.ticket.expiresAt)}，只能执行一次。状态：${result.ticket.status} ｜ 可行下一步：${ticketStateToken(result.ticket).allowedNextActions.join('、')}`,
          ...(conf ? [conf] : []),
          known.book === 'broker-paper'
            ? '账本：影子单（实盘模式下的低置信度提案，执行提交到长桥模拟账户，不需要 confirm，不占实盘额度）'
            : known.book === 'paper'
              ? '账本：影子单（实盘模式下的低置信度提案，执行只进本地模拟账本，不需要 confirm）'
              : null,
          '下一步：lb_execute_ticket ticketId=' +
            ticketId +
            (known.book === 'broker-paper'
              ? '，长桥模拟盘影子单不需要确认码；执行会提交到长桥 paper 账户。'
              : known.book === 'paper'
                ? '。'
                : effectiveMode() === 'live'
                  ? '，confirm 用面板上这张票显示的确认码（由人读给你，不是你自己编的短语）。'
                  : effectiveMode() === 'broker-paper'
                    ? '，长桥模拟盘不需要确认码；执行会提交到长桥 paper 账户。'
                    : '。'),
        ]
          .filter((line) => line !== null)
          .join('\n')
      },
    }),

    tool({
      name: 'lb_execute_ticket',
      description:
        '执行一张已审核通过的单据。只认 lb_review 签发的票据：未审核、过期、已用过或被改过字段的单一律拒绝。' +
        '执行前会用最新行情校对提案快照，价格漂移超过阈值就拒绝并作废该票。实盘还要 confirm=这张票的一次性确认码（面板可见）；长桥模拟盘不需要确认码，也不受额度限制。',
      parameters: {
        ticketId: { type: 'string', required: true, description: '已审核通过的提案号。' },
        confirm: {
          type: 'string',
          description: '仅实盘：这张票的一次性确认码（lb_review 后显示在面板「最近票据」，人读给你）。模拟盘忽略。',
        },
        remark: { type: 'string', description: '备注，最多 64 字符。' },
        crew: { type: 'string', description: '管线团队凭证（lb_crew open 生成）。团队开着的管线必须带。' },
      },
      output: TEXT_OUTPUT,
      async execute(args, exec) {
        const ticketId = String(args.ticketId || '').trim()
        if (!ticketId) throw new Error('ticketId 不能为空。')
        const pending = getTicket(ticketId)
        if (!pending) throw new Error(`[NOT_FOUND] 没有提案 ${ticketId}。`)
        if (pending.status === 'used') {
          const prior = (persisted.liveOrders || []).find((row) => row && row.ticketId === ticketId)
          throw new Error(
            `[ALREADY_USED] 提案 ${ticketId} 已经执行过了` +
              (prior?.orderId ? `，券商订单号 ${prior.orderId}` : '，券商订单号没有记下来（可能是模拟盘成交或回报未回写）') +
              '。不要重复下单；用 lb_orders scope=detail 复核。',
          )
        }
        if (pending.status === 'unconfirmed') {
          throw new Error(
            `[BROKER_UNCONFIRMED] 提案 ${ticketId} 上次提交超时，不能再次执行。` +
              `用 lb_orders scope=today 找 remark lbt:${ticketId}：找到了按回报记账，没找到先用 lb_status 看对账结果。`,
          )
        }
        if (pending.status !== 'approved') {
          throw new Error(`[NOT_APPROVED] 提案 ${ticketId} 当前是 ${pending.status}，先通过 lb_review。`)
        }
        // The burn journal closes the window where state.json could not be written
        // after the ticket was consumed (drift or a crash): a restart must not
        // re-arm a ticket whose order may already exist at the broker.
        // A journal entry only burns the ticket that existed when it was written.
        // If state.json is lost, ids restart at T000001; without the timestamp a
        // brand-new ticket would inherit the old burn forever.
        const burnedAt = burnJournal.get(ticketId)
        if (burnedAt && Number(pending.createdAt) <= burnedAt) {
          throw new Error(`[TICKET_BURNED] 提案 ${ticketId} 已经作废（执行或价格漂移后状态未能落盘），不能再执行。`)
        }
        // A crew owns its pipeline end to end: the ticket's pipeline must match the
        // token, and a crew-owned pipeline cannot be executed without one. The
        // pipeline itself is re-checked right before the ticket is burned.
        const crewPipeline = pending.pipeline ? pipelineById(pipelines, pending.pipeline) : null
        const crewCheck = crewScope(crews, {
          token: String(args.crew || '').trim(),
          pipeline: pending.pipeline || null,
          crewRequired: Boolean(crewPipeline?.crewRequired),
        })
        if (!crewCheck.ok) throw new Error(`[${crewCheck.code}] ${crewCheck.message}`)

        const mode = effectiveMode()
        // The mode is read once and every later gate uses this value. Reading it
        // again after an await was how a mid-flight switch to paper could still
        // reach the live submit path with live credentials.
        const enforceLimits = limitsEnforced()
        const paperOnlyBlocked = paperOnlyRefusal({ paperOnly, mode, action: 'execute' })
        if (paperOnlyBlocked) throw new Error(paperOnlyBlocked)
        const broker = mode === 'broker-paper'
        // An approval belongs to the mode it was granted in: switching paper→live in
        // between must not upgrade an old paper ticket into a broker order.
        const modeCheck = ticketModeMismatch(pending, mode)
        if (modeCheck) throw new Error(`[${modeCheck.code}] ${modeCheck.message}`)
        // A shadow ticket is signed with book=paper/broker-paper: even in live
        // mode it may only fill the simulated ledger or the Longbridge paper
        // account, so it must not require live credentials or a live confirm.
        const shadow = pending.book === 'paper' && mode === 'live'
        const shadowBroker = pending.book === 'broker-paper' && mode === 'live'
        const brokerVenue = broker || shadowBroker
        const liveLike = (mode === 'live' || broker) && !shadow
        let creds = null
        let brokerPaperResolved = null
        if (shadowBroker) {
          brokerPaperResolved = await paperCredentials()
          if (!brokerPaperResolved) {
            throw new Error(
              '[PAPER_TOKEN_REQUIRED] 这张影子单要提交到长桥模拟账户，但当前没有模拟盘凭证；' +
                '请配置 paperCredentialsFile，或切到长桥模拟盘后再执行。',
            )
          }
          creds = (await brokerPaperAccount(brokerPaperResolved)).creds
        } else if (mode === 'live' && !shadow) creds = await requireCredentials()
        else if (broker) creds = (await brokerPaperAccount()).creds
        else creds = (await credentials()).creds
        // A paper-trading token must never reach the live submit path. The broker
        // would accept it and fill the paper account while the plugin reports live.
        if (mode === 'live' && !shadow && !shadowBroker && tokenAudience(creds).kind === 'paper') {
          throw new Error(
            '[PAPER_TOKEN] 当前 OpenAPI 凭证是模拟盘 token（lb_papertrading），不能执行实盘订单。' +
              '请换回实盘 accessToken，或切回模拟盘。',
          )
        }
        // And the reverse: a live token must never silently trade the paper account.
        if (brokerVenue && tokenAudience(creds).kind !== 'paper') {
          throw new Error(
            '[PAPER_TOKEN_REQUIRED] 当前 OpenAPI 凭证不是模拟盘 token（lb_papertrading），' +
              '长桥模拟盘模式拒绝执行；请换回模拟盘 token，或切回实盘。',
          )
        }

        // Fresh price: a proposal made on a stale quote must not execute silently.
        let quote = cliQuoteMap([pending.fields.symbol])?.[pending.fields.symbol] ?? null
        if (!quote && creds) {
          try {
            quote = quoteMap(await fetchQuotes(creds, [pending.fields.symbol]))[pending.fields.symbol] ?? null
          } catch {
            quote = null
          }
        }
        if (!quote && !liveLike) {
          // Paper mode may run without credentials; the public feed is enough to
          // notice a ticket that went stale, even if it is not authoritative.
          const fallback = await publicQuoteMap([pending.fields.symbol])
          quote = fallback?.[pending.fields.symbol] ?? null
        }
        const allowance = poolAllowance(
          pending.role,
          pending.fields.symbol,
          mode,
          quote ? { [pending.fields.symbol]: quote } : {},
          ticketId,
        )
        assertPoolAllowance(allowance)
        // A live fill on a quote older than maxQuoteAgeMs is a fill on history: the
        // drift check below would happily compare today's price with yesterday's.
        if (liveLike) {
          const age = quoteAgeMs(quote, Date.now(), { market: marketOf(pending.fields.symbol) })
          if (age === null) {
            throw new Error(
              `[STALE_QUOTE] ${pending.fields.symbol} 的行情没有时间戳，无法确认它是不是旧价；` +
                '实盘宁可拒绝也不在无法判定时效的价格上成交，请换一个行情源或稍后重试。',
            )
          }
          if (age > settings.maxQuoteAgeMs) {
            throw new Error(
              `[STALE_QUOTE] ${pending.fields.symbol} 的行情已经是 ${Math.round(age / 60000)} 分钟前的，` +
                `超过 maxQuoteAgeMs=${Math.round(settings.maxQuoteAgeMs / 1000)} 秒；实盘不在旧价上成交，请重新取行情。`,
            )
          }
        }

        const snapshotPrice = Number(pending.snapshot?.lastDone)
        const livePrice = num(quote?.lastDone)
        const hasSnapshot = Number.isFinite(snapshotPrice) && snapshotPrice > 0
        const hasLive = Number.isFinite(livePrice) && livePrice > 0
        if (liveLike && !hasLive) {
          throw new Error(
            `[NO_QUOTE] ${brokerVenue ? '长桥模拟盘' : '实盘'}执行前必须拿到 ${pending.fields.symbol} 的最新价核对漂移，但行情为空；` +
              '为了不盲下单，本次拒绝。稍后重试用 lb_execute_ticket，票据仍在有效期内。',
          )
        }
        if (liveLike && !hasSnapshot) {
          // Without a proposal snapshot there is nothing to compare against, so the
          // drift guard below would silently not run on a real order.
          throw new Error(
            `[NO_SNAPSHOT] 票据 ${ticketId} 没有提案时的价格快照，实盘无法核对漂移，拒绝执行；请重新 lb_propose。`,
          )
        }
        // Only a Sell that the real account can cover is an exit. Fetch the
        // broker holding once; unknown means "treat it as an entry" (fail closed).
        const liveHeld =
          (mode === 'live' || brokerVenue) && String(pending.fields.side) === 'Sell'
            ? brokerVenue
              ? await brokerPaperHeldQty(pending.fields.symbol, brokerPaperResolved)
              : await liveHeldQty(pending.fields.symbol)
            : null
        const riskReducing = reducesRisk(pending.fields, { mode, liveHeld })
        if (liveLike) {
          if (exec?.signal?.aborted) throw new Error('调用已取消，未提交订单。')
          const execCurrency = pending.fields.currency || currencyOfSymbol(pending.fields.symbol)
          const checked = validateOrder(
            { ...pending.fields, confirm: brokerVenue ? undefined : args.confirm },
            {
              config: settings,
              mode: 'live',
              checkConfirm: !brokerVenue,
              dailyCount: dailyCount(execCurrency),
              dailyNotional: dailyNotionalToday(execCurrency),
              // The confirmation is the ticket's own nonce: minted at proposal,
              // covered by the signature, single use. Only its HMAC is on the
              // ticket, so the tool path cannot read the code out of state.json.
              confirmNonceHash: pending.nonceHash,
              confirmInputHash: hashNonce(args.confirm),
              quote,
              recentOrders,
              ignoreTicketId: ticketId,
              poolAvailable: allowance.available,
              poolLabel: poolLabelFor(pending.role, allowance.currency),
              now: Date.now(),
              session: sessionState(marketOf(pending.fields.symbol), sessionNow(), { holidays: settings.marketHolidays }),
              holidays: settings.marketHolidays,
              reduceRisk: riskReducing,
              unlimited: shadowBroker ? true : !enforceLimits,
            },
          )
          if (!checked.ok) throw new Error(`[${checked.code}] ${checked.message}`)

          // Burn only after the confirmation passed: otherwise an unauthenticated
          // caller could kill an approved ticket by executing during a price move.
          if (hasSnapshot && hasLive) {
            const drift = Math.abs(livePrice - snapshotPrice) / snapshotPrice
            if (drift > settings.maxPriceDriftPct) {
              burnJournal.burn(ticketId)
              const consumedForDrift = consumeTicket(ticketId)
              if (consumedForDrift.ok) persistState()
              throw new Error(
                `[PRICE_DRIFT] ${pending.fields.symbol} 已从提案时的 ${price(snapshotPrice)} 走到 ${price(livePrice)}` +
                  `（${pct(drift)}，阈值 ${pct(settings.maxPriceDriftPct)}）。这张票作废，请重新提案。`,
              )
            }
          }
        } else if (hasSnapshot && hasLive) {
          const drift = Math.abs(livePrice - snapshotPrice) / snapshotPrice
          if (drift > settings.maxPriceDriftPct) {
            burnJournal.burn(ticketId)
            const consumedForDrift = consumeTicket(ticketId)
            if (consumedForDrift.ok) persistState()
            throw new Error(
              `[PRICE_DRIFT] ${pending.fields.symbol} 已从提案时的 ${price(snapshotPrice)} 走到 ${price(livePrice)}` +
                `（${pct(drift)}，阈值 ${pct(settings.maxPriceDriftPct)}）。这张票作废，请重新提案。`,
            )
          }
        }

        // The review snapshot can be minutes old: re-check the daily caps against
        // the counters as they stand right now, before burning the ticket.
        const recheckCurrency = pending.fields.currency || currencyOfSymbol(pending.fields.symbol)
        const recheck = validateOrder(
          { ...pending.fields, confirm: undefined },
          {
            config: settings,
            mode: 'paper',
            dailyCount: dailyCount(recheckCurrency),
            dailyNotional: dailyNotionalToday(recheckCurrency),
            quote,
            recentOrders,
            ignoreTicketId: ticketId,
            poolAvailable: allowance.available,
            poolLabel: poolLabelFor(pending.role, allowance.currency),
            now: Date.now(),
            session: sessionState(marketOf(pending.fields.symbol), sessionNow(), { holidays: settings.marketHolidays }),
            holidays: settings.marketHolidays,
            reduceRisk: riskReducing,
            unlimited: shadowBroker ? true : !enforceLimits,
          },
        )
        if (!recheck.ok) throw new Error(`[${recheck.code}] ${recheck.message}`)

        // The pipeline may have been closed or shrunk between review and execution:
        // a disabled pipeline, an edited whitelist or a used-up budget must stop it.
        const ticketPipeline = pending.pipeline ? pipelineById(pipelines, pending.pipeline) : null
        if (pending.pipeline && !ticketPipeline) {
          throw new Error(
            `[PIPELINE_UNKNOWN] 票据绑定的管线 ${pending.pipeline} 已经不在了（被删或未加载），票据作废，请重新提案。`,
          )
        }
        if (ticketPipeline) {
          if (ticketPipeline.enabled === false) {
            throw new Error(`[PIPELINE_DISABLED] 管线 ${pipelineLabel(ticketPipeline)} 已停用，票据不能执行。`)
          }
          const pipeCheck = pipelineCheck(
            ticketPipeline,
            pending.fields,
            quote,
            ticketId,
            liveLike ? 'live' : 'paper',
            riskReducing,
          )
          if (!pipeCheck.ok) throw new Error(`[${pipeCheck.code}] ${pipeCheck.message}`)
        }

        // Last look before the irreversible step: every slow check above (credentials,
        // quote, holdings, drift) awaited long enough for the panel to switch modes.
        // Submitting a live order while the panel says "本地模拟" is exactly the
        // confusion this refuses; the ticket is NOT burnt, so a retry still works.
        const modeAfterChecks = effectiveMode()
        if (modeAfterChecks !== mode) {
          throw new Error(
            `[MODE_CHANGED] 执行过程中交易模式从 ${mode} 变成了 ${modeAfterChecks}，这笔单没有提交；` +
              '票据仍然有效，切回原模式后重试，或重新提案。',
          )
        }

        const consumed = consumeTicket(ticketId)
        if (!consumed.ok) throw new Error(`[${consumed.code}] ${consumed.message}`)
        // Journal the burn before touching state.json: if the JSON write below fails,
        // the journal still prevents a restart from re-arming the ticket.
        burnJournal.burn(ticketId)
        if (persistState() === false) {
          throw new Error(
            '[PERSIST_FAILED] 票据已作废，但 state.json 写盘失败：为了不出现「重启后票据复活再执行一次」，本次不执行。请先修好 stateFile 的写权限再重试。',
          )
        }
        const order = consumed.ticket.fields
        // Attribution: which ticket, which pool, and the strongest evidence behind it.
        const meta = {
          ticketId,
          role: pending.role,
          pipeline: pending.pipeline ?? null,
          evidenceIds: pending.evidence?.evidenceIds || [],
          evidenceTier: tierOf(pending.evidence?.evidenceIds),
          reason: pending.thesis ? String(pending.thesis).slice(0, 160) : null,
          book: shadow ? 'shadow' : brokerVenue ? 'broker-paper' : 'paper',
          venue: brokerVenue ? 'broker-paper' : 'live',
          claimedConfidence: pending.evidence?.effective ?? pending.evidence?.claimed ?? null,
          evidenceSnapshot: pending.evidence?.snapshot || [],
        }

        if (mode === 'paper' || shadow) {
          const result = await placePaper(order, quote, pending.role, meta)
          if (!result.ok) {
            // Symmetry with the live path: a paper placement that never reached the
            // ledger must not leave the ticket burned, or the same idea cannot be
            // retried after fixing the cause (no cash, market closed, bad lot).
            const released = releaseTicket(ticketId, { reason: `${result.code}: ${result.message}`.slice(0, 160) })
            if (released.ok && persistState()) {
              burnJournal.unburn(ticketId)
              audit(auditFile, { event: 'ticket.released', ticketId, reason: String(result.code) })
            }
            throw new Error(`[${result.code}] ${result.message}`)
          }
          rememberOrder({ ...order, ticketId })
          audit(auditFile, {
            event: 'ticket.executed',
            ticketId,
            mode,
            book: meta.book,
            request: order,
            orderId: result.order?.id,
          })
          return (
            `[${shadow ? 'shadow' : 'paper'}] 已按票据 ${ticketId} 执行：${describeOrder(order)}\n${result.message}` +
            (result.warning ? `\n⚠️ ${result.warning}` : '') +
            (shadow
              ? '\n（实盘模式下的影子单：只进模拟账本，未提交任何真实订单；结果会回灌置信度模型。）'
              : '\n（模拟盘，未产生真实交易。）')
          )
        }

        // Reserve the daily slot before the broker round-trip: two concurrent live
        // executes would otherwise both pass the check and both bump afterwards.
        // A definitive rejection gives the slot back below. Broker paper is
        // unlimited and must not consume the live daily quota.
        meta.preCounted = true
        if (!brokerVenue) {
          bumpDaily(order.notional, order.currency)
          if (meta.pipeline) bumpPipelineDaily(meta.pipeline, order.notional, order.currency)
        } else {
          meta.counters = false
        }
        let result
        try {
          result = await placeLive(creds, order, args.remark, meta)
        } catch (error) {
          const message = String(error?.message || '')
          // A timeout may have reached the broker: the order could exist, so the
          // ticket must stay burnt. A clean rejection or a pre-submit failure means
          // nothing was placed — give the ticket and the daily slot back.
          // Structured, not text-matched: placeLive marks a broker refusal as
          // definitive; a timeout or a socket error leaves the outcome unknown and
          // the ticket burnt, because the order may well exist.
          const unknownOutcome = isUnknownSubmitOutcome(error)
          if (!unknownOutcome) {
            if (!brokerVenue) {
              unbumpDaily(order.notional, order.currency)
              if (meta.pipeline) unbumpPipelineDaily(meta.pipeline, order.notional, order.currency)
            }
            persistState()
            const released = releaseTicket(ticketId, { reason: message.slice(0, 160) })
            if (released.ok && persistState()) {
              burnJournal.unburn(ticketId)
              audit(auditFile, { event: 'ticket.released', ticketId, reason: message.slice(0, 160) })
            }
          } else {
            // The order may exist at the broker. Keep the ticket burnt but say so
            // in its state: retrying is the one action that must not happen.
            const unconfirmed = markTicketUnconfirmed(ticketId, { reason: message.slice(0, 160) })
            persistState()
            audit(auditFile, {
              event: 'ticket.unconfirmed',
              ticketId,
              reason: message.slice(0, 160),
              state: unconfirmed.ok ? 'unconfirmed' : 'unchanged',
            })
            error.message =
              `[BROKER_UNCONFIRMED] ${message}` +
              `｜这笔单可能已经到券商：票据 ${ticketId} 已标为 unconfirmed，不要重复提交；` +
              `用 lb_orders scope=today 核对 remark lbt:${ticketId}，查到后按回报处理。`
          }
          throw error
        }
        // A terminal partial fill should not consume the whole planned notional:
        // with a 10% fill the old code still counted 100% against today's cap.
        // Unknown/pending outcomes keep the conservative planned amount.
        const filledQty = Number(result.filled)
        const filledAvg = Number(result.avgPrice)
        const terminalStatus = Number.isFinite(Number(result.statusCode)) && !isPendingOrderStatus(result.statusCode)
        if (!brokerVenue && terminalStatus && filledQty > 0 && filledQty < order.quantity && filledAvg > 0) {
          const actualNotional = filledQty * filledAvg
          unbumpDaily(order.notional, order.currency)
          bumpDaily(actualNotional, order.currency)
          if (meta.pipeline) {
            unbumpPipelineDaily(meta.pipeline, order.notional, order.currency)
            bumpPipelineDaily(meta.pipeline, actualNotional, order.currency)
          }
          audit(auditFile, {
            event: 'daily.adjusted',
            ticketId,
            orderId: result.orderId,
            planned: order.notional,
            filled: actualNotional,
            filledQuantity: filledQty,
          })
        }
        rememberOrder({ ...order, ticketId })
        // The broker accepted it: record the id so only this plugin can cancel it
        // without an explicit override.
        rememberLiveOrder({
          orderId: result.orderId,
          symbol: order.symbol,
          pipeline: pending.pipeline || null,
          clientRequestId: result.clientRequestId,
          ticketId,
          venue: meta.venue,
        })
        const liveStateSaved = persistState()
        if (!liveStateSaved) {
          audit(auditFile, { event: 'state.persist_failed', after: 'live order', orderId: result.orderId })
        }
        audit(auditFile, {
          event: 'ticket.executed',
          ticketId,
          mode,
          request: order,
          orderId: result.orderId,
          status: result.status,
          filled: result.filled,
        })
        if (brokerVenue) {
          return [
            `[broker-paper${shadowBroker ? ' 影子单' : ''}] 已按票据 ${ticketId} 提交到长桥模拟账户：${describeOrder(order)}`,
            `订单号：${result.orderId}，券商回报状态 ${result.status}${result.filled ? `，已成交 ${result.filled}` : ''}` +
              (result.avgPrice ? `，成交均价 ${price(result.avgPrice)}` : ''),
            result.filled
              ? '这笔单进的是长桥模拟账户，不是插件本地 paper.json；用 lb_positions / lb_orders 复核。'
              : '订单已提交但尚未回报成交；用 lb_orders scope=detail 跟踪，别重复下单。',
            shadowBroker
              ? '（实盘低置信度影子单：只提交到长桥模拟账户，未产生任何真实订单，也不占实盘额度。）'
              : null,
            liveStateSaved
              ? null
              : '⚠️ 订单已被券商接受，但 state.json 写盘失败：重启后本插件可能忘记这个订单号，撤单前先用 lb_orders/券商客户端核对。',
          ]
            .filter((line) => line !== null)
            .join('\n')
        }
        return [
          `[live] 已按票据 ${ticketId} 提交真实订单：${describeOrder(order)}`,
          `订单号：${result.orderId}，券商回报状态 ${result.status}${result.filled ? `，已成交 ${result.filled}` : ''}` +
            (result.avgPrice ? `，成交均价 ${price(result.avgPrice)}` : ''),
          result.filled
            ? '这件事已经进了实盘账：记得用 lb_positions / lb_orders 复核，别在模拟盘上重复记账。'
            : '订单已提交但尚未回报成交；用 lb_orders scope=detail 跟踪，别重复下单。',
          liveStateSaved
            ? null
            : '⚠️ 订单已被券商接受，但 state.json 写盘失败：重启后本插件可能忘记这个订单号，撤单前先用 lb_orders/券商客户端核对。',
        ]
          .filter((line) => line !== null)
          .join('\n')
      },
    }),

    tool({
      name: 'lb_pipeline',
      description:
        '管理资金管线：一条管线 = 一笔钱 + 一个方向 + 它自己的团队。' +
        'create 只需要三样：pool（short/long）、capital（这笔钱多少）、theme（方向一句话，例如「港股半导体」「短久期债券」）。' +
        '币种由资金决定（HKD 做港股、USD 做美股、CNH 做 A 股），市场随之固定；标的白名单与资产类别交给这条管线的团队自己定。' +
        '每条管线的单笔/总额/每日笔数/每日名义/持仓数上限按资金自动推导（总额=资金、单笔 25%、每日 4 笔且 50%、持仓 5），也可用 caps 覆盖。' +
        'lb_propose 与 lb_execute_ticket 必须指定管线：白名单外、跨币种、超单笔/每日上限的单一律拒绝（PIPELINE_* 错误码）。' +
        '模拟盘还硬检查总额、持仓数和跨管线冲突；实盘因券商持仓无法按管线归因，这三项明确不检查（输出 enforced:false），不要当成已覆盖。' +
        '白名单是硬约束——插件不识别行业分类，方向要由团队写进 symbols。' +
        '管线有团队时（lb_crew open），下单要带 crew 凭证；但团队凭证只能交易，改白名单/上限/资金一律要人来做。' +
        '工具侧只读：create/update/enable/disable/remove 是人的操作，调用会返回 HUMAN_ONLY；请人在面板里改。' +
        'action=list 只读；create 写资金要 confirm="CAPITAL"，update 要 confirm="UPDATE"（改资金再要 CAPITAL），remove 要 confirm="DELETE"；都写审计。' +
        '新管线的额度之和不能超过所属池的预算（POOL_QUOTA），避免建出一堆永远下不了单的管线。',
      parameters: {
        action: {
          type: 'string',
          required: true,
          description: 'list / create / update / enable / disable / remove / decisions。',
        },
        pipeline: { type: 'string', description: '管线编号，例如 PL000001。' },
        pool: { type: 'string', description: 'create：short（短线池）或 long（长线池）。' },
        capital: {
          type: 'number',
          description: 'create：这条管线的资金，正数（默认币种 HKD）。例如 200000 就是 20 万。',
        },
        currency: { type: 'string', description: 'create：资金币种 HKD / USD / CNH（也接受 CNY 写成 CNH）。' },
        theme: { type: 'string', description: 'create / update：方向一句话，例如「港股半导体」「短久期债券」。' },
        name: { type: 'string', description: 'create / update：管线名字；不填会用方向当名字。' },
        kind: { type: 'string', description: `可选：资产类别，${KINDS.join(' / ')}；不填是 mixed，由团队判断后改。` },
        riskLevel: { type: 'string', description: `可选：风险等级，${RISK_LEVELS.join(' / ')}。` },
        markets: { type: 'array', description: `可选：允许的市场，${MARKETS.join(' / ')}（默认由币种决定）。` },
        symbols: { type: 'array', description: `create / update：标的白名单（最多 ${MAX_SYMBOLS} 个）。` },
        caps: {
          type: 'object',
          additionalProperties: true,
          description: '可选：覆盖自动推导的上限 {maxNotional, maxOrderNotional, maxDailyOrders, maxDailyNotional, maxPositions}。',
        },
        note: { type: 'string', description: '备注，最多 200 字。' },
        crew: { type: 'string', description: '团队凭证（lb_crew open 生成）。凭证只能交易：带凭证改管线配置会被 CREW_SCOPE 拒绝。' },
        confirm: { type: 'string', description: 'update 需要 UPDATE；改资金需要 CAPITAL；remove 需要 DELETE。' },
      },
      output: TEXT_OUTPUT,
      async execute(args) {
        const action = String(args.action || '').trim().toLowerCase()
        const pipelineId = String(args.pipeline || '').trim().toUpperCase()
        if (!['list', 'decisions'].includes(action)) humanOnly()

        const overview = () => {
          const lines = []
          const items = pipelinesOf(pipelines)
          if (!items.length) {
            lines.push(
              '还没有管线。先建一条，例如：',
              'lb_pipeline action=create pool=short name="港股半导体" kind=equity riskLevel=high theme="港股半导体" currency=HKD markets=["HK"] symbols=["700.HK","9988.HK"]',
              '（不设白名单的管线会被 DIRECT_UNSET 直接拒；债券/低风险用 kind=bond + riskLevel=low。）',
            )
            return lines
          }
          const rows = [['编号', '名称', '池', '方向', '资金', '白名单', '持仓市值', '挂单', '今日笔数', '团队', '状态']]
          for (const pipeline of items) {
            const { exposure, daily } = pipelineRow(pipeline)
            const crew = pipelineCrew(pipeline.id)
            rows.push([
              pipeline.id,
              pipeline.name,
              POOL_LABEL[pipeline.pool] || pipeline.pool,
              describeDirection(pipeline.direction),
              pipeline.capital ? `${capitalText(pipeline.capital)}（资金）` : `${money(pipeline.caps?.maxNotional, pipeline.currency)}（额度）`,
              `${pipeline.symbols?.length || 0} 个`,
              money(exposure.marketValue, pipeline.currency),
              `${money(exposure.restingNotional, pipeline.currency)}/${exposure.restingCount}`,
              `${daily.count}/${pipeline.caps?.maxDailyOrders ?? '?'}`,
              crew ? (crew.enabled ? crew.id : `${crew.id}（关闭）`) : '未开',
              pipeline.enabled === false ? '已停用' : '启用',
            ])
          }
          lines.push(table(rows))
          lines.push('', '上限与白名单：')
          for (const pipeline of items) {
            lines.push(
              `  ${pipeline.id} ${pipeline.name}：单笔/总额/每日/每日名义/持仓 ${capsText(pipeline.caps)}` +
                `｜市场 ${(pipeline.markets || []).join('/') || 'HK'}` +
                `｜白名单 ${(pipeline.symbols || []).join(', ') || '（空）'}`,
            )
          }
          const sums = capsByPool(pipelines)
          const poolLines = []
          for (const [poolId, byCurrency] of Object.entries(sums)) {
            const parts = Object.entries(byCurrency).map(([currency, total]) => `${money(total, currency)}`)
            poolLines.push(`${POOL_LABEL[poolId] || poolId} 管线总额度 ${parts.join(' + ')}`)
          }
          if (poolLines.length) {
            lines.push('', ...poolLines, '（管线总额度之和不应超过所属池预算，超出部分会先被池校验拦住。）')
          }
          return lines
        }

        if (action === 'list') {
          return overview().join(NL)
        }

        if (action === 'decisions') {
          const rows = recentDecisions(pipelines, { pipelineId: pipelineId || null, limit: 10 })
          if (!rows.length) return '还没有管线变更记录。'
          return [
            table([
              ['时间', '动作', '管线', '变化'],
              ...rows.map((row) => [
                ts(row.at),
                row.action || '',
                row.pipelineId || '',
                row.after ? `${row.after.name || ''} ${row.after.caps ? capsText(row.after.caps) : ''}` : (row.note || ''),
              ]),
            ]),
          ].join(NL)
        }

        throw new Error('[BAD_ACTION] action 只能是 list / create / update / enable / disable / remove / decisions。')
      },
    }),

    tool({
      name: 'lb_pools',
      description:
        '查看长短线资金池：两池权重、按币种的预算/已用/可用、当前策略指令、最近的调整决策。' +
        '资金池是名义额度上限（现金仍然是同一个账户），短线提案只能动用短线池、长线只能用长线池。只读。' +
        '短线/长线 Agent 在提出任何交易前应先看这里，知道自己的额度多大、指令是什么。',
      parameters: {},
      output: TEXT_OUTPUT,
      async execute() {
        const mode = effectiveMode()
        const quotes = (await optionalQuotes()) || {}
        const view = poolView(mode, quotes)
        const pending = pendingCommitments()
        const lines = [
          `资金池（${mode === 'paper' ? '模拟盘，额度生效' : '实盘，仅作建议：无法可靠读取真实持仓，本插件不在此拦截'}）`,
          `短线 ${(pools.weights.short * 100).toFixed(0)}% ／ 长线 ${(pools.weights.long * 100).toFixed(0)}%` +
            `（单次最多调 ${MAX_STEP * 100} 个百分点，区间 ${MIN_WEIGHT * 100}%~${MAX_WEIGHT * 100}%，每天一次）`,
        ]

        if (!view.rows.length) {
          lines.push('', '账本为空，没有可分配的资金。先配置凭证或往模拟盘里放点资金。')
        } else {
          const rows = view.rows.map((row) => [
            POOL_LABEL[row.pool],
            row.currency,
            money(row.equity, row.currency),
            `${(row.weight * 100).toFixed(0)}%`,
            money(row.budget, row.currency),
            money(row.used, row.currency),
            money(row.available, row.currency),
            `${(row.utilization * 100).toFixed(0)}%`,
          ])
          lines.push('', table([['池', '币种', '权益', '权重', '预算', '已用', '可用', '占用率'], ...rows]))
          const resting = view.rows.filter((row) => row.resting > 0)
          if (resting.length) {
            lines.push('', `其中挂单占用：${resting.map((r) => `${POOL_LABEL[r.pool]} ${money(r.resting, r.currency)}`).join('，')}`)
          }
          const unassigned = view.usage.unassigned.symbols.length
          if (unassigned) {
            lines.push(`另有 ${unassigned} 个未归属持仓（资金池功能上线前建的），不计入任何一池的已用。`)
          }
          for (const row of view.rows) {
            const held = pending[row.pool]?.[row.currency] || 0
            if (held > 0) {
              lines.push(`已过审待执行：${POOL_LABEL[row.pool]} 占 ${money(held, row.currency)}（已从可用里扣掉）`)
            }
          }
        }

        const pipeItems = pipelinesOf(pipelines)
        if (pipeItems.length) {
          lines.push('', '管线（池下面的子额度，lb_propose 必须指定）：')
          const pipeRows = [['编号', '名称', '池', '方向', '币种', '白名单', '持仓市值', '挂单', '今日', '状态']]
          for (const pipeline of pipeItems) {
            const { exposure, daily } = pipelineRow(pipeline)
            pipeRows.push([
              pipeline.id,
              pipeline.name,
              POOL_LABEL[pipeline.pool] || pipeline.pool,
              describeDirection(pipeline.direction),
              pipeline.currency,
              `${pipeline.symbols?.length || 0} 个`,
              money(exposure.marketValue, pipeline.currency),
              money(exposure.restingNotional, pipeline.currency),
              `${daily.count}/${pipeline.caps?.maxDailyOrders ?? '?'}`,
              pipeline.enabled === false ? '已停用' : '启用',
            ])
          }
          lines.push(table(pipeRows))
          for (const pipeline of pipeItems) {
            lines.push(`  ${pipeline.id} 单笔/总额/每日/每日名义/持仓 ${capsText(pipeline.caps)}`)
          }
        } else {
          lines.push('', '还没有管线：用 lb_pipeline action=create 建一条（白名单为空会拒一切下单）。')
        }

        for (const id of POOL_IDS) {
          const directive = pools.directives[id]
          const bits = []
          if (directive.note) bits.push(directive.note)
          if (directive.focus?.length) bits.push(`关注 ${directive.focus.join('、')}`)
          if (directive.maxNewPositions !== null && directive.maxNewPositions !== undefined) {
            bits.push(`最多 ${directive.maxNewPositions} 个新仓`)
          }
          lines.push('', `${POOL_LABEL[id]}指令${directive.at ? `（${ts(directive.at)}）` : ''}：${bits.length ? bits.join('；') : '未设置'}`)
        }

        const recent = (pools.decisions || []).slice(-2).reverse()
        if (recent.length) {
          lines.push('', '最近调整：')
          for (const d of recent) {
            lines.push(
              `- ${ts(d.at)} ${(d.after.short * 100).toFixed(0)}/${(d.after.long * 100).toFixed(0)}｜${String(d.rationale || '').slice(0, 120)}`,
            )
          }
        }
        lines.push('', `决策文件：${loadedPools.file}`)
        if (loadedPools.recovered) lines.push(`注意：原文件无法解析，已改名保留为 ${loadedPools.recovered}，当前按默认权重运行。`)
        return lines.join('\n')
      },
    }),

    tool({
      name: 'lb_performance',
      description:
        '按资金池统计交易结果：成交笔数、买卖次数、胜率、已实现盈亏、佣金、持仓浮盈、以及最近每天的实现盈亏。' +
        '数据来自模拟盘账本（实盘只看得到本插件提交的单，不代表全账户）。策略调度 Agent 用它判断该给哪个池加钱。只读。',
      parameters: {
        days: { type: 'number', description: '统计最近多少天，默认 30，最大 365。' },
      },
      output: TEXT_OUTPUT,
      async execute(args) {
        if (effectiveMode() === 'broker-paper') {
          throw new Error(
            '[MODE_BROKER_PAPER] 长桥模拟盘的成交与持仓在券商账户里，插件本地 paper.json 不记录这些单；' +
              '请用 lb_orders / lb_positions 查看券商回报，或切回插件模拟盘看本地绩效。',
          )
        }
        const days = Math.min(365, Math.max(1, Math.round(Number(args.days) || 30)))
        const quotes = (await optionalQuotes()) || {}
        const perf = performanceOf(paper.state, { days, priceMap: quotes })
        return performanceReport(perf, { positions: paper.state, pipelines, days })
      },
    }),

    tool({
      name: 'lb_allocate',
      description:
        '调整长短线资金池的权重与策略指令（这是资金分配，不是下单）。' +
        '权重是两池各占本金的百分比，必须相加等于 1；单次调整幅度上限 20 个百分点，每天最多调一次，且必须写 rationale。' +
        '必须申报 confidence 并用 evidenceIds 指向已登记证据，生效置信度按证据强度封顶（下限 ' +
        `${MIN_CONFIDENCE}，目标 ${TARGET_CONFIDENCE}）；证据不足时会被下调，lb_outlook 可审计。` +
        '指令（note/focus/maxNewPositions）是硬约束：focus 之外的标的、超出 maxNewPositions 的新仓会被 lb_propose 直接拒绝。' +
        '职责边界：这个工具不能下单、不能改单，只能分配额度。' +
        '工具侧已禁用：任何调用都会返回 HUMAN_ONLY；资金分配只在人自己的面板里做，交易团队不能调池子权重或指令。',
      parameters: {
        shortWeight: { type: 'number', description: '短线池权重，0.05~0.95；和 longWeight 必须同时给且相加为 1。' },
        longWeight: { type: 'number', description: '长线池权重，0.05~0.95。' },
        shortNote: { type: 'string', description: '给短线 Agent 的策略指令，≤200 字，例如「只做当日强势股，单笔不超过池内 10%」。' },
        longNote: { type: 'string', description: '给长线 Agent 的策略指令，≤200 字。' },
        shortFocus: { type: 'array', items: { type: 'string' }, description: '短线重点标的，最多 10 个，如 ["700.HK"]；非空即成为硬约束。' },
        longFocus: { type: 'array', items: { type: 'string' }, description: '长线重点标的，最多 10 个。' },
        shortMaxPositions: { type: 'number', description: '短线池最多同时持有几个新仓，0~20（含已审未执行）。' },
        longMaxPositions: { type: 'number', description: '长线池最多同时持有几个新仓，0~20。' },
        rationale: { type: 'string', required: true, description: '为什么这样调：引用 lb_performance 的数字，至少 8 个字。' },
        confidence: {
          type: 'number',
          required: true,
          description: `这次调度判断的置信度（0~1），低于 ${MIN_CONFIDENCE} 直接拒；证据不足会被下调。`,
        },
        evidenceIds: { type: 'array', description: '支撑这次调度的证据编号（E000001 形式）。' },
        crew: {
          type: 'string',
          description: '不要填。团队凭证只能交易，带凭证调资金池会被 CREW_SCOPE 拒绝（额度归人）。',
        },
      },
      output: TEXT_OUTPUT,
      async execute() {
        humanOnly()
      },
    }),

    tool({
      name: 'lb_crew',
      description:
        '管线团队：一条管线配一个 agent 团队（方向研究员 / 交易员 / 风控审核 / 执行巡检四顶帽子）。' +
        'open 会建团队并返回一段可直接粘贴的提示词（含 crew 凭证）：把这段提示词交给一个 subagent，' +
        '它就只能动这一条管线——管线由凭证反解，给别的管线会被 CREW_SCOPE 拒绝。' +
        '团队开着的时候，这条管线的下单必须带 crew 凭证（CREW_REQUIRED）；轮换后旧凭证立刻失效。' +
        '凭证只能交易：白名单/上限/方向/资金都归人，带凭证去改会被拒。' +
        '工具侧只能 open/list/prompt；rotate/close/remove 是人的终止开关，调用会返回 HUMAN_ONLY，请人在面板里操作。' +
        'open/prompt 要出示凭证（团队编号不算）；close/remove 不会把管线交回给人——那一步只在人自己的面板里。' +
        'list 只读；其余会写团队文件与审计；remove 还要 confirm="DELETE"。',
      parameters: {
        action: { type: 'string', required: true, description: 'open / list / rotate / close / prompt / remove。' },
        pipeline: { type: 'string', description: 'open：管线编号，例如 PL000001。' },
        crew: { type: 'string', description: '团队凭证 token（不是团队编号）。open 已有团队时也需要；rotate / close / prompt / remove 必填。' },
        name: { type: 'string', description: 'open：团队名字（可不填，默认用管线编号）。' },
        confirm: { type: 'string', description: 'remove：必须写 DELETE。' },
      },
      output: TEXT_OUTPUT,
      async execute(args) {
        const action = String(args.action || '').trim().toLowerCase()
        const pipelineId = String(args.pipeline || '').trim().toUpperCase()
        const crewToken = String(args.crew || '').trim()
        if (['rotate', 'close', 'remove'].includes(action)) humanOnly()

        // The team id is printed by lb_crew list and shown in the panel, so it is
        // not a secret and must never authorise anything. Only the token does.
        const requireToken = (label) => {
          const crew = crewByExactToken(crewToken)
          if (crew && crew.enabled === false) {
            throw new Error('[CREW_CLOSED] 这个团队已经关闭；关闭是终止开关，旧凭证不能复活它，请人在面板里重新开团队。')
          }
          if (!crew) {
            throw new Error(
              `[CREW_REQUIRED] ${label}要出示团队凭证 crew=<TOKEN>。团队编号（CR000001）不是凭证——它在 list 里就能看到。` +
                '凭证只在 open / rotate / prompt 的输出里给出；找不到就让人在自己的面板里操作。',
            )
          }
          return crew
        }

        if (action === 'list' || action === 'status') {
          const items = Array.isArray(crews.items) ? crews.items : []
          if (!items.length) {
            return [
              '还没有团队。',
              '给一条管线开一个：lb_crew action=open pipeline=PL000001 → 会返回可直接粘贴的团队提示词。',
            ].join(NL)
          }
          const rows = [['团队', '管线', '角色', '状态', '更新']]
          for (const crew of items) {
            const pipeline = pipelineById(pipelines, crew.pipeline)
            rows.push([
              crew.id,
              `${crew.pipeline}${pipeline ? ` ${pipeline.name}` : '（管线已删除）'}`,
              (crew.roles || []).join('/'),
              crew.enabled ? '启用' : '已关闭',
              ts(crew.updatedAt),
            ])
          }
          return [
            table(rows),
            '',
            '团队开着的管线：下单必须带 crew 凭证；要人工直接操作，请在人自己的面板里关闭团队。',
            '凭证只在 open / rotate / prompt 的输出里给出——而且这三件事本身都要先出示凭证。',
          ].join(NL)
        }

        if (action === 'open') {
          const pipeline = pipelineById(pipelines, pipelineId)
          if (!pipeline) throw new Error(`[PIPELINE_UNKNOWN] 没有管线 ${pipelineId || '（未指定）'}，用 lb_pipeline list 看。`)
          const existing = pipelineCrew(pipeline.id)
          const holdsToken = existing && String(existing.token || '').toUpperCase() === crewToken.toUpperCase()
          if (existing && !holdsToken) {
            throw new Error(
              `[CREW_EXISTS] 管线 ${pipeline.id} 已经有团队 ${existing.id}${existing.enabled ? '' : '（已关闭）'}。` +
                `要拿它的提示词请 lb_crew action=prompt crew=<凭证>；要换人接收请先 rotate。` +
                '团队一旦开出来，凭证只发给持凭证的人——重新 open 不能把凭证再发一遍。',
            )
          }
          const result = openCrew(crews, { pipeline: pipeline.id, name: args.name })
          if (!result.ok) throw new Error(`[${result.code}] ${result.message}`)
          if (!setCrewRequired(pipeline, true)) {
            throw new Error(`[PERSIST_FAILED] 管线 ${pipeline.id} 的“必须带凭证”标记没能写盘；团队已建好但不能投入使用，请检查磁盘后重开团队。`)
          }
          saveOrThrow('团队', persistCrews())
          audit(auditFile, { event: 'crew.opened', crewId: result.crew.id, pipelineId: pipeline.id, reopened: result.reopened })
          const lines = [
            result.created
              ? `已给管线 ${pipeline.id}（${pipeline.name}）开了团队 ${result.crew.id}。`
              : result.reopened
                ? `团队 ${result.crew.id} 原来是关着的，已重新打开，并换了新凭证（旧凭证作废）。`
                : `管线 ${pipeline.id} 已经有团队 ${result.crew.id}，凭证未变。`,
            '把下面这段原样交给一个 subagent（或一个角色），它就只能操作这条管线：',
            '',
            crewBrief(result.crew, pipeline, { poolLabel: POOL_LABEL[pipeline.pool] || pipeline.pool }),
            '',
            '团队开着时这条管线的下单必须带 crew 凭证；收工用 lb_crew action=close crew=<凭证>。',
          ]
          return lines.join(NL)
        }

        const crew = requireToken('看提示词')

        if (action === 'prompt') {
          const pipeline = pipelineById(pipelines, crew.pipeline)
          if (!pipeline) throw new Error(`[PIPELINE_UNKNOWN] 团队 ${crew.id} 指向的管线不在了。`)
          return [
            `团队 ${crew.id}（${crew.enabled ? '启用' : '已关闭'}）的提示词：`,
            '',
            crewBrief(crew, pipeline, { poolLabel: POOL_LABEL[pipeline.pool] || pipeline.pool }),
          ].join(NL)
        }

        throw new Error('[BAD_ACTION] action 只能是 open / list / rotate / close / prompt / remove。')
      },
    }),

    tool({
      name: 'lb_evidence',
      description:
        '登记/查看/删除「判断依据」的来源，并按来源可靠性和时效打分。action=add 时给 url 或 title，' +
        '系统按域名分级：交易所/监管披露 0.95 > 公司公告 0.90 > 通讯社 0.80 > 门户媒体 0.60 > 社交 0.35 > 模型推理 0.30；' +
        '越旧越打折（半衰期从几小时到一个月）。同一站点只按最好的一条计。这些分数决定 lb_propose 能申报的最高置信度。' +
        'action=list 看已登记证据与某标的的证据强度；action=drop 删掉一条。' +
        '证据可以挂在某条管线上（pipeline 或 crew 凭证），那条线的置信度才吃这份加分；不挂=全账户级，所有管线都能用。',
      parameters: {
        action: { type: 'string', required: true, description: 'add / list / drop。' },
        pipeline: { type: 'string', description: '这条证据算哪条管线的功课（例如 PL000001）；不填=全账户级，所有管线都能用。' },
        crew: { type: 'string', description: '团队凭证 token：用它登记会自动记到该团队的管线上。' },
        url: { type: 'string', description: '来源链接（add 用）。短链会被当作来源不明。' },
        title: { type: 'string', description: '这条证据说了什么（add 用，≤200 字）。' },
        summary: { type: 'string', description: '关键数字或结论摘要（≤600 字）。' },
        symbol: { type: 'string', description: '关联标的，例如 700.HK；不填表示对整个市场有效。' },
        direction: { type: 'string', description: 'bullish / bearish / neutral，用来检测来源之间是否互相矛盾。' },
        kind: { type: 'string', description: '强制指定等级：filing / company / wire / media / social / internal / unknown。' },
        publishedAt: { type: 'string', description: '发布时间（ISO 或毫秒时间戳）；不填按现在算。' },
        evidenceId: { type: 'string', description: 'drop 用，例如 E000001。' },
        confirm: { type: 'string', description: 'drop 必须写 DROP。' },
        limit: { type: 'number', description: 'list 最多显示几条，默认 20。' },
      },
      output: TEXT_OUTPUT,
      async execute(args) {
        const action = String(args.action || '').trim().toLowerCase()
        if (action === 'drop') humanOnly()
        if (action === 'add') {
          const pipelineId = scopePipeline(args.pipeline, args.crew)
          // Await the URL check before saving: the item's `verified` flag is what
          // later aggregates read, and an unverified source must not persist as if
          // it had been confirmed.
          const evidenceBefore = JSON.parse(JSON.stringify(evidenceState))
          const result = await addVerifiedEvidence(evidenceState, {
            symbol: args.symbol,
            url: args.url,
            title: args.title,
            summary: args.summary,
            publishedAt: args.publishedAt,
            direction: args.direction,
            kind: args.kind,
            now: Date.now(),
            pipelineId,
            settings,
          })
          if (!result.ok) throw new Error(`[${result.code}] ${result.message}`)
          if (!saveEvidence(loadedEvidence.file, evidenceState)) {
            Object.assign(evidenceState, evidenceBefore)
            throw new Error(`[SAVE_FAILED] 证据没能写入 ${loadedEvidence.file}，本次登记不生效。`)
          }
          audit(auditFile, {
            event: 'evidence.added',
            evidenceId: result.item.id,
            symbol: result.item.symbol,
            tier: result.item.tier,
            score: result.item.score,
            url: result.item.url,
            pipelineId: result.item.pipelineId,
          })
          const agg = aggregate(evidenceState.items, { symbol: result.item.symbol, scope: pipelineId })
          return [
            `已登记 ${result.item.id}：${result.item.tierLabel}（基础分 ${result.item.base}，时效系数 ${result.item.freshness.toFixed(2)}，得分 ${result.item.score.toFixed(3)}）`,
            result.item.verified
              ? '链接校验：通过（抓到了页面，按该等级的完整分数计）'
              : `链接校验：未通过／未做（${result.verifyNote || 'unverified'}），得分按半价计；` +
                '不能验证的链接不应该撑起高置信度，可换交易所公告或公司公告的直达链接。',
            result.item.url ? `链接：${result.item.url}` : '没有链接：按来源不明处理。',
            result.item.symbol ? `标的：${result.item.symbol}` : '适用范围：全市场',
            result.item.pipelineId
              ? `归属：${result.item.pipelineId}（只有这条线的置信度吃这份加分）`
              : '归属：全账户级（所有管线都能用；想隔离就带 pipeline 或 crew 登记）',
            '',
            `该标的${pipelineId ? `（按 ${pipelineId} 的口径）` : ''}最新证据强度 ${(agg.strength * 100).toFixed(0)}%，独立来源 ${agg.independent} 个，` +
              `最多支撑置信度 ${(agg.cap * 100).toFixed(0)}%` +
              (agg.conflict ? '（来源方向矛盾，已被扣分）' : ''),
          ].join('\n')
        }

        if (action !== 'list') throw new Error('action 只能是 add / list / drop。')
        const symbol = args.symbol ? String(args.symbol).trim().toUpperCase() : null
        const scope = scopePipeline(args.pipeline, args.crew)
        const limit = clampLimit(args.limit, { zeroAsFallback: false })
        const now = Date.now()
        const items = evidenceState.items
          .filter((item) => !symbol || !item.symbol || item.symbol === symbol)
          .filter((item) => !scope || !item.pipelineId || String(item.pipelineId).toUpperCase() === scope)
          .slice(-limit)
        const rows = [
          ['ID', '等级', '得分', '标的', '方向', '时间', '归属', '标题'],
          ...evidenceTableRows(items, { now, scoreEvidence }),
        ]
        const agg = aggregate(evidenceState.items, { symbol, scope })
        const counts = scopeCounts(evidenceState.items)
        const countLine = evidenceCountLine(counts)
        return [
          symbol ? `${symbol} 的证据（含全市场证据）：` : scope ? `${scope} 的证据（含全账户级）：` : '全部证据：',
          table(rows),
          '',
          `证据强度 ${(agg.strength * 100).toFixed(0)}%，独立来源 ${agg.independent} 个，最多支撑置信度 ${(agg.cap * 100).toFixed(0)}%` +
            (scope ? `（口径：${scope} 自己的 + 全账户级）` : '') +
            '。',
          agg.unverified > 0
            ? `其中 ${agg.unverified} 条没有通过链接校验（未抓取/内容不匹配），得分按半价计；` +
              (agg.unverifiedCap
                ? '没有任何一条核实过，置信度上限被压到 60%，低于下单门槛——补一条能被抓到的交易所/公司公告链接。'
                : '想拿到更高置信度，优先补能被抓到的原始披露。')
            : '',
          countLine ? `库内分布：${countLine}` : '',
          '把证据编号填进 lb_propose 的 evidenceIds / lb_allocate 的 evidenceIds。',
        ]
          .filter((line) => line !== '')
          .join('\n')
      },
    }),

    tool({
      name: 'lb_forecast',
      description:
        '写下可结算的预判（把观点变成账），或结算到期预判。action=create 需要 symbol/direction/horizonDays/confidence；' +
        'direction 是 up / down / sideways，targetPrice 可选（给了就按结算价是否达到目标价判定，没给按结算价相对基准价的方向判定；不看盘中是否短暂触及）。' +
        'action=settle 用当时的实际价格结算，结算结果会反馈到置信度系数：长期判错的人拿不到高置信度。' +
        '可以挂在某条管线上（pipeline 或 crew 凭证），list 时按线看命中率；不挂=全账户级。',
      parameters: {
        action: { type: 'string', required: true, description: 'create / settle / list。' },
        pipeline: { type: 'string', description: '这条预判算哪条管线的（create/list 用）；不填=全账户级。' },
        crew: { type: 'string', description: '团队凭证 token：create 时自动记到该团队的管线。' },
        symbol: { type: 'string', description: '标的代码（create 必填）。' },
        role: { type: 'string', description: 'short / long / allocator，默认 allocator。' },
        direction: { type: 'string', description: 'up / down / sideways。' },
        targetPrice: { type: 'number', description: '目标价（可选）。' },
        horizonDays: { type: 'number', description: '预判周期（天），1~365。' },
        confidence: { type: 'number', description: '这条预判的置信度（0.5~1），同样按证据封顶。' },
        evidenceIds: { type: 'array', description: '支撑这条预判的证据编号。' },
        thesis: { type: 'string', description: '一句话理由（≤800 字）。' },
        forecastId: { type: 'string', description: 'settle 用，例如 F000001。' },
        price: { type: 'number', description: 'settle 用：结算价；不填则按最新行情。' },
      },
      output: TEXT_OUTPUT,
      async execute(args) {
        const action = String(args.action || '').trim().toLowerCase()

        if (action === 'create') {
          const symbol = String(args.symbol || '').trim().toUpperCase()
          const role = String(args.role || 'allocator').trim().toLowerCase()
          const pipelineId = scopePipeline(args.pipeline, args.crew)
          const info = confidenceFor(role, symbol, args.confidence, args.evidenceIds, pipelineId)
          if (!info.resolved.ok) throw new Error(`[${info.resolved.code}] ${info.resolved.message}`)

          // The base price decides whether the call made money, so it comes from a market
          // feed whenever one is reachable; a caller-supplied price is a marked fallback.
          const { price: basePrice, source: baseSource, sourceKind: baseSourceKind } = basePriceChoice(await marketPriceOf(symbol), args.price)

          const forecastsBefore = JSON.parse(JSON.stringify(forecastsState))
          const result = createForecast(forecastsState, {
            symbol,
            role,
            pipelineId,
            direction: args.direction,
            targetPrice: args.targetPrice,
            horizonDays: args.horizonDays,
            confidence: info.resolved.effective,
            effectiveConfidence: info.resolved.effective,
            evidenceIds: Array.isArray(args.evidenceIds) ? args.evidenceIds : [],
            evidenceSnapshot: info.snapshot,
            basePrice,
            // Where the base came from decides whether a settled call is a strong
            // sample (market feed) or the caller grading its own homework.
            baseSource: baseSourceKind,
            thesis: args.thesis,
            now: Date.now(),
          })
          if (!result.ok) throw new Error(`[${result.code}] ${result.message}`)
          if (!saveForecasts(loadedForecasts.file, forecastsState)) {
            Object.assign(forecastsState, forecastsBefore)
            throw new Error(`[SAVE_FAILED] 预判没能写入 ${loadedForecasts.file}，本次记录不生效。`)
          }
          audit(auditFile, {
            event: 'forecast.created',
            forecastId: result.item.id,
            symbol,
            direction: result.item.direction,
            confidence: result.item.confidence,
            basePrice,
            baseSource,
            dueAt: result.item.dueAt,
            pipelineId: result.item.pipelineId,
          })
          return [
            `预判 ${result.item.id} 已记录：${symbol} ${result.item.direction}，${result.item.horizonDays} 天后（${ts(result.item.dueAt)}）结算`,
            forecastBaseLine({ price: basePrice, source: baseSource, targetPrice: result.item.targetPrice }, { price }),
            ...confidenceLines(info, symbol),
            `理由：${String(args.thesis || '（未写）').slice(0, 160)}`,
          ].join('\n')
        }

        if (action === 'settle') {
          const forecastId = String(args.forecastId || '').trim().toUpperCase()
          const known = forecastsState.items.find((item) => item.id === forecastId)
          if (!known) throw new Error(`[NOT_FOUND] 没有预判 ${forecastId}。`)
          // A settled forecast decides the model's calibration, so the price must come from a
          // market feed. A caller-supplied price is only a last resort (and gets marked as such).
          const callerPrice = Number(args.price) > 0 ? Number(args.price) : null
          const market = await marketPriceOf(known.symbol)
          const { settlePrice, priceSource } = settlePriceChoice(market, args.price)
          if (!settlePrice) {
            throw new Error('结算需要一个价格：本机行情源拿不到价时，才由调用方给 price（会被标成「调用方提供」并写进审计）。')
          }
          const skewNote = settleSkewNote({
            callerPrice,
            marketPrice: market?.price,
            price,
            pct,
          })
          const forecastsBefore = JSON.parse(JSON.stringify(forecastsState))
          const result = settleForecast(forecastsState, forecastId, { price: settlePrice, now: Date.now(), priceSource })
          if (!result.ok) throw new Error(`[${result.code}] ${result.message}`)
          if (!saveForecasts(loadedForecasts.file, forecastsState)) {
            Object.assign(forecastsState, forecastsBefore)
            throw new Error(`[SAVE_FAILED] 结算结果没能写入 ${loadedForecasts.file}。`)
          }
          // A settled forecast is a labelled sample: it belongs in the model ledger.
          recordForecastSamples()
          audit(auditFile, {
            event: 'forecast.settled',
            forecastId,
            outcome: result.item.outcome,
            price: settlePrice,
            priceSource,
            callerPrice: callerPrice === settlePrice ? null : callerPrice,
            returnPct: result.item.returnPct,
          })
          const stats = forecastStats(forecastsState, { role: result.item.role })
          return [
            `${forecastId} 结算为「${result.item.outcome === 'win' ? '判对' : result.item.outcome === 'loss' ? '判错' : '持平'}」：` +
              `${result.item.symbol} ${result.item.direction}，结算价 ${price(settlePrice)}（来源：${priceSource}）` +
              (result.item.returnPct === null ? '' : `，区间涨跌 ${(result.item.returnPct * 100).toFixed(2)}%`),
            ...(skewNote ? [skewNote] : []),
            `该角色（${result.item.role}）已结算 ${stats.settled} 条` +
              (stats.flats ? `（另有 ${stats.flats} 条持平，不计分）` : '') +
              `，命中率 ${stats.hitRate === null ? '—' : `${(stats.hitRate * 100).toFixed(0)}%`}，` +
              `下次置信度系数 ${stats.delta >= 0 ? '+' : ''}${(stats.delta * 100).toFixed(0)} 个百分点。`,
          ].join('\n')
        }

        if (action !== 'list') throw new Error('action 只能是 create / settle / list。')
        const now = Date.now()
        const scope = scopePipeline(args.pipeline, args.crew)
        const items = forecastsState.items
          .filter((item) => !scope || !item.pipelineId || String(item.pipelineId).toUpperCase() === scope)
          .slice(-30)
        const rows = [
          ['ID', '标的', '角色', '归属', '方向', '置信', '写于', '到期', '结果'],
          ...items.map((item) => [
            item.id,
            item.symbol,
            item.role,
            item.pipelineId || '全账户',
            item.direction,
            `${(item.confidence * 100).toFixed(0)}%`,
            ts(item.createdAt),
            ts(item.dueAt),
            item.outcome || (item.dueAt <= now ? '已到期未结算' : '进行中'),
          ]),
        ]
        const stats = forecastStats(forecastsState, { pipelineId: scope, now })
        return [
          table(rows),
          '',
          `口径${scope ? `：${scope} 自己的 + 全账户级` : '：全账户'}｜已结算 ${stats.settled} 条，命中率 ${stats.hitRate === null ? '—' : `${(stats.hitRate * 100).toFixed(0)}%`}，Brier ${stats.brier === null ? '—' : stats.brier}。`,
          '到期预判要及时 settle，否则校准一直是空的。',
        ].join('\n')
      },
    }),

    tool({
      name: 'lb_outlook',
      description:
        '审计视图：长短线两池的实际业绩（胜率、已实现盈亏、佣金）+ 各角色预判的命中率与 Brier 分数 + ' +
        '「高置信度但判错」的条数 + 当前证据强度能支撑多高的置信度。策略调度 Agent 调整权重前应该先看这里。',
      parameters: {
        days: { type: 'number', description: '统计窗口天数，默认 30，最多 365。' },
      },
      output: TEXT_OUTPUT,
      async execute(args) {
        const days = Number.isFinite(Number(args.days)) ? Math.max(1, Math.min(365, Math.round(Number(args.days)))) : 30
        const quotes = (await optionalQuotes()) || {}
        const perf = performanceOf(paper.state, { days, priceMap: quotes })
        const now = Date.now()

        return outlookReport({ perf, forecastsState, evidenceState, pools, settings, days, now })
      },
    }),

    tool({
      name: 'lb_learn',
      description:
        '置信度模型的校准账本：把已结算的交易和预判当作带标签的样本，拟合「封顶跨度 + 前三来源权重」。' +
        'tier 基础分与独立佐证/冲突扣分是判断、不参与拟合（20 条样本调 12 个参数只是拟合噪声）。' +
        '没有证据快照、或结算价是调用方给的样本记为弱样本，不参与拟合。action=status 看当前模型与样本；' +
        'evaluate 跑一次走查（训练 70% / 留出 30%，留出集 Brier 必须改善 0.005 且参数漂移 ≤0.3）；' +
        'apply 只在刚通过走查时落地并升一代；revert 回到上一代；history 看调整记录。',
      parameters: {
        action: { type: 'string', required: true, description: 'status / evaluate / apply / revert / history。' },
        note: { type: 'string', description: 'apply 时写进历史的备注（≤200 字）。' },
      },
      output: TEXT_OUTPUT,
      async execute(args) {
        const action = String(args.action || 'status').trim().toLowerCase()
        const model = currentModel()

        if (action === 'status') {
          return learningReport.statusText({
            model,
            samples: learning.samples,
            graded: fitSamples(learning.samples),
            usableBySource: (source) =>
              (learning.samples || []).filter(
                (sample) => (sample.win === true || sample.win === false) && sample.source === source,
              ).length,
            latest: learning.history[learning.history.length - 1] || null,
            learningFile,
          })
        }

        if (action === 'evaluate') {
          recordForecastSamples()
          const result = evaluateLearning(learning.samples, { current: model })
          return learningReport.evaluateText(result, { samplesTotal: learning.samples.length })
        }

        if (action === 'apply') {
          recordForecastSamples()
          const evaluation = evaluateLearning(learning.samples, { current: model })
          if (!evaluation.ok) throw new Error(`[LEARNING_HOLD] ${evaluation.message || evaluation.reason}`)
          const learningBefore = JSON.parse(JSON.stringify(learning))
          const applied = applyModel(learning, evaluation, { note: args.note })
          if (!applied.ok) throw new Error(`[${applied.code}] ${applied.message}`)
          if (!persistLearning()) {
            Object.assign(learning, learningBefore)
            throw new Error(`[SAVE_FAILED] 模型没能写入 ${learningFile}，本次升级不生效。`)
          }
          audit(auditFile, {
            event: 'learning.applied',
            generation: learning.generation,
            metrics: applied.entry.metrics,
            note: args.note ? String(args.note).slice(0, 200) : null,
          })
          return learningReport.applyText(learning, evaluation, applied)
        }

        if (action === 'revert') {
          const learningBefore = JSON.parse(JSON.stringify(learning))
          const reverted = revertModel(learning)
          if (!reverted.ok) throw new Error(`[${reverted.code}] ${reverted.message}`)
          if (!persistLearning()) {
            Object.assign(learning, learningBefore)
            throw new Error(`[SAVE_FAILED] 模型没能写入 ${learningFile}，本次回滚不生效。`)
          }
          audit(auditFile, { event: 'learning.reverted', generation: learning.generation, note: reverted.entry.note })
          return learningReport.revertText(learning, reverted)
        }

        if (action !== 'history') throw new Error('action 只能是 status / evaluate / apply / revert / history。')
        return learningReport.historyText(learning.history)
      },
    }),

    tool({
      name: 'lb_vault_seal',
      description:
        '把明文凭证文件加密进 DPAPI 保险箱，并把明文移走（改名为 .sealed-<时间戳> 备份）。' +
        '之后任何工具只能看到“已配置”，读不到明文。确认输入必须严格等于 SEAL。',
      parameters: {
        confirm: { type: 'string', required: true, description: '必须严格等于 SEAL。' },
      },
      output: TEXT_OUTPUT,
      async execute(args) {
        if (!confirmPhraseMatches(args, 'SEAL', { trim: false })) throw new Error('要把凭证封存，必须把 confirm 设成 SEAL。')
        if (!isVaultAvailable()) throw new Error('当前环境没有可用的 DPAPI（仅 Windows 支持）。')
        const plainFile = settings.credentialsFile || undefined
        const plain = readPlainCredentials(plainFile)
        if (!plain) throw new Error('没找到可封存的明文凭证；请先按 README 写入 %USERPROFILE%\\.longbridge\\openapi.json。')
        const vaultPath = sealCredentials(plain)
        const backup = quarantinePlainFile(plainFile)
        audit(auditFile, { event: 'vault.sealed', vault: vaultPath, plaintextBackup: backup })
        return [
          `凭证已加密到 ${vaultPath}（DPAPI，仅当前 Windows 用户可解）。`,
          backup ? `明文已移动为 ${backup}，确认工具能正常拉到行情后可手动删除。` : '没有找到明文文件需要移动。',
        ].join('\n')
      },
    }),

    tool({
      name: 'lb_cancel_order',
      description:
        '撤单。插件模拟盘撤销本地挂单；长桥模拟盘调用模拟账户撤单；live 模式调用长桥实盘撤单接口，会真实撤销券商订单。撤单是降低风险的操作，不需要 confirm。',
      parameters: {
        orderId: { type: 'string', required: true, description: '订单号（模拟盘形如 P000001）。' },
        crew: { type: 'string', description: '团队凭证：撤自己管线的单；撤别人管线的单会被 CREW_SCOPE 拒绝。' },
        confirm: {
          type: 'string',
          description: '实盘撤非本插件提交的订单属于券商端人工单，只能由人在面板确认；工具路径不接受 CANCEL_ANY。',
        },
      },
      output: TEXT_OUTPUT,
      async execute(args) {
        const orderId = String(args.orderId || '').trim()
        if (!orderId) throw new Error('orderId 不能为空。')
        const mode = effectiveMode()
        const paperOnlyBlocked = paperOnlyRefusal({ paperOnly, mode, action: 'cancel' })
        if (paperOnlyBlocked) throw new Error(paperOnlyBlocked)
        const token = String(args.crew || '').trim()
        const tokenCrew = token ? crewByExactToken(token) : null
        if (token && !tokenCrew) {
          throw new Error('[CREW_REQUIRED] 团队凭证无效（可能已轮换或团队已关闭）。')
        }
        if (tokenCrew && tokenCrew.enabled === false) {
          throw new Error('[CREW_CLOSED] 这个团队已经关闭，旧凭证不能撤单；请人在面板里重新开团队。')
        }
        // CANCEL_ANY touches a human's broker-side order; the model cannot mint
        // that confirmation phrase for itself.
        if (confirmPhraseMatches(args, 'CANCEL_ANY', { ci: true })) humanOnly()
        const assertCancelScope = (ownerPipeline) => {
          if (!ownerPipeline) return
          if (tokenCrew && tokenCrew.pipeline !== ownerPipeline) {
            throw new Error(`[CREW_SCOPE] 这个订单属于管线 ${ownerPipeline}，不是你的管线；不能替别人撤保护单。`)
          }
          const activeCrew = (crews.items || []).find((c) => c.pipeline === ownerPipeline && c.enabled)
          if (activeCrew && !tokenCrew) {
            throw new Error(`[CREW_REQUIRED] 管线 ${ownerPipeline} 有开着的团队，撤它的单要带 crew 凭证。`)
          }
        }

        if (mode === 'broker-paper') {
          const brokerRow = liveIntentFor(persisted.liveOrders, orderId)
          assertCancelScope(brokerRow?.pipeline)
          if (!brokerRow || brokerRow.venue !== 'broker-paper' || String(brokerRow.orderId || '') !== orderId) {
            throw new Error(
              `[ORDER_NOT_OURS] 订单 ${orderId} 不在本插件的长桥模拟盘订单记录里；模拟盘只允许撤自己提交的单。`,
            )
          }
          const { creds } = await brokerPaperAccount()
          const { trade } = contexts(creds)
          auditStrict(auditFile, {
            event: 'cancel.broker-paper',
            mode,
            orderId,
            phase: 'request',
          })
          try {
            await withTimeout(trade.cancelOrder(orderId), settings.quoteTimeoutMs, '模拟盘撤单')
            return (
              `已向长桥模拟账户提交撤单请求：${orderId}。以券商回报为准，可用 lb_orders 确认状态。` +
              `\n结果：{"canceled":true,"filled":null,"remaining":null}（券商的成交/剩余以回报为准）`
            )
          } catch (error) {
            const message = explainError(error)
            audit(auditFile, { event: 'cancel.broker-paper', mode, orderId, ok: false, message })
            throw new Error(message)
          }
        }

        if (mode === 'paper') {
          const localPaper = paper.state.orders.find((o) => o.id === orderId)
          assertCancelScope(localPaper?.pipeline)
          const result = paper.cancel(orderId)
          audit(auditFile, { event: 'cancel.paper', mode, orderId, ok: result.ok, code: result.code ?? null })
          if (!result.ok) throw new Error(`[${result.code}] ${result.message}`)
          const shape = cancelShape(result.order || localPaper)
          const released = releaseUnfilledNotional(result.order || localPaper, shape.filled, { unbumpDaily, unbumpPipelineDaily })
          persistState()
          if (released > 0) {
            audit(auditFile, { event: 'cancel.daily-released', mode, orderId, released })
          }
          return `${result.message}\n结果：${JSON.stringify(shape)}`
        }

        const local = paper.state.orders.find((o) => o.id === orderId)
        assertCancelScope(local?.pipeline)
        const liveRow = liveIntentFor(persisted.liveOrders, orderId)
        assertCancelScope(liveRow?.pipeline)
        if (local) {
          const result = paper.cancel(orderId)
          audit(auditFile, { event: 'cancel.paper', mode, orderId, ok: result.ok, code: result.code ?? null })
          if (!result.ok) throw new Error(`[${result.code}] ${result.message}`)
          const shape = cancelShape(result.order || local)
          const released = releaseUnfilledNotional(result.order || local, shape.filled, { unbumpDaily, unbumpPipelineDaily })
          persistState()
          if (released > 0) {
            audit(auditFile, { event: 'cancel.daily-released', mode, orderId, released })
          }
          return `${result.message}（这是模拟账本里的单，实盘模式下也在这里撤）\n结果：${JSON.stringify(shape)}`
        }

        const override = confirmPhraseMatches(args, 'CANCEL_ANY', { ci: true })
        if (!isOurLiveOrder(persisted.liveOrders, orderId) && !override) {
          throw new Error(
            `[ORDER_NOT_OURS] 订单 ${orderId} 不在本插件的实盘订单记录里（可能是券商端人工单，或超过 7 天已过期的旧记录）。` +
              '撤别人的单要由人确认后带 confirm="CANCEL_ANY"。',
          )
        }
        if (!isOurLiveOrder(persisted.liveOrders, orderId)) auditStrict(auditFile, { event: 'cancel.override', mode, orderId })

        const creds = await requireCredentials()
        const { trade } = contexts(creds)
        // Record the intent before touching the broker: if the audit log is not
        // writable we must not cancel an order we cannot account for.
        auditStrict(auditFile, { event: 'cancel.live', mode, orderId, phase: 'request' })
        try {
          await withTimeout(trade.cancelOrder(orderId), settings.quoteTimeoutMs, '撤单')
          return (
            `已向长桥提交撤单请求：${orderId}。以券商回报为准，可用 lb_orders 确认状态。` +
            `\n结果：{"canceled":true,"filled":null,"remaining":null}（券商的成交/剩余以回报为准）`
          )
        } catch (error) {
          const message = explainError(error)
          audit(auditFile, { event: 'cancel.live', mode, orderId, ok: false, message })
          throw new Error(message)
        }
      },
    }),

    tool({
      name: 'lb_paper_reset',
      description: '清空模拟盘账本，把模拟资金恢复到初始值。只影响本地模拟数据，不碰真实账户。',
      parameters: {
        confirm: { type: 'string', required: true, description: '必须严格等于 RESET。' },
      },
      output: TEXT_OUTPUT,
      async execute(args) {
        if (effectiveMode() === 'broker-paper') {
          throw new Error('[MODE_BROKER_PAPER] 长桥模拟盘的账本在券商账户里，不能在插件内重置；请到长桥客户端处理。')
        }
        if (!confirmPhraseMatches(args, 'RESET')) {
          throw new Error('[CONFIRM_REQUIRED] 要清空模拟盘，必须把 confirm 设成 RESET。')
        }
        // Daily counters and confirmation phrases are shared with the live path:
        // resetting the paper book in live mode would hand back a fresh set of live
        // daily slots and re-arm confirm words. Refuse instead of pretending.
        if (effectiveMode() === 'live') {
          throw new Error(
            '[MODE_LIVE] 实盘模式下不能重置模拟盘：每日笔数/名义、管线日限和 confirm 短语与实盘共用，重置会一并放开它们。' +
              '要重置模拟账本，先切回模拟盘（面板或 lb_status 里切）。',
          )
        }
        // Resetting wipes every pipeline's simulated book at once. With a team open
        // that is someone else's ledger: it has to be a human decision, made after
        // closing the teams in the panel.
        const openCrews = (crews.items || []).filter((crew) => crew && crew.enabled !== false)
        if (openCrews.length) {
          throw new Error(
            `[CREW_SCOPE] 还有 ${openCrews.length} 条管线的团队开着（${openCrews.map((crew) => crew.pipeline).slice(0, 3).join('、')}` +
              `${openCrews.length > 3 ? ' 等' : ''}）：清空全账户模拟账本会一并抹掉它们的账，只能由人先在面板关闭团队再重置。`,
          )
        }
        const expired = expireOpenTickets(Date.now(), { reason: 'paper reset' })
        paper.reset()
        // Counters live in state.json now (per currency, per pipeline); leaving them
        // behind made a "fresh" simulated account still refuse orders for the rest
        // of the day.
        persisted.daily = { byCurrency: {} }
        persisted.pipelineDaily = { byPipeline: {} }
        recentOrders.length = 0
        saveOrThrow('状态', persistState())
        audit(auditFile, { event: 'paper.reset', mode: 'paper', expiredTickets: expired, resetAt: new Date().toISOString() })
        return [
          `模拟盘已重置：现金恢复为 ${Object.entries(paper.state.cash)
            .map(([c, v]) => `${c} ${money(v)}`)
            .join('，')}，持仓与订单已清空。`,
          expired ? `同时作废了 ${expired} 张未执行的票据（账本都清了，旧票不能再执行）。` : '',
        ]
          .filter(Boolean)
          .join(NL)
      },
    }),
    tool({
      name: 'lb_corporate_action',
      description:
        '登记公司行动，修正模拟盘账本：action=split（拆股/合股，ratio 2 表示 1 拆 2、0.5 表示 2 合 1）' +
        '或 action=dividend（现金派息，perShare 为每股税前金额）。只影响模拟账本，不碰券商。' +
        '不登记的话，拆股当天价格腰斩会被 lb_guard 当成 -50% 触发止损，然后按市价卖掉。',
      parameters: {
        action: { type: 'string', required: true, description: 'split 或 dividend。' },
        symbol: { type: 'string', required: true, description: '标的代码，例如 700.HK。' },
        ratio: { type: 'number', description: 'split：拆股比例，2 表示 1 拆 2，0.5 表示 2 合 1。' },
        perShare: { type: 'number', description: 'dividend：每股税前派息金额。' },
        crew: {
          type: 'string',
          description: '如果该标的正被某条开着团队的管线持有，必须带那条管线的 crew 凭证——公司行动会改它的持仓与成本。',
        },
      },
      output: TEXT_OUTPUT,
      async execute(args) {
        const action = String(args.action || '').toLowerCase()
        const symbol = String(args.symbol || '').trim().toUpperCase()
        if (action !== 'split' && action !== 'dividend') throw new Error('action 只能是 split 或 dividend。')
        if (!symbol) throw new Error('symbol 必填，例如 700.HK。')
        if (effectiveMode() === 'live' || effectiveMode() === 'broker-paper') {
          throw new Error(
            '[MODE_LIVE] 实盘/长桥模拟盘模式下不要改插件本地模拟账本的持仓：影子账本只用于校准，' +
              '真实公司行动由券商账户自动处理。要修影子账本请先切回插件模拟盘。',
          )
        }
        // A split or dividend rewrites the positions of whoever holds this symbol.
        // If one of those holders is a crew-owned pipeline, only that crew (or a
        // human after closing the team) may do it.
        const token = String(args.crew || '').trim()
        const holders = [paper.state.positions?.[symbol], paper.state.shorts?.[symbol]]
          .filter(Boolean)
          .map((position) => position.pipeline)
          .filter(Boolean)
        for (const pipelineId of new Set(holders)) {
          const crew = pipelineCrew(pipelineId)
          if (!crew || crew.enabled === false) continue
          const holdsToken = token && String(crew.token || '').toUpperCase() === token.toUpperCase()
          if (!holdsToken) {
            throw new Error(
              `[CREW_SCOPE] ${symbol} 由管线 ${pipelineId} 的团队 ${crew.id} 持有；登记公司行动会改它的持仓与成本，` +
                '必须带这条管线的 crew 凭证，或由人先在面板关闭团队。',
            )
          }
        }
        const result =
          action === 'split'
            ? paper.applySplit(symbol, { ratio: Number(args.ratio) })
            : paper.applyDividend(symbol, { perShare: Number(args.perShare) })
        if (!result.ok) throw new Error(`[${result.code}] ${result.message}`)
        audit(auditFile, { event: 'paper.corporate_action', symbol, action, adjustment: result.adjustment })
        return [
          result.message,
          '持有成本/数量已同步调整，止损线按新价格计算；本次调整不计入已实现盈亏（派息除外）。',
        ].join(NL)
      },
    }),
    tool({
      name: 'lb_guard',
      description:
        '止损/止盈/持有到期巡检。action=scan 只报告触发项；action=apply 按市价在模拟盘平掉触发仓位（写审计，不走票据流程）。' +
        '实盘不会自动平仓：那是券商条件单的活，本工具只报警。',
      parameters: {
        action: { type: 'string', description: 'scan（默认，只报告）或 apply（模拟盘按市价平仓）。' },
        crew: {
          type: 'string',
          description: '团队凭证（lb_crew open 生成）。有团队开着时 apply 必须带，且只平这条管线自己的仓。',
        },
        stopLossPct: { type: 'number', description: '止损线，负数，例如 -0.08 表示跌 8% 止损；不填用配置值。' },
        takeProfitPct: { type: 'number', description: '止盈线，正数，例如 0.2 表示涨 20% 止盈；不填用配置值。' },
        maxHoldDays: { type: 'number', description: '持有天数上限，0 表示不按时间平仓；不填用配置值。' },
      },
      output: TEXT_OUTPUT,
      async execute(args) {
        if (effectiveMode() === 'broker-paper') {
          throw new Error(
            '[MODE_BROKER_PAPER] 长桥模拟盘的持仓在券商账户里，插件本地 guard 扫描不到；' +
              '请在长桥客户端设置条件单/止损，或切回插件模拟盘使用 guard。',
          )
        }
        const action = String(args.action || 'scan').toLowerCase()
        if (action !== 'scan' && action !== 'apply') throw new Error('action 只能是 scan 或 apply。')
        const quotes = (await optionalQuotes()) || {}
        const { stopLossPct, takeProfitPct } = guardThresholds(args, settings)
        const token = String(args.crew || '').trim()
        // A crew may only apply exits inside its own pipeline. With no team open the
        // human path keeps working exactly as before.
        const openCrews = (crews.items || []).filter((crew) => crew && crew.enabled !== false)
        let scopedPipeline = null
        if (token) {
          const scoped = crewScope(crews, { token })
          if (!scoped.ok) throw new Error(`[${scoped.code}] ${scoped.message}`)
          scopedPipeline = scoped.pipeline
        } else if (openCrews.length) {
          throw new Error(
            `[CREW_REQUIRED] 有 ${openCrews.length} 条管线的团队开着：批量平仓必须带 crew 凭证，而且只会平这条管线自己的仓。`,
          )
        }
        // 0 is meaningful for maxHoldDays (turn the time rule off), unlike the
        // percentage thresholds where 0 means "use the configured value".
        const maxHoldDays = maxHoldDaysOf(args, settings)
        const scan = guardScanDetailed(paper.state, {
          priceMap: quotes,
          stopLossPct,
          takeProfitPct,
          maxHoldDays,
        })
        const rows = scopedPipeline ? scan.rows.filter((row) => row.pipelineId === scopedPipeline) : scan.rows
        const skipped = scopedPipeline ? scan.skipped.filter((row) => row.pipelineId === scopedPipeline) : scan.skipped
        const skippedLines = guardSkippedLines(skipped)
        if (!rows.length) {
          return [guardEmptyMessage({ stopLossPct, takeProfitPct, maxHoldDays }), ...skippedLines].join(NL)
        }
        const lines = [action === 'apply' ? '巡检结果（按市价平仓）：' : `巡检结果（${rows.length} 个仓位触发）：`]
        for (const row of rows) lines.push(`- ${describeGuardRow(row)}`)
        for (const line of skippedLines) lines.push(`- ${line}`)
        if (action === 'scan') {
          lines.push('', '要按市价平掉这些仓位：lb_guard action=apply（仅模拟盘；实盘请走票据流程或券商条件单）。')
          return lines.join(NL)
        }
        if (mode === 'live') {
          throw new Error('[GUARD_LIVE] 实盘不会自动平仓：请用 lb_propose → lb_review → lb_execute_ticket 走完流程，或使用券商条件单。')
        }
        for (const row of rows) {
          const session = sessionFor(row.symbol, { holidays: settings.marketHolidays, now: sessionNow() })
          if (!session.open) {
            // Refuse rather than queue: a stop-loss that quietly waits for the next
            // open is not a stop-loss, and the caller must know it did not happen.
            lines.push(`未平仓：${row.symbol} ${session.reason}，止损单不能在场外成交。`)
            audit(auditFile, {
              event: 'guard.skipped',
              symbol: row.symbol,
              session: session.session,
              reason: session.reason,
            })
            continue
          }
          // A covered short is closed by buying it back, not by selling more.
          const closeSide = row.side === 'short' ? 'Buy' : 'Sell'
          const order = {
            symbol: row.symbol,
            side: closeSide,
            quantity: row.quantity,
            orderType: 'MO',
            price: null,
            currency: row.currency || currencyOfSymbol(row.symbol),
          }
          let result
          try {
            result = await placePaper(order, quotes[row.symbol], row.pool, {
              role: row.pool,
              pipeline: row.pipelineId,
              reason: `guard:${row.triggers.join(',')}`,
              // Closing a short is a cover: the ledger must not read it as a fresh sell.
              allowShort: false,
            })
          } catch (error) {
            result = { ok: false, code: 'PLACE_FAILED', message: String(error?.message || error) }
          }
          audit(auditFile, {
            event: 'guard.applied',
            symbol: row.symbol,
            pool: row.pool,
            triggers: row.triggers,
            ok: result.ok,
            orderId: result.order?.id ?? null,
          })
          lines.push(
            result.ok
              ? `已平仓：${row.symbol} ${qty(row.quantity)}（${row.triggers.map((t) => GUARD_REASONS[t] || t).join('、')}）` +
                  (result.warning ? `\n⚠️ ${result.warning}` : '')
              : `平仓失败：${row.symbol} [${result.code}] ${result.message}`,
          )
        }
        return lines.join(NL)
      },
    }),

    tool({
      name: 'lb_rebalance',
      description:
        '按资金池目标权重检查持仓市值偏离。action=plan 只出表；action=apply 在模拟盘执行减仓（TRIM）把超配的池卖掉，' +
        '加仓（ADD）只给建议不自动买——买什么由交易 Agent 提案。',
      parameters: {
        action: { type: 'string', description: 'plan（默认）或 apply（模拟盘执行减仓）。' },
        confirm: { type: 'string', description: 'action=apply 时必须严格等于 REBALANCE。' },
        minDriftPct: { type: 'number', description: '偏离多少才算需要调整，默认 0.05。' },
      },
      output: TEXT_OUTPUT,
      async execute(args) {
        if (effectiveMode() === 'broker-paper') {
          throw new Error(
            '[MODE_BROKER_PAPER] 长桥模拟盘的持仓在券商账户里，插件本地再平衡计划看不到；' +
              '请用 lb_positions 查看模拟账户，或切回插件模拟盘使用再平衡。',
          )
        }
        const action = String(args.action || 'plan').toLowerCase()
        if (action !== 'plan' && action !== 'apply') throw new Error('action 只能是 plan 或 apply。')
        if (action === 'apply' && !confirmPhraseMatches(args, 'REBALANCE')) {
          throw new Error('要执行再平衡，必须把 confirm 设成 REBALANCE。')
        }
        const minDriftPct = Number.isFinite(Number(args.minDriftPct)) ? Number(args.minDriftPct) : settings.minDriftPct
        const quotes = (await optionalQuotes()) || {}
        const plan = rebalancePlan(paper.state, { weights: pools.weights, priceMap: quotes, minDriftPct })
        if (!plan.rows.length) return '模拟盘还没有持仓，谈不上再平衡。先按目标权重建仓。'
        const rows = rebalanceRows(plan.rows, { poolLabel: POOL_LABEL, money })
        const lines = [rebalanceTitle(pools.weights, minDriftPct), table(rows), plan.note]
        if (action === 'plan') {
          lines.push('', '要按表减仓：lb_rebalance action=apply confirm=REBALANCE（仅模拟盘）。加仓请走 lb_propose。')
          return lines.join(NL)
        }
        if (mode === 'live') throw new Error('[REBALANCE_LIVE] 实盘不自动再平衡，请走票据流程。')
        const trims = plan.rows.filter((row) => row.action === 'TRIM')
        if (!trims.length) {
          lines.push('', '没有超配到需要减仓的池。')
          return lines.join(NL)
        }
        lines.push('')
        for (const row of trims) {
          const holdings = paper
            .positions()
            .filter((p) => (POOL_IDS.includes(p.pool) ? p.pool : 'unassigned') === row.pool && (p.currency || 'HKD') === row.currency)
          let remaining = row.amount
          for (const position of holdings) {
            if (remaining <= 0) break
            const session = sessionFor(position.symbol, { holidays: settings.marketHolidays })
            if (!session.open) {
              lines.push(`未减仓：${position.symbol} ${session.reason}。`)
              audit(auditFile, { event: 'rebalance.skipped', symbol: position.symbol, reason: session.reason })
              continue
            }
            const last = Number(quotes[position.symbol]?.lastDone) || position.avgCost
            const shares = Math.min(position.quantity, Math.floor(remaining / last))
            if (shares <= 0) continue
            const order = {
              symbol: position.symbol,
              side: 'Sell',
              quantity: shares,
              orderType: 'MO',
              price: null,
              currency: position.currency || row.currency,
            }
            const result = await placePaper(order, quotes[position.symbol], row.pool, { role: row.pool, reason: 'rebalance:trim' })
            audit(auditFile, {
              event: 'rebalance.applied',
              pool: row.pool,
              currency: row.currency,
              symbol: position.symbol,
              shares,
              ok: result.ok,
              orderId: result.order?.id ?? null,
            })
            if (result.ok) remaining -= shares * last
            lines.push(
              result.ok
                ? `减仓：${POOL_LABEL[row.pool]} ${position.symbol} ${qty(shares)} 股（约 ${money(shares * last, row.currency)}）`
                : `减仓失败：${position.symbol} [${result.code}] ${result.message}`,
            )
          }
        }
        return lines.join(NL)
      },
    }),

    tool({
      name: 'lb_backtest',
      description:
        '用历史 K 线回测一条规则（ma 均线交叉 / rsi 超买超卖 / breakout 突破），给出收益、胜率、最大回撤和买入持有对比。' +
        '需要本机已登录的长桥 CLI 提供历史 K 线，结果存进 backtest.json。它回答「这条规则在这个标的上赚过钱没有」，不是收益承诺。',
      parameters: {
        symbol: { type: 'string', required: true, description: '标的代码，例如 700.HK。' },
        rule: { type: 'string', description: '规则：ma（默认）/ rsi / breakout。' },
        period: { type: 'string', description: 'K 线周期，默认 day，可选 week / month / min60 等。' },
        count: { type: 'number', description: '取最近多少根 K 线，默认 250，最多 1000。' },
        start: { type: 'string', description: '起始日期 YYYY-MM-DD（给了 start/end 就按日期取历史）。' },
        end: { type: 'string', description: '结束日期 YYYY-MM-DD。' },
        fast: { type: 'number', description: 'ma 规则快线，默认 10。' },
        slow: { type: 'number', description: 'ma 规则慢线，默认 30。' },
        rsiBuy: { type: 'number', description: 'rsi 规则买入阈值，默认 30。' },
        rsiSell: { type: 'number', description: 'rsi 规则卖出阈值，默认 70。' },
        lookback: { type: 'number', description: 'breakout 规则的突破窗口，默认 20。' },
      },
      output: TEXT_OUTPUT,
      async execute(args) {
        if (!cliReady()) throw new Error('[CLI_MISSING] 回测需要长桥 CLI 的历史 K 线：装好 longbridge 并登录后再试。')
        const symbol = String(args.symbol || '').trim().toUpperCase()
        if (!symbol) throw new Error('symbol 不能为空。')
        const rule = String(args.rule || 'ma').toLowerCase()
        if (!RULE_IDS.includes(rule)) throw new Error(`[BAD_RULE] rule 只能是 ${RULE_IDS.join(' / ')}。`)
        const period = String(args.period || 'day').toLowerCase()
        const binary = settings.cliPath || undefined
        let candles = []
        try {
          if (args.start || args.end) {
            candles = cliKlineHistory(
              symbol,
              { start: args.start, end: args.end, period, adjust: 'forward' },
              { timeoutMs: 60000, binary },
            )
          } else {
            const count = Math.min(1000, Math.max(60, Math.round(Number(args.count) || 250)))
            candles = cliKlines(symbol, { period, count, adjust: 'forward' }, { timeoutMs: 60000, binary })
          }
        } catch (error) {
          throw new Error(explainError(error))
        }
        if (!candles.length) throw new Error(`[NO_CANDLES] ${symbol} 没取到 K 线（代码或周期不对？）。`)
        const params = {
          rule,
          fast: Math.round(Number(args.fast) || 10),
          slow: Math.round(Number(args.slow) || 30),
          rsiPeriod: 14,
          rsiBuy: Number(args.rsiBuy) || 30,
          rsiSell: Number(args.rsiSell) || 70,
          lookback: Math.round(Number(args.lookback) || 20),
          exitLookback: 10,
          initialCash: 100000,
        }
        // fast >= slow silently turns every crossover into the same signal (or none),
        // and the caller reads that as "the rule does not work".
        if (rule === 'ma' && params.fast >= params.slow) {
          throw new Error(`[BAD_PARAMS] fast（${params.fast}）必须小于 slow（${params.slow}），否则均线交叉没有意义。`)
        }
        if (rule === 'rsi' && params.rsiBuy >= params.rsiSell) {
          throw new Error(`[BAD_PARAMS] rsiBuy（${params.rsiBuy}）必须小于 rsiSell（${params.rsiSell}）。`)
        }
        const result = runBacktest(candles, params)
        if (!result.ok) throw new Error(`[${result.code}] ${result.message}`)
        const file = settings.backtestFile || defaultBacktestFile()
        const kept = saveBacktest(file, {
          symbol,
          period,
          params,
          from: result.from,
          to: result.to,
          result,
          ranAt: new Date().toISOString(),
        })
        const lines = [
          `${symbol} ${period} 回测：${rule}（${result.bars} 根 K 线，${ts(result.from)} ~ ${ts(result.to)}）`,
          table([
            ['指标', '数值'],
            ['最终权益', money(result.finalEquity)],
            ['总收益', pct(result.totalReturn)],
            ['买入持有', pct(result.buyHoldReturn)],
            ['最大回撤', pct(result.maxDrawdown)],
            ['交易', `${result.trades.length} 笔已平仓`],
            ['胜率', result.winRate === null ? '—' : pct(result.winRate)],
            ['已实现', money(result.realized)],
            ['佣金', money(result.commissionPaid)],
            ['费用合计', money(result.feesPaid ?? result.commissionPaid)],
          ]),
        ]
        const recent = (result.trades || []).slice(-5)
        if (recent.length) {
          const rows = [['买入', '卖出', '价格', '盈亏']]
          for (const trade of recent) {
            rows.push([
              ts(trade.entryTime),
              ts(trade.exitTime),
              `${price(trade.entryPrice)} → ${price(trade.exitPrice)}`,
              signed(trade.pnl),
            ])
          }
          lines.push('', '最近几笔：', table(rows))
        }
        lines.push('', `记录已存：${file}${kept === null ? '（写入失败）' : `（共 ${kept} 条）`}。回测不含滑点与停牌，别当成实盘预期。`)
        return lines.join(NL)
      },
    }),
  ]

  ctx.effect(() => {
    // Exposure filtering happens before registration: a hidden tool must not
    // appear in the model's tool list at all.
    const registered = tools.filter((definition) => visibleTools.has(definition.name))
    const disposers = registered.map((definition) => ctx.tools.register(definition))
    return () => {
      for (const dispose of disposers.reverse()) {
        try {
          dispose?.()
        } catch {
          // A failing disposer must not block the others.
        }
      }
    }
  }, 'longbridge-trader: tools')
}


