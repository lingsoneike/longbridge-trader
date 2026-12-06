// Plugin configuration normalization.
//
// Keep this module free of runtime state and service dependencies: it is the
// first piece extracted from the old `apply()` closure, and the refactor plan
// requires config to be testable in isolation.

import { MIN_CONFIDENCE, TARGET_CONFIDENCE } from './constants.js'
import { normalizeFx } from './fx.js'
import { normalizeWatchdog } from './watchdog.js'
import { normalizeProtections } from './protections.js'
import { resolveToolExposure } from './tool-catalog.js'

/** A real number, or null for null/''/false/NaN (Number('') is 0). */
export function realNumber(value) {
  if (value === null || value === undefined || value === false) return null
  if (typeof value === 'string' && !value.trim()) return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

export function clampNumber(value, fallback, { min = -Infinity, max = Infinity } = {}) {
  const n = realNumber(value)
  if (n === null) return fallback
  return Math.min(max, Math.max(min, n))
}

/** Accept either 100000 or { HKD: 100000, USD: 20000 }; zero means "block". */
export function limitSetting(value, fallback) {
  if (value && typeof value === 'object') {
    const out = {}
    for (const [currency, amount] of Object.entries(value)) {
      const n = realNumber(amount)
      if (n !== null && n >= 0) out[String(currency).toUpperCase()] = n
    }
    return Object.keys(out).length ? out : fallback
  }
  const n = realNumber(value)
  return n !== null && n >= 0 ? n : fallback
}

/** Seed cash: a number (HKD) or a per-currency object. Only positive values. */
export function initialCashSetting(value, fallback = 1000000) {
  if (value && typeof value === 'object') {
    const out = {}
    for (const [currency, amount] of Object.entries(value)) {
      const n = realNumber(amount)
      if (n !== null && n > 0) out[String(currency).toUpperCase()] = n
    }
    return Object.keys(out).length ? out : fallback
  }
  const n = realNumber(value)
  return n !== null && n > 0 ? n : fallback
}

/** Same shape as limitSetting, but for integer order counts. */
export function countSetting(value, fallback) {
  if (value && typeof value === 'object') {
    const out = {}
    for (const [currency, amount] of Object.entries(value)) {
      const n = realNumber(amount)
      if (n !== null && n >= 0 && Number.isInteger(n)) out[String(currency).toUpperCase()] = n
    }
    return Object.keys(out).length ? out : fallback
  }
  const n = realNumber(value)
  return n !== null && n >= 0 && Number.isInteger(n) ? n : fallback
}

export function normalizeHolidays(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out = {}
  for (const [market, days] of Object.entries(value)) {
    if (!Array.isArray(days)) continue
    out[String(market).toUpperCase()] = days.map(String)
  }
  return out
}

export function normalizeConfig(config) {
  const raw = config || {}
  // Fail closed: only exact strings enable a broker venue. A typo stays on the
  // local paper ledger. broker-paper uses the Longbridge paper account.
  // Legacy runMode/debug keys are intentionally ignored: the state machine has
  // exactly three states, and none of them is a debug override.
  const mode = raw.mode === 'live'
    ? 'live'
    : raw.mode === 'broker-paper'
      ? 'broker-paper'
      : 'paper'
  // Which tools get registered at all. `read-only` is the safe fallback for a
  // mistyped exposure value, and `custom` is driven by the per-group toolsets.
  const exposure = resolveToolExposure(raw.toolExposure, raw.toolsets)
  return {
    mode,
    toolExposure: exposure.exposure,
    toolsets: exposure.toolsets,
    toolExposureWarning: exposure.warning,
    // Test-only clock for market-session checks; ignored in normal use.
    testNow: Number.isFinite(Number(raw.testNow)) && Number(raw.testNow) > 0 ? Number(raw.testNow) : null,
    // A paper-only install locks live trading. The environment form
    // is evaluated in index.js because config normalization stays pure: it can
    // only ever widen the restriction, never lift it.
    paperOnly: raw.paperOnly === true,
    // Opt in to account reads without lifting the broker-write lock.
    allowBrokerPaperReadOnly: raw.allowBrokerPaperReadOnly === true,
    allowBrokerPaperOrders: raw.allowBrokerPaperOrders === true,
    allowAgentKnowledgeReview: raw.allowAgentKnowledgeReview === true,
    allowAgentPaperPairing: raw.allowAgentPaperPairing === true,
    // A limit is one number for every currency, or an object keyed by currency.
    // One number meaning "100000" across HKD/USD/CNH is a 7.8x looser USD cap.
    maxOrderNotional: limitSetting(raw.maxOrderNotional, 100000),
    // Per-currency daily order counts are supported by the risk gate; Number({...})
    // is NaN, which used to silently replace a whole table with 10.
    maxDailyOrders: countSetting(raw.maxDailyOrders, 10),
    maxDailyNotional: limitSetting(raw.maxDailyNotional, 300000),
    allowedMarkets:
      Array.isArray(raw.allowedMarkets) && raw.allowedMarkets.length ? raw.allowedMarkets : ['HK', 'US'],
    credentialsFile: raw.credentialsFile || '',
    // Optional second credential file for the Longbridge paper account. Without
    // it, low-confidence live proposals fall back to the local paper ledger.
    paperCredentialsFile: raw.paperCredentialsFile || '',
    auditFile: raw.auditFile || '',
    paperFile: raw.paperFile || '',
    poolsFile: raw.poolsFile || '',
    evidenceFile: raw.evidenceFile || '',
    forecastsFile: raw.forecastsFile || '',
    // Pipelines live in their own file: a corrupt list cannot take tickets with it.
    pipelinesFile: raw.pipelinesFile || '',
    crewsFile: raw.crewsFile || '',
    // Calibration: samples + the fitted evidence model, restart-safe.
    learningFile: raw.learningFile || '',
    paperInitialCash: initialCashSetting(raw.paperInitialCash, 1000000),
    quoteTimeoutMs: Number(raw.quoteTimeoutMs) > 0 ? Number(raw.quoteTimeoutMs) : 15000,
    maxPriceDriftPct: clampNumber(raw.maxPriceDriftPct, 0.05, { min: 0.0001, max: 1 }),
    maxQuoteAgeMs: Number(raw.maxQuoteAgeMs) > 0 ? Number(raw.maxQuoteAgeMs) : 120000,
    // Startup reconcile gate: zero unresolved intents is the only value that lets
    // new opening proposals through after a restart in a broker mode.
    reconcileUnknownThreshold:
      Number(raw.reconcileUnknownThreshold) >= 0 ? Math.floor(Number(raw.reconcileUnknownThreshold)) : 0,
    minConfidence: clampNumber(raw.minConfidence, MIN_CONFIDENCE, { min: 0.01, max: 1 }),
    targetConfidence: clampNumber(raw.targetConfidence, TARGET_CONFIDENCE, { min: 0.01, max: 1 }),
    // Public quote fallback: reads only, used when Longbridge credentials are absent.
    publicQuotes: raw.publicQuotes === false ? false : true,
    // Fetch and check every evidence URL before it can lift a confidence cap.
    // Turning it off halves every score and skips the cap: only for offline runs.
    verifyEvidence: raw.verifyEvidence !== false,
    // Persistence: tickets, signing key and daily counters survive a restart.
    stateFile: raw.stateFile || '',
    backtestFile: raw.backtestFile || '',
    // Longbridge CLI bridge (OAuth login on this machine).
    cliPath: typeof raw.cliPath === 'string' ? raw.cliPath : '',
    useCli: raw.useCli === false ? false : true,
    // Guard / rebalance thresholds.
    minDriftPct: clampNumber(raw.minDriftPct, 0.05, { min: 0.0001, max: 1 }),
    // A blank string / null used to become 0, and 0 means "stop disabled". Only a
    // real negative number is a stop; anything else keeps the default.
    stopLossPct: realNumber(raw.stopLossPct) !== null && Number(raw.stopLossPct) < 0 ? Number(raw.stopLossPct) : -0.08,
    takeProfitPct: realNumber(raw.takeProfitPct) !== null && Number(raw.takeProfitPct) > 0 ? Number(raw.takeProfitPct) : 0.2,
    maxHoldDays: realNumber(raw.maxHoldDays) !== null && Number(raw.maxHoldDays) >= 0 ? Number(raw.maxHoldDays) : 0,
    // Paper realism: slippage in basis points, resting-order lifetime, and whether
    // the ledger may open shorts (margin = 50% of notional).
    slippageBps: realNumber(raw.slippageBps) !== null && Number(raw.slippageBps) >= 0 ? Number(raw.slippageBps) : 5,
    // Fill realism: share of traded volume one order may take, and whether an
    // exact touch of the limit fills (default: no, you are behind the queue).
    participationRate: clampNumber(raw.participationRate, 0.05, { min: 0, max: 1 }),
    fillOnTouch: raw.fillOnTouch === true,
    orderTtlMs: Number(raw.orderTtlMs) > 0 ? Number(raw.orderTtlMs) : 8 * 3600_000,
    allowShort: raw.allowShort === true,
    shortMarginRatio: Number(raw.shortMarginRatio) > 0 ? Number(raw.shortMarginRatio) : 0.5,
    // Allow a ticket to be placed outside a session (default: refuse).
    allowOffHoursOrders: raw.allowOffHoursOrders === true,
    // Per-market holiday list: { HK: ['2026-12-25'], US: [...] }.
    // Market keys are lowercased by the calendar lookup, so `{hk: [...]}` must not
    // be silently ignored while `{HK: [...]}` works.
    marketHolidays: normalizeHolidays(raw.marketHolidays),
    // Per-market lot table when the quote does not carry lotSize.
    boardLots: raw.boardLots && typeof raw.boardLots === 'object' ? raw.boardLots : {},
    // Standing risk watchdog: background guard pass that does not need the panel.
    // Entry locks evaluated at proposal time; default off so behaviour does not
    // change until an operator turns a rule on.
    watchdog: { ...normalizeWatchdog(raw.watchdog), protections: normalizeProtections(raw.watchdog?.protections) },
    // FX translation for pool budgets: { base: 'HKD', rates: { USD: 7.8 } }.
    // Without it the builtin static table is used and labelled as such.
    fx: normalizeFx(raw.fx),
    // Window for the performance card; the tools take their own `days`.
    perfWindowDays: Math.round(clampNumber(raw.perfWindowDays, 90, { min: 1, max: 3650 })),
    // 'warn' (default) reports broker-side exposure against the pool budget;
    // 'block' also refuses new buys once the account is already over it.
    brokerExposureGate: raw.brokerExposureGate === 'block' ? 'block' : 'warn',
    // Ticket lifetimes: a proposal may sit for a while, but an approved ticket
    // must be executed quickly because its price snapshot goes stale.
    proposalTtlMs: Math.round(clampNumber(raw.proposalTtlMs, 10 * 60_000, { min: 30_000, max: 86_400_000 })),
    approvalTtlMs: Math.round(clampNumber(raw.approvalTtlMs, 5 * 60_000, { min: 30_000, max: 3_600_000 })),
  }
}
