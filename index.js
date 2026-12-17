import { createTeamPilot } from './lib/team/pilot.js'
import { createPaperReadonlyProbe } from './lib/team/paper-readonly-probe.js'
import { inspectBrokerPaperOrders } from './lib/team/broker-paper-preflight.js'
import { agentPaperOrderTarget, agentPaperReplaceTerms } from './lib/team/agent-paper-order-target.js'
import { createAgentPaperConfirmation } from './lib/team/agent-paper-confirmation.js'
import { createAgentPaperPairingTool } from './lib/team/agent-paper-pairing-tool.js'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { createKnowledgeStore } from './lib/team/knowledge-store.js'
import { checkCollaborationKnowledge, evaluateKnowledge } from './lib/team/knowledge-decision.js'
import { createKnowledgeReferences } from './lib/team/knowledge-references.js'
import { createResearchDrafts, researchDraftBinding } from './lib/team/research-drafts.js'
import { bindTimedResearchHost } from './lib/team/timed-research-host.js'
import { distillKnowledge } from './lib/team/knowledge-distill.js'
import { createPipelineAgentPolicies } from './lib/team/pipeline-agent-policy.js'
import { createAgentPaperDirectBudget, prepareAgentPaperBudgetReservation } from './lib/team/agent-paper-direct-budget.js'
import { createAgentPaperBindings } from './lib/team/agent-paper-binding.js'
import { createAgentPaperManagement } from './lib/team/agent-paper-management.js'
import { createCollaboration } from './lib/team/collaboration.js'
import { createCollaborationHost } from './lib/team/collaboration-host.js'
import { loadCollaborationReports } from './lib/team/collaboration-reports.js'
import { workspacePilotDraft } from './lib/team/workspace-draft.js'
import { expandHome as teamExpandHome } from './lib/sdk.js'
// Longbridge trading assistant for DeepSeek Harness.
// Quotes, portfolio, paper trading and (explicitly gated) live orders through the
// official Longbridge OpenAPI. Default mode is a local simulation.
import { createHash, randomUUID } from 'node:crypto'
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
import {
  createEvidenceTool,
  EVIDENCE_DESCRIPTION,
  EVIDENCE_PARAMETERS,
} from './lib/tools/evidence.js'
import {
  createForecastTool,
  FORECAST_DESCRIPTION,
  FORECAST_PARAMETERS,
} from './lib/tools/forecast.js'
import {
  createPipelineTool,
  PIPELINE_DESCRIPTION,
  PIPELINE_PARAMETERS,
} from './lib/tools/pipeline.js'
import {
  createCrewTool,
  CREW_DESCRIPTION,
  CREW_PARAMETERS,
} from './lib/tools/crew.js'
import { createPerformanceReport } from './lib/performance-report.js'
import { createOutlookReport } from './lib/outlook-report.js'
import { createReviewProblem } from './lib/review-sources.js'
import { createLearningReport } from './lib/learning-report.js'
import { pendingTicketsFor as collectPendingTicketsFor } from './lib/pending-tickets.js'
import { prospectiveNotionalOf } from './lib/order-notional.js'
import { pipelineTimeline as buildPipelineTimeline } from './lib/pipeline-timeline.js'
import { crewsView, ticketsView } from './lib/panel-rows.js'
import { pipelineView as buildPipelineView } from './lib/pipeline-view.js'
import { poolAllowance as buildPoolAllowance, poolView as buildPoolView } from './lib/pool-view.js'
import { sourceLabel } from './lib/quote-source.js'
import { humanOnly, isUiError, uiError } from './lib/ui-errors.js'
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
import { PaperLedger, currencyOf, matchesPaperReplay, SHORT_MARGIN_RATIO } from './lib/paper.js'
import { validateOrder, describeOrder, marketOf, currencyOfSymbol, limitFor } from './lib/risk.js'
// Kelly / payoff-math cross-check. Pure functions: they never place or size an
// order by themselves; lb_propose only uses them to flag a size that is out of
// line with the stated edge.
import { sizingCheck } from './lib/quant.js'
import {
  createTicket,
  reviewTicket,
  checkApprovedTicket,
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
import { initialReconcileGate, advanceReconcileGate } from './lib/reconcile-gate.js'
import { describePreTrade, preTradeCheck, preTradeMessage } from './lib/pre-trade.js'
import { createProposalGate } from './lib/proposal-gate.js'
import { POOLS_DESCRIPTION, createPoolsTool } from './lib/tools/pools.js'
import { PERFORMANCE_DESCRIPTION, PERFORMANCE_PARAMETERS, createPerformanceHandler } from './lib/tools/performance.js'
import { QUOTE_DESCRIPTION, QUOTE_PARAMETERS, createQuoteHandler } from './lib/tools/quote.js'
import { BRIEF_DESCRIPTION, BRIEF_PARAMETERS, createBriefHandler } from './lib/tools/brief.js'
import { POSITIONS_DESCRIPTION, POSITIONS_PARAMETERS, createPositionsTool } from './lib/tools/positions.js'
import { ORDERS_DESCRIPTION, ORDERS_PARAMETERS, createOrdersTool } from './lib/tools/orders.js'
import { STATUS_DESCRIPTION, STATUS_PARAMETERS, createStatusTool } from './lib/tools/status.js'
import { GUARD_DESCRIPTION, GUARD_PARAMETERS, createGuardTool } from './lib/tools/guard.js'
import { createSimulationWatch } from './lib/simulation-watch.js'
import { createWatchHistory } from './lib/watch-history.js'
import { paperPeriodReport } from './lib/paper-period-report.js'
import { teamActivity } from './lib/team/activity.js'
import { createResearchTape } from './lib/team/research-tape.js'
import { createPaperTrial } from './lib/paper-trial.js'
import { paperEvaluation } from './lib/paper-evaluation.js'
import { OBSERVE_DESCRIPTION, OBSERVE_PARAMETERS, createObserveTool } from './lib/tools/observe.js'
import { REBALANCE_DESCRIPTION, REBALANCE_PARAMETERS, createRebalanceTool } from './lib/tools/rebalance.js'
import { OUTLOOK_DESCRIPTION, OUTLOOK_PARAMETERS, createOutlookTool } from './lib/tools/outlook.js'
import { LEARN_DESCRIPTION, LEARN_PARAMETERS, createLearnTool } from './lib/tools/learn.js'
import { allocateDescription, allocateParameters, createAllocateTool } from './lib/tools/allocate.js'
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
  createForecast,
  forecastStats,
  loadForecasts,
  saveForecasts,
  settleForecast,
} from './lib/outlook.js'
import { performanceOf, calibrationFromTrades, pipelineLedger } from './lib/perf.js'
import { sealCredentials, readPlainCredentials, quarantinePlainFile, isVaultAvailable } from './lib/vault.js'
import { createVaultSeal, VAULT_SEAL_DESCRIPTION, VAULT_SEAL_PARAMETERS } from './lib/tools/vault-seal.js'
import { createPaperReset, PAPER_RESET_DESCRIPTION, PAPER_RESET_PARAMETERS } from './lib/tools/paper-reset.js'
import { createCorporateAction, CORPORATE_ACTION_DESCRIPTION, CORPORATE_ACTION_PARAMETERS } from './lib/tools/corporate-action.js'
import { createCancelOrder, CANCEL_ORDER_DESCRIPTION, CANCEL_ORDER_PARAMETERS } from './lib/tools/cancel-order.js'
import { createReviewTool, REVIEW_DESCRIPTION, REVIEW_PARAMETERS } from './lib/tools/review.js'
import { ticketBlockMessage, ticketVenues, tokenAudienceMessage } from './lib/ticket-exec-guard.js'
import { staleQuoteMessage, priceDriftMessage } from './lib/exec-price.js'
import { createExecVenue } from './lib/exec-venue.js'
import { createExecContext } from './lib/exec-context.js'
import { createDriftGuard } from './lib/exec-drift.js'
import { createExecRecheck } from './lib/exec-recheck.js'
import { createExecPregate } from './lib/exec-pregate.js'
import { execDynamicRefusal } from './lib/exec-dynamic.js'
import { createExecBurn } from './lib/exec-burn.js'
import { createExecPaper } from './lib/exec-paper.js'
import { createBrokerCredentials } from './lib/broker-credentials.js'
import { createExecLive } from './lib/exec-live.js'
import { proposalResponse } from './lib/proposal-response.js'
import { createProposalSnapshot } from './lib/proposal-snapshot.js'
import { resolveProposalTarget } from './lib/proposal-target.js'
import { normalizeProposalInput } from './lib/proposal-input.js'
import { createProposalTicket } from './lib/proposal-ticket.js'
import { proposalShadow } from './lib/proposal-shadow.js'
import { computeProposalSizing } from './lib/proposal-sizing.js'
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
import { journalScope, paperJournalRef } from './lib/paper-journal-scope.js'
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
import { modeOptionsFor, modeSwitchRefusal } from './lib/mode-switch.js'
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
import { brokerOrderRow, mergeBrokerOrders } from './lib/broker-orders.js'
import { runBacktest, RULE_IDS, loadBacktests, saveBacktest } from './lib/backtest.js'
import {
  createBacktest,
  BACKTEST_DESCRIPTION,
  BACKTEST_PARAMETERS,
} from './lib/tools/backtest.js'
import { exportTickets, reserveTicketId, restoreTicketSequence } from './lib/tickets.js'
import { registerApiRoutes } from './lib/server.js'
import { createAgentPanelHandoff } from './lib/agent-panel-handoff.js'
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
  const environmentPaperOnly = process.env.LONGBRIDGE_TRADER_PAPER_ONLY === '1'
  const paperOnly = settings.paperOnly || environmentPaperOnly
  const allowBrokerPaperReadOnly = settings.paperOnly && settings.allowBrokerPaperReadOnly
  const allowBrokerPaperOrders = settings.paperOnly && settings.allowBrokerPaperOrders && !environmentPaperOnly
  const brokerPaperTickets = new Map()
  const brokerPaperCancelable = new Map()
  const brokerPaperRequestScopes = new Map()
  // Registered tool names follow the exposure setting. Hidden tools are simply
  // absent from the surface; a half-alive stub would still tell the model the
  // tool exists and invite retries that can only fail.
  const visibleTools = visibleToolNames(settings.toolExposure, settings.toolsets)
  const hiddenToolCount = TOOL_CATALOG.length - visibleTools.size
  const seedCash =
    settings.paperInitialCash && typeof settings.paperInitialCash === 'object'
      ? settings.paperInitialCash
      : { HKD: settings.paperInitialCash }
  const stateFile = settings.stateFile || defaultStateFile()
  const collaborationReports = loadCollaborationReports(`${teamExpandHome(stateFile)}.collaboration-reports.json`)
  const teamPilot = createTeamPilot({
    rawSpecs: config?.teamPilotSpecs ?? [], rawPortfolio: config?.teamPortfolioPolicy ?? null,
    file: `${teamExpandHome(stateFile)}.teams.sqlite`, now: sessionNow, holidays: settings.marketHolidays,
    slippageBps: settings.slippageBps, paperLedger: () => paper,
  })
  ctx.effect(() => () => teamPilot.close(), 'longbridge-trader: team pilot store')
  const paper = new PaperLedger(settings.paperFile || defaultPaperFile(), seedCash, {
    strict: teamPilot.enabled, expectExisting: teamPilot.expectsPaper(),
  })
  const loadedPools = loadPools(settings.poolsFile)
  let pools = loadedPools.state
  const loadedEvidence = loadEvidence(settings.evidenceFile || defaultEvidenceFile())
  let evidenceState = loadedEvidence.state
  const loadedForecasts = loadForecasts(settings.forecastsFile || defaultForecastsFile())
  let forecastsState = loadedForecasts.state

  // Counters and correlation IDs survive; old signatures never authorize execution.
  restoreTicketSequence({ orders: paper.state.orders })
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
  let mode = paperOnly || settings.mode === 'paper'
    ? 'paper'
    : settings.mode === 'broker-paper'
      ? 'broker-paper'
      : ['live', 'broker-paper', 'paper'].includes(persisted.mode)
        ? persisted.mode
        : settings.mode
  let modeEpoch = 0
  let observedPaperRef
  const testClock = Number.isFinite(settings.testNow)
  const history = paperOnly ? createWatchHistory({
    file: `${teamExpandHome(stateFile)}.watch${testClock ? '.test' : ''}.sqlite`, testClock,
    markets:settings.allowedMarkets, holidays:settings.marketHolidays,
    // No migration of the former shared intent-journal bucket: it cannot
    // establish which credential was checked at the time.
    identity: mode => mode === 'broker-paper' ? (observedPaperRef ? ['intent-journal',observedPaperRef] : null) :
      (Number.isFinite(Date.parse(paper.state.createdAt)) ? [paper.file,paper.state.createdAt] : null),
  }) : null
  if (history) ctx.effect(() => history.close, 'longbridge-trader: simulation check history')
  const simulationWatch = paperOnly ? createSimulationWatch({
    scope: () => ({ mode: effectiveMode(), epoch:modeEpoch, paperRef:observedPaperRef, localRef:paper.state.createdAt }), now:sessionNow,
    markets:settings.allowedMarkets, holidays:settings.marketHolidays, history,
    localLedger:checkedLocalLedger, brokerJournal:() => persisted.liveOrders,
  }) : null
  // Never reload, repair or adopt another writer's state during a check. A
  // failed read can invalidate an earlier observation, but can't add a tick.
  function checkedLocalLedger() {
    if (!paper.loadProblem && !paper.recovered && matchesPaperReplay(paper)) return paper
    paperTrial.invalidate()
    simulationWatch?.invalidateLocal()
    return null
  }
  function localReport(period = 'current') {
    const ledger = checkedLocalLedger()
    const now = sessionNow(), report = paperPeriodReport(ledger, { now, period })
    if (!ledger) report.notes = ['本地模拟账本无法核对，暂停显示成交和盈亏。请先核对账本，不要按零成交处理。']
    if (history && effectiveMode() === 'paper') {
      const coverage = history.read('paper', now, period)
      for (const name of period === 'previous' ? ['previousDay','previousWeek'] : ['day','week']) {
        const part = coverage[name]
        report[name].coverage = part ? { ...part, markets:part.markets.map(({periods,...totals}) => totals) } : null
      }
    }
    return report
  }
  const panelHandoff = createAgentPanelHandoff({
    scope: () => ({ mode: effectiveMode(), epoch: modeEpoch }), output: TEXT_OUTPUT,
  })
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
    const reason = paperOnly || settings.mode === 'paper'
      ? '配置要求模拟盘，已忽略 state.json 的券商模式记录'
      : `按 state.json 恢复为 ${mode === 'live' ? '实盘' : mode === 'broker-paper' ? '长桥模拟盘' : '插件模拟盘'}`
    stateNotes.push(`${reason}（配置里写的是 ${settings.mode}）。`)
  }
  // Tools snapshot the mode once per call. This helper exists because
  // `const mode = mode === 'live' ...` would be a self-reference (TDZ).
  function effectiveMode() {
    return mode === 'live' ? 'live' : mode === 'broker-paper' ? 'broker-paper' : 'paper'
  }
  // Uptime is about this process, not the account: it resets when DSH restarts the
  // plugin, which is exactly when "has the watchdog run yet?" gets asked.
  const pluginStartedAt = Date.now()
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
  for (const id of burnJournal.ids()) reserveTicketId(id)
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

  // Only the book that produced the loss may arm its own venue lock. Broker
  // closes are not reconstructable offline, so the broker scope starts empty
  // rather than borrowing the sandbox's history.
  function protectionVenue() {
    return mode === 'live' ? 'broker' : 'local'
  }

  function protectionClosedTrades(venue = protectionVenue()) {
    if (venue !== 'local') return []
    return closedTradesFromOrders(paper.state?.orders)
  }

  /** @returns {{active:Array<object>, state:object}} locks that block new entries now. */
  function protectionSnapshot(now = Date.now(), venue = protectionVenue()) {
    const state = protectionsState()
    const result = evaluateProtections({
      now,
      venue,
      closedTrades: protectionClosedTrades(venue),
      equityCurve: (Array.isArray(state.equityCurve) ? state.equityCurve : []).filter(
        (point) => (point?.venue || 'local') === venue,
      ),
      config: settings.watchdog.protections,
      state,
    })
    const before = JSON.stringify(state.active)
    const priorKeys = new Set(state.active.map((lock) => `${lock.venue || 'local'}:${lock.scope}:${lock.code}`))
    state.active = result.nextState.active
    if (JSON.stringify(state.active) !== before) {
      persistState()
      for (const lock of state.active) {
        if (priorKeys.has(`${lock.venue || 'local'}:${lock.scope}:${lock.code}`)) continue
        audit(auditFile, {
          event: 'protection.open',
          venue: lock.venue || 'local',
          scope: lock.scope,
          code: lock.code,
          reason: lock.reason,
          until: new Date(lock.until).toISOString(),
        })
      }
    }
    return { active: result.active, state }
  }

  function entryProtections(symbol, venue = protectionVenue()) {
    const { active } = protectionSnapshot(Date.now(), venue)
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

  /** Set in memory only. The control-plane writer owns both the fence and rollback. */
  function setCrewRequired(pipeline, required) {
    if (!pipeline || Boolean(pipeline.crewRequired) === Boolean(required)) return false
    pipeline.crewRequired = Boolean(required)
    pipeline.updatedAt = new Date().toISOString()
    return true
  }

  function saveResearchSource(pipelineId, save) {
    if (!paperOnly) return save()
    try {
      if (!getKnowledgeReferences().withSourceChange(pipelineId, save)) {
        throw uiError(500, 'PERSIST_FAILED', '团队或管线配置未完整写入，研究范围已隔离；请勿直接重试。')
      }
      return true
    } catch (error) {
      if (error?.code === 'RESEARCH_SOURCE_PENDING') throw uiError(409, error.code, error.message)
      throw error
    } finally {
      collaboration.refreshScope()
    }
  }

  function commitResearchSource(what, pipelineId, before, save) {
    commitPanelState(what, before, () => saveResearchSource(pipelineId, save))
  }

  function openScopedCrew(pipeline, name, allowReopen) {
    const before = stateSnapshot(crews, pipelines)
    const result = openCrew(crews, { pipeline: pipeline.id, name }, { allowReopen })
    if (!result.ok) return result
    const flagChanged = setCrewRequired(pipeline, true)
    if (result.created || result.reopened || flagChanged) {
      commitResearchSource('团队', pipeline.id, before, () => {
        const pipelineSaved = !flagChanged || persistPipelines()
        return pipelineSaved && (!(result.created || result.reopened) || persistCrews())
      })
      agentPaperBindings.revokePipeline(pipeline.id)
    }
    return result
  }

  // Calibration state: the evidence model that turns a frozen evidence profile
  // into a confidence cap, plus every settled outcome used to refit it. It is a
  // separate file so a broken model can never take tickets down with it.
  const learningFile = settings.learningFile || defaultLearningFile()
  const paperTrial = createPaperTrial({
    file: teamExpandHome(learningFile) + '.paper-trial.sqlite', paper,
    scope: () => ({ mode: effectiveMode(), locked: paperOnly, epoch: modeEpoch }),
  })
  ctx.effect(() => () => paperTrial.invalidate(), 'longbridge-trader: expire pending paper calibration')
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
  const bootId = randomUUID()
  let reconcileGate = initialReconcileGate(bootId)
  let reconciledPaperRef = null
  let reconcileInFlight = null
  async function journalForDisplay() {
    const venue = effectiveMode(), epoch = modeEpoch, previousRef = observedPaperRef
    const paperRef = venue === 'broker-paper' ? paperJournalRef((await paperCredentials())?.creds) : null
    if (modeEpoch !== epoch) {
      // The read itself can be the first observation of a rotation. Returning
      // only a closed gate avoids reporting the previous account as checked.
      if (venue !== 'broker-paper' || effectiveMode() !== venue || modeEpoch !== epoch + 1 ||
          previousRef === paperRef || paperRef !== observedPaperRef) {
        throw new Error('账户模式已切换，请重新读取状态。')
      }
      return { gate: initialReconcileGate(bootId), ...journalScope(persisted.liveOrders, venue, paperRef) }
    }
    const gate = venue !== 'broker-paper' || (paperRef && paperRef === reconciledPaperRef)
      ? reconcileGate : initialReconcileGate(bootId)
    return { gate, ...journalScope(persisted.liveOrders, venue, paperRef) }
  }
  const idempotency = createIdempotency({ directory: `${teamExpandHome(stateFile)}.proposal-keys` })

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
  function rememberLiveOrder({ orderId, symbol, pipeline, clientRequestId, ticketId, venue, paperRef }) {
    const id = String(orderId || '').trim()
    if (!id) return false
    const patch = {
      orderId: id,
      symbol: symbol || null,
      pipeline: pipeline || null,
      ticketId: ticketId || null,
      venue: venue === 'broker-paper' ? 'broker-paper' : 'live',
      ...(venue === 'broker-paper' ? { paperRef } : {}),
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
  async function syncLiveIntents(trade, orders = null, venue = effectiveMode(), paperRef = null) {
    if (!['broker-paper', 'live'].includes(venue) || venue !== effectiveMode()) return 0
    if (venue === 'broker-paper' && paperOnly && !allowBrokerPaperOrders) return 0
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
    if (venue !== effectiveMode() || liveOrders !== persisted.liveOrders) return 0
    const result = matchUnresolvedIntents(liveOrders, rows, { upsertLiveIntent, venue, paperRef, statusName: brokerStatusName })
    persisted.liveOrders = result.liveOrders
    if (result.changed) persistState()
    return result.changed
  }

  /**
   * An exit sell should not be throttled by the entry budget: refusing a stop
   * loss because "10 orders are used today" is the wrong failure direction.
   * Opening a short is still an entry and still counts.
   */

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

  function observePaperSession(creds) {
    const next = paperJournalRef(creds)
    const previous = observedPaperRef
    observedPaperRef = next
    if (previous === undefined || previous === next || effectiveMode() !== 'broker-paper') return
    // Returning to an earlier key permits read-only reconciliation, never
    // restoring the grants, pending decisions or capabilities of that session.
    modeEpoch++
    clearBrokerSession()
    panelHandoff.clear()
    audit(auditFile, { event: 'broker-paper.session.invalidated', available: Boolean(next) })
  }
  const { credentials, requireCredentials, paperCredentials, brokerPaperAccount, refreshPaperSession } = createBrokerCredentials({
    onPaperResolved: observePaperSession,
    ctx,
    settings,
    readCredentialsFile,
    resolveCredentials,
    tokenAudience,
    contexts,
    withTimeout,
  })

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
  async function brokerPaperPositions(resolved = null) {
    const { trade } = await brokerPaperAccount(resolved)
    return readTradePositions(trade, '长桥模拟')
  }

  async function readTradePositions(trade, label) {
    const positions = await withTimeout(trade.stockPositions(), settings.quoteTimeoutMs, `拉取${label}持仓`)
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
    let paperRef = null
    let positions = []
    try {
      if (mode === 'broker-paper') {
        const resolved = await brokerPaperAccount()
        trade = resolved.trade
        paperRef = paperJournalRef(resolved.creds)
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
    let orders
    try {
      orders = await brokerOrdersFor(trade, mode, paperRef)
    } catch (error) {
      return { exposure: null, gate: null, note: `读不到券商未成交委托：${explainError(error)}` }
    }
    if (!orders) return { exposure: null, gate: null, note: '读不到券商未成交委托，未计算敞口。' }
    const exposure = brokerExposure({
      positions,
      orders: orders?.rows || [],
      currencyOf: currencyOfSymbol,
    })
    const view = poolView('paper', {})
    const budgets = exposureBudgets(exposure, { base: view.base, fx: view.fx }, prospective)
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
    // Fail closed: unreadable positions/orders or a currency with no budget is
    // not evidence that the account is inside its limit.
    if (!room || !room.gate) {
      throw new Error(
        `[EXPOSURE_UNVERIFIED] ${room?.note || '读不到券商敞口'} 在 block 模式下无法确认本笔买入是否超预算，` +
          '本次不提交；把 brokerExposureGate 设为 warn 可只告警。',
      )
    }
    const unverified = (room.gate.rows || []).filter((row) => row.verdict === 'unknown')
    if (unverified.length) {
      throw new Error(
        `[EXPOSURE_UNVERIFIED] 这些币种没有可用预算或汇率：${unverified
          .map((row) => row.currency)
          .join('、')}；block 模式下无法确认本笔买入，本次不提交。`,
      )
    }
    if (room.gate.any) {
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

  async function placeProtectionPaper(order, quote, poolId, meta, source = 'guard') {
    return placePaper(order, quote, poolId, meta, { id: randomUUID(), source, reason: meta.reason })
  }

  async function placePaper(order, quote, poolId, meta = {}, protection = null) {
    if (paper.loadProblem) return { ok: false, code: paper.loadProblem, message: '模拟账本不可用，请恢复匹配的备份。' }
    meta.assertAuthorized?.()
    const pilotOwned = teamPilot.has(meta.pipeline)
    const protectedSymbol = teamPilot.list().some(row => (row.spec?.symbols || pipelineById(pipelines,row.pipeline)?.symbols || []).includes(order.symbol))
    let reservation = null
    let teamProtection = null
    if (pilotOwned || protectedSymbol) {
      // Internal guard/watchdog can only reduce a proven long holding. No other
      // un-ticketed path can place orders on a pilot symbol.
      const held = paper.state.positions?.[order.symbol]
      const safeExit = protection && effectiveMode() === 'paper' && held?.book === 'paper' &&
        held?.pipeline === meta.pipeline && order.side === 'Sell' && Number(order.quantity) > 0 && Number(order.quantity) <= Number(held.quantity)
      if (safeExit) {
        teamProtection = protection
      } else {
        if (!pilotOwned || !meta.pilotTicket) return {ok:false,code:'TEAM_SCOPE',message:'试点标的只允许本管线已审核票据或受控保护性退出。'}
        try {
          reservation = teamPilot.reserve({pipeline:meta.pipeline,current:pipelineById(pipelines,meta.pipeline),others:pipelines.items,order,quote,ticket:meta.pilotTicket,crew:pipelineCrew(meta.pipeline),mode:effectiveMode(),paperState:paper.state})
        } catch (error) { return {ok:false,code:error.code || 'TEAM_GATE',message:error.message} }
      }
    }
    const market = marketOf(order.symbol)
    const placedAt = reservation?.at ?? sessionNow()
    let result
    try {
      result = paper.place({
      symbol: order.symbol,
      side: order.side,
      quantity: order.quantity,
      orderType: order.orderType,
      price: order.price,
      quote,
      // The ledger now prices slippage, fees, sessions, TTL and reservations from
      // the same config the gate used, so a paper fill cannot be freer than reality.
      now: reservation?.at,
      session: sessionState(market, placedAt, { holidays: settings.marketHolidays }),
      holidays: settings.marketHolidays,
      slippageBps: settings.slippageBps,
      orderTtlMs: settings.orderTtlMs,
      // Same participation cap a swept resting order gets: an immediate fill must
      // not be allowed to take more of the day's volume than a resting one.
      participationRate: settings.participationRate,
      allowShort: pilotOwned || protectedSymbol ? false : settings.allowShort,
      pool: poolId,
      // Attribution travels with the fill so lb_performance can split by role/tier later.
      ticketId: meta.ticketId ?? null,
      teamIntentKey: reservation?.key, // trusted local gate, never from an Agent parameter
      teamProtection,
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
    } catch (error) {
      // A failed paper save can occur after a mutation: never refund/retry.
      try { teamPilot.finish(reservation,'unknown',null) } catch {}
      throw error
    }
    teamPilot.finish(reservation,result.ok ? 'completed' : 'rejected',result.order?.id)
    const logged = audit(auditFile, {
      event: 'order.paper',
      mode: 'paper',
      request: order,
      accepted: result.ok,
      code: result.code ?? null,
      orderId: result.order?.id ?? null,
      ...(teamProtection ? { teamProtection } : {}),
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
        saved.lastCloseAt[`${protectionVenue()}:${String(order.symbol).toUpperCase()}`] = Date.now()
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

  async function orderBuyingPowerRefusal(trade, order, venueLabel) {
    if (order.side !== 'Buy') return null
    const currency = order.currency || currencyOfSymbol(order.symbol)
    const power = await liveBuyingPower(trade, currency)
    const need = Number(order.notional) || (Number(order.price) || 0) * Number(order.quantity) || 0
    return buyingPowerRefusal({ side: order.side, power, need, currency, venueLabel })
  }

  async function placeLive(creds, order, remark, meta = {}) {
    if (paperOnly && !(allowBrokerPaperOrders && meta.brokerPaperOperator === true &&
      meta.venue === 'broker-paper' && meta.expectedMode === 'broker-paper' && effectiveMode() === 'broker-paper' &&
      tokenAudience(creds).kind === 'paper' && typeof meta.assertAuthorized === 'function')) {
      throw Object.assign(new Error('[PAPER_ONLY] 实盘已锁定，且本请求不具备面板模拟下单权限。'), { code: 'PAPER_ONLY', definitive: true })
    }
    if (teamPilot.has(meta.pipeline) || teamPilot.list().some(row => (row.spec?.symbols || pipelineById(pipelines,row.pipeline)?.symbols || []).includes(order.symbol))) {
      throw Object.assign(new Error('[TEAM_PAPER_ONLY] 团队试点禁止任何券商提交。'),{definitive:true})
    }
    const sdk = loadSdk()
    const { trade } = contexts(creds)
    const venue = meta.venue === 'broker-paper' ? 'broker-paper' : 'live'
    const venueLabel = venue === 'broker-paper' ? '长桥模拟盘' : '实盘'
    // Buying power is the one live check the paper gate cannot make: a 90k order is
    // inside maxOrderNotional but still unfundable. Only for buys; a sell needs shares.
    const powerRefusal = order.side === 'Buy' ? await orderBuyingPowerRefusal(trade, order, venueLabel) : null
    if (powerRefusal) throw Object.assign(new Error(powerRefusal.message), { code: powerRefusal.code, definitive: powerRefusal.definitive })
    // Buying power can take a broker round-trip, and the panel can switch modes
    // while it waits. Re-check here (no await follows before submitOrder) so a
    // live order cannot be sent after the user switched to paper.
    if (meta.expectedMode && effectiveMode() !== meta.expectedMode) {
      throw Object.assign(
        new Error(
          `[MODE_CHANGED] 等待券商购买力期间交易模式从 ${meta.expectedMode} 变成了 ${effectiveMode()}，这笔单没有提交；票据仍然有效。`,
        ),
        { code: 'MODE_CHANGED', definitive: true },
      )
    }
    try {
      if (meta.brokerPaperOperator) {
        const current = await paperCredentials()
        if (!current?.creds || paperAccountKey(current.creds) !== paperAccountKey(creds)) {
          throw uiError(409, 'PAPER_ACCOUNT_CHANGED', '模拟凭证已变更，未提交订单。')
        }
      }
      meta.assertAuthorized?.()
    } catch (error) {
      throw Object.assign(error, { definitive: true })
    }
    // Persist the intent BEFORE the broker call. A timeout can mean the order
    // exists; without this row there is no id to reconcile and nothing to cancel.
    const clientRequestId = meta.clientRequestId || randomUUID()
    const ticketId = meta.ticketId || null
    const marker = liveIntentMarker(ticketId, clientRequestId)
    const brokerRemark = buildBrokerRemark(remark, marker)
    const identity = venue === 'broker-paper' ? { venue, paperRef: paperJournalRef(creds) } : { venue }
    if (venue === 'broker-paper' && !identity.paperRef) throw Object.assign(new Error('[PAPER_TOKEN_REQUIRED] 无法绑定模拟凭证。'), { definitive: true })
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
        ...identity,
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
      meta.commitPaperSubmit?.(order)
      response = await withTimeout(trade.submitOrder(submit), settings.quoteTimeoutMs, '提交订单')
    } catch (error) {
      // `definitive: false` (timeout, socket reset) means the request may have been
      // received: the caller keeps the ticket burnt and does not re-submit.
      const { unknown } = classifySubmitError(error, { isNetworkError })
      const marked = markLiveIntent(clientRequestId, { ...identity, state: unknown ? 'unknown' : 'rejected' })
      // A lost response may hide a new order from the last preflight snapshot.
      if (unknown) ordersFetcher.invalidate()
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
    if (meta.brokerPaperOperator && response.orderId && meta.brokerPaperEpoch === modeEpoch) {
      const account = paperAccountKey(creds)
      brokerPaperCancelable.set(String(response.orderId), account)
      agentPaperOwnedOrders.set(String(response.orderId), { account, epoch: modeEpoch, pipeline: meta.pipeline,
        symbol: order.symbol, side: String(order.side).toLowerCase(),
        manualLimit: !meta.commitPaperSubmit && order.orderType === 'LO'
          ? { quantity: Number(order.quantity), price: Number(order.price) } : null })
      if (agentPaperOwnedOrders.size > 256) agentPaperOwnedOrders.delete(agentPaperOwnedOrders.keys().next().value)
    }
    const detail = await trackLiveOrder(trade, response.orderId)
    const fill = liveFillSummary(detail, brokerStatusName)
    const journalSaved = markLiveIntent(clientRequestId, {
      ...identity,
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
    ordersFetcher.invalidate()
    performanceFetcher.invalidate()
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
    const audienceKind = tokenAudience(resolved.creds).kind
    const hasLiveCredentials = Boolean(resolved.creds) && audienceKind !== 'paper'
    return { credentials: hasLiveCredentials, cli: cliOn, ok: hasLiveCredentials || cliOn, audienceKind,
      trade: () => hasLiveCredentials ? contexts(resolved.creds).trade : null }
  }

  async function paperTokenKind() {
    const resolved = await paperCredentials()
    return resolved?.creds ? tokenAudience(resolved.creds).kind : null
  }

  const readLiveAccount = createLiveAccountReader({
    settings,
    cliPositions,
    cliAssets,
    brokerPaperAccount,
    readTradePositions,
    withTimeout,
    num,
  })

  const loadBrokerViews = createBrokerViews({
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
    modeOf: (_trade, venue, paperRef) => venue === 'broker-paper' ? `paper:${paperRef}` : venue,
    accountOf: trade => trade,
    load: async (trade, venue) => {
      const listed = await withTimeout(trade.todayOrders({}), settings.quoteTimeoutMs, '拉取今日委托')
      if (!Array.isArray(listed)) throw new Error('券商未返回有效委托列表')
      // Reconcile against broker evidence, not display defaults (missing side
      // renders as Buy) or synthetic unknown rows from the local journal.
      return { reconcileSource: listed, at: Date.now(), note: null }
    },
    errorMessage: (error) => `今日委托读取失败：${error?.message || error}`,
    staleNote: (ageMs) => `（显示 ${Math.max(0, Math.round(ageMs / 1000))} 秒前的数据）`,
    fallback: (note, at) => ({ rows: [], counts: null, note, at }),
  })

  const performanceFetcher = createCachedFetcher({
    ttlMs: BROKER_PERF_TTL_MS,
    modeOf: (_trade, venue, paperRef) => venue === 'broker-paper' ? `paper:${paperRef}` : venue,
    accountOf: trade => trade,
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

  // Only broker rows belong in the TTL cache. A reconciliation may remove
  // a local placeholder during the very read that returned its broker id.
  function withCurrentIntents(view, venue, paperRef) {
    if (!view?.reconcileSource) return view
    const { rows: intents } = journalScope(persisted.liveOrders, venue, paperRef)
    const owned = new Set(intents.filter(row => row.orderId).map(row => String(row.orderId).trim()))
    const rows = view.reconcileSource.map(order => brokerOrderRow(order, {
      venue, statusName: brokerStatusName, ours: owned.has(String(order.orderId || '').trim()),
    }))
    const merged = mergeBrokerOrders({ rows, intents, venue, now: view.at })
    return { ...view, ...merged, note: view.note }
  }

  async function brokerOrdersFor(trade, venue, paperRef) {
    return withCurrentIntents(await ordersFetcher(trade, venue, paperRef), venue, paperRef)
  }

  /**
   * Reconcile without the panel. Startup, an unknown submit and the watchdog
   * all call this, so a machine that never opens the UI still converges. The
   * gate is shared by reference through `reconcileGate`; callers read it via
   * getters, never a captured copy.
   */
  async function reconcileNow(reason = 'manual') {
    const modeNow = effectiveMode()
    if (paperOnly && !allowBrokerPaperOrders && modeNow === 'broker-paper') return { skipped: '长桥模拟盘只读，不更新券商交易台账' }
    if (modeNow !== 'live' && modeNow !== 'broker-paper') return { skipped: '纸面模式无需对账' }
    const epoch = modeEpoch
    if (reconcileInFlight?.epoch === epoch) return reconcileInFlight.promise
    const obsolete = () => epoch !== modeEpoch
    const skipped = { skipped: '对账期间账户模式已切换' }
    const promise = (async () => {
      let trade = null
      let paperRef = null
      try {
        if (modeNow === 'broker-paper') {
          const account = await brokerPaperAccount()
          trade = account.trade
          paperRef = paperJournalRef(account.creds)
        } else {
          trade = (await liveChannels()).trade()
        }
      } catch (error) {
        if (obsolete()) return skipped
        reconcileGate = advanceReconcileGate(reconcileGate, {
          error: `读不到券商账户：${explainError(error)}`,
          source: reason,
          reason,
        })
        return { error: reconcileGate.lastError }
      }
      if (obsolete()) return skipped
      if (!trade) {
        reconcileGate = advanceReconcileGate(reconcileGate, {
          error: '读不到券商交易上下文',
          source: reason,
          reason,
        })
        return { error: reconcileGate.lastError }
      }
      let orders
      try {
        orders = await brokerOrdersFor(trade, modeNow, paperRef)
        if (modeNow === 'broker-paper' && (!paperRef || paperJournalRef((await paperCredentials())?.creds) !== paperRef)) {
          throw new Error('模拟凭证已变更，本次对账作废。')
        }
      } catch (error) {
        if (obsolete()) return skipped
        reconcileGate = advanceReconcileGate(reconcileGate, {
          error: `读不到券商委托：${explainError(error)}`,
          source: reason,
          reason,
        })
        return { error: reconcileGate.lastError }
      }
      if (obsolete()) return skipped
      if (!orders || orders.note) {
        reconcileGate = advanceReconcileGate(reconcileGate, {
          error: '券商委托列表返回空响应',
          source: reason,
          reason,
        })
        return { error: reconcileGate.lastError }
      }
      const reconciled = reconcileStep({
        brokerLike: true,
        brokerTrade: trade,
        venue: modeNow,
        paperRef,
        intents: persisted.liveOrders,
        orders: orders.reconcileSource,
        now: Date.now(),
        statusName: brokerStatusName,
        previousUnknown: reconcileGate.unknown,
      })
      if (reconciled.changes.length) {
        persisted.liveOrders = reconciled.intents
        persistState()
      }
      if (reconciled.audit) audit(auditFile, { event: 'live.reconcile', mode: modeNow, ...reconciled.audit })
      lastReconcile = { unknown: reconciled.result.unknown, at: reconciled.result.at }
      reconciledPaperRef = paperRef
      reconcileGate = advanceReconcileGate(reconcileGate, {
        checked: true,
        unknown: reconciled.result.unknown,
        at: reconciled.result.at,
        source: reason,
        reason,
      })
      return { ok: true, gate: reconcileGate }
    })()
    reconcileInFlight = { epoch, promise }
    try {
      return await promise
    } finally {
      if (reconcileInFlight?.promise === promise) reconcileInFlight = null
    }
  }

  function brokerPerformanceFor(trade, venue, paperRef) {
    return performanceFetcher(trade, venue, paperRef)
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
    for (let attempt = 0; attempt < 2; attempt++) {
      const data = await snapshotForMode(effectiveMode(), modeEpoch)
      if (data) return data
    }
    throw uiError(409, 'MODE_CHANGED', '刷新期间账户模式已切换，请重试。')
  }

  async function snapshotForMode(mode, epoch) {
    const live = await liveChannels()
    const canReadPaper = !paperOnly || allowBrokerPaperReadOnly || allowBrokerPaperOrders
    const qualifiedPaper = canReadPaper ? await paperCredentials() : null
    const brokerPaperOperator = allowBrokerPaperOrders && mode === 'broker-paper' && Boolean(qualifiedPaper)
    const brokerPaperReadOnly = paperOnly && mode === 'broker-paper' && !brokerPaperOperator
    const modeOptions = modeOptionsFor({ paperOnly, allowBrokerPaperReadOnly, allowBrokerPaperOrders,
      paperTokenKind: qualifiedPaper ? tokenAudience(qualifiedPaper.creds).kind : null,
      liveReady: live.ok, audienceKind: live.audienceKind })
    if (epoch !== modeEpoch) return null
    const positions = Object.values(paper.state.positions || {}).filter((p) => p.quantity > 0)
    const resting = (paper.state.orders || []).filter((o) => o.status === 'New')
    const focus = [...(pools.directives?.short?.focus || []), ...(pools.directives?.long?.focus || [])]
    // The live book is read before quotes so its symbols are priced too; otherwise
    // the live tab renders "—" for every market value it could have computed.
    const paperRef = mode === 'broker-paper' ? paperJournalRef(qualifiedPaper?.creds) : null
    const read = await readLiveAccount(mode, live, qualifiedPaper)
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
    const brokerView = await loadBrokerViews(mode, brokerTrade, paperRef)
    if (mode === 'broker-paper' && paperJournalRef((await paperCredentials())?.creds) !== paperRef) return null
    const replaceAccount = brokerPaperOperator ? paperAccountKey(qualifiedPaper.creds) : null
    // Never let a result from a previous account generation update reconciliation.
    if (epoch !== modeEpoch) return null
    brokerTrade = brokerView.brokerTrade
    let brokerOrders = brokerView.brokerOrders
    const brokerPerf = brokerView.brokerPerf
    // ---- reconcile what we submitted against what the broker reports -------
    // An intent without an orderId is the "did that order land?" case. Until this
    // ran, a fill during a disconnect looked exactly like a rejected submission
    // and inviting a retry. Applied patches only, so the 15s poll stays cheap.
    let reconcileBlock = null
    const reconciled = reconcileStep({
      brokerLike: brokerLike && !brokerPaperReadOnly && !brokerOrders?.note,
      brokerTrade,
      venue: mode,
      paperRef,
      intents: persisted.liveOrders,
      orders: brokerOrders?.reconcileSource,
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
      reconciledPaperRef = paperRef
      reconcileGate = advanceReconcileGate(reconcileGate, {
        checked: true,
        unknown: reconciled.result.unknown,
        at: reconciled.result.at,
        source: 'snapshot',
        reason: 'ui-snapshot',
      })
      reconcileBlock = { ...reconciled.block, revision: reconcileGate.revision, source: reconcileGate.source, lastError: reconcileGate.lastError }
      brokerOrders = withCurrentIntents(brokerOrders, mode, paperRef)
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
          rows: (brokerOrders?.rows || []).map(row => ({
            ...row,
            cancelable: !brokerPaperReadOnly && (!brokerPaperOperator || brokerPaperCancelable.get(row.id) === paperAccountKey(qualifiedPaper.creds)) && row.cancelable,
            replaceable: Boolean(row.cancelable && replaceAccount && !brokerOrders.note && typeof brokerTrade?.replaceOrder === 'function' &&
              manualPaperReplaceTarget(brokerOrders.reconcileSource, row.id, replaceAccount, epoch)),
          })),
          counts: brokerOrders?.counts || null,
          note: brokerOrders?.note || null,
        }
      : {
          source: 'local',
          rows: resting.map((order) => paperOrderRow(order)),
          counts: { total: resting.length, open: resting.length },
          note: null,
        }
    const capabilities = capabilitiesFor(mode, { brokerPaperReadOnly })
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
    const state = modeState(mode)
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

    const localPaperOperator = mode === 'paper'
    const localPaperOperatorPipelines = localPaperOperator ? eligibleLocalPipelines() : []
    // Validate once, before projecting the cached watch in the same response.
    const paperReport = localPaperOperator ? localReport() : null
    return {
      mode,
      modeOptions,
      agentPanelRequest: panelHandoff.snapshot(),
      ...(simulationWatch && mode !== 'live' ? { simulationWatch: simulationWatch.snapshot() } : {}),
      localPaperOperator,
      localPaperOperatorPipelines,
      localPaperOperatorTickets: localPaperOperator ? localOperatorTicketRows(localPaperOperatorPipelines) : [],
      brokerPaperReadOnly,
      brokerPaperOperator,
      brokerPaperPipelines: brokerPaperOperator ? eligibleBrokerPipelines() : [],
      paperReadonlyProbePipelines: paperOnly && ['paper','broker-paper'].includes(mode) ? eligibleBrokerPipelines().map(row => row.id) : [],
      agentPaperPairingAvailable: brokerPaperOperator && pairingEnabled,
      brokerPaperOperatorTickets: brokerPaperOperator ? brokerOperatorTicketRows(qualifiedPaper.creds) : [],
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

      paperTrialAvailable: mode === 'paper' && paperOnly === true,
      teamActivity: currentTeamActivity(mode),
      ...(paperReport ? { paperReport } : {}),
      teamPortfolio: teamPilot.portfolioStatus(),
      teamPilots: teamPilot.list().map(row => {
        const deployment = teamPilot.inspect(row.pipeline, teamActual(row.pipeline))
        const cycleWindow = teamPilot.cycleWindow(row, deployment, paperOnly && mode === 'paper')
        return { ...row, deployment, cycleWindow,
          operatorTickets: paperOnly && mode === 'paper' && cycleWindow?.state === 'running'
            ? teamOperatorTickets(row.pipeline) : [] }
      }),
      teamPaperOperator: paperOnly && mode === 'paper',
      researchDraftPipelines: paperOnly && ['paper', 'broker-paper'].includes(mode)
        ? pipelinesOf(pipelines).filter(p => p.enabled === true && p.crewRequired === true && p.symbols?.length && pipelineCrew(p.id)?.enabled === true).map(p => p.id)
        : [],
      teamPilotDrafts: paperOnly && mode === 'paper' ? listWorkspacePilotDrafts() : [],
      teamCollaboration: Object.fromEntries(pipelinesOf(pipelines).flatMap(p => {
        const crew = pipelineCrew(p.id)
        return crew ? [[p.id, { ...collaboration.view(p.id), reports: collaborationReports.forTeam(p.id, crew.id) }]] : []
      })),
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
    if (!nextState.changed) return { mode, changed: false }
    const from = mode
    const epoch = modeEpoch
    const decision = { next, paperOnly, allowBrokerPaperReadOnly, allowBrokerPaperOrders, confirm: input?.confirm }
    const enforce = refusal => { if (refusal) throw uiError(refusal.status, refusal.code, refusal.message) }
    // Reject structural lock and missing confirmation before looking up either account.
    enforce(modeSwitchRefusal({ ...decision, paperTokenKind: 'paper' }))
    const live = next === 'live' ? await liveChannels() : null
    enforce(modeSwitchRefusal({ ...decision, aborted: signal?.aborted,
      paperTokenKind: next === 'broker-paper' ? await paperTokenKind() : null,
      liveReady: live?.ok, audienceKind: live?.audienceKind }))
    if (signal?.aborted) throw uiError(499, 'CANCELLED', '请求已取消。')
    if (epoch !== modeEpoch) throw uiError(409, 'MODE_CHANGED', '账户模式已被另一请求切换，请刷新后重试。')
    // An unwritable audit trail must not switch modes or pause a team.
    auditStrict(auditFile, { event: 'mode.switch.requested', from, to: next })
    let committed
    const save = () => {
      teamPilot.pauseAll()
      // Persist before announcing the switch, including when research is quarantined.
      committed = commitMode({ persisted, next, from, persistState })
      if (!committed.ok) return false
      mode = next
      modeEpoch++
      paperTrial.invalidate()
      panelHandoff.clear()
      return true
    }
    if (paperOnly) {
      try { getKnowledgeReferences().withModeChange(save) }
      catch (error) {
        if (!committed?.ok) throw error
        // A committed mode is still authoritative. A partial finalization can
        // only leave research quarantined; never report the mode as rolled back.
        audit(auditFile, { event: 'mode.research-source.finalize-failed', from, to: next })
      }
    } else save()
    if (!committed.ok) throw uiError(committed.error.status, committed.error.code, committed.error.message)
    clearBrokerSession()
    audit(auditFile, { event: 'mode.switched', from, to: next })
    simulationWatch?.tick()
    researchTimer?.modeChanged()
    return { mode, changed: true, from }
  }

  function clearBrokerSession() {
    brokerPaperTickets.clear()
    brokerPaperCancelable.clear()
    brokerPaperRequestScopes.clear()
    agentPaperOwnedOrders.clear()
    agentPaperBindings.clear()
    agentPaperConfirmation.clear()
    managementDrafts.clear()
    reconcileGate = initialReconcileGate(bootId)
    reconciledPaperRef = null
    lastReconcile = { unknown: 0, at: 0 }
    ordersFetcher.invalidate()
    performanceFetcher.invalidate()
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
      // A new id cannot have a prior research grant. Existing configurations
      // must invalidate their scope before the first file write.
      return previous ? saveResearchSource(candidate.id, persistPipelines) : persistPipelines()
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
    const result = openScopedCrew(pipeline, input?.name, true)
    if (!result.ok) throw uiError(400, result.code, result.message)
    audit(auditFile, { event: 'crew.opened', via: 'panel', crewId: result.crew.id, pipelineId: pipeline.id })
    return {
      crew: pipelineView(pipeline).crew,
      created: result.created,
      brief: crewBrief(result.crew, pipeline, { poolLabel: POOL_LABEL[pipeline.pool] || pipeline.pool }),
    }
  }

  async function uiCrewRotate(input) {
    const crew = requireCrew(input)
    teamPilot.pause(crew.pipeline)
    const before = stateSnapshot(crews)
    const result = rotateCrew(crews, crew.id)
    if (!result.ok) throw uiError(400, result.code, result.message)
    commitResearchSource('团队', crew.pipeline, before, persistCrews)
    const pipeline = pipelineById(pipelines, crew.pipeline)
    agentPaperBindings.revokePipeline(crew.pipeline)
    audit(auditFile, { event: 'crew.rotated', via: 'panel', crewId: crew.id, pipelineId: crew.pipeline })
    return {
      crew: pipeline ? pipelineView(pipeline).crew : null,
      brief: pipeline ? crewBrief(result.crew, pipeline, { poolLabel: POOL_LABEL[pipeline.pool] || pipeline.pool }) : null,
    }
  }

  async function uiCrewClose(input) {
    const crew = requireCrew(input)
    teamPilot.pause(crew.pipeline)
    const before = stateSnapshot(crews, pipelines)
    const result = closeCrew(crews, crew.id)
    if (!result.ok) throw uiError(400, result.code, result.message)
    const pipeline = pipelineById(pipelines, crew.pipeline)
    const flagChanged = pipeline && setCrewRequired(pipeline, teamPilot.has(pipeline.id))
    if (flagChanged || result.changed) {
      commitResearchSource('团队', crew.pipeline, before, () =>
        (!result.changed || persistCrews()) && (!flagChanged || persistPipelines()))
    }
    agentPaperBindings.revokePipeline(crew.pipeline)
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
    teamPilot.pause(pipeline.id)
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
    agentPaperBindings.revokePipeline(pipeline.id)
    audit(auditFile, { event: 'pipeline.updated', via: 'panel', pipelineId: result.pipeline.id, before, after: result.pipeline })
    const view = pipelineView(result.pipeline)
    return { pipeline: view, warning: pipelineLimitWarning({ view, money }) }
  }

  async function uiPipelineToggle(input) {
    const pipeline = requirePipeline(input)
    teamPilot.pause(pipeline.id)
    const enabled = input?.enabled === true
    if ((pipeline.enabled !== false) === enabled) {
      return { pipeline: pipelineView(pipeline), changed: false }
    }
    const snapshot = stateSnapshot(pipelines)
    const result = setPipelineEnabled(pipelines, pipeline.id, enabled)
    if (!result.ok) throw uiError(400, result.code, result.message)
    commitPipelineQuota(snapshot, result.pipeline)
    agentPaperBindings.revokePipeline(pipeline.id)
    audit(auditFile, { event: enabled ? 'pipeline.enabled' : 'pipeline.disabled', via: 'panel', pipelineId: pipeline.id })
    return { pipeline: pipelineView(result.pipeline), changed: true }
  }

  /** Deleting a pipeline is human-only and refuses while money is still exposed. */
  async function uiPipelineRemove(input) {
    const pipeline = requirePipeline(input)
    teamPilot.pause(pipeline.id)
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
    commitResearchSource('管线', pipeline.id, before, () => persistPipelines() && (!crew || persistCrews()))
    agentPaperBindings.revokePipeline(pipeline.id)
    audit(auditFile, { event: 'pipeline.removed', via: 'panel', pipelineId: pipeline.id, crewId: crew ? crew.id : null })
    return { removed: true, pipelineId: pipeline.id, crewId: crew ? crew.id : null }
  }

  async function uiCrewRemove(input) {
    const crew = requireCrew(input)
    teamPilot.pause(crew.pipeline)
    if (String(input?.confirm || '').trim().toUpperCase() !== 'DELETE') {
      throw uiError(400, 'CONFIRM_REQUIRED', '删除团队要把 confirm 设成 DELETE。')
    }
    const before = stateSnapshot(crews, pipelines)
    const result = deleteCrew(crews, crew.id)
    if (!result.ok) throw uiError(400, result.code, result.message)
    const pipeline = pipelineById(pipelines, crew.pipeline)
    const flagChanged = pipeline && setCrewRequired(pipeline, teamPilot.has(pipeline.id))
    commitResearchSource('团队', crew.pipeline, before, () => persistCrews() && (!flagChanged || persistPipelines()))
    agentPaperBindings.revokePipeline(crew.pipeline)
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
  async function uiOrderCancel(input, signal, admitted) {
    const expectedMode = effectiveMode()
    const epoch = modeEpoch
    const scoped = paperOnly && expectedMode !== 'paper'
    if (scoped) {
      assertBrokerOperator(signal, admitted, epoch)
      if (input.confirm !== 'CANCEL_BROKER_PAPER') throw uiError(400, 'CONFIRM_REQUIRED', '请确认仅撤销这笔长桥模拟委托。')
    }
    const resolved = cancelTarget({
      mode: expectedMode,
      orderId: input?.orderId,
      liveOrders: (persisted.liveOrders || []).filter(row => (row.venue || 'live') === expectedMode),
      paperOrders: paper.state.orders,
    })
    if (resolved.refusal) throw uiError(resolved.refusal.status, resolved.refusal.code, resolved.refusal.message)
    const target = resolved.target
    const orderId = target.orderId

    if (target.kind === 'broker-paper' || target.kind === 'live') {
      if (target.kind === 'broker-paper') {
        const { trade, creds } = await brokerPaperAccount()
        const candidates = journalScope(persisted.liveOrders, 'broker-paper', paperJournalRef(creds)).rows
        if (epoch !== modeEpoch || candidates.filter(row => row.orderId === orderId).length !== 1) {
          throw uiError(409, 'BROKER_PAPER_ORDER_SCOPE', '不能确认这笔委托属于当前模拟凭证。')
        }
        if (scoped) {
          assertBrokerOperator(signal, admitted, epoch)
          if (brokerPaperCancelable.get(orderId) !== paperAccountKey(creds)) {
            throw uiError(409, 'BROKER_PAPER_ORDER_SCOPE', '只能撤销当前模拟账户会话中由本面板提交的委托。')
          }
        }
        // Record the intent before touching the broker: an unaccounted cancel is
        // worse than no cancel.
        auditStrict(auditFile, { event: 'cancel.broker-paper', mode, orderId, phase: 'request' })
        // An unacknowledged cancel may still have reached the broker. Do not
        // let the same capability dispatch twice; the order can be checked there.
        if (scoped) brokerPaperCancelable.delete(orderId)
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
  function teamActual(id) {
    const current=pipelineById(pipelines,id)
    const symbols=teamPilot.list().find(r=>r.pipeline===id)?.spec?.symbols || current?.symbols || []
    return {current,others:pipelines.items,crew:pipelineCrew(id),mode:effectiveMode(),pendingOrders:(paper.state.orders||[]).some(row=>['New','PartialFilled','PartiallyFilled'].includes(row.status)&&(row.pipeline===id||symbols.includes(row.symbol)))}
  }
  function prepareWorkspacePilot(id, form) {
    if (teamPilot.has(id)) throw uiError(409, 'TEAM_ALREADY_CONFIGURED', '管线已有试点，不能用草稿覆盖。')
    try {
      const result = workspacePilotDraft(teamActual(id), sessionNow(), form)
      teamPilot.assertNewWorkspaceSpec(result.spec)
      return result
    } catch (error) {
      if (error.definitive) throw uiError(409, error.code, error.message)
      if (String(error.message).startsWith('[TEAM_SPEC] ')) throw uiError(409, 'TEAM_SPEC', error.message.slice(12))
      throw error
    }
  }
  function listWorkspacePilotDrafts() {
    return pipelinesOf(pipelines).filter(p => p.enabled !== false && pipelineCrew(p.id)?.enabled && !teamPilot.has(p.id)).map(p => {
      try { return { pipeline: p.id, status: 'ready', draft: prepareWorkspacePilot(p.id).draft } }
      catch (error) {
        if (!isUiError(error)) throw error
        return { pipeline: p.id, status: 'blocked', code: error.code, message: error.message }
      }
    })
  }
  function collaborationScope(id) {
    const pipeline = pipelineById(pipelines, id)
    const crew = pipelineCrew(id)
    const mode = effectiveMode()
    if (!paperOnly || !['paper', 'broker-paper'].includes(mode) || pipeline?.enabled === false || !pipeline || !crew?.enabled) return null
    const symbols = pipeline.symbols || []
    const { revision: knowledgeRevision, sourceRevision, sourcePending, modeRevision, modePending, references } = knowledgeReferenceSnapshot(pipeline)
    if (modePending) return { reason: '账户模式写入状态未确认，研究协作已隔离。' }
    if (sourcePending) return { reason: '团队或管线配置写入未完成，研究协作已隔离。' }
    const knowledge = references.map(({ id, version, state, card }) => ({
      id, version, state,
      rule: card ? { symbol: card.symbol, effect: card.effect, conditions: card.conditions, expiresAt: card.expiresAt } : null,
    }))
    const key = JSON.stringify([modeEpoch, mode, crew.id, crew.updatedAt, pipeline.updatedAt, symbols, pipeline.caps, pipeline.pool, pipeline.currency, knowledgeRevision, sourceRevision, modeRevision, knowledge])
    return { key, owner: crew.id, pipeline, symbols, mode, knowledge, reason: symbols.length ? undefined : '请先为该管线设置标的白名单。' }
  }

  // The model only receives a fixed schema of scoped data. No provider payloads,
  // operator-entered titles, evidence text, arbitrary order notes or credentials.
  async function collaborationData(id, scope, signal) {
    const symbols = scope.symbols.slice(0, 20)
    const evidence = evidenceState.items.filter(row => row.pipelineId === id && symbols.includes(row.symbol)).slice(-12)
      .map(({ id, symbol, publishedAt, verified }) => ({ id, symbol, publishedAt, verified: verified === true }))
    const journal = scope.mode === 'paper' ? paper.state.orders || []
      : journalScope(persisted.liveOrders, 'broker-paper', paperJournalRef((await paperCredentials())?.creds)).rows
    const rows = journal.filter(row => row.pipeline === id && symbols.includes(row.symbol) &&
      (scope.mode === 'paper' || row.venue === 'broker-paper'))
    const orderSummary = rows.slice(-15).map(({ symbol, side, quantity, status, state }) => ({
      symbol, side, quantity: Number(quantity) || 0, status: scope.mode === 'paper' ? status : state,
    }))
    const quotes = (await publicQuoteMap(symbols)) || {}
    if (signal.aborted) throw signal.reason
    return {
      mode: scope.mode, symbols, currency: scope.pipeline.currency, pool: scope.pipeline.pool,
      caps: { ...scope.pipeline.caps }, evidence, orderSummary,
      knowledge: scope.knowledge,
      knowledgeChecks: checkCollaborationKnowledge(id, symbols, scope.knowledge),
      orderSource: scope.mode === 'paper' ? 'local-paper-ledger' : 'plugin-broker-paper-journal-only',
      scopedTrackedOrders: rows.length,
      reconcile: scope.mode === 'broker-paper' ? { scope: 'account', checked: reconcileGate.checked, unknown: reconcileGate.unknown, at: reconcileGate.at } : null,
      quotes: symbols.flatMap(symbol => {
        const q = quotes[symbol]
        const price = Number(q?.price)
        return Number.isFinite(price) && price > 0
          ? [{ symbol, price, quotedAt: Number.isFinite(q.quotedAt) ? q.quotedAt : null, source: 'public-may-be-delayed' }] : []
      }),
    }
  }

  const manualHost = createCollaborationHost(ctx)
  const collaboration = createCollaboration({ host: manualHost, eligible: collaborationScope, collect: collaborationData })
  ctx.effect(() => () => collaboration.close(), 'longbridge-trader: readonly collaboration')

  function uiCollaborationStart(input, _signal, isBrowserOperator) {
    if (!isBrowserOperator?.()) throw uiError(403, 'BROWSER_OPERATOR_REQUIRED', '须从已登录的 DSH 面板操作。')
    if (input.confirm !== 'START_READONLY_COLLABORATION') throw uiError(400, 'CONFIRM_REQUIRED', '请确认启动只读协作。')
    const id = requirePipeline(input).id
    if (input.mode !== effectiveMode()) throw uiError(409, 'COLLABORATION_SCOPE_CHANGED', '账户模式已变化，请刷新后重新确认。')
    const available = collaboration.view(id)
    if (!available.available) throw uiError(409, 'COLLABORATION_UNAVAILABLE', available.reason)
    if (available.run?.state !== 'running') auditStrict(auditFile, { event: 'team.collaboration.requested', pipeline: id, mode: input.mode })
    return collaboration.start(id)
  }

  function requireWorkspaceOperator(isBrowserOperator) {
    if (!isBrowserOperator?.()) throw uiError(403, 'BROWSER_OPERATOR_REQUIRED', '须从已登录的 DSH 面板操作。')
    if (!paperOnly || effectiveMode() !== 'paper') throw uiError(409, 'TEAM_PAPER_ONLY', '工作区试点仅允许在锁定的插件模拟盘中设置。')
  }
  function uiWorkspacePilot(input, _signal, isBrowserOperator) {
    requireWorkspaceOperator(isBrowserOperator)
    const id = requirePipeline(input).id
    const { raw, spec } = prepareWorkspacePilot(id, input)
    if (input.action === 'team-pilot-draft-preview') return { pipeline: id, digest: spec.digest, spec }
    if (input.confirm !== 'SAVE_LOCAL_PAPER_PILOT') throw uiError(400, 'CONFIRM_REQUIRED', '请确认保存为暂停的本地模拟试点。')
    if (input.digest !== spec.digest) throw uiError(409, 'TEAM_DRAFT_CHANGED', '管线或草稿已变化，请重新预览。')
    if (paper.loadProblem || !paper.persistedOrders()) throw uiError(409, 'TEAM_PAPER_INTEGRITY', '本地模拟账本不可用，不能保存试点。')
    auditStrict(auditFile, { event: 'team.pilot.workspace.save.requested', pipeline: id, digest: spec.digest })
    const row = teamPilot.saveWorkspaceSpec(raw, input.digest)
    paper.strict = true
    return row
  }
  function teamOperatorTickets(pipeline) {
    const current = listTickets().filter(ticket => ticket.pipeline === pipeline && ticket.mode === 'paper' && !ticket.book &&
      ticket.fields?.orderType === 'MO' && ['proposed', 'approved'].includes(ticket.status) && ticket.expiresAt > Date.now())
    return ticketsView(current.filter(ticket => {
      try { teamPilot.assertTicket(pipeline, ticket); return true }
      catch (error) { if (error?.definitive) return false; throw error }
    }), { mode: 'paper' })
  }

  // Private execution context: JSON and model tool arguments cannot create it.
  const operatorContext = Symbol('paper-operator')
  const operatorActions = Object.freeze({
    'team-paper-propose': ['lb_propose', 'PROPOSE_LOCAL_PAPER'],
    'team-paper-review': ['lb_review', 'REVIEW_LOCAL_PAPER'],
    'team-paper-execute': ['lb_execute_ticket', 'EXECUTE_LOCAL_PAPER'],
  })

  const localOperatorActions = Object.freeze({
    'local-paper-propose': ['lb_propose', 'PROPOSE_LOCAL_PAPER'],
    'local-paper-review': ['lb_review', 'REVIEW_LOCAL_PAPER'],
    'local-paper-execute': ['lb_execute_ticket', 'EXECUTE_LOCAL_PAPER'],
  })
  const localOperatorRun = randomUUID()

  function eligibleLocalPipelines() {
    return eligibleBrokerPipelines().filter(row => {
      const current = pipelineById(pipelines, row.id)
      return !current.crewRequired && !pipelineCrew(row.id)?.enabled
    })
  }

  function localTicketScope(ticket, pipeline, epoch) {
    return ticket?.localOperatorRun === localOperatorRun && ticket.localOperatorEpoch === epoch &&
      ticket.pipeline === pipeline && ticket.mode === 'paper' && !ticket.book && ticket.fields?.orderType === 'LO'
  }

  function localOperatorTicketRows(eligible) {
    return listTickets().filter(ticket => localTicketScope(ticket, ticket.pipeline, modeEpoch) &&
      eligible.some(row => row.id === ticket.pipeline && row.symbols.includes(ticket.fields.symbol)))
      .map(({ id, pipeline, status, fields, expiresAt }) => ({ id, pipeline,
        status: expiresAt <= Date.now() && ['proposed', 'approved'].includes(status) ? 'expired' : status,
        symbol: fields.symbol, side: fields.side, quantity: fields.quantity, orderType: fields.orderType,
        price: fields.price, currency: fields.currency, preflightAvailable: false }))
  }

  async function uiLocalPaper(input, signal, admitted) {
    const epoch = modeEpoch
    const [toolName, confirmation] = localOperatorActions[input.action]
    const proposing = toolName === 'lb_propose'
    const ticketId = proposing ? null : input.ticketId
    const id = input.pipeline
    const ticket = proposing ? null : getTicket(ticketId)
    const symbol = proposing ? String(input.symbol || '').trim().toUpperCase() : ticket?.fields?.symbol
    function authorize() {
      if (signal?.aborted) throw uiError(499, 'CANCELLED', '请求已取消。')
      if (!admitted?.()) throw uiError(403, 'BROWSER_OPERATOR_REQUIRED', '须从已登录的同源 DSH 面板操作。')
      if (effectiveMode() !== 'paper' || modeEpoch !== epoch) throw uiError(409, 'MODE_CHANGED', '仅在当前插件模拟盘会话中操作。')
      if (input.confirm !== confirmation) throw uiError(400, 'CONFIRM_REQUIRED', '请确认本次仅操作本地模拟盘。')
      if (!proposing && (typeof ticketId !== 'string' || !/^T[0-9]{6,}$/.test(ticketId))) {
        throw uiError(400, 'BAD_TICKET', '需要有效票据编号。')
      }
      if (!proposing && (getTicket(ticketId) !== ticket || !localTicketScope(ticket, id, epoch))) {
        throw uiError(409, 'LOCAL_PAPER_TICKET_SCOPE', '仅可操作本次本地模拟盘会话中由面板创建的限价票据。')
      }
      const pipeline = eligibleLocalPipelines().find(row => row.id === id && row.symbols.includes(symbol))
      if (!pipeline) throw uiError(409, 'LOCAL_PAPER_PIPELINE', '请选择匹配标的、已启用且不由团队或试点管理的管线。')
      return pipeline
    }
    try {
      const pipeline = authorize()
      let result = ticket
      let args = { ticketId }
      if (proposing) {
        const side = String(input.side || '').toLowerCase()
        const { quantity, price, thesis, confidence, evidenceIds, clientRequestId } = input
        if (!['buy', 'sell'].includes(side) || input.orderType !== 'LO' || !Number.isSafeInteger(quantity) || quantity < 1 ||
          !Number.isFinite(price) || price <= 0 || typeof thesis !== 'string' || !thesis.trim() || thesis.length > 800 ||
          !Number.isFinite(confidence) || confidence < 0 || confidence > 1 ||
          (evidenceIds !== undefined && (!Array.isArray(evidenceIds) || evidenceIds.length > 20 ||
            !evidenceIds.every(value => typeof value === 'string' && /^E[0-9]{6,}$/.test(value)) || new Set(evidenceIds).size !== evidenceIds.length)) ||
          typeof clientRequestId !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(clientRequestId)) {
          throw uiError(400, 'LOCAL_PAPER_INPUT', '请核对方向、限价、股数、理由、置信度及证据编号。')
        }
        args = { pipeline: id, role: pipeline.pool, symbol, side, quantity, orderType: 'LO', price, thesis, confidence, evidenceIds, clientRequestId }
      } else if (toolName === 'lb_review' && input.decision !== 'approve') {
        throw uiError(400, 'LOCAL_PAPER_INPUT', '审核操作需要批准决定。')
      }
      const exec = { signal, [operatorContext]: {
        venue: 'local-paper', authorize,
        owns: candidate => localTicketScope(candidate, id, epoch),
        proposed: created => { result = created },
        mark: created => {
          created.localOperatorRun = localOperatorRun
          created.localOperatorEpoch = epoch
        },
      } }
      auditStrict(auditFile, { event: input.action + '.requested', pipeline: id, ticketId: ticketId ?? null })
      await tools.find(entry => entry.name === toolName).execute(args, exec)
      return { ticketId: result?.id ?? ticketId, status: result?.status ?? null }
    } catch (error) {
      if (isUiError(error)) throw error
      const message = String(error?.message || '')
      const code = /^\[([A-Z][A-Z0-9_]*)\]/.exec(message)?.[1]
      if (code) throw uiError(409, code, message)
      throw uiError(409, 'LOCAL_PAPER_REFUSED', '本地模拟操作未获确认。请先刷新票据与账本。')
    }
  }

  function requireLocalTicketOperator(ticket, exec) {
    if (ticket?.localOperatorRun && exec?.[operatorContext]?.venue !== 'local-paper') {
      throw uiError(403, 'BROWSER_OPERATOR_REQUIRED', '面板创建的本地模拟票据只能在面板审核与执行。')
    }
  }

  const brokerOperatorActions = Object.freeze({
    'broker-paper-propose': ['lb_propose', 'PROPOSE_BROKER_PAPER'],
    'broker-paper-review': ['lb_review', 'REVIEW_BROKER_PAPER'],
    'broker-paper-execute': ['lb_execute_ticket', 'EXECUTE_BROKER_PAPER'],
  })

  function assertBrokerOperator(signal, admitted, epoch) {
    if (!allowBrokerPaperOrders) throw uiError(409, 'PAPER_ONLY', '券商订单写入已锁定。')
    if (signal?.aborted) throw uiError(499, 'CANCELLED', '请求已取消。')
    if (!admitted?.()) throw uiError(403, 'BROWSER_OPERATOR_REQUIRED', '须从已登录的同源 DSH 面板操作。')
    if (effectiveMode() !== 'broker-paper' || epoch !== modeEpoch) throw uiError(409, 'MODE_CHANGED', '长桥模拟账户会话已变化。请刷新后核对委托和授权，不要重复提交。')
  }

  function manualPaperReplaceTarget(rows, orderId, account, epoch) {
    const owned = agentPaperOwnedOrders.get(orderId)
    if (!owned?.manualLimit || brokerPaperCancelable.get(orderId) !== account ||
        !eligibleBrokerPipelines().some(row => row.id === owned.pipeline && row.symbols.includes(owned.symbol))) return null
    const matches = Array.isArray(rows) ? rows.filter(row => String(row?.orderId ?? '') === orderId) : []
    const brokerType = matches[0]?.orderType
    // Local provenance establishes LO even when the broker omits the type;
    // a conflicting reported type must not grant a mutation capability.
    if (brokerType != null && brokerType !== 'LO' && brokerType !== 1) return null
    const target = agentPaperOrderTarget({ rows: matches, orderId, owned, account, pipeline: owned.pipeline, epoch, statusName: brokerStatusName })
    if (target?.status !== 'New' || target.executed !== 0 || target.quantity !== owned.manualLimit.quantity ||
        target.price !== owned.manualLimit.price) return null
    return target
  }

  async function uiBrokerPaperReplace(input, signal, admitted) {
    const epoch = modeEpoch
    assertBrokerOperator(signal, admitted, epoch)
    if (input.confirm !== 'REPLACE_BROKER_PAPER') throw uiError(400, 'CONFIRM_REQUIRED', '请确认仅改动这笔长桥模拟委托的限价。')
    const { orderId, price } = input
    if (typeof orderId !== 'string' || !/^[\w.-]{1,64}$/.test(orderId) || !Number.isFinite(price) || price <= 0 ||
        Object.keys(input).some(key => !['action', 'orderId', 'price', 'confirm'].includes(key))) {
      throw uiError(400, 'BROKER_PAPER_INPUT', '需要有效的委托编号和新限价。')
    }
    const resolved = await paperCredentials()
    assertBrokerOperator(signal, admitted, epoch)
    if (!resolved?.creds) throw uiError(409, 'PAPER_TOKEN_REQUIRED', '没有可用的长桥模拟盘专用凭证。')
    const account = paperAccountKey(resolved.creds)
    const owned = agentPaperOwnedOrders.get(orderId)
    const denied = () => uiError(409, 'BROKER_PAPER_ORDER_SCOPE', '只能改动当前模拟账户会话中由本面板提交且仍匹配的未成交限价委托。')
    if (!owned?.manualLimit || owned.account !== account || owned.epoch !== epoch || brokerPaperCancelable.get(orderId) !== account) throw denied()
    const { trade } = await brokerPaperAccount(resolved)
    assertBrokerOperator(signal, admitted, epoch)
    if (typeof trade?.replaceOrder !== 'function') throw uiError(409, 'BROKER_REPLACE_REFUSED', '券商不支持原生改价。')
    let rows
    try {
      rows = await withTimeout(trade.todayOrders({}), settings.quoteTimeoutMs, '核对模拟盘订单')
    } catch {
      throw uiError(502, 'BROKER_REPLACE_CHECK_FAILED', '无法核对券商委托，未发送改价。')
    }
    const latest = await paperCredentials()
    if (!latest?.creds || paperAccountKey(latest.creds) !== account) {
      throw uiError(409, 'PAPER_ACCOUNT_CHANGED', '模拟凭证已变更，未发送改价。')
    }
    assertBrokerOperator(signal, admitted, epoch)
    const target = manualPaperReplaceTarget(rows, orderId, account, epoch)
    if (!target || agentPaperOwnedOrders.get(orderId) !== owned) throw denied()
    const terms = agentPaperReplaceTerms(target, price)
    if (!terms) throw uiError(409, 'BROKER_REPLACE_REFUSED', '新限价须符合报价单位，且只能降低买价或提高卖价。')
    const { Decimal } = loadSdk()
    const payload = { orderId, quantity: new Decimal(terms.quantity), price: new Decimal(terms.price) }
    auditStrict(auditFile, { event: 'broker-paper-order-replace.requested', orderId, oldPrice: target.price, price: terms.price, quantity: terms.quantity })
    // Consume ownership before the only dispatch. An uncertain response must
    // not permit a duplicate replace or a concurrent cancel of the same order.
    brokerPaperCancelable.delete(orderId)
    agentPaperOwnedOrders.delete(orderId)
    try {
      await withTimeout(trade.replaceOrder(payload), settings.quoteTimeoutMs, '模拟盘改价')
    } catch {
      audit(auditFile, { event: 'broker-paper-order-replace.unknown', orderId })
      throw uiError(502, 'BROKER_REPLACE_UNKNOWN', '未确认券商改价回报；请查询委托，不要重试。')
    } finally {
      ordersFetcher.invalidate()
    }
    if (epoch === modeEpoch && !agentPaperOwnedOrders.has(orderId) && !brokerPaperCancelable.has(orderId)) {
      brokerPaperCancelable.set(orderId, account)
      agentPaperOwnedOrders.set(orderId, { ...owned, manualLimit: null })
    }
    audit(auditFile, { event: 'broker-paper-order-replace.acknowledged', orderId })
    return { replaceAcknowledged: true, orderId }
  }

  function paperAccountKey(creds) {
    return createHash('sha256').update(JSON.stringify([creds.appKey, creds.appSecret, creds.accessToken])).digest('hex')
  }

  function eligibleBrokerPipelines() {
    const reserved = new Set(teamPilot.list().flatMap(row => row.spec?.symbols || pipelineById(pipelines, row.pipeline)?.symbols || []))
    return pipelinesOf(pipelines).filter(row => row.enabled && !teamPilot.has(row.id)).map(row => ({
      id: row.id, name: row.name, pool: row.pool, symbols: (row.symbols || []).filter(symbol => !reserved.has(symbol)),
    })).filter(row => row.symbols.length)
  }

  function brokerOperatorTicketRows(creds) {
    const key = paperAccountKey(creds)
    const eligible = eligibleBrokerPipelines()
    return listTickets().filter(ticket => ticket.mode === 'broker-paper' && !ticket.book &&
      brokerPaperTickets.get(ticket.id) === key && eligible.some(row => row.id === ticket.pipeline && row.symbols.includes(ticket.fields?.symbol)))
      .map(({ id, pipeline, status, fields }) => ({ id, pipeline, status, symbol: fields.symbol, side: fields.side,
        quantity: fields.quantity, orderType: fields.orderType, price: fields.price, currency: fields.currency,
        preflightAvailable: paperOnly && status === 'approved' && Boolean(pipelineCrew(pipeline)?.enabled) &&
          fields.orderType === 'LO' && fields.currency === 'HKD' && /^\d{1,5}\.HK$/.test(fields.symbol) }))
  }

  async function uiBrokerPaperReadonlyProbe(input, signal, admitted) {
    if (!admitted?.()) throw uiError(403, 'BROWSER_OPERATOR_REQUIRED', '须从已登录的 DSH 面板操作。')
    if (input.confirm !== 'CHECK_PAPER_READONLY') throw uiError(400, 'CONFIRM_REQUIRED', '请确认仅检查长桥模拟账户连接。')
    const resolvePaper = async pipeline => {
      if (!admitted() || !paperOnly || !['paper','broker-paper'].includes(effectiveMode()) ||
          !eligibleBrokerPipelines().some(row => row.id === pipeline)) return null
      const epoch = modeEpoch
      const resolved = await paperCredentials()
      if (!admitted() || epoch !== modeEpoch || tokenAudience(resolved?.creds).kind !== 'paper') return null
      return {pipeline, venue:'broker-paper',paperOnly:true,accountRef:paperAccountKey(resolved.creds),epoch}
    }
    const probe = createPaperReadonlyProbe({resolvePaper, readAccount: async ({accountRef,epoch,signal}) => {
      const resolved = await paperCredentials()
      if (!admitted() || signal?.aborted || epoch !== modeEpoch || tokenAudience(resolved?.creds).kind !== 'paper' || paperAccountKey(resolved.creds) !== accountRef) return null
      const account = await brokerPaperAccount(resolved)
      if (!admitted() || signal?.aborted || epoch !== modeEpoch || !account.trade || paperAccountKey(account.creds) !== accountRef) return null
      const snapshot = await withTimeout(account.trade.stockPositions(), settings.quoteTimeoutMs, '检查长桥模拟账户只读连接')
      return {accountRef,venue:'broker-paper',accountReadable:Array.isArray(snapshot?.channels)}
    }})
    try { return await probe({pipeline:input.pipeline,signal}) }
    catch { throw uiError(502, 'BROKER_PAPER_READONLY_UNAVAILABLE', '长桥模拟账户只读检查失败。') }
  }

  async function uiBrokerPaperPreflight(input, signal, admitted) {
    const epoch = modeEpoch
    assertBrokerOperator(signal, admitted, epoch)
    if (input.confirm !== 'CHECK_BROKER_PAPER') throw uiError(400, 'BROKER_PAPER_PREFLIGHT_INPUT', '请确认仅预检。')
    return inspectBrokerPaperTicket(input, account => assertBrokerOperator(signal, admitted, epoch))
  }

  async function inspectBrokerPaperTicket(input, authorizeCaller) {
    const ticketId = String(input.ticketId || '')
    const pipelineId = String(input.pipeline || '')
    if (!paperOnly) throw uiError(409, 'PAPER_ONLY_REQUIRED', '预检仅在实盘锁定时可用。')
    if (!/^T[0-9]{6,}$/.test(ticketId) || !/^PL[0-9]{6,}$/.test(pipelineId)) {
      throw uiError(400, 'BROKER_PAPER_PREFLIGHT_INPUT', '请指定管线和已审核票据，并确认仅预检。')
    }
    try {
      const resolved = await paperCredentials()
      if (tokenAudience(resolved?.creds).kind !== 'paper') throw uiError(409, 'PAPER_TOKEN_REQUIRED', '预检仅使用长桥模拟盘专用凭证。')
      const account = paperAccountKey(resolved.creds)
      const ticket = getTicket(ticketId)
      const crew = pipelineCrew(pipelineId)
      const crewToken = crew?.token
      const signed = ticket?.signature
      const authorize = () => {
        authorizeCaller(account)
        if (!ticket || getTicket(ticketId) !== ticket || brokerPaperTickets.get(ticketId) !== account || ticket.pipeline !== pipelineId ||
            ticket.mode !== 'broker-paper' || ticket.book || ticket.fields?.orderType !== 'LO' || ticket.fields.currency !== 'HKD' ||
            !/^\d{1,5}\.HK$/.test(ticket.fields.symbol) || !eligibleBrokerPipelines().some(row => row.id === pipelineId && row.symbols.includes(ticket.fields.symbol))) {
          throw uiError(409, 'BROKER_PAPER_TICKET_SCOPE', '只检查当前管线、当前模拟账户的港股限价票据。')
        }
        const currentCrew = pipelineCrew(pipelineId)
        if (!crewToken || !currentCrew?.enabled || currentCrew.id !== crew.id || currentCrew.token !== crewToken) {
          throw uiError(409, 'TEAM_NOT_READY', '管线团队不可用或已变更。')
        }
        const blocked = ticketBlockMessage({ ticketId, pending: ticket, burnedAt: burnJournal.get(ticketId) })
        if (blocked) throw new Error(blocked)
        const checked = checkApprovedTicket(ticketId)
        if (!checked.ok) throw new Error(`[${checked.code}] ${checked.message}`)
        if (ticket.signature !== signed) throw uiError(409, 'AUTH_CHANGED', '审核状态在预检期间变更。')
      }
      authorize()
      const paperAccount = await brokerPaperAccount(resolved)
      if (!paperAccount.trade || paperAccountKey(paperAccount.creds) !== account) throw uiError(409, 'PAPER_ACCOUNT_CHANGED', '无法核对同一长桥模拟账户。')
      authorize()
      const venue = { mode: 'broker-paper', liveLike: true, brokerVenue: true, shadowBroker: false,
        enforceLimits: limitsEnforced(), creds: paperAccount.creds, brokerPaperResolved: paperAccount }
      const pricing = await prepareExecution({ pending: ticket, ticketId, ...venue, brokerPaperPreflight: true })
      authorize()
      const powerRefusal = await orderBuyingPowerRefusal(paperAccount.trade, ticket.fields, '长桥模拟盘')
      if (powerRefusal) throw uiError(409, powerRefusal.code, powerRefusal.message)
      if (ticket.fields.side === 'Sell' && !(pricing.liveHeld >= ticket.fields.quantity)) {
        throw uiError(409, 'BROKER_PAPER_PREFLIGHT_HOLDINGS', '未确认可卖持仓覆盖票据股数；预检不允许裸卖空。')
      }
      authorize()
      const intents = persisted.liveOrders
      // Bypass cached panel rows. No reconcileNow: that path persists journal and audit updates.
      const orders = await withTimeout(paperAccount.trade.todayOrders({}), settings.quoteTimeoutMs, '预检模拟盘委托')
      const current = await paperCredentials()
      if (tokenAudience(current?.creds).kind !== 'paper' || paperAccountKey(current.creds) !== account) {
        throw uiError(409, 'PAPER_ACCOUNT_CHANGED', '预检期间模拟凭证已变更。')
      }
      authorize()
      const reconcile = inspectBrokerPaperOrders({ intents, orders, paperRef: paperJournalRef(paperAccount.creds), now: Date.now(), statusName: brokerStatusName })
      if (intents !== persisted.liveOrders || !reconcile.clean) throw uiError(409, 'BROKER_PAPER_PREFLIGHT_RECONCILE', '模拟委托对账未能确认；不会修改台账。')
      if (entryProtections(ticket.fields.symbol, 'broker').length) {
        throw uiError(409, 'BROKER_PAPER_PREFLIGHT_PROTECTION', '当前存在保护锁，预检不通过。')
      }
      const age = quoteAgeMs(pricing.quote, Date.now(), { market: marketOf(ticket.fields.symbol) })
      if (!Number.isFinite(age) || age < 0 || age > settings.maxQuoteAgeMs) throw uiError(409, 'STALE_QUOTE', '预检结束时行情已过期或无有效时间戳。')
      validatePreparedExecution({ pending: ticket, ticketId, venue, pricing, drift: args => {
        if (priceDriftMessage({ ...args, maxDriftPct: args.maxPriceDriftPct, price, pct })) {
          throw uiError(409, 'PRICE_DRIFT', '价格漂移超过阈值，预检不通过；本次未修改票据。')
        }
      } })
      preBurn({ pending: ticket, ticketId, quote: pricing.quote, liveLike: true, riskReducing: pricing.riskReducing, mode: venue.mode })
      return { ticketId, pipeline: pipelineId, venue: 'broker-paper', checksPassed: true, reconcileChecked: true,
        readOnly: true, authorized: false, submitted: false }
    } catch (error) {
      if (isUiError(error)) throw error
      const code = /^\[([A-Z][A-Z0-9_]*)\]/.exec(String(error?.message || ''))?.[1]
      throw uiError(409, code || 'BROKER_PAPER_PREFLIGHT_UNAVAILABLE', '券商模拟预检未通过；未修改票据或提交委托。')
    }
  }

  async function uiBrokerPaper(input, signal, admitted) {
    const epoch = modeEpoch
    assertBrokerOperator(signal, admitted, epoch)
    const [toolName, confirmation] = brokerOperatorActions[input.action]
    if (input.confirm !== confirmation) throw uiError(400, 'CONFIRM_REQUIRED', '请确认本次仅操作长桥模拟盘。')
    return runBrokerPaperAction(input, signal, epoch, toolName, () => assertBrokerOperator(signal, admitted, epoch))
  }

  const agentPaperTicketOwners = new WeakMap()
  async function runBrokerPaperAction(input, signal, epoch, toolName, authorizeCaller, commitSubmit, proposedBy) {
    const proposing = toolName === 'lb_propose'
    const ticketId = proposing ? null : String(input.ticketId || '')
    if (ticketId !== null && !/^T[0-9]{6,}$/.test(ticketId)) throw uiError(400, 'BAD_TICKET', '需要有效票据编号。')
    try {
      const credentials = await paperCredentials()
      if (!credentials?.creds) throw uiError(409, 'PAPER_TOKEN_REQUIRED', '没有可用的长桥模拟盘专用凭证。')
      const account = paperAccountKey(credentials.creds)
      const ticket = ticketId === null ? null : getTicket(ticketId)
      if (ticketId !== null && (brokerPaperTickets.get(ticketId) !== account || ticket?.mode !== 'broker-paper' || ticket.book || ticket.fields?.orderType !== 'LO')) {
        throw uiError(409, 'BROKER_PAPER_TICKET_SCOPE', '仅当前长桥模拟账户会话创建的限价票据可操作。')
      }
      const pipelineId = ticket?.pipeline ?? input.pipeline
      const symbol = ticket?.fields?.symbol ?? String(input.symbol || '').trim().toUpperCase()
      function authorize() {
        authorizeCaller(account)
        const pipeline = eligibleBrokerPipelines().find(row => row.id === pipelineId && row.symbols.includes(symbol))
        if (!pipeline) throw uiError(409, 'BROKER_PAPER_PIPELINE', '请选择已启用、含此标的且未纳入本地试点的管线。')
        const current = pipelineById(pipelines, pipelineId)
        const crew = pipelineCrew(pipelineId)
        if (current.crewRequired && (!crew?.enabled || !crew.token)) throw uiError(409, 'TEAM_NOT_READY', '管线团队已失效。')
        return { pipeline, crewToken: current.crewRequired ? crew.token : undefined }
      }
      const { pipeline, crewToken } = authorize()
      let result = ticket
      let args = { ticketId, crew: crewToken }
      if (proposing) {
        const side = String(input.side || '').toLowerCase()
        const { quantity, price, thesis, confidence, evidenceIds, clientRequestId } = input
        if (!['buy','sell'].includes(side) || input.orderType !== 'LO' || !Number.isSafeInteger(quantity) || quantity < 1 ||
          !Number.isFinite(price) || price <= 0 || typeof thesis !== 'string' || !thesis.trim() || thesis.length > 800 ||
          !Number.isFinite(confidence) || confidence < 0 || confidence > 1 ||
          (evidenceIds !== undefined && (!Array.isArray(evidenceIds) || evidenceIds.length > 20 ||
            !evidenceIds.every(id => typeof id === 'string' && /^E[0-9]{6,}$/.test(id)) || new Set(evidenceIds).size !== evidenceIds.length)) ||
          typeof clientRequestId !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(clientRequestId)) {
          throw uiError(400, 'BROKER_PAPER_INPUT', '请核对方向、限价、股数、理由、置信度及证据编号。')
        }
        if (!brokerPaperRequestScopes.has(account)) brokerPaperRequestScopes.set(account, randomUUID())
        args = { pipeline: pipeline.id, role: pipeline.pool, crew: crewToken, symbol, side, quantity, orderType: 'LO',
          price, thesis, confidence, evidenceIds, clientRequestId: `broker-panel-${brokerPaperRequestScopes.get(account)}-${clientRequestId}` }
      }
      const exec = { signal, [operatorContext]: {
        venue: 'broker-paper', account, epoch, commitSubmit,
        authorize: () => {
          if (authorize().crewToken !== crewToken) throw uiError(409, 'AUTH_CHANGED', '管线团队授权已变更。')
        },
        proposed: created => {
          authorizeCaller(account)
          if (created.mode !== 'broker-paper' || created.book) throw uiError(409, 'BROKER_PAPER_TICKET_SCOPE', '票据不属于长桥模拟盘。')
          result = created
          brokerPaperTickets.set(created.id, account)
          if (proposedBy && !agentPaperTicketOwners.has(created)) agentPaperTicketOwners.set(created, proposedBy)
          for (const id of brokerPaperTickets.keys()) if (!getTicket(id)) brokerPaperTickets.delete(id)
        },
      } }
      auditStrict(auditFile, { event: input.action + '.requested', pipeline: pipeline.id, ticketId })
      if (!proposing && toolName === 'lb_execute_ticket') await reconcileNow('broker-paper-panel')
      await tools.find(entry => entry.name === toolName).execute(args, exec)
      return { ticketId: result?.id ?? ticketId, status: getTicket(result?.id)?.status ?? result?.status ?? null }
    } catch (error) {
      if (isUiError(error)) throw error
      const message = String(error?.message || '')
      const code = /^\[([A-Z][A-Z0-9_]*)\]/.exec(message)?.[1]
      if (code) throw uiError(409, code, message)
      throw uiError(409, 'BROKER_PAPER_REFUSED', '模拟操作未获确认。请刷新票据与券商委托后核对，不要重复提交。')
    }
  }

  async function uiTeamPaper(input, signal, admitted) {
    if (!admitted?.()) throw uiError(403, 'BROWSER_OPERATOR_REQUIRED', '须从已登录的同源 DSH 网页面板操作。')
    const [toolName, confirmation] = operatorActions[input.action]
    if (input.confirm !== confirmation) throw uiError(400, 'CONFIRM_REQUIRED', '请确认本次仅操作本地模拟盘。')
    const id = requirePipeline(input).id
    const ticketId = toolName === 'lb_propose' ? null : String(input.ticketId || '')
    if (ticketId !== null && !/^T[0-9]{6,}$/.test(ticketId)) throw uiError(400, 'BAD_TICKET', '需要有效票据编号。')
    function authorize() {
      if (signal?.aborted) throw uiError(499, 'CANCELLED', '请求已取消。')
      if (!admitted()) throw uiError(403, 'BROWSER_OPERATOR_REQUIRED', '面板会话已失效。')
      if (!paperOnly || effectiveMode() !== 'paper') throw uiError(409, 'TEAM_PAPER_ONLY', '仅 paperOnly 启用的本地模拟盘支持此操作。')
      const actual = teamActual(id)
      const crew = actual.crew
      if (!actual.current?.crewRequired || !crew?.enabled || !crew.token) throw uiError(409, 'TEAM_NOT_READY', '管线与启用团队不匹配。')
      const spec = teamPilot.assertProposal(id, 'paper', crew)
      if (!spec?.runtime?.requireCycle || spec.digest !== input.digest) throw uiError(409, 'TEAM_GENERATION', '管线未加载轮次试点或配置摘要已变化。')
      if (teamPilot.inspect(id, actual).state !== 'active') throw uiError(409, 'TEAM_NOT_READY', '团队部署未就绪。')
      if (!Number.isSafeInteger(input.fence) || teamPilot.proposalCycle(id) !== input.fence) throw uiError(409, 'TEAM_STALE_CYCLE', '轮次已经变化，请刷新。')
      if (ticketId !== null) {
        const ticket = getTicket(ticketId)
        if (ticket?.pipeline !== id || ticket.mode !== 'paper' || ticket.book || ticket.fields?.orderType !== 'MO' || !spec.symbols.includes(ticket.fields.symbol)) {
          throw uiError(409, 'TEAM_TICKET_SCOPE', '票据不是本轮允许的本地模拟市价单。')
        }
        teamPilot.assertTicket(id, ticket)
      }
      return { spec, crew }
    }
    try {
      const { spec, crew } = authorize()
      let proposal = null
      let args = { ticketId, crew: crew.token }
      if (toolName === 'lb_propose') {
        const { symbol, side, quantity, thesis, confidence, evidenceIds, clientRequestId } = input
        if (!spec.symbols.includes(symbol) || !['buy', 'sell'].includes(side) || !Number.isSafeInteger(quantity) || quantity < 1 ||
          typeof thesis !== 'string' || thesis.trim().length < spec.minThesisChars || thesis.length > 1200 ||
          !Number.isFinite(confidence) || confidence <= 0 || confidence > 1 ||
          !Array.isArray(evidenceIds) || evidenceIds.length < spec.minEvidence || evidenceIds.length > 20 ||
          !evidenceIds.every(value => typeof value === 'string' && /^E[0-9]{6,}$/.test(value)) || new Set(evidenceIds).size !== evidenceIds.length ||
          typeof clientRequestId !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(clientRequestId)) {
          throw uiError(400, 'TEAM_PAPER_INPUT', '请检查白名单、股数、理由、置信度及证据编号。')
        }
        args = { role: spec.pool, pipeline: id, crew: crew.token, symbol, side, quantity, orderType: 'MO', thesis, confidence, evidenceIds,
          clientRequestId: `panel-${input.fence}-${clientRequestId}` }
      }
      const exec = { signal, [operatorContext]: {
        authorize: () => {
          const current = authorize()
          if (current.crew.id !== crew.id || current.crew.token !== crew.token) throw uiError(409, 'AUTH_CHANGED', '团队凭证已变化。')
        },
        proposed: ticket => { proposal = ticket },
      } }
      auditStrict(auditFile, { event: input.action + '.requested', pipeline: id, fence: input.fence, ticketId })
      // Same handlers as the model tools, but no model tool registration, args
      // logging, Agent impersonation, or crew token round-trip through the UI.
      await tools.find(entry => entry.name === toolName).execute(args, exec)
      const ticket = proposal || getTicket(ticketId)
      return { ticketId: ticket?.id ?? ticketId, status: ticket?.status ?? null }
    } catch (error) {
      if (isUiError(error)) throw error
      const message = String(error?.message || '')
      const code = /^\[([A-Z][A-Z0-9_]*)\]/.exec(message)?.[1]
      if (code) throw uiError(409, code, message)
      throw uiError(409, 'TEAM_PAPER_REFUSED', '本地模拟操作未获确认。请刷新票据、轮次和账本再决定是否重试。')
    }
  }

  // Only the admitted human panel can advance these cycles. No guessed DSH API.
  const PANEL_ACTIONS = {
    'team-collaboration-start': uiCollaborationStart,
    'team-pilot-draft-preview': uiWorkspacePilot,
    'team-pilot-draft-save': uiWorkspacePilot,
    'team-portfolio-approve': input=>{if(input.confirm!=='APPROVE_LOCAL_PAPER_PORTFOLIO')throw uiError(400,'CONFIRM_REQUIRED','Confirm local paper policy');return teamPilot.approvePortfolio(input.digest)},
    'team-experiment-register': input=>{if(input.confirm!=='REGISTER_OBSERVATION_ONLY')throw uiError(400,'CONFIRM_REQUIRED','Observation only');return teamPilot.registerExperiment(requirePipeline(input).id,input)},
    'team-experiment-list': input=>teamPilot.listExperiments(requirePipeline(input).id),
    'team-experiment-evaluate': input=>teamPilot.evaluateExperiment(requirePipeline(input).id,input.id,paper.state),
    'team-experiment-freeze': input => {
      if (input.confirm !== 'FREEZE_OBSERVATION_RESULT' || typeof input.digest !== 'string' || !/^[a-f0-9]{64}$/.test(input.digest)) {
        throw uiError(400, 'CONFIRM_REQUIRED', '请确认冻结本次观察结果和摘要。')
      }
      try {
        return teamPilot.evaluateExperiment(requirePipeline(input).id, input.id, paper.state, { freezeDigest: input.digest })
      } catch (error) {
        if (error.definitive) throw uiError(409, error.code, error.message)
        throw error
      }
    },
    'team-learn-report': input => teamPilot.learnReport(requirePipeline(input).id,paper.state),
    'team-recovery-plan': input => teamPilot.recoveryPlan(requirePipeline(input).id),
    'team-recovery-apply': input => {
      if (input.confirm !== 'RECONCILE_DURABLE_PAPER' || typeof input.digest !== 'string' || !/^[a-f0-9]{64}$/.test(input.digest)) {
        throw uiError(400, 'CONFIRM_REQUIRED', '请确认本地模拟账本的对账摘要。')
      }
      try {
        return teamPilot.recover(requirePipeline(input).id, input.digest)
      } catch (error) {
        if (error.definitive) throw uiError(409, error.code, error.message)
        throw error
      }
    },
    'team-pilot-inspect': input => teamPilot.inspect(requirePipeline(input).id,teamActual(requirePipeline(input).id)),
    ...Object.fromEntries(['start','heartbeat','finish','resume'].map(action=>[`team-cycle-${action}`,(input,_signal,isBrowserOperator)=>{
      const id=requirePipeline(input).id
      if(action==='resume' || teamPilot.isWorkspaceSpec(id)) requireWorkspaceOperator(isBrowserOperator)
      if(action==='resume' && input.confirm!=='RESUME_EMPTY_PAPER_CYCLE') throw uiError(400,'CONFIRM_REQUIRED','请确认仅恢复无执行意图及订单的本地模拟轮次。')
      if(['start','resume'].includes(action) && input.digest!==teamPilot.list().find(r=>r.pipeline===id)?.digest) throw uiError(400,'TEAM_GENERATION','配置摘要已变化。')
      try { return teamPilot.cycleAction(action,id,{fence:input.fence,actual:teamActual(id),paperState:paper.state}) }
      catch(error) { if(error.definitive && /^TEAM_/.test(error.code||'')) throw uiError(409,error.code,error.message); throw error }
    }])),
    'team-pilot-activate': (input, _signal, isBrowserOperator) => {
      const pipeline = requirePipeline(input)
      if (teamPilot.isWorkspaceSpec(pipeline.id)) requireWorkspaceOperator(isBrowserOperator)
      if (input?.confirm !== 'ACTIVATE_PAPER') throw uiError(400,'CONFIRM_REQUIRED','仅本地模拟试点，须确认 ACTIVATE_PAPER。')
      const spec = teamPilot.list().find(row => row.pipeline === pipeline.id)?.spec
      if (!spec) throw uiError(400,'TEAM_UNKNOWN','试点未配置。')
      const pendingOrders = (paper.state.orders || []).some(row => ['New','PartialFilled','PartiallyFilled'].includes(row.status) && (row.pipeline === pipeline.id || spec.symbols.includes(row.symbol)))
      auditStrict(auditFile,{event:'team.pilot.activate.requested',pipeline:pipeline.id,digest:input.digest})
      return teamPilot.activate(pipeline.id,String(input.digest || ''),{current:pipeline,others:pipelines.items,crew:pipelineCrew(pipeline.id),mode:effectiveMode(),pendingOrders})
    },
    'team-pilot-pause': (input, _signal, isBrowserOperator) => {
      const pipeline = requirePipeline(input)
      if (teamPilot.isWorkspaceSpec(pipeline.id)) requireWorkspaceOperator(isBrowserOperator)
      return teamPilot.pause(pipeline.id)
    },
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
    'order-cancel': uiOrderCancel,
    'position-close': (input) => uiPositionClose(input),
  }

  const agentPaperBindings = createAgentPaperBindings()
  const pairingEnabled = settings.allowAgentPaperPairing && allowBrokerPaperOrders
  const pairingAvailable = () => pairingEnabled && paperOnly && effectiveMode() === 'broker-paper'
  const managementDrafts = createAgentPaperManagement({ isCurrent: row => pairingAvailable() && row.epoch === modeEpoch &&
    agentPaperBindings.allows(row.actor, { pipelineId: row.pipelineId, account: row.account, epoch: row.epoch, permission: 'manage', venue: 'broker-paper', paperOnly }) &&
    eligibleBrokerPipelines().some(item => item.id === row.pipelineId) })

  async function agentPaperRequestManagement(input, context) {
    const actor = context?.agent
    const epoch = modeEpoch
    const credentials = pairingAvailable() && actor && !context?.signal?.aborted ? await paperCredentials() : null
    const account = credentials?.creds ? paperAccountKey(credentials.creds) : null
    const draft = credentials?.creds && !context?.signal?.aborted && managementDrafts.request({
      actor, epoch, account, pipelineId: input?.pipeline, action: input?.operation,
      current: agentPaperBindings.check(actor, { pipelineId: input?.pipeline, account, epoch, permission: 'manage',
        venue: 'broker-paper', paperOnly }),
    })
    if (!draft) throw new Error('[AGENT_PAPER_SCOPE] 管理申请无效或未授权。')
    if (agentPaperBindings.allows(actor, { pipelineId: input.pipeline, account, epoch, permission: 'paper-direct', venue: 'broker-paper', paperOnly })) {
      const scoped = managementDrafts.take({ id: draft.id, pipelineId: input.pipeline, account, epoch, action: input.operation })
      if (!scoped) throw new Error('[AGENT_PAPER_SCOPE] 管理授权已失效。')
      auditStrict(auditFile, { event: 'agent.broker-paper.management.requested', pipeline: scoped.pipelineId, operation: scoped.action })
      if (scoped.action === 'pause-pipeline') await uiPipelineToggle({ pipeline: scoped.pipelineId, enabled: false })
      else await uiCrewClose({ crew: pipelineCrew(scoped.pipelineId)?.id })
      return JSON.stringify({ applied: true, pipeline: scoped.pipelineId, operation: scoped.action })
    }
    return JSON.stringify({ ...draft, applied: false })
  }

  async function agentPaperQuoteHealth(input, context) {
    const { pipeline, symbol } = input || {}
    const epoch = modeEpoch
    const actor = context?.agent
    const denied = () => new Error('[AGENT_PAPER_SCOPE] 当前模拟盘行情查询未获授权。')
    const current = account => pairingAvailable() && modeEpoch === epoch && !context?.signal?.aborted &&
      eligibleBrokerPipelines().some(row => row.id === pipeline && row.symbols.includes(symbol)) &&
      agentPaperBindings.allows(actor, { pipelineId: pipeline, account, epoch, permission: 'inspect', venue: 'broker-paper', paperOnly })
    if (!actor || !pairingAvailable() || context?.signal?.aborted || !/^\d{1,5}\.HK$/.test(symbol || '')) throw denied()
    const { creds } = await paperCredentials() || {}
    if (tokenAudience(creds).kind !== 'paper') throw denied()
    const account = paperAccountKey(creds)
    if (!current(account)) throw denied()
    let quote
    try { quote = quoteMap(await fetchQuotes(creds, [symbol]))[symbol] } catch { /* Do not expose SDK errors or metadata. */ }
    const latest = await paperCredentials()
    if (!latest?.creds || paperAccountKey(latest.creds) !== account || !current(account)) throw denied()
    const now = Date.now()
    const age = quote?.quotedAtSource !== 'fetch' ? quoteAgeMs(quote, now, { market: 'HK' }) : null
    const price = Number(quote?.lastDone)
    const maxAgeMs = settings.maxQuoteAgeMs
    return JSON.stringify({ symbol, source: 'broker-paper-sdk', price: Number.isFinite(price) && price > 0 ? price : null,
      exchangeTime: Number.isFinite(age) && age >= 0 ? new Date(now - age).toISOString() : null,
      ageMs: Number.isFinite(age) ? age : null, maxAgeMs,
      fresh: Number.isFinite(price) && price > 0 && Number.isFinite(age) && age >= 0 && age <= maxAgeMs, readOnly: true })
  }

  async function agentPaperInspect(input, context) {
    const id = input?.pipeline
    if (!/^PL[0-9]{6,}$/.test(id || '') || Object.keys(input).some(key => key !== 'pipeline')) throw new Error('[BAD_ARGS] 只接受管线编号。')
    const epoch = modeEpoch
    const actor = context?.agent
    const refused = () => new Error('[AGENT_PAPER_SCOPE] 未绑定当前模拟账户和管线，或授权已失效。')
    if (!pairingAvailable() || !actor || context?.signal?.aborted) throw refused()
    const credentials = await paperCredentials()
    if (!pairingAvailable() || modeEpoch !== epoch || !credentials?.creds || context?.signal?.aborted ||
        !agentPaperBindings.allows(actor, { pipelineId: id, account: paperAccountKey(credentials.creds), epoch, permission: 'inspect', venue: 'broker-paper', paperOnly })) throw refused()
    const row = eligibleBrokerPipelines().find(item => item.id === id)
    if (!row) throw refused()
    const crew = pipelineCrew(id)
    const evidence = evidenceState.items.filter(item => item.pipelineId === id && row.symbols.includes(item.symbol)).slice(-20)
      .map(item => ({ id: item.id, symbol: item.symbol, verified: item.verified === true }))
    return JSON.stringify({ pipeline: id, symbols: row.symbols, team: crew ? { id: crew.id, enabled: crew.enabled === true } : null, evidence, readOnly: true })
  }
  const agentPaperOwnedOrders = new Map()
  const agentPaperConfirmation = createAgentPaperConfirmation({ bindings: agentPaperBindings })
  const agentRequestNamespaces = new WeakMap()
  function agentSubmitScope({ actor, account, epoch, pipeline, ticketId }) {
    const checked = checkApprovedTicket(ticketId)
    const t = checked.ticket
    if (!checked.ok || t.pipeline !== pipeline || t.mode !== 'broker-paper' || t.book || t.fields?.orderType !== 'LO' ||
        t.fields.currency !== 'HKD' || brokerPaperTickets.get(ticketId) !== account ||
        !eligibleBrokerPipelines().some(row => row.id === pipeline && row.symbols.includes(t.fields.symbol))) return null
    return { ticket: t, scope: { actor, account, epoch, pipelineId: pipeline, ticketId, digest: t.approvalDigest,
      operation: 'submit', venue: 'broker-paper', paperOnly } }
  }
  let directBudgetDb, reserveDirectBudget
  ctx.effect(() => () => directBudgetDb?.close(), 'longbridge-trader: direct simulation budget')
  const directBudget = createAgentPaperDirectBudget({ reserve: row => {
    directBudgetDb ??= new DatabaseSync(`${teamExpandHome(stateFile)}.agent-paper-budget.sqlite`)
    reserveDirectBudget ??= prepareAgentPaperBudgetReservation(directBudgetDb)
    return reserveDirectBudget(row)
  } })
  async function agentPaperExecuteSubmit(input, context) {
    if (!input || !/^PL[0-9]{6,}$/.test(input.pipeline || '') || !/^T[0-9]{6,}$/.test(input.ticketId || '') ||
        Object.keys(input).some(key => !['pipeline', 'ticketId'].includes(key))) throw new Error('[BAD_ARGS] 需要管线和已审核票据。')
    const epoch = modeEpoch
    const actor = context?.agent
    const denied = () => Object.assign(uiError(403, 'AGENT_PAPER_APPROVAL_REQUIRED', '[AGENT_PAPER_APPROVAL_REQUIRED] 未获逐笔授权或授权已失效。'), { definitive: true })
    const available = () => actor && pairingAvailable() && modeEpoch === epoch && !context?.signal?.aborted
    if (!available()) throw denied()
    const credentials = await paperCredentials()
    if (!available() || !credentials?.creds) throw denied()
    const account = paperAccountKey(credentials.creds)
    const resolved = agentSubmitScope({ actor, account, epoch, ...input })
    const direct = resolved && agentPaperTicketOwners.get(resolved.ticket) === actor && agentPaperBindings.check(actor, {
      ...resolved.scope, permission: 'paper-direct',
    })
    let consumed = false
    const permit = direct ? { current: () => !consumed && direct(), commit: (_scope, order) => {
      if (consumed || !direct() || order?.symbol !== resolved.ticket.fields.symbol || order?.orderType !== 'LO') return false
      const { quantity, price } = order
      // Share the pipeline budget across credential rotations and rebindings.
      const caps = pipelineById(pipelines, input.pipeline)?.caps
      const day = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10)
      if (!directBudget.consume({ scope: input.pipeline, day, quantity, price, caps })) return false
      consumed = true
      return true
    } } : resolved && agentPaperConfirmation.reserve(resolved.scope)
    if (!permit) throw denied()
    const assertCurrent = currentAccount => {
      if (!available() || currentAccount !== account || !permit.current(resolved.scope) ||
          getTicket(input.ticketId) !== resolved.ticket || resolved.ticket.approvalDigest !== resolved.scope.digest) throw denied()
    }
    await inspectBrokerPaperTicket(input, assertCurrent)
    return JSON.stringify(await runBrokerPaperAction({ ...input, action: 'agent-broker-paper-execute' }, context?.signal, epoch,
      'lb_execute_ticket', assertCurrent, order => {
        assertCurrent(account)
        if (!permit.commit(resolved.scope, order)) throw denied()
      }))
  }
  async function readAgentCancelTarget({ pipeline, orderId }, epoch, signal) {
    const denied = () => new Error('[AGENT_PAPER_ORDER_SCOPE] 只能操作当前管线和模拟账户的已知挂单。')
    const current = () => pairingAvailable() && modeEpoch === epoch && !signal?.aborted
    if (!current()) throw denied()
    const { trade, creds } = await brokerPaperAccount()
    if (!trade || !creds || !current()) throw denied()
    const account = paperAccountKey(creds)
    const owned = agentPaperOwnedOrders.get(orderId)
    if (brokerPaperCancelable.get(orderId) !== account || owned?.account !== account || owned.pipeline !== pipeline || owned.epoch !== epoch) throw denied()
    const rows = await withTimeout(trade.todayOrders({}), settings.quoteTimeoutMs, '核对模拟盘订单')
    const latest = await paperCredentials()
    const assertTarget = () => {
      if (!current() || brokerPaperCancelable.get(orderId) !== account || agentPaperOwnedOrders.get(orderId) !== owned ||
          !eligibleBrokerPipelines().some(row => row.id === pipeline && row.symbols.includes(owned.symbol))) throw denied()
    }
    assertTarget()
    if (!latest?.creds || paperAccountKey(latest.creds) !== account) throw denied()
    const target = agentPaperOrderTarget({ rows, orderId, owned, account, pipeline, epoch, statusName: brokerStatusName })
    if (!target) throw denied()
    return { target, trade, account, assertTarget }
  }
  async function agentPaperCancel(input, context, execute, operation = 'cancel') {
    if (!input || !/^PL[0-9]{6,}$/.test(input.pipeline || '') || typeof input.orderId !== 'string' || !/^[\w.-]{1,64}$/.test(input.orderId) ||
        Object.keys(input).some(key => !['pipeline', 'orderId', ...(operation === 'replace' ? ['price'] : [])].includes(key))) throw new Error('[BAD_ARGS] 需要有效管线和委托编号。')
    const actor = context?.agent
    const epoch = modeEpoch
    const denied = () => new Error('[AGENT_PAPER_APPROVAL_REQUIRED] 缺少当前模拟委托的逐笔撤单授权。')
    if (!actor || !pairingAvailable()) throw denied()
    const credentials = await paperCredentials()
    if (!credentials?.creds || modeEpoch !== epoch) throw denied()
    const initialAccount = paperAccountKey(credentials.creds)
    const bindingScope = { pipelineId: input.pipeline, account: initialAccount, epoch, venue: 'broker-paper', paperOnly }
    const direct = execute && agentPaperBindings.check(actor, { ...bindingScope, permission: 'paper-direct' })
    const tradeCheck = !direct && agentPaperBindings.check(actor, { ...bindingScope, permission: 'trade' })
    if (!direct && !tradeCheck) throw denied()
    const original = direct || tradeCheck
    const { target, trade, account, assertTarget } = await readAgentCancelTarget(input, epoch, context?.signal)
    if (!original() || account !== initialAccount) throw denied()
    const replacing = operation === 'replace'
    const terms = replacing ? agentPaperReplaceTerms(target, input.price) : target
    if (!terms || (replacing && typeof trade.replaceOrder !== 'function')) throw new Error('[BROKER_REPLACE_REFUSED] 只能对未成交模拟限价单作非激进改价。')
    const scope = { actor, account, epoch, pipelineId: input.pipeline, ticketId: input.orderId, digest: terms.digest, operation, venue: 'broker-paper', paperOnly }
    if (!execute) {
      const row = agentPaperConfirmation.request(scope, { ...target, price: terms.price, oldPrice: target.price, quantity: target.quantity - target.executed }, Date.now() + 120_000)
      if (!row) throw denied()
      return JSON.stringify({ requestId: row.id, authorized: false, submitted: false })
    }
    const permit = direct ? { commit: () => direct() && !context?.signal?.aborted && modeEpoch === epoch } : agentPaperConfirmation.reserve(scope)
    if (!permit) throw denied()
    assertTarget()
    const Decimal = replacing ? loadSdk().Decimal : null
    const payload = replacing ? { orderId: input.orderId, quantity: new Decimal(terms.quantity), price: new Decimal(terms.price) } : null
    auditStrict(auditFile, { event: `agent.broker-paper.${operation}.requested`, pipeline: input.pipeline, orderId: input.orderId,
      ...(replacing ? { price: terms.price, quantity: terms.quantity } : {}) })
    if (!permit.commit(scope)) throw denied()
    brokerPaperCancelable.delete(input.orderId)
    agentPaperOwnedOrders.delete(input.orderId)
    try {
      if (replacing) {
        await withTimeout(trade.replaceOrder(payload), settings.quoteTimeoutMs, '模拟盘改价')
        audit(auditFile, { event: 'agent.broker-paper.replace.acknowledged', orderId: input.orderId })
        return JSON.stringify({ replaceAcknowledged: true, orderId: input.orderId })
      }
      await withTimeout(trade.cancelOrder(input.orderId), settings.quoteTimeoutMs, '模拟盘撤单')
      audit(auditFile, { event: 'agent.broker-paper.cancel.acknowledged', orderId: input.orderId })
      return JSON.stringify({ cancelAcknowledged: true, orderId: input.orderId })
    } catch {
      audit(auditFile, { event: `agent.broker-paper.${operation}.unknown`, orderId: input.orderId })
      if (replacing) throw new Error('[BROKER_REPLACE_UNKNOWN] 未确认券商改价回报；请查询委托，不要重试。')
      throw new Error('[BROKER_CANCEL_UNKNOWN] 未确认券商撤单回报；请查询委托，不要重试。')
    } finally { ordersFetcher.invalidate() }
  }
  async function agentPaperRequestSubmit(input, context) {
    if (!input || !/^PL[0-9]{6,}$/.test(input.pipeline || '') || !/^T[0-9]{6,}$/.test(input.ticketId || '') ||
        Object.keys(input).some(key => !['pipeline', 'ticketId'].includes(key))) throw new Error('[BAD_ARGS] 需要管线和已审核票据。')
    const epoch = modeEpoch
    const actor = context?.agent
    const denied = () => new Error('[AGENT_PAPER_SCOPE] 未授予当前模拟账户和管线的代操作申请权限。')
    if (!actor || !pairingAvailable() || context?.signal?.aborted) throw denied()
    const credentials = await paperCredentials()
    if (!pairingAvailable() || epoch !== modeEpoch || !credentials?.creds || context?.signal?.aborted) throw denied()
    const resolved = agentSubmitScope({ actor, account: paperAccountKey(credentials.creds), epoch, ...input })
    const row = resolved && agentPaperConfirmation.request(resolved.scope, { ...resolved.ticket.fields, side: String(resolved.ticket.fields.side).toLowerCase() }, resolved.ticket.expiresAt)
    if (!row) throw denied()
    return JSON.stringify({ requestId: row.id, authorized: false, submitted: false })
  }
  async function agentPaperPropose(input, context) {
    const fields = ['pipeline', 'symbol', 'side', 'quantity', 'price', 'thesis', 'confidence', 'evidenceIds', 'clientRequestId']
    if (!input || Object.keys(input).some(key => !fields.includes(key))) throw new Error('[BAD_ARGS] 仅接受模拟限价提案字段。')
    const epoch = modeEpoch
    const actor = context?.agent
    let stillBound
    const refused = () => uiError(403, 'AGENT_PAPER_SCOPE', '[AGENT_PAPER_SCOPE] 未授予当前模拟账户和管线的提案权限。')
    if (!actor || !pairingAvailable() || context?.signal?.aborted) throw refused()
    if (typeof actor !== 'object' || typeof input.clientRequestId !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(input.clientRequestId)) throw new Error('[BAD_ARGS] 需要有效的请求编号。')
    if (!agentRequestNamespaces.has(actor)) agentRequestNamespaces.set(actor, randomUUID())
    const clientRequestId = createHash('sha256').update(JSON.stringify([agentRequestNamespaces.get(actor), input.clientRequestId])).digest('hex')
    return JSON.stringify(await runBrokerPaperAction({ ...input, clientRequestId, action: 'agent-broker-paper-propose', orderType: 'LO' }, context?.signal, epoch, 'lb_propose', account => {
      if (!pairingAvailable() || modeEpoch !== epoch || context?.signal?.aborted) throw refused()
      stillBound ??= agentPaperBindings.check(actor, { pipelineId: input.pipeline, account, epoch, permission: 'propose', venue: 'broker-paper', paperOnly })
      if (!stillBound?.()) throw refused()
    }, undefined, actor))
  }
  async function agentPaperReview(input, context) {
    const epoch = modeEpoch
    const actor = context?.agent
    const ticket = getTicket(input?.ticketId)
    let stillBound
    const refused = () => uiError(403, 'AGENT_PAPER_SCOPE', '[AGENT_PAPER_SCOPE] 只能审核当前模拟管线中由本人创建的票据。')
    if (!actor || !ticket || ticket.pipeline !== input.pipeline || agentPaperTicketOwners.get(ticket) !== actor) throw refused()
    return JSON.stringify(await runBrokerPaperAction({ ticketId: input.ticketId, action: 'agent-broker-paper-review' }, context?.signal, epoch, 'lb_review', account => {
      if (!pairingAvailable() || epoch !== modeEpoch || context?.signal?.aborted || getTicket(input.ticketId) !== ticket) throw refused()
      stillBound ??= agentPaperBindings.check(actor, { pipelineId: input.pipeline, account, epoch, permission: 'paper-direct', venue: 'broker-paper', paperOnly })
      if (!stillBound?.()) throw refused()
    }))
  }
  async function agentPaperPreflight(input, context) {
    if (!input || Object.keys(input).some(key => !['pipeline', 'ticketId'].includes(key))) throw new Error('[BAD_ARGS] 只接受管线和票据编号。')
    const epoch = modeEpoch
    const actor = context?.agent
    let stillBound
    const refused = () => uiError(403, 'AGENT_PAPER_SCOPE', '[AGENT_PAPER_SCOPE] 未绑定当前模拟账户和管线，或授权已失效。')
    if (!actor || !pairingAvailable() || context?.signal?.aborted) throw refused()
    return JSON.stringify(await inspectBrokerPaperTicket(input, account => {
      if (!pairingAvailable() || modeEpoch !== epoch || context?.signal?.aborted) throw refused()
      stillBound ??= agentPaperBindings.check(actor, { pipelineId: input.pipeline, account, epoch, permission: 'inspect', venue: 'broker-paper', paperOnly })
      if (!stillBound?.()) throw refused()
    }))
  }
  async function agentPaperEvidence(input, context) {
    const { pipeline, symbol, url, title, publishedAt } = input || {}
    if (!/^PL[0-9]{6,}$/.test(pipeline || '') || !/^\d{1,5}\.HK$/.test(symbol || '') ||
        typeof url !== 'string' || url.length > 1000 || !/^https:\/\//i.test(url) ||
        typeof title !== 'string' || !title.trim() || title.length > 220 || typeof publishedAt !== 'string' || publishedAt.length > 40 ||
        Object.keys(input).some(key => !['pipeline', 'symbol', 'url', 'title', 'publishedAt'].includes(key))) throw new Error('[BAD_ARGS] 需要管线、标的、公开 HTTPS 来源、标题及发布时间。')
    const epoch = modeEpoch
    const actor = context?.agent
    const current = () => pairingAvailable() && modeEpoch === epoch && !context?.signal?.aborted && eligibleBrokerPipelines().some(row => row.id === pipeline && row.symbols.includes(symbol))
    const denied = () => new Error('[AGENT_PAPER_SCOPE] 证据权限或管线范围已失效。')
    if (!current() || !actor) throw denied()
    const credentials = await paperCredentials()
    if (!current() || !credentials?.creds) throw denied()
    const account = paperAccountKey(credentials.creds)
    const binding = agentPaperBindings.check(actor, { pipelineId: pipeline, account, epoch, permission: 'evidence', venue: 'broker-paper', paperOnly })
    if (!binding) throw denied()
    const seq = evidenceState.seq
    const items = evidenceState.items.slice()
    const staged = { ...evidenceState, items: items.slice() }
    const result = await addVerifiedEvidence(staged, { pipelineId: pipeline, symbol, url, title, publishedAt, settings })
    const latest = await paperCredentials()
    if (!current() || !binding() || !latest?.creds || paperAccountKey(latest.creds) !== account) throw denied()
    if (!result.ok) throw new Error(`[${result.code}] 未登记证据。`)
    if (evidenceState.seq !== seq || evidenceState.items.length !== items.length || items.some((item, i) => evidenceState.items[i] !== item)) throw new Error('[EVIDENCE_CHANGED] 证据库已变更，请检查后重试。')
    if (!saveEvidence(loadedEvidence.file, staged)) throw new Error('[SAVE_FAILED] 未登记证据。')
    Object.assign(evidenceState, staged)
    audit(auditFile, { event: 'evidence.agent.added', evidenceId: result.item.id, pipelineId: pipeline, symbol })
    return JSON.stringify({ id: result.item.id, verified: result.verified === true })
  }
  async function uiAgentPaperPairing(input, signal, admitted) {
    const epoch = modeEpoch
    assertBrokerOperator(signal, admitted, epoch)
    if (!pairingAvailable()) throw uiError(409, 'PAPER_PAIRING_UNAVAILABLE', '未启用模拟盘 Agent 配对。')
    if (input.action === 'agent-paper-pairing-revoke') {
      if (input.confirm !== 'REVOKE_AGENT_PAPER_PIPELINE' || !pipelineById(pipelines, input.pipeline)) throw uiError(400, 'CONFIRM_REQUIRED', '请确认撤销指定管线的 Agent 授权。')
      auditStrict(auditFile, { event: 'agent.broker-paper.revoked', pipeline: input.pipeline })
      agentPaperBindings.revokePipeline(input.pipeline)
      return { revoked: true, pipeline: input.pipeline }
    }
    if (['agent-paper-management-list', 'agent-paper-request-list'].includes(input.action) ||
        (input.action === 'agent-paper-pairing-list' && input.pipeline === undefined)) {
      const resolved = await paperCredentials()
      assertBrokerOperator(signal, admitted, epoch)
      if (!resolved?.creds) throw uiError(409, 'PAPER_TOKEN_REQUIRED', '没有可用的长桥模拟盘专用凭证。')
    }
    if (input.action === 'agent-paper-pairing-list') {
      if (input.pipeline === undefined) return { pending: agentPaperBindings.list(epoch) }
      const credentials = await paperCredentials()
      assertBrokerOperator(signal, admitted, epoch)
      if (!pairingAvailable() || !credentials?.creds || !eligibleBrokerPipelines().some(row => row.id === input.pipeline)) {
        throw uiError(409, 'BROKER_PAPER_PIPELINE', '模拟账户或计划不可用。')
      }
      const grants = agentPaperBindings.grants({ pipelineId: input.pipeline, account: paperAccountKey(credentials.creds), epoch })
      return { pipeline: input.pipeline, pending: agentPaperBindings.list(epoch), grants }
    }
    if (input.action === 'agent-paper-management-list') return { pending: managementDrafts.list(input.pipeline) }
    if (input.action === 'agent-paper-management-apply') {
      if (input.confirm !== 'APPLY_AGENT_PAPER_MANAGEMENT') throw uiError(400, 'CONFIRM_REQUIRED', '请确认具体的模拟管线管理操作。')
      const credentials = await paperCredentials()
      assertBrokerOperator(signal, admitted, epoch)
      const draft = credentials?.creds && managementDrafts.take({ id: input.requestId, pipelineId: input.pipeline,
        action: input.operation, account: paperAccountKey(credentials.creds), epoch })
      if (!draft) throw uiError(409, 'AGENT_PAPER_REQUEST_EXPIRED', '管理申请失效或与确认内容不符。')
      if (draft.action === 'pause-pipeline') await uiPipelineToggle({ pipeline: draft.pipelineId, enabled: false })
      else await uiCrewClose({ crew: pipelineCrew(draft.pipelineId)?.id })
      return { applied: true, operation: draft.action, pipeline: draft.pipelineId }
    }
    if (input.action === 'agent-paper-request-list') return { pending: agentPaperConfirmation.list() }
    if (['agent-paper-cancel-approve', 'agent-paper-replace-approve'].includes(input.action)) {
      const replacing = input.action === 'agent-paper-replace-approve'
      if (input.confirm !== (replacing ? 'AUTHORIZE_ONE_PAPER_REPLACE' : 'AUTHORIZE_ONE_PAPER_CANCEL')) throw uiError(400, 'CONFIRM_REQUIRED', '请确认仅授权操作这一笔模拟委托。')
      const row = agentPaperConfirmation.list().find(item => item.id === input.requestId && item.operation === (replacing ? 'replace' : 'cancel') && item.pipelineId === input.pipeline)
      if (!row) throw uiError(409, 'AGENT_PAPER_REQUEST_EXPIRED', '撤单申请已失效。')
      const { target, account, assertTarget } = await readAgentCancelTarget({ pipeline: row.pipelineId, orderId: row.ticketId }, epoch, signal)
      assertBrokerOperator(signal, admitted, epoch)
      assertTarget()
      const terms = replacing ? agentPaperReplaceTerms(target, row.price) : target
      if (!terms || !agentPaperConfirmation.decide(row.id, scope => ({ ...scope, account, epoch, digest: terms.digest }), true)) throw uiError(409, 'AGENT_PAPER_REQUEST_EXPIRED', '撤单申请已失效或委托状态已变更。')
      return { approved: true, submitted: false }
    }
    if (input.action === 'agent-paper-request-approve') {
      if (input.confirm !== 'AUTHORIZE_ONE_PAPER_SUBMIT') throw uiError(400, 'CONFIRM_REQUIRED', '请确认仅授权该 Agent 提交这一笔模拟委托。')
      const credentials = await paperCredentials()
      assertBrokerOperator(signal, admitted, epoch)
      if (!credentials?.creds) throw uiError(409, 'PAPER_TOKEN_REQUIRED', '没有可用的券商模拟账户。')
      const account = paperAccountKey(credentials.creds)
      const approved = agentPaperConfirmation.decide(input.requestId, request => {
        if (request.operation !== 'submit' || request.pipelineId !== input.pipeline) return null
        const resolved = agentSubmitScope({ actor: request.actor, account, epoch, pipeline: request.pipelineId, ticketId: request.ticketId })
        if (!resolved || resolved.scope.digest !== request.digest || request.account !== account || request.epoch !== epoch) return null
        auditStrict(auditFile, { event: 'agent.broker-paper.approved', pipeline: request.pipelineId, ticketId: request.ticketId })
        return resolved.scope
      }, true)
      if (!approved) throw uiError(409, 'AGENT_PAPER_REQUEST_EXPIRED', '申请失效、已处理或票据状态已变更。')
      return { approved: true, submitted: false }
    }
    const permissions = input.confirm === 'BIND_AGENT_PAPER_DIRECT' ? ['inspect', 'evidence', 'manage', 'propose', 'paper-direct']
      : input.confirm === 'BIND_AGENT_PAPER_TRADE_REQUEST' ? ['inspect', 'trade']
      : input.confirm === 'BIND_AGENT_PAPER_MANAGE' ? ['inspect', 'manage']
      : input.confirm === 'BIND_AGENT_PAPER_PROPOSE' ? ['inspect', 'propose']
      : input.confirm === 'BIND_AGENT_PAPER_KNOWLEDGE' ? ['inspect', 'knowledge']
      : input.confirm === 'BIND_AGENT_PAPER_EVIDENCE' ? ['inspect', 'evidence'] : ['inspect']
    if (!['BIND_AGENT_BROKER_PAPER', 'BIND_AGENT_PAPER_DIRECT', 'BIND_AGENT_PAPER_MANAGE', 'BIND_AGENT_PAPER_EVIDENCE', 'BIND_AGENT_PAPER_KNOWLEDGE', 'BIND_AGENT_PAPER_PROPOSE', 'BIND_AGENT_PAPER_TRADE_REQUEST'].includes(input.confirm)) throw uiError(400, 'CONFIRM_REQUIRED', '请确认绑定长桥模拟盘权限。')
    const credentials = await paperCredentials()
    assertBrokerOperator(signal, admitted, epoch)
    if (!credentials?.creds || !eligibleBrokerPipelines().some(row => row.id === input.pipeline)) {
      throw uiError(409, 'BROKER_PAPER_PIPELINE', '模拟账户或管线不可用。')
    }
    const policy = pipelineAgentPolicies().get(input.pipeline)
    if (permissions.some(permission => !policy.permissions.includes(permission))) {
      throw uiError(403, 'AGENT_POLICY_DENIED', '此管线策略不允许选定的权限。')
    }
    const bound = agentPaperBindings.bind(input.requestId, {
      pipelineId: input.pipeline, account: paperAccountKey(credentials.creds), epoch,
      permissions,
    })
    if (!bound) throw uiError(409, 'AGENT_PAIRING_EXPIRED', '该 Agent 配对申请已失效。')
    return { bound, pipeline: input.pipeline, permissions }
  }
  let policyDb
  let policies
  ctx.effect(() => () => policyDb?.close(), 'longbridge-trader: pipeline agent policies')
  function pipelineAgentPolicies() {
    policyDb ??= new DatabaseSync(`${teamExpandHome(stateFile)}.agent-policies.sqlite`)
    return policies ??= createPipelineAgentPolicies(policyDb)
  }
  function requireKnowledgeOperator(isBrowserOperator) {
    if (!isBrowserOperator?.()) throw uiError(403, 'BROWSER_OPERATOR_REQUIRED', '须从已登录的 DSH 面板操作。')
    if (!paperOnly || !['paper', 'broker-paper'].includes(effectiveMode())) throw uiError(409, 'TEAM_PAPER_ONLY', '仅允许在锁定实盘的模拟模式下设置。')
  }
  function uiPipelineAgentPolicy(input, isBrowserOperator) {
    requireKnowledgeOperator(isBrowserOperator)
    const { id } = requirePipeline(input)
    const store = pipelineAgentPolicies()
    if (input.action === 'pipeline-agent-policy-save') {
      if (input.confirm !== 'SAVE_PIPELINE_AGENT_POLICY') throw uiError(400, 'CONFIRM_REQUIRED', '请确认修改管线授权策略。')
      let changed
      try { changed = store.save(id, input.policy ?? {}) }
      catch { throw uiError(400, 'AGENT_POLICY_INVALID', '授权范围或有效期无效。') }
      if (!changed) throw uiError(409, 'AGENT_POLICY_CHANGED', '策略已变化，请重新读取。')
      agentPaperBindings.revokePipeline(id)
    }
    return { pipeline: id, policy: store.get(id) }
  }
  let knowledgeDb
  let knowledgeStore
  let knowledgeReferences
  let researchDrafts
  function getResearchDrafts() {
    getKnowledgeStore()
    return researchDrafts ??= createResearchDrafts(knowledgeDb, {
      resolve(id, mode, at) {
        if (!paperOnly || effectiveMode() !== mode) return null
        const pipeline = pipelineById(pipelines, id)
        if (!pipeline?.enabled || !pipeline.crewRequired) return null
        return researchDraftBinding(pipeline, pipelineCrew(id), knowledgeReferenceSnapshot(pipeline).references, at)
      },
    })
  }
  function uiResearchDrafts(input, isBrowserOperator) {
    if (!isBrowserOperator?.()) throw uiError(403, 'BROWSER_OPERATOR_REQUIRED', '须从已登录的 DSH 面板操作。')
    const mode = effectiveMode()
    if (!paperOnly || !['paper', 'broker-paper'].includes(mode) || input.mode !== mode) {
      throw uiError(409, 'RESEARCH_MODE_CHANGED', '只能在锁定的当前模拟模式处理研究草稿，请刷新。')
    }
    const id = requirePipeline(input).id
    if (input.action === 'research-slot-stop') {
      if (input.confirm !== 'STOP_RESEARCH_SLOT') throw uiError(400, 'CONFIRM_REQUIRED', '请确认停止本次研究。')
      let stopped
      try { stopped = researchTimer?.stopSlot(input) }
      catch { throw uiError(503, 'RESEARCH_STOP_UNCONFIRMED', '未能确认停止记录，请在重启前核对原任务。') }
      if (!stopped) throw uiError(409, 'RESEARCH_SLOT_CHANGED', '任务已变化，请重新读取核对。')
      return { pipeline:id, mode, slotMs:input.slotMs, status:'operator-stopped' }
    }
    const list = input.action === 'research-draft-list'
    if (!list && !['acknowledge', 'dismiss'].includes(input.review)) {
      throw uiError(400, 'RESEARCH_REVIEW_INVALID', '只能标为已阅或忽略，不能授权交易。')
    }
    if (!list && input.confirm !== 'REVIEW_RESEARCH_DRAFT') {
      throw uiError(400, 'CONFIRM_REQUIRED', '请明确确认研究草稿操作。')
    }
    try {
      const drafts = getResearchDrafts()
      if (list) {
        const schedule = researchTimer?.operatorStatus(id, mode)
        return { pipeline: id, mode, ...drafts.list(id, mode), ...(schedule ? { schedule } : {}) }
      }
      return drafts.review(drafts.capture(id, mode), input.runId, input.review)
    } catch (error) {
      if (error.code === 'RESEARCH_RUN_INVALID') throw uiError(400, error.code, '草稿标识无效。')
      if (['RESEARCH_SCOPE_UNAVAILABLE', 'RESEARCH_SCOPE_CHANGED', 'RESEARCH_SOURCE_UNAVAILABLE', 'RESEARCH_DRAFT_UNAVAILABLE'].includes(error.code)) {
        throw uiError(409, error.code, '草稿或研究范围已变化，请刷新。')
      }
      throw error
    }
  }
  function knowledgeReferenceSnapshot(pipeline) {
    const { references, ...scope } = getKnowledgeReferences().scopeSnapshot(pipeline.id)
    return { ...scope, references: references.map(row =>
      row.card?.symbol && !pipeline.symbols?.includes(row.card.symbol) ? { ...row, state: 'not-applicable', card: null } : row) }
  }
  function listKnowledgeReferences(pipeline) {
    return knowledgeReferenceSnapshot(pipeline).references
  }
  function getKnowledgeReferences() {
    getKnowledgeStore()
    return knowledgeReferences
  }
  const knowledgeInbox = {
    values: () => getKnowledgeStore().pending(),
    get: id => getKnowledgeStore().pending().find(row => row.id === id),
    has(id) { return Boolean(this.get(id)) },
    get size() { return this.values().length },
    set(_id, item) {
      if (!getKnowledgeStore().enqueue(item)) throw new Error('[KNOWLEDGE_INBOX_FULL] 待确认结果已满。')
    },
  }
  const sharedKnowledgeSubmissions = new WeakMap()
  function submitSharedKnowledge(input, context) {
    const actor = context?.agent
    if (!actor || typeof actor.id !== 'string' || context?.signal?.aborted) throw new Error('[KNOWLEDGE_AGENT_REQUIRED] 需要宿主确认的 Agent 身份。')
    const { candidate, readyForReview } = distillKnowledge(input?.source)
    if (!readyForReview) throw new Error('[KNOWLEDGE_SOURCE] 候选内容不完整。')
    const pending = (sharedKnowledgeSubmissions.get(actor) ?? []).filter(id => knowledgeInbox.has(id))
    const duplicate = pending.find(id => knowledgeInbox.get(id).source === input.source)
    if (duplicate) return JSON.stringify({ id: duplicate, state: 'awaiting-operator', published: false })
    if (pending.length >= 2) throw new Error('[KNOWLEDGE_PENDING] 此 Agent 最多保留两条待确认知识。')
    if (knowledgeInbox.size >= 32) throw new Error('[KNOWLEDGE_INBOX_FULL] 待确认结果已满。')
    const id = randomUUID()
    knowledgeInbox.set(id, { id, source: input.source, title: candidate.title, symbol: candidate.symbol })
    sharedKnowledgeSubmissions.set(actor, [...pending, id])
    return JSON.stringify({ id, state: 'awaiting-operator', published: false })
  }
  ctx.effect(() => () => knowledgeDb?.close(), 'longbridge-trader: knowledge store')
  function uiKnowledge(input, isBrowserOperator) {
    if (input.action === 'knowledge-shared-list' || input.action === 'knowledge-shared-withdraw') {
      if (!isBrowserOperator?.()) throw uiError(403, 'BROWSER_OPERATOR_REQUIRED', '须从已登录的 DSH 面板操作。')
      const store = getKnowledgeStore()
      if (input.action === 'knowledge-shared-list') return { cards: store.list('shared') }
      if (input.confirm !== 'WITHDRAW_SHARED_KNOWLEDGE' || typeof input.id !== 'string' || !Number.isSafeInteger(input.version)) throw uiError(400, 'KNOWLEDGE_CONFIRM', '请确认要撤回的版本。')
      if (!store.withdraw('shared', input.id, input.version)) throw uiError(409, 'KNOWLEDGE_VERSION', '该版本已变更，请刷新。')
      collaboration.refreshScope()
      return { changed: true }
    }
    if (['knowledge-reference-list', 'knowledge-reference-pin', 'knowledge-reference-remove'].includes(input.action)) {
      requireKnowledgeOperator(isBrowserOperator)
      const pipeline = requirePipeline(input)
      const refs = getKnowledgeReferences()
      if (input.action === 'knowledge-reference-list') return {
        references: listKnowledgeReferences(pipeline),
        available: getKnowledgeStore().list('shared').filter(card => card.state === 'published' && (card.symbol === null || pipeline.symbols?.includes(card.symbol))),
      }
      if (input.confirm !== 'CHANGE_KNOWLEDGE_REFERENCE' || typeof input.id !== 'string' || !input.id.startsWith('K-') || !Number.isSafeInteger(input.version) || input.version < 1) throw uiError(400, 'KNOWLEDGE_CONFIRM', '请确认要修改的策略版本。')
      const pin = input.action === 'knowledge-reference-pin'
      if (pin && !getKnowledgeStore().list('shared').some(card => card.id === input.id && card.version === input.version && card.state === 'published' && (card.symbol === null || pipeline.symbols?.includes(card.symbol)))) throw uiError(409, 'KNOWLEDGE_VERSION', '该版本未发布或不适用。')
      if (!refs[pin ? 'pin' : 'remove'](pipeline.id, input.id, input.version)) throw uiError(409, 'KNOWLEDGE_VERSION', '该引用已变化，请刷新。')
      collaboration.refreshScope()
      return { changed: true }
    }
    if (input.action === 'knowledge-shared-dismiss') {
      if (!isBrowserOperator?.()) throw uiError(403, 'BROWSER_OPERATOR_REQUIRED', '须从已登录的 DSH 面板操作。')
      if (input.confirm !== 'DISMISS_SHARED_KNOWLEDGE' || typeof input.pendingId !== 'string') throw uiError(400, 'KNOWLEDGE_CONFIRM', '请确认驳回此候选。')
      if (!getKnowledgeStore().dismiss(input.pendingId)) throw uiError(409, 'KNOWLEDGE_VERSION', '候选已处理，请刷新。')
      return { changed: true }
    }
    if (input.action === 'knowledge-shared-inbox') {
      if (!isBrowserOperator?.()) throw uiError(403, 'BROWSER_OPERATOR_REQUIRED', '须从已登录的 DSH 面板操作。')
      return { pending: [...knowledgeInbox.values()] }
    }
    if (input.action === 'knowledge-shared-preview' || input.action === 'knowledge-shared-add') {
      if (!isBrowserOperator?.()) throw uiError(403, 'BROWSER_OPERATOR_REQUIRED', '须从已登录的 DSH 面板操作。')
      let result
      try { result = distillKnowledge(input.source) }
      catch { throw uiError(400, 'KNOWLEDGE_SOURCE', '原文须为 1–20000 字符。') }
      if (input.action === 'knowledge-shared-preview') {
        const revisions = result.readyForReview ? getKnowledgeStore().list('shared')
          .filter(card => card.id === input.revisionId && card.state === 'published' && card.symbol === result.candidate.symbol)
          .map(({ id, version, title, effect, conditions }) => ({ id, version, title, effect, conditions })) : []
        return { ...result, revisions }
      }
      if (input.confirm !== 'ADD_SHARED_KNOWLEDGE' || !result.readyForReview) {
        throw uiError(400, 'KNOWLEDGE_CONFIRM', '请先核对结果并确认加入共享库。')
      }
      try {
        result = getKnowledgeStore().addShared(result.candidate, input.id ?? null, input.version ?? null, input.pendingId ?? null)
      }
      catch { throw uiError(400, 'KNOWLEDGE_DRAFT', '共享知识规则格式不正确。') }
      collaboration.refreshScope()
      return result
    }
    requireKnowledgeOperator(isBrowserOperator)
    return runKnowledge(input, requirePipeline(input))
  }
  async function agentPaperKnowledge(input, context) {
    const { pipeline, operation, payload } = input ?? {}
    if (!['list', 'references', 'distill', 'draft', 'preview', 'send-for-review'].includes(operation) || typeof pipeline !== 'string' ||
        (payload !== undefined && (typeof payload !== 'string' || payload.length > 48_000))) throw new Error('[BAD_ARGS] 无效的知识库操作。')
    const epoch = modeEpoch
    const actor = context?.agent
    const denied = () => new Error('[AGENT_PAPER_SCOPE] 知识权限或管线范围已失效。')
    if (!actor || !pairingAvailable() || context?.signal?.aborted) throw denied()
    const credentials = await paperCredentials()
    const target = eligibleBrokerPipelines().find(row => row.id === pipeline)
    if (!target || !credentials?.creds || !pairingAvailable() || modeEpoch !== epoch || context?.signal?.aborted ||
        !agentPaperBindings.check(actor, { pipelineId: pipeline, account: paperAccountKey(credentials.creds), epoch, permission: 'knowledge', venue: 'broker-paper', paperOnly })) throw denied()
    let args
    try { args = payload === undefined ? {} : JSON.parse(payload) }
    catch { throw new Error('[BAD_ARGS] payload 必须为 JSON 对象。') }
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('[BAD_ARGS] payload 必须为 JSON 对象。')
    if (operation === 'references') return { references: listKnowledgeReferences(target) }
    if (operation === 'send-for-review') {
      const { candidate, readyForReview } = distillKnowledge(args.source)
      if (!readyForReview || (candidate?.symbol && !target.symbols?.includes(candidate.symbol))) throw new Error('[KNOWLEDGE_SYMBOL] 候选规则须明确限定在绑定管线的白名单标的。')
      if (knowledgeInbox.size >= 32) throw new Error('[KNOWLEDGE_INBOX_FULL] 待确认结果已满。')
      const id = randomUUID()
      knowledgeInbox.set(id, { id, source: args.source, title: candidate.title, symbol: candidate.symbol })
      return { id, state: 'awaiting-operator', published: false }
    }
    return runKnowledge({ ...args, action: `knowledge-${operation}` }, target)
  }
  function getKnowledgeStore() {
    if (!knowledgeStore) {
      if (!knowledgeDb) {
        const file = `${teamExpandHome(stateFile)}.knowledge.sqlite`
        mkdirSync(dirname(file), { recursive: true })
        knowledgeDb = new DatabaseSync(file)
      }
      const store = createKnowledgeStore(knowledgeDb)
      // Install the revision triggers before returning any mutation surface.
      knowledgeReferences = createKnowledgeReferences(knowledgeDb)
      knowledgeStore = store
    }
    return knowledgeStore
  }
  function runKnowledge(input, pipeline) {
    if (input.action === 'knowledge-distill') {
      try { return distillKnowledge(input.source) }
      catch { throw uiError(400, 'KNOWLEDGE_SOURCE', '原文须为 1–20000 字符。') }
    }
    const knowledgeStore = getKnowledgeStore()
    const shared = () => knowledgeStore.list('shared').filter(card => card.symbol === null || pipeline.symbols?.includes(card.symbol))
    if (input.action === 'knowledge-list') return { cards: [...knowledgeStore.list(pipeline.id), ...shared()] }
    if (input.action === 'knowledge-preview') {
      if (!pipeline.symbols?.includes(input.symbol)) throw uiError(400, 'KNOWLEDGE_SYMBOL', '标的不在管线白名单。')
      return { ...evaluateKnowledge({ pipeline: pipeline.id, symbol: input.symbol, cards: [...knowledgeStore.list(pipeline.id), ...shared()], facts: input.facts ?? {} }), simulatedInputs: true }
    }
    if (input.action === 'knowledge-draft') {
      if (input.card?.symbol != null && !pipeline.symbols?.includes(input.card.symbol)) throw uiError(400, 'KNOWLEDGE_SYMBOL', '标的不在管线白名单。')
      try { return knowledgeStore.draft(pipeline.id, input.card, input.id) }
      catch { throw uiError(400, 'KNOWLEDGE_DRAFT', '知识卡格式不正确或版本不存在。') }
    }
    if (input.confirm !== (input.action === 'knowledge-publish' ? 'PUBLISH_KNOWLEDGE' : 'WITHDRAW_KNOWLEDGE')) throw uiError(400, 'KNOWLEDGE_CONFIRM', '需要明确确认。')
    if (typeof input.id !== 'string' || !Number.isSafeInteger(input.version) || input.version < 1) throw uiError(400, 'KNOWLEDGE_VERSION', '需要指定知识卡及版本。')
    const changed = input.action === 'knowledge-publish' ? knowledgeStore.publish(pipeline.id, input.id, input.version) : knowledgeStore.withdraw(pipeline.id, input.id, input.version)
    if (!changed) throw uiError(409, 'KNOWLEDGE_VERSION', '知识卡版本或状态已变化。')
    return { changed }
  }
  function uiPaperTrial(input, signal, isBrowserOperator) {
    const read = input.action === 'paper-trial-read'
    if (!read) requireWorkspaceOperator(isBrowserOperator)
    if (signal?.aborted || input.mode !== 'paper' || !paperOnly || effectiveMode() !== 'paper') {
      throw uiError(409, 'TRIAL_SCOPE', '只能在锁定实盘的本地模拟中操作。')
    }
    const preview = input.action === 'paper-trial-preview'
    const allowed = preview || read ? ['action','mode'] : ['action','mode','token','change','confirm']
    if (Object.keys(input).some(k => !allowed.includes(k))) throw uiError(400, 'TRIAL_INPUT', '不能自行指定参数或成绩。')
    try {
      if (read) return { ...paperTrial.inspect(false), readOnly: !isBrowserOperator?.() }
      if (preview) return paperTrial.inspect(true)
      return paperTrial.commit(input)
    } catch (error) {
      if (error.code === 'TRIAL_CONFIRM') throw uiError(400, error.code, '请重新查看并明确确认。')
      if (error.code === 'TRIAL_CHANGED') throw uiError(409, error.code, '试用预览已失效，请重新查看。')
      throw uiError(503, 'TRIAL_UNAVAILABLE', '请检查模拟数据或试用记录，重新读取确认状态。')
    }
  }
  async function uiAction(input, signal, isBrowserOperator) {
    if (['paper-trial-read','paper-trial-preview','paper-trial-confirm'].includes(input?.action)) return uiPaperTrial(input,signal,isBrowserOperator)
    if (signal?.aborted) throw uiError(499, 'CANCELLED', '请求已取消。')
    if (Object.hasOwn(localOperatorActions, input?.action)) return uiLocalPaper(input, signal, isBrowserOperator)
    if (Object.hasOwn(operatorActions, input?.action)) return uiTeamPaper(input, signal, isBrowserOperator)
    if (['agent-paper-management-list', 'agent-paper-management-apply'].includes(input?.action)) return uiAgentPaperPairing(input, signal, isBrowserOperator)
    if (input?.action === 'agent-paper-pairing-list' || input?.action === 'agent-paper-pairing-revoke' || input?.action === 'agent-paper-pairing-bind' || input?.action === 'agent-paper-request-list' || input?.action === 'agent-paper-request-approve' || input?.action === 'agent-paper-cancel-approve' || input?.action === 'agent-paper-replace-approve') return uiAgentPaperPairing(input, signal, isBrowserOperator)
    if (input?.action === 'broker-paper-readonly-probe') return uiBrokerPaperReadonlyProbe(input, signal, isBrowserOperator)
    if (input?.action === 'broker-paper-preflight') return uiBrokerPaperPreflight(input, signal, isBrowserOperator)
    if (input?.action === 'broker-paper-order-replace') return uiBrokerPaperReplace(input, signal, isBrowserOperator)
    if (Object.hasOwn(brokerOperatorActions, input?.action)) return uiBrokerPaper(input, signal, isBrowserOperator)
    if (['pipeline-agent-policy-get', 'pipeline-agent-policy-save'].includes(input?.action)) return uiPipelineAgentPolicy(input, isBrowserOperator)
    if (['knowledge-reference-list', 'knowledge-reference-pin', 'knowledge-reference-remove', 'knowledge-shared-list', 'knowledge-shared-withdraw', 'knowledge-shared-dismiss', 'knowledge-shared-inbox', 'knowledge-shared-preview', 'knowledge-shared-add', 'knowledge-list', 'knowledge-preview', 'knowledge-distill', 'knowledge-draft', 'knowledge-publish', 'knowledge-withdraw'].includes(input?.action)) return uiKnowledge(input, isBrowserOperator)
    if (['research-draft-list','research-draft-review','research-slot-stop'].includes(input?.action)) return uiResearchDrafts(input, isBrowserOperator)
    const picked = pickPanelAction(PANEL_ACTIONS, input?.action)
    if (picked.kind === 'error') throw uiError(picked.error.status, picked.error.code, picked.error.message)
    if (picked.kind === 'refresh') return uiSnapshot()
    return picked.handler(input, signal, isBrowserOperator)
  }
  let webServer
  try {
    webServer = ctx.get('webServer')
  } catch {
    webServer = undefined
  }
  // Independent deterministic supervisor; no order placement or DSH scheduling.
  ctx.effect(()=>{
    if(!paperOnly && !teamPilot.list().length) return ()=>{}
    let disposed = false, checking = false
    async function brokerCheck() {
      if (checking) return
      checking = true
      const epoch = modeEpoch, started = performance.now()
      try {
        await refreshPaperSession(
          () => !disposed && modeEpoch === epoch && effectiveMode() === 'broker-paper',
          () => { if (performance.now() - started < 15_000) simulationWatch.tick() },
        )
      } catch { if (!disposed && effectiveMode() === 'broker-paper') simulationWatch.reset() }
      finally { checking = false }
    }
    const run = () => {
      try {
        for (const alert of teamPilot.supervise(teamActual)) audit(auditFile, { event: 'team.supervisor.paused', ...alert })
      } catch (error) {
        try { teamPilot.pauseAll() } catch {}
        audit(auditFile, { event: 'team.supervisor.error', code: error.code || 'TEAM_SUPERVISOR' })
      }
      if (simulationWatch && effectiveMode() === 'broker-paper') void brokerCheck()
      else if (simulationWatch?.tick() === false) return
      if (effectiveMode() !== 'paper' || paper.loadProblem) return
      try {
        teamPilot.runLearning(paper.state)
      } catch (error) {
        audit(auditFile, { event: 'team.learning.error', code: error.code || 'TEAM_EXPERIMENT' })
      }
    }
    run();const handle=setInterval(run,15000);handle.unref?.();return ()=>{disposed=true;clearInterval(handle)}
  },'longbridge-trader: team supervisor')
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
      // A machine that never opens the panel still needs the reconcile to
      // advance: the gate is what lets execution through in broker modes.
      if (mode !== 'paper') await reconcileNow('watchdog').catch(() => {})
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
          saved.equityCurve.push({ at: startedAt, equity: total.total, venue: 'local' })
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
        const result = await placeProtectionPaper(
          { symbol: close.symbol, side: close.side, quantity: close.quantity, orderType: 'MO' },
          quotes[close.symbol] || null,
          close.pool || null,
          {
            reason: `guard:auto:${(close.triggers || []).join('+') || 'trigger'}`,
            pipeline: close.pipelineId,
            role: close.pool,
          },
          'watchdog',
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
    const mount = scope => {
      scope.effect(() => registerApiRoutes(scope, webServer, api), 'longbridge-trader ui routes')
    }
    // DSH 0.3 runs connection.admit() in the caller's Cordis scope. Its nested
    // authentication service must be injected there, not just in the verifier.
    // Keep the older requestRejection carrier independent of this dependency.
    if (ctx.get('connection.authentication')) ctx.inject(['connection.authentication'], mount)
    else mount(ctx)
  }

  const backtestTool = createBacktest({
    settings,
    ruleIds: RULE_IDS,
    cliReady,
    cliKlineHistory,
    cliKlines,
    explainError,
    runBacktest,
    saveBacktest,
    defaultBacktestFile,
    money,
    pct,
    price,
    signed,
    ts,
    table,
    NL,
  })

  const evidenceTool = createEvidenceTool({
    evidenceState,
    evidenceFile: loadedEvidence.file,
    saveEvidence,
    addVerifiedEvidence,
    humanOnly,
    scopePipeline,
    settings,
    audit,
    auditFile,
    aggregate,
    scoreEvidence,
    scopeCounts,
    evidenceCountLine,
    evidenceTableRows,
    clampLimit,
    table,
  })

  const forecastTool = createForecastTool({
    forecastsState,
    forecastsFile: loadedForecasts.file,
    saveForecasts,
    scopePipeline,
    confidenceFor,
    confidenceLines,
    marketPriceOf,
    basePriceChoice,
    forecastBaseLine,
    settlePriceChoice,
    settleSkewNote,
    createForecast,
    settleForecast,
    recordForecastSamples,
    forecastStats,
    audit,
    auditFile,
    price,
    pct,
    ts,
    table,
  })

  const pipelineTool = createPipelineTool({
    pipelines,
    humanOnly,
    pipelinesOf,
    pipelineRow,
    pipelineCrew,
    poolLabel: POOL_LABEL,
    describeDirection,
    capitalText,
    money,
    capsText,
    capsByPool,
    recentDecisions,
    ts,
    table,
    NL,
  })

  const crewTool = createCrewTool({
    isManaged: pipeline => teamPilot.has(pipeline),
    pipelines,
    crews,
    humanOnly,
    crewByExactToken,
    pipelineById,
    pipelineCrew,
    openScopedCrew,
    crewBrief,
    poolLabel: POOL_LABEL,
    audit,
    auditFile,
    ts,
    table,
    NL,
  })

  const poolsTool = createPoolsTool({
    effectiveMode,
    optionalQuotes,
    poolView,
    pendingCommitments,
    pools,
    pipelines,
    pipelinesOf,
    pipelineRow,
    describeDirection,
    capsText,
    POOL_IDS,
    POOL_LABEL,
    MAX_STEP,
    MIN_WEIGHT,
    MAX_WEIGHT,
    money,
    ts,
    table,
    loadedPools,
  })

  const performanceHandler = createPerformanceHandler({
    scope: () => ({ mode:effectiveMode(), epoch:modeEpoch }),
    checkedLocalLedger,
    optionalQuotes,
    performanceOf,
    performanceReport,
    paper,
    pipelines,
  })

  const quoteHandler = createQuoteHandler({
    settings,
    credentials,
    cliQuoteMap,
    sourceLabel,
    quoteMap,
    fetchQuotes,
    publicQuoteMap,
    credentialsHint,
    num,
    price,
    pct,
    filterQuoteRows,
    table,
    NL,
    cliKlines,
    PERIODS,
    contexts,
    withTimeout,
    explainError,
    ts,
    qty,
    marketOf,
    sessionState,
    paper,
    recordTradeSample,
    modeOf: () => mode,
    now: Date.now,
  })

  const briefHandler = createBriefHandler({
    settings,
    credentials,
    optionalQuotes,
    paper,
    money,
    signed,
    symbolNames,
    positionsTable,
    currencyOfSymbol,
    tradingDayKey,
    num,
    price,
    pct,
    table,
    brokerPaperAccount,
    requireCredentials,
    contexts,
    withTimeout,
    modeOf: () => mode,
    now: Date.now,
  })

  const positionsHandler = createPositionsTool({
    modeOf: () => mode,
    brokerPaperAccount,
    brokerPaperPositions,
    fetchQuotes,
    quoteMap,
    num,
    money,
    signed,
    symbolNames,
    positionsTable,
    optionalQuotes,
    paper,
    credentials,
    cliReady,
    cliPositions,
    cliAssets,
    settings,
    contexts,
    withTimeout,
    qty,
    price,
  })

  const ordersHandler = createOrdersTool({
    epochOf: () => modeEpoch,
    currentPaperRef: async () => paperJournalRef((await paperCredentials())?.creds),
    modeOf: () => mode,
    brokerPaperAccount,
    paper,
    persisted,
    clampLimit,
    formatPaperOrderDetail,
    formatLiveOrderDetail,
    filterOrderRows,
    currencyOfSymbol,
    tradingDayKey,
    sessionNow,
    qty,
    price,
    ts,
    table,
    credentials,
    contexts,
    withTimeout,
    settings,
    syncLiveIntents,
    loadSdk,
    enumName,
  })

  const statusHandler = createStatusTool({
    journalForDisplay,
    epoch: () => modeEpoch,
    credentials,
    tokenAudience,
    cliReady,
    currentState,
    settings,
    TOOL_CATALOG,
    visibleTools,
    hiddenToolCount,
    paperOnly,
    brokerPaperReadiness: allowBrokerPaperReadOnly || allowBrokerPaperOrders ? paperTokenKind : null,
    allowBrokerPaperOrders,
    protectionSnapshot,
    protectionRules,
    protectionStatus,
    reconcile: () => reconcileGate,
    orphanLiveIntents,
    persisted,
    listTickets,
    exportTickets,
    paper,
    auditLedger,
    stateNotes,
    pipelinesOf,
    pipelines,
    crews,
    pools,
    forecastStats,
    forecastsState,
    evidenceState,
    currentModel,
    learning,
    MIN_SAMPLES,
    marketOf,
    tradingDayKey,
    usageLine,
    dailyUsage,
    stateFile,
    limitLine,
    normalizeMarket,
    sessionState,
    auditFile,
    auditHealth,
    money,
    describeCashCheck,
    cashCheck,
  })

  const enabledRoster = () => pipelinesOf(pipelines).filter(p => p.enabled === true && p.crewRequired === true && pipelineCrew(p.id)?.enabled === true)
  function currentTeamActivity(mode) {
    return teamActivity({ mode, locked:settings.paperOnly === true, roster:enabledRoster, manualHost,
      timer:researchTimer, configured:config?.timedResearch !== undefined,
      pilotState(id) {
        if (!teamPilot.has(id)) return 'absent'
        const row = teamPilot.list().find(p => p.pipeline === id)
        const diagnosis = teamPilot.inspect(id,teamActual(id))
        if (!row || diagnosis.blockers.length) return 'blocked'
        return teamPilot.cycleWindow(row,diagnosis)?.state === 'running' ? 'running' : 'registered'
      } })
  }
  const researchTape = createResearchTape({ settings, resolve(id, mode) {
    if (effectiveMode() !== mode) return null
    return { plan: pipelineById(pipelines, id), crew: pipelineCrew(id), epoch: modeEpoch }
  } })
  const observeHandler = createObserveTool({
    tape: visibleTools.has('lb_brief') ? researchTape : undefined,
    teams:currentTeamActivity,
    watch: simulationWatch && (() => {
      if (effectiveMode() === 'paper') checkedLocalLedger()
      return simulationWatch.snapshot()
    }),
    report: localReport,
    trial: () => paperTrial.inspect(),
    evaluation: () => {
      const result = paperEvaluation(paper, { now: +sessionNow(), pilots:teamPilot, roster:enabledRoster })
      if (result.code === 'DIVERGED' || result.code === 'LEDGER') paperTrial.invalidate()
      return result
    },
    bootId: () => bootId,
    effectiveMode,
    journalForDisplay,
    startedAt: pluginStartedAt,
    now: () => Date.now(),
    reconcile: () => reconcileGate,
    unresolvedIntents: () => (persisted.liveOrders || []).filter(isUnresolvedIntent).length,
    locks: () => protectionsState().active || [],
    watchdog: () => watchdogState,
    audit: () => auditLedger.summary(),
    recentEvents: auditLedger.recent,
    learning,
    currentModel,
    fitSamples,
    settings,
  })

  const guardTool = createGuardTool({
    settings,
    NL,
    effectiveMode,
    modeOf: () => mode,
    optionalQuotes,
    guardThresholds,
    maxHoldDaysOf,
    crews,
    isManaged: teamPilot.has,
    crewScope,
    guardScanDetailed,
    paper,
    guardSkippedLines,
    guardEmptyMessage,
    describeGuardRow,
    audit,
    auditFile,
    sessionFor,
    sessionNow,
    currencyOfSymbol,
    placePaper: placeProtectionPaper,
    qty,
    GUARD_REASONS,
  })

  const rebalanceTool = createRebalanceTool({
    settings,
    NL,
    effectiveMode,
    modeOf: () => mode,
    optionalQuotes,
    confirmPhraseMatches,
    rebalancePlan,
    paper,
    rebalanceRows,
    rebalanceTitle,
    table,
    POOL_LABEL,
    POOL_IDS,
    money,
    sessionFor,
    audit,
    auditFile,
    placePaper,
    qty,
    poolWeights: pools.weights,
  })

  const outlookTool = createOutlookTool({
    scope: () => ({ mode:effectiveMode(), epoch:modeEpoch }),
    checkedLocalLedger,
    reviewProblem: createReviewProblem(loadedForecasts, loadedEvidence),
    optionalQuotes,
    performanceOf,
    paper,
    outlookReport,
    forecastsState,
    evidenceState,
    pools,
    settings,
    now: Date.now,
  })

  const learnTool = createLearnTool({
    // No tool call proves operator identity, even before a pilot exists.
    mutationGuard: humanOnly,
    currentModel,
    learning,
    learningReport,
    fitSamples,
    recordForecastSamples,
    evaluateLearning,
    applyModel,
    persistLearning,
    revertModel,
    audit,
    auditFile,
    learningFile,
  })

  const allocateTool = createAllocateTool({ humanOnly })

  // One read of the live mode per execution, shared by every later gate.
  const resolveExecVenue = createExecVenue({
    effectiveMode,
    limitsEnforced,
    paperOnly,
    paperOnlyRefusal,
    ticketModeMismatch,
    ticketVenues,
    paperCredentials,
    brokerPaperAccount,
    requireCredentials,
    credentials,
    tokenAudience,
    tokenAudienceMessage,
  })
  // Quote, allowance, freshness and the holding that decides risk reduction.
  const prepareExecution = createExecContext({
    cliQuoteMap,
    quoteMap,
    fetchQuotes,
    publicQuoteMap,
    poolAllowance,
    assertPoolAllowance,
    quoteAgeMs,
    marketOf,
    staleQuoteMessage,
    brokerPaperHeldQty,
    liveHeldQty,
    reducesRisk,
    settings,
    num,
  })
  const enforceDrift = createDriftGuard({ consumeTicket, burnJournal, persistState, priceDriftMessage, price, pct })
  const recheckExecution = createExecRecheck({
    validateOrder,
    settings,
    dailyCount,
    dailyNotionalToday,
    hashNonce,
    poolLabelFor,
    marketOf,
    sessionState,
    sessionNow,
    currencyOfSymbol,
    recentOrders,
    now: Date.now,
  })

  function validatePreparedExecution({ pending, ticketId, confirm, venue, pricing, drift = enforceDrift }) {
    const { brokerVenue, liveLike, shadowBroker, enforceLimits } = venue
    const { quote, allowance, riskReducing, snapshotPrice, livePrice, hasSnapshot, hasLive } = pricing
    return recheckExecution({ pending, ticketId, confirm, brokerVenue, liveLike, quote, allowance, riskReducing, shadowBroker,
      enforceLimits, afterLive: () => drift({ ticketId, hasSnapshot, hasLive, snapshotPrice, livePrice,
        maxPriceDriftPct: settings.maxPriceDriftPct, symbol: pending.fields.symbol }) })
  }

  const preBurn = createExecPregate({ pipelineById, pipelineLabel, pipelineCheck, effectiveMode, pipelines })

  const { burnTicket, executionMeta } = createExecBurn({ consumeTicket, burnJournal, persistState, tierOf })



  const runPaperExecution = createExecPaper({
    placePaper,
    releaseTicket,
    persistState,
    burnJournal,
    audit,
    auditFile,
    rememberOrder,
    describeOrder,
  })

  const runLiveExecution = createExecLive({
    bumpDaily,
    bumpPipelineDaily,
    unbumpDaily,
    unbumpPipelineDaily,
    placeLive,
    isUnknownSubmitOutcome,
    onUnknown: () => { reconcileNow('unknown-submit').catch(() => {}) },
    markTicketUnconfirmed,
    releaseTicket,
    persistState,
    burnJournal,
    audit,
    auditFile,
    rememberOrder,
    rememberLiveOrder,
    isPendingOrderStatus,
    describeOrder,
    price,
  })

  const snapshotFor = createProposalSnapshot({
    credentials,
    cliQuoteMap,
    quoteMap,
    fetchQuotes,
    publicQuoteMap,
    num,
    now: () => Date.now(),
    CLI_SOURCE,
    FEED_SOURCE,
  })

  const tools = [
    tool({
      name: 'lb_status',
      description: STATUS_DESCRIPTION,
      parameters: STATUS_PARAMETERS,
      output: TEXT_OUTPUT,
      async execute() {
        return statusHandler(mode)
      },
    }),

    tool({
      name: 'lb_observe',
      description: OBSERVE_DESCRIPTION,
      parameters: OBSERVE_PARAMETERS,
      output: TEXT_OUTPUT,
      async execute(args, context) {
        return observeHandler(args, context?.signal)
      },
    }),

    tool({
      name: 'lb_quote',
      description: QUOTE_DESCRIPTION,
      parameters: QUOTE_PARAMETERS,
      output: TEXT_OUTPUT,
      async execute(args) {
        return quoteHandler(args)
      },
    }),

    tool({
      name: 'lb_positions',
      description: POSITIONS_DESCRIPTION,
      parameters: POSITIONS_PARAMETERS,
      output: TEXT_OUTPUT,
      async execute(args) {
        return positionsHandler(args)
      },
    }),

    tool({
      name: 'lb_orders',
      description: ORDERS_DESCRIPTION,
      parameters: ORDERS_PARAMETERS,
      output: TEXT_OUTPUT,
      async execute(args) {
        return ordersHandler(args)
      },
    }),

    tool({
      name: 'lb_brief',
      description: BRIEF_DESCRIPTION,
      parameters: BRIEF_PARAMETERS,
      output: TEXT_OUTPUT,
      async execute(args) {
        return briefHandler(args)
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
      async execute(args, exec) {
        const operator = exec?.[operatorContext]
        const { role, fields } = normalizeProposalInput(args)

        // Pipeline first: it is the object every later cap is measured against.
        // A crew token resolves it; the pipeline argument can never override a token.
        const { pipeline, crewCheck } = resolveProposalTarget({
          role,
          pipelineId: args.pipeline,
          crewToken: args.crew,
          pipelines,
          crews,
          crewScope,
          pipelineById,
          pipelineLabel,
          POOL_LABEL,
        })

        teamPilot.assertProposal(pipeline.id,effectiveMode(),crewCheck.crew)
        const proposalFence=teamPilot.proposalCycle(pipeline.id)
        const requestKey = String(args.clientRequestId || '').trim()
        // A model can choose any string key, but cannot forge this private namespace.
        const localOperator = operator?.venue === 'local-paper' ? operator : null
        const idemKey = requestKey ? JSON.stringify(localOperator ? ['local-paper-panel', pipeline.id, requestKey] : [pipeline.id, requestKey]) : ''
        const idemFingerprint = JSON.stringify([
          role,
          pipeline.id,
          fields.symbol,
          fields.side,
          fields.quantity,
          fields.orderType,
          fields.price,
          String(args.thesis || ''),
          args.confidence ?? null, args.targetPrice ?? null, args.stopPrice ?? null,
          Array.isArray(args.evidenceIds) ? [...args.evidenceIds].map(String).sort() : null,
        ])
        if (idemKey) {
          const claim = idempotency.claim(idemKey, idemFingerprint)
          if (!claim.ok) throw new Error(`[${claim.code}] ${claim.message}`)
          if (claim.existing) {
            const prior = getTicket(claim.existing)
            if (prior && prior.pipeline === pipeline.id && (!claim.createdAt || prior.createdAt === claim.createdAt)) {
              if (localOperator && !localOperator.owns(prior)) {
                throw new Error('[IDEMPOTENCY_ORIGINAL_UNAVAILABLE] 原提案不属于当前面板会话，不自动开新票。')
              }
              teamPilot.assertTicket(pipeline.id,prior)
              operator?.proposed(prior)
              return [
                `重复请求：clientRequestId ${requestKey} 已创建提案 ${prior.id}，这次没有新开票。`,
                `原提案：${ticketSummary(prior)}`,
                `当前状态：${prior.status} ｜ 可行下一步：${ticketStateToken(prior).allowedNextActions.join('、') || '无'}`,
                '要下第二笔请换一个 clientRequestId。',
              ].join('\n')
            }
            throw new Error('[IDEMPOTENCY_ORIGINAL_UNAVAILABLE] 原提案已不在当前会话，请查询历史，不自动开新票。')
          }
        }

        const snapshot = await snapshotFor(fields.symbol)
        localOperator?.authorize()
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
        const proposalRef = gateMode === 'broker-paper' ? paperJournalRef((await paperCredentials())?.creds) : null
        if (gateMode !== effectiveMode()) throw new Error('[MODE_CHANGED] 账户模式已变更，请重新核对。')
        const gate = createProposalGate({
          reconcileGateRefusal,
          entryProtections: (symbol) => entryProtections(symbol, gateMode === 'live' ? 'broker' : 'local'),
          lockReason,
          splitRefusal,
          maxQuoteAgeMs: settings.maxQuoteAgeMs,
        })({
          fields,
          riskReducing,
          directive,
          reconcileGate: gateMode !== 'broker-paper' || (proposalRef && proposalRef === reconciledPaperRef)
            ? reconcileGate : initialReconcileGate(bootId),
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
          const shadow = await proposalShadow({
            resolved: info.resolved,
            mode,
            minConfidence: settings.minConfidence,
            fallbackConfidence: args.confidence,
            paperCredentials,
          })
          if (!shadow) throw new Error(`[${info.resolved.code}] ${info.resolved.message}`)
          book = shadow.book
          shadowNote = shadow.note
        }
        const { effectiveConfidence, effectiveCap, plan, sizing, sizingEquity } = computeProposalSizing({
          resolved: info.resolved,
          agg: info.agg,
          args,
          order: check.order,
          snapshot,
          settings,
          allowance,
          currency,
          mode,
          num,
          proposalTradePlan,
          sizingCheck,
        })

        operator?.authorize()
        const { ticket } = createProposalTicket({
          createTicket: localOperator ? fields => {
            const created = createTicket(fields)
            localOperator.mark(created)
            return created
          } : createTicket,
          rememberOrder,
          audit,
          auditFile,
          settings,
          role,
          pipeline,
          order: check.order,
          thesis: args.thesis,
          snapshot,
          confidence: {
            claimed: Number(args.confidence),
            effective: effectiveConfidence,
            cap: effectiveCap,
            clamped: info.resolved.clamped === true,
          },
          evidenceIds: args.evidenceIds,
          book,
          evidenceSnapshot: info.snapshot,
          mode,
          sizing,
          plan,
          crewCheck,
        })
        teamPilot.bindTicket(pipeline.id,proposalFence,ticket)
        operator?.proposed(ticket)
        if (idemKey) idempotency.remember(idemKey, { ticketId: ticket.id, fingerprint: idemFingerprint, createdAt: ticket.createdAt })
        return proposalResponse({
          ticket,
          ticketSummary,
          snapshot,
          price,
          ts,
          FEED_SOURCE,
          CLI_SOURCE,
          poolLabelFor,
          role,
          allowance,
          money,
          pipelineLabel,
          pipeline,
          describeDirection,
          capsText,
          pipeCheck,
          crewCheck,
          confidenceLines,
          info,
          fields,
          sizingLines,
          plan,
          sizing,
          sizingEquity,
          currency,
          shadowNote,
          book,
          effectiveMode,
          directive,
          args,
          ticketStateToken,
        })
      },
    }),

    tool({
      name: 'lb_review',
      description: REVIEW_DESCRIPTION,
      parameters: REVIEW_PARAMETERS,
      output: TEXT_OUTPUT,
      execute: ((review) => async (args, exec) => {
        requireLocalTicketOperator(getTicket(String(args.ticketId || '').trim()), exec)
        return review(args, exec)
      })(createReviewTool({
        assertOperator: exec => exec?.[operatorContext]?.authorize(),
        getTicket,
        pipelineById,
        pipelines,
        crewScope,
        crews,
        poolAllowance,
        effectiveMode,
        assertPoolAllowance,
        assertExposureRoom,
        currencyOfSymbol,
        paperCredentials,
        brokerPaperHeldQty,
        liveHeldQty,
        reviewTicket,
        settings,
        dailyCount,
        dailyNotionalToday,
        poolLabelFor,
        reducesRisk,
        limitsEnforced,
        sessionState,
        marketOf,
        sessionNow,
        audit,
        auditFile,
        persistState,
        formatConfidence,
        ticketSummary,
        ts,
        ticketStateToken,
        recentOrders,
      })),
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
        requireLocalTicketOperator(pending, exec)
        const priorOrder = (persisted.liveOrders || []).find((row) => row && row.ticketId === ticketId)
        const blocked = ticketBlockMessage({
          ticketId,
          pending,
          priorOrderId: priorOrder?.orderId || null,
          burnedAt: burnJournal.get(ticketId),
        })
        if (blocked) throw new Error(blocked)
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

        const pilotSpec = teamPilot.assertProposal(pending.pipeline,effectiveMode(),crewCheck.crew)
        teamPilot.assertTicket(pending.pipeline,pending)
        // Venue + credentials, decided once. See lib/exec-venue.js for the matrix.
        exec?.[operatorContext]?.authorize()
        const operator = exec?.[operatorContext]
        const brokerPaperOperator = operator?.venue === 'broker-paper'
        const venue = await resolveExecVenue(pending, { brokerPaperOperator })
        const { mode, shadow, shadowBroker, brokerVenue, liveLike, creds, brokerPaperResolved } = venue
        if (brokerPaperOperator) {
          if (mode !== 'broker-paper' || !brokerVenue || !liveLike || shadow || shadowBroker ||
            tokenAudience(creds).kind !== 'paper' || paperAccountKey(creds) !== operator.account) {
            throw uiError(409, 'PAPER_ACCOUNT_CHANGED', '票据不属于当前的长桥模拟账户。')
          }
          operator.authorize()
        } else if (operator && (mode !== 'paper' || liveLike || brokerVenue || shadow)) {
          throw uiError(409, 'TEAM_PAPER_ONLY', '面板操作仅限本地模拟盘。')
        }

        const ctx = await prepareExecution({
          pending,
          mode,
          liveLike,
          brokerVenue,
          brokerPaperResolved,
          creds,
          ticketId,
          pilotMaxMarketDataAgeMs: pilotSpec?.maxMarketDataAgeMs,
        })
        const { quote, riskReducing } = ctx
        if (liveLike && exec?.signal?.aborted) throw new Error('调用已取消，未提交订单。')
        validatePreparedExecution({ pending, ticketId, confirm: args.confirm, venue, pricing: ctx })

        // The review snapshot can be minutes old: protections may have opened
        // or reconcile may have lost an order in the meantime. Re-check the two
        // dynamic gates immediately before burning, and before the last chance
        // to refuse without consuming the ticket.
        const dynamic = execDynamicRefusal({
          riskReducing,
          locks: entryProtections(pending.fields.symbol, liveLike ? 'broker' : 'local'),
          lockReason,
          reconcileChecked: !liveLike || (Boolean(reconcileGate.checked) &&
            (mode !== 'broker-paper' || Boolean(reconciledPaperRef && reconciledPaperRef === paperJournalRef(creds)))),
          reconcileUnknown: liveLike ? reconcileGate.unknown : 0,
          reconcileThreshold: settings.reconcileUnknownThreshold,
          mode,
        })
        if (dynamic) throw new Error(dynamic.message)

        const originalCrewId = crewCheck.crew?.id || null
        const originalToken = String(args.crew || '').trim()
        const assertAuthorized = () => {
          exec?.[operatorContext]?.authorize()
          const pipeline = pending.pipeline ? pipelineById(pipelines, pending.pipeline) : null
          if (pending.pipeline && (!pipeline || pipeline.enabled === false)) {
            throw Object.assign(new Error('[PIPELINE_DISABLED] 管线已失效。'), { definitive: true })
          }
          const current = crewScope(crews, { token: originalToken, pipeline: pending.pipeline,
            crewRequired: Boolean(pipeline?.crewRequired) })
          if (!current.ok || (current.crew?.id || null) !== originalCrewId || effectiveMode() !== mode || exec?.signal?.aborted) {
            throw Object.assign(new Error('[AUTH_CHANGED] 团队授权、交易模式或调用状态已变化；未提交订单。'), { definitive: true })
          }
        }
        assertAuthorized()
        teamPilot.assertTicket(pending.pipeline,pending)
        preBurn({ pending, ticketId, quote, liveLike, riskReducing, mode })

        const order = burnTicket(ticketId)
        const meta = executionMeta({ ticketId, pending, shadow, brokerVenue })
        meta.assertAuthorized = assertAuthorized
        if (brokerPaperOperator) {
          meta.brokerPaperOperator = true
          meta.brokerPaperEpoch = operator.epoch
          meta.commitPaperSubmit = operator.commitSubmit
        }
        if (teamPilot.has(pending.pipeline)) meta.pilotTicket = pending

        if (mode === 'paper' || shadow) {
          return runPaperExecution({ order, quote, pending, meta, ticketId, mode, shadow })
        }

        return runLiveExecution({
          creds,
          order,
          remark: args.remark,
          meta,
          ticketId,
          pending,
          mode,
          brokerVenue,
          shadowBroker,
        })
      },
    }),

    tool({
      name: 'lb_pipeline',
      description: PIPELINE_DESCRIPTION,
      parameters: PIPELINE_PARAMETERS,
      output: TEXT_OUTPUT,
      execute: pipelineTool,
    }),

    tool({
      name: 'lb_pools',
      description: POOLS_DESCRIPTION,
      parameters: {},
      output: TEXT_OUTPUT,
      async execute() {
        return poolsTool()
      },
    }),

    tool({
      name: 'lb_performance',
      description: PERFORMANCE_DESCRIPTION,
      parameters: PERFORMANCE_PARAMETERS,
      output: TEXT_OUTPUT,
      async execute(args) {
        return performanceHandler(args)
      },
    }),

    tool({
      name: 'lb_allocate',
      description: allocateDescription({ minConfidence: MIN_CONFIDENCE, targetConfidence: TARGET_CONFIDENCE }),
      parameters: allocateParameters({ minConfidence: MIN_CONFIDENCE }),
      output: TEXT_OUTPUT,
      execute: allocateTool,
    }),

    tool({
      name: 'lb_crew',
      description: CREW_DESCRIPTION,
      parameters: CREW_PARAMETERS,
      output: TEXT_OUTPUT,
      execute: crewTool,
    }),

    tool({
      name: 'lb_evidence',
      description: EVIDENCE_DESCRIPTION,
      parameters: EVIDENCE_PARAMETERS,
      output: TEXT_OUTPUT,
      execute: evidenceTool,
    }),

    tool({
      name: 'lb_forecast',
      description: FORECAST_DESCRIPTION,
      parameters: FORECAST_PARAMETERS,
      output: TEXT_OUTPUT,
      execute: forecastTool,
    }),

    tool({
      name: 'lb_outlook',
      description: OUTLOOK_DESCRIPTION,
      parameters: OUTLOOK_PARAMETERS,
      output: TEXT_OUTPUT,
      execute: outlookTool,
    }),

    tool({
      name: 'lb_learn',
      description: LEARN_DESCRIPTION,
      parameters: LEARN_PARAMETERS,
      output: TEXT_OUTPUT,
      execute: learnTool,
    }),

    tool({
      name: 'lb_vault_seal',
      description: VAULT_SEAL_DESCRIPTION,
      parameters: VAULT_SEAL_PARAMETERS,
      output: TEXT_OUTPUT,
      execute: createVaultSeal({
        settings,
        auditFile,
        audit,
        vault: {
          isAvailable: isVaultAvailable,
          readPlainCredentials,
          sealCredentials,
          quarantinePlainFile,
        },
      }),
    }),

    tool({
      name: 'lb_cancel_order',
      description: CANCEL_ORDER_DESCRIPTION,
      parameters: CANCEL_ORDER_PARAMETERS,
      output: TEXT_OUTPUT,
      execute: createCancelOrder({
        paperOnly,
        modeOf: effectiveMode,
        paperOnlyRefusal,
        crewByExactToken,
        confirmPhraseMatches,
        humanOnly,
        crews,
        persisted,
        liveIntentFor,
        isOurLiveOrder,
        brokerPaperAccount,
        contexts,
        requireCredentials,
        withTimeout,
        quoteTimeoutMs: settings.quoteTimeoutMs,
        audit,
        auditFile,
        auditStrict,
        explainError,
        paper,
        cancelShape,
        releaseUnfilledNotional,
        unbumpDaily,
        unbumpPipelineDaily,
        persistState,
      }),
    }),

    tool({
      name: 'lb_paper_reset',
      description: PAPER_RESET_DESCRIPTION,
      parameters: PAPER_RESET_PARAMETERS,
      output: TEXT_OUTPUT,
      execute: createPaperReset({
        modeOf: effectiveMode,
        managed: () => teamPilot.enabled,
        crews,
        expireOpenTickets,
        paper,
        persisted,
        recentOrders,
        persistState,
        saveOrThrow,
        audit,
        auditFile,
        money,
        NL,
      }),
    }),

    tool({
      name: 'lb_corporate_action',
      description: CORPORATE_ACTION_DESCRIPTION,
      parameters: CORPORATE_ACTION_PARAMETERS,
      output: TEXT_OUTPUT,
      execute: createCorporateAction({
        modeOf: effectiveMode,
        paper,
        pipelineCrew,
        audit,
        auditFile,
        NL,
      }),
    }),

    tool({
      name: 'lb_guard',
      description: GUARD_DESCRIPTION,
      parameters: GUARD_PARAMETERS,
      output: TEXT_OUTPUT,
      execute: guardTool,
    }),

    tool({
      name: 'lb_rebalance',
      description: REBALANCE_DESCRIPTION,
      parameters: REBALANCE_PARAMETERS,
      output: TEXT_OUTPUT,
      execute: rebalanceTool,
    }),

    tool({
      name: 'lb_backtest',
      description: BACKTEST_DESCRIPTION,
      parameters: BACKTEST_PARAMETERS,
      output: TEXT_OUTPUT,
      execute: backtestTool,
    }),
  ]

  ctx.effect(() => {
    // Exposure filtering happens before registration: a hidden tool must not
    // appear in the model's tool list at all.
    const registered = tools.filter((definition) => visibleTools.has(definition.name))
    const agentTool = ({ parameters, ...definition }) => tool({ ...definition,
      parameters: Object.fromEntries(Object.entries(parameters.properties).map(([name, schema]) =>
        [name, { ...schema, ...(parameters.required?.includes(name) ? { required: true } : {}) }])),
    })
    if (settings.allowAgentKnowledgeReview) registered.push(agentTool({ name: 'lb_knowledge_send_for_review', description: 'Send a knowledge candidate for operator review, independent of trading mode. Never publishes, grants permissions, or trades.',
      parameters: { type: 'object', properties: { source: { type: 'string', description: 'Annotated knowledge with @title, @effect and @if lines; @symbol is optional.' } }, required: ['source'] },
      output: TEXT_OUTPUT, execute: submitSharedKnowledge }))
    if (pairingEnabled) {
      const tool = agentTool
      registered.push(
      tool({ ...createAgentPaperPairingTool({ bindings: agentPaperBindings, scopeIsAvailable: pairingAvailable, epoch: () => modeEpoch, paperCredentials }), output: TEXT_OUTPUT }),
      tool({ name: 'lb_agent_paper_request_management', description: 'Ask the operator to disable the bound simulation pipeline or close its team; never applies changes.',
        parameters: { type: 'object', properties: { pipeline: { type: 'string' }, operation: { type: 'string', enum: ['pause-pipeline', 'close-team'] } }, required: ['pipeline', 'operation'], additionalProperties: false },
        output: TEXT_OUTPUT, execute: agentPaperRequestManagement }),
      tool({ name: 'lb_agent_paper_quote_health', description: 'Read exchange quote freshness for one bound broker simulation symbol. Never creates a ticket or order.',
        parameters: { type: 'object', properties: { pipeline: { type: 'string' }, symbol: { type: 'string' } }, required: ['pipeline', 'symbol'], additionalProperties: false },
        output: TEXT_OUTPUT, execute: agentPaperQuoteHealth }),
      tool({ name: 'lb_agent_paper_knowledge', description: 'Read, distill, save candidate knowledge or run a simulated preview in the bound pipeline. Requires independent knowledge permission. Cannot publish, withdraw or trade.',
        parameters: { type: 'object', properties: { pipeline: { type: 'string' }, operation: { type: 'string', enum: ['list', 'references', 'distill', 'draft', 'preview', 'send-for-review'] }, payload: { type: 'string', description: 'JSON object: source for distill; card and optional id for draft; symbol and facts for preview.' } }, required: ['pipeline', 'operation'], additionalProperties: false },
        output: TEXT_OUTPUT, execute: async (input, context) => JSON.stringify(await agentPaperKnowledge(input, context)) }),
      tool({ name: 'lb_agent_paper_scope', description: 'Inspect the currently bound simulation pipeline and team status, without credentials.',
        parameters: { type: 'object', properties: { pipeline: { type: 'string' } }, required: ['pipeline'], additionalProperties: false },
        output: TEXT_OUTPUT, execute: agentPaperInspect }),
      tool({ name: 'lb_agent_paper_evidence_add', description: 'Register one public evidence URL for the bound simulation pipeline, with operator-granted evidence permission.',
        parameters: { type: 'object', properties: Object.fromEntries(['pipeline', 'symbol', 'url', 'title', 'publishedAt'].map(key => [key, { type: 'string' }])),
          required: ['pipeline', 'symbol', 'url', 'title', 'publishedAt'], additionalProperties: false },
        output: TEXT_OUTPUT, execute: agentPaperEvidence }),
      tool({ name: 'lb_agent_paper_review', description: 'Review one own broker simulation ticket under a scoped direct grant. Never submit.',
        parameters: { type: 'object', properties: { pipeline: { type: 'string' }, ticketId: { type: 'string' } }, required: ['pipeline', 'ticketId'], additionalProperties: false },
        output: TEXT_OUTPUT, execute: agentPaperReview }),
      tool({ name: 'lb_agent_paper_preflight', description: 'Check an already-approved ticket in the bound simulation pipeline. Never submit or authorize an order.',
        parameters: { type: 'object', properties: { pipeline: { type: 'string' }, ticketId: { type: 'string' } }, required: ['pipeline', 'ticketId'], additionalProperties: false },
        output: TEXT_OUTPUT, execute: agentPaperPreflight }),
      tool({ name: 'lb_agent_paper_propose', description: 'Create an unapproved broker simulation limit ticket under an operator-granted proposal permission. Never submit.',
        parameters: { type: 'object', properties: { pipeline: { type: 'string' }, symbol: { type: 'string' }, side: { enum: ['buy', 'sell'], type: 'string' }, quantity: { type: 'integer' }, price: { type: 'number' },
          thesis: { type: 'string' }, confidence: { type: 'number' }, evidenceIds: { type: 'array', items: { type: 'string' } }, clientRequestId: { type: 'string' } },
          required: ['pipeline', 'symbol', 'side', 'quantity', 'price', 'thesis', 'confidence', 'clientRequestId'], additionalProperties: false },
        output: TEXT_OUTPUT, execute: agentPaperPropose }),
      tool({ name: 'lb_agent_paper_request_submit', description: 'Request an operator decision about an approved simulation ticket. This tool cannot authorize or submit.',
        parameters: { type: 'object', properties: { pipeline: { type: 'string' }, ticketId: { type: 'string' } }, required: ['pipeline', 'ticketId'], additionalProperties: false },
        output: TEXT_OUTPUT, execute: agentPaperRequestSubmit }),
      tool({ name: 'lb_agent_paper_execute_submit', description: 'Submit exactly one approved broker simulation ticket using a fresh explicit operator authorization. Never retry an uncertain result.',
        parameters: { type: 'object', properties: { pipeline: { type: 'string' }, ticketId: { type: 'string' } }, required: ['pipeline', 'ticketId'], additionalProperties: false },
        output: TEXT_OUTPUT, execute: agentPaperExecuteSubmit }),
      ...[false, true].map(execute => tool({ name: execute ? 'lb_agent_paper_execute_cancel' : 'lb_agent_paper_request_cancel',
        description: execute ? 'Cancel one owned simulation order with an explicit operator authorization. Do not retry uncertain cancellations.' : 'Request confirmation to cancel one owned simulation order without canceling it.',
        parameters: { type: 'object', properties: { pipeline: { type: 'string' }, orderId: { type: 'string' } }, required: ['pipeline', 'orderId'], additionalProperties: false },
        output: TEXT_OUTPUT, execute: (input, context) => agentPaperCancel(input, context, execute) })),
      ...[false, true].map(execute => tool({ name: execute ? 'lb_agent_paper_execute_replace' : 'lb_agent_paper_request_replace',
        description: execute ? 'Apply one explicitly authorized native price change on an unfilled simulation order; never retry an uncertain result.' : 'Request operator approval for one simulation order price change. Does not modify the order.',
        parameters: { type: 'object', properties: { pipeline: { type: 'string' }, orderId: { type: 'string' }, price: { type: 'number' } }, required: ['pipeline', 'orderId', 'price'], additionalProperties: false },
        output: TEXT_OUTPUT, execute: (input, context) => agentPaperCancel(input, context, execute, 'replace') })),
      )
    }
    // Web-only navigation follows the status tool's exposure. In particular,
    // custom groups without market access and headless hosts gain no tools.
    if (typeof webServer?.register === 'function' && visibleTools.has('lb_status')) {
      registered.push(panelHandoff.forTools(registered))
    }
    const disposers = registered.map((definition) => ctx.tools.register(definition))
    return () => {
      panelHandoff.dispose()
      for (const dispose of disposers.reverse()) {
        try {
          dispose?.()
        } catch {
          // A failing disposer must not block the others.
        }
      }
    }
  }, 'longbridge-trader: tools')

  // Opt-in research only. The Host service is not exposed to HTTP or model tools.
  const researchTimer = bindTimedResearchHost(ctx, { rawPlan: config?.timedResearch, researchRuntime: config?.researchRuntime, paperOnly: settings.paperOnly,
    effectiveMode, dbPath: `${teamExpandHome(stateFile)}.research-claims.sqlite`, getDrafts: getResearchDrafts,
    readTape: visibleTools.has('lb_brief') && visibleTools.has('lb_observe') ? researchTape : undefined })

  // Startup reconcile is best-effort: a slow or dead broker must not delay the
  // plugin loading, and a failed attempt is recorded on the gate instead of
  // being thrown into the host.
  ctx.effect(() => {
    const timer = setTimeout(() => {
      reconcileNow('startup').catch(() => {})
    }, 0)
    return () => clearTimeout(timer)
  }, 'longbridge-trader: startup reconcile')
}
