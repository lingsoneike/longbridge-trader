// Crash-safe state: per-currency order quotas and short-lived ticket metadata.
//
// Without this a restart would reset the daily order cap — which is exactly how
// a stopped loop turns into double exposure. Tickets intentionally do NOT
// survive a restart: their confirmation codes live only in process memory, and
// persisting the signing key would let anyone who can write state.json forge an
// approved ticket.
//
// Quotas are per currency and reset on the *exchange's* trading day, not the
// local calendar day. A single mixed-currency counter compared HKD 100k against
// USD 100k, and resetting at local midnight gave the US session a second quota
// in the middle of its own trading day.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expandHome } from './sdk.js'
import { defaultStateFile } from './format.js'
import { tradingDayKey } from './market.js'
import { exportKey, exportTickets, importTickets } from './tickets.js'

// Unique temp names: two concurrent saves in the same process must not share a tmp file.
let tmpCounter = 0

export const STATE_VERSION = 2
export const CURRENCIES = ['HKD', 'USD', 'CNH']

function emptyBucket(date) {
  return { date, count: 0, notional: 0 }
}

export function emptyState() {
  return {
    version: STATE_VERSION,
    key: null,
    keySealed: false,
    tickets: [],
    // { HKD: {date, count, notional}, USD: {...}, CNH: {...} }
    // Broker venue counters (live and broker paper share the broker account, so
    // they share a quota). Local paper keeps its own store: spending the sandbox
    // quota must never block a real order, and resetting the sandbox must never
    // refill a broker day.
    daily: { byCurrency: {} },
    paperDaily: { byCurrency: {} },
    // Per-pipeline daily counters: pipelines have their own order/notional caps,
    // and a restart must not refill them.
    pipelineDaily: { byPipeline: {} },
    paperPipelineDaily: { byPipeline: {} },
    // Live orders this plugin placed. lb_cancel_order checks this before touching the
    // broker: an order id the plugin has never seen is someone else's ticket.
    liveOrders: [],
    // Watchdog protections: entry locks that must survive a restart, the last
    // close per symbol for the cooldown rule, and a coarse equity curve used by
    // the drawdown rule (appended once per watchdog pass).
    protections: { active: [], lastCloseAt: {}, equityCurve: [] },
    mode: null,
    savedAt: null,
  }
}

/** Local calendar day. Kept for display; quotas use the exchange day instead. */
export function todayKey(now = Date.now()) {
  const d = new Date(now)
  const pad = (v) => String(v).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** The exchange trading day a currency's quota belongs to. */
export function tradingDay(currency, now = Date.now()) {
  return tradingDayKey(currency, now)
}

/** Counters for one venue: 'broker' (live + broker paper) or 'paper' (local). */
function dailyStore(state, venue) {
  if (venue === 'paper') {
    const store = (state.paperDaily ||= { byCurrency: {} })
    return store.byCurrency || (store.byCurrency = {})
  }
  const store = (state.daily ||= { byCurrency: {} })
  return store.byCurrency || (store.byCurrency = {})
}

/** Current quota bucket for one currency, rolled over when the exchange day changes. */
export function dailyOf(state, currency, now = Date.now(), venue = 'broker') {
  const code = String(currency || 'HKD').toUpperCase()
  const day = tradingDay(code, now)
  const byCurrency = dailyStore(state, venue)
  const bucket = byCurrency[code]
  if (!bucket || bucket.date !== day) {
    byCurrency[code] = emptyBucket(day)
    return byCurrency[code]
  }
  return bucket
}

export function bumpDaily(state, currency, { notional = 0, now = Date.now(), venue = 'broker' } = {}) {
  const bucket = dailyOf(state, currency, now, venue)
  bucket.count += 1
  if (Number.isFinite(Number(notional))) bucket.notional = (bucket.notional || 0) + Number(notional)
  return bucket
}

export function unbumpDaily(state, currency, { notional = 0, now = Date.now(), venue = 'broker' } = {}) {
  const bucket = dailyOf(state, currency, now, venue)
  bucket.count = Math.max(0, bucket.count - 1)
  if (Number.isFinite(Number(notional))) bucket.notional = Math.max(0, (bucket.notional || 0) - Number(notional))
  return bucket
}

function pipelineStore(state, venue) {
  if (venue === 'paper') {
    const store = (state.paperPipelineDaily ||= { byPipeline: {} })
    return store.byPipeline || (store.byPipeline = {})
  }
  const store = (state.pipelineDaily ||= { byPipeline: {} })
  return store.byPipeline || (store.byPipeline = {})
}

export function pipelineDailyOf(state, pipelineId, currency, now = Date.now(), venue = 'broker') {
  const id = String(pipelineId || '')
  const day = tradingDay(currency || 'HKD', now)
  const byPipeline = pipelineStore(state, venue)
  // The day boundary is per-currency (HK/US/CN sessions close at different
  // times), so a pipeline trading two markets reset its counters whenever the
  // currency changed mid-day. Track the currency alongside the date.
  const key = String(currency || 'HKD')
  const bucket = byPipeline[id]
  if (!bucket || bucket.date !== day || bucket.currency !== key) {
    byPipeline[id] = { ...emptyBucket(day), currency: key }
    return byPipeline[id]
  }
  return bucket
}

export function bumpPipelineDaily(state, pipelineId, currency, { notional = 0, now = Date.now(), venue = 'broker' } = {}) {
  const bucket = pipelineDailyOf(state, pipelineId, currency, now, venue)
  bucket.count += 1
  if (Number.isFinite(Number(notional))) bucket.notional = (bucket.notional || 0) + Number(notional)
  return bucket
}

export function unbumpPipelineDaily(state, pipelineId, currency, { notional = 0, now = Date.now(), venue = 'broker' } = {}) {
  const bucket = pipelineDailyOf(state, pipelineId, currency, now, venue)
  bucket.count = Math.max(0, bucket.count - 1)
  if (Number.isFinite(Number(notional))) bucket.notional = Math.max(0, (bucket.notional || 0) - Number(notional))
  return bucket
}

/** Protections are advisory locks: a malformed row is dropped, never expanded. */
function restoreProtections(state, raw, notes, now) {
  const saved = raw?.protections && typeof raw.protections === 'object' ? raw.protections : null
  if (!saved) return
  const active = Array.isArray(saved.active) ? saved.active : []
  let dropped = 0
  for (const lock of active) {
    const until = Number(lock?.until)
    if (!Number.isFinite(until)) {
      dropped += 1
      continue
    }
    if (until <= now) {
      dropped += 1
      continue
    }
    state.protections.active.push({
      scope: String(lock.scope || 'global'),
      code: String(lock.code || 'UNKNOWN'),
      reason: String(lock.reason || '保护策略'),
      since: Number(lock.since) || now,
      until,
    })
  }
  const closes = saved.lastCloseAt && typeof saved.lastCloseAt === 'object' ? saved.lastCloseAt : {}
  for (const [key, value] of Object.entries(closes)) {
    const at = Number(value)
    if (Number.isFinite(at) && at <= now) state.protections.lastCloseAt[String(key)] = at
  }
  const curve = Array.isArray(saved.equityCurve) ? saved.equityCurve : []
  for (const point of curve.slice(-500)) {
    const at = Number(point?.at)
    const equity = Number(point?.equity)
    if (Number.isFinite(at) && Number.isFinite(equity) && at <= now) state.protections.equityCurve.push({ at, equity })
  }
  if (dropped > 0) notes.push(`有 ${dropped} 条保护锁已过期或格式不完整，已忽略。`)
  if (active.length && state.protections.active.length !== active.length) {
    notes.push('部分保护锁已过期，未恢复。')
  }
}

/**
 * Restore the counters and the paper/live mode that live next to the ticket key.
 * This used to be inline at the end of loadState, so when the DPAPI key could not
 * be unsealed we returned early and silently dropped today's daily counters (a
 * restart then let the same day's quota be spent again).
 */
function restoreCounters(state, raw, notes, now) {
  if (!raw || typeof raw !== 'object') return
  if (raw.mode === 'live' || raw.mode === 'paper' || raw.mode === 'broker-paper') state.mode = raw.mode

  const daily = raw.daily && typeof raw.daily === 'object' ? raw.daily : null
  if (daily) {
    if (daily.byCurrency && typeof daily.byCurrency === 'object') {
      for (const currency of CURRENCIES) {
        const bucket = daily.byCurrency[currency]
        if (!bucket || typeof bucket !== 'object') continue
        const day = tradingDay(currency, now)
        if (String(bucket.date || '') !== day) continue
        state.daily.byCurrency[currency] = {
          date: day,
          count: Math.max(0, Math.round(Number(bucket.count) || 0)),
          notional: Math.max(0, Number(bucket.notional) || 0),
        }
      }
    } else if (daily.date !== undefined) {
      // v1 migration: one mixed-currency counter. It cannot be split after the
      // fact, so charge every currency with it rather than hand back a fresh
      // quota (refilling a spent cap is the failure this file exists to prevent).
      const legacyCount = Math.max(0, Math.round(Number(daily.count) || 0))
      const legacyNotional = Math.max(0, Number(daily.notional) || 0)
      if (legacyCount > 0) {
        const sameDay = CURRENCIES.some((currency) => tradingDay(currency, now) === String(daily.date))
        if (sameDay) {
          for (const currency of CURRENCIES) {
            state.daily.byCurrency[currency] = {
              date: tradingDay(currency, now),
              count: legacyCount,
              notional: legacyNotional,
            }
          }
          notes.push('旧版 state.json 的混合币种日计数已按最保守方式分摊到各币种（不会重置额度）。')
        } else {
          notes.push(`当日计数随新的一天重置（上次是 ${daily.date}）。`)
        }
      }
    }
  }

  // Local paper counters: our own sandbox, so a corrupt or foreign row can be
  // dropped without blessing a broker day. A changed trading day resets them.
  const paperDaily = raw.paperDaily && typeof raw.paperDaily === 'object' ? raw.paperDaily : null
  if (paperDaily?.byCurrency && typeof paperDaily.byCurrency === 'object') {
    for (const currency of CURRENCIES) {
      const bucket = paperDaily.byCurrency[currency]
      if (!bucket || typeof bucket !== 'object') continue
      const day = tradingDay(currency, now)
      if (String(bucket.date || '') !== day) continue
      state.paperDaily.byCurrency[currency] = {
        date: day,
        count: Math.max(0, Math.round(Number(bucket.count) || 0)),
        notional: Math.max(0, Number(bucket.notional) || 0),
      }
    }
  }

  const perPipeline = raw.pipelineDaily && typeof raw.pipelineDaily === 'object' ? raw.pipelineDaily : null
  if (perPipeline?.byPipeline && typeof perPipeline.byPipeline === 'object') {
    for (const [id, bucket] of Object.entries(perPipeline.byPipeline)) {
      if (!bucket || typeof bucket !== 'object') continue
      state.pipelineDaily.byPipeline[id] = {
        date: String(bucket.date || ''),
        count: Math.max(0, Math.round(Number(bucket.count) || 0)),
        notional: Math.max(0, Number(bucket.notional) || 0),
      }
    }
  }

  const paperPipeline = raw.paperPipelineDaily && typeof raw.paperPipelineDaily === 'object' ? raw.paperPipelineDaily : null
  if (paperPipeline?.byPipeline && typeof paperPipeline.byPipeline === 'object') {
    for (const [id, bucket] of Object.entries(paperPipeline.byPipeline)) {
      if (!bucket || typeof bucket !== 'object') continue
      state.paperPipelineDaily.byPipeline[id] = {
        date: String(bucket.date || ''),
        count: Math.max(0, Math.round(Number(bucket.count) || 0)),
        notional: Math.max(0, Number(bucket.notional) || 0),
      }
    }
  }
}

/** Live order memory: only these ids may be cancelled through lb_cancel_order.
 * Rows without an orderId are intents whose submit outcome is still unknown;
 * they must survive a restart so the order can be reconciled or cancelled. */
function restoreLiveOrders(state, raw, now = Date.now()) {
  const rows = Array.isArray(raw?.liveOrders) ? raw.liveOrders : []
  const cutoff = now - 30 * 86_400_000
  state.liveOrders = rows
    .filter(
      (row) =>
        row &&
        typeof row === 'object' &&
        ((typeof row.orderId === 'string' && row.orderId) ||
          (typeof row.clientRequestId === 'string' && row.clientRequestId)),
    )
    .filter((row) => {
      const at = new Date(row.updatedAt || row.at).getTime()
      return !Number.isFinite(at) || at >= cutoff
    })
    .slice(-500)
}

function restoreRecentOrders(state, raw, now = Date.now()) {
  const cutoff = now - 10 * 60 * 1000
  state.recentOrders = Array.isArray(raw?.recentOrders)
    ? raw.recentOrders
        .filter((row) => row && typeof row.fingerprint === 'string' && Number(row.at) >= cutoff)
        .slice(-200)
    : []
}

export function loadState(file, { now = Date.now() } = {}) {
  const target = expandHome(file) || defaultStateFile()
  const notes = []
  let raw = null
  let recovered = null
  try {
    if (existsSync(target)) raw = JSON.parse(readFileSync(target, 'utf8'))
  } catch {
    try {
      recovered = `${target}.corrupt-${Date.now()}`
      renameSync(target, recovered)
    } catch {
      recovered = null
    }
    notes.push('state.json 读不出来，已改名备份，票据与当日计数从零开始。')
  }
  if (!raw || typeof raw !== 'object') {
    // First run: record the key this process already uses, so the first save
    // persists a sealed copy instead of writing null and losing the key on restart.
    const fresh = emptyState()
    fresh.key = exportKey()
    return { state: fresh, notes, recovered }
  }
  if (raw.version !== STATE_VERSION) notes.push(`state.json 版本是 ${raw.version}，已按新结构迁移。`)

  const state = emptyState()
  state.savedAt = raw.savedAt || null

  // The ticket signing key is deliberately never persisted. Keeping it on disk
  // let anyone who could write state.json forge an "approved" ticket and its
  // confirmation code. Tickets are short-lived by design; after a restart the
  // old signatures cannot be checked, so importTickets drops them and the next
  // proposal mints a fresh one in this process.
  state.key = exportKey()
  if (typeof raw.key === 'string' && raw.key) {
    notes.push('旧版本落盘的票据签名密钥已忽略；未执行的票据不跨重启，需重新提案。')
  }

  if (Array.isArray(raw.tickets) && raw.tickets.length) {
    const restored = importTickets(raw.tickets, now)
    state.tickets = exportTickets()
    if (restored < raw.tickets.length) notes.push(`恢复了 ${restored}/${raw.tickets.length} 张票据，其余已过期。`)
  }

  restoreCounters(state, raw, notes, now)
  restoreProtections(state, raw, notes, now)
  restoreLiveOrders(state, raw, now)
  // Idempotency fingerprints: keep only recent, well-formed rows.
  restoreRecentOrders(state, raw, now)

  return { state, notes, recovered }
}

/** Atomic-ish write: temp file then rename, so a crash cannot truncate the state. */
export function saveState(file, state, { now = Date.now() } = {}) {
  const target = expandHome(file) || defaultStateFile()
  try {
    mkdirSync(path.dirname(target), { recursive: true })
    const next = {
      version: STATE_VERSION,
      // Never persist the signing key. A stolen key would let an attacker mint
      // a valid approved ticket and its confirmation code.
      key: null,
      keySealed: false,
      tickets: exportTickets(),
      daily: { byCurrency: state.daily?.byCurrency || {} },
      paperDaily: { byCurrency: state.paperDaily?.byCurrency || {} },
      pipelineDaily: { byPipeline: state.pipelineDaily?.byPipeline || {} },
      paperPipelineDaily: { byPipeline: state.paperPipelineDaily?.byPipeline || {} },
      liveOrders: Array.isArray(state.liveOrders) ? state.liveOrders.slice(-500) : [],
      recentOrders: Array.isArray(state.recentOrders) ? state.recentOrders.slice(-200) : [],
      protections: {
        active: Array.isArray(state.protections?.active) ? state.protections.active.slice(-50) : [],
        lastCloseAt: state.protections?.lastCloseAt || {},
        equityCurve: Array.isArray(state.protections?.equityCurve) ? state.protections.equityCurve.slice(-500) : [],
      },
      mode: ['live', 'broker-paper', 'paper'].includes(state.mode) ? state.mode : null,
      savedAt: new Date(now).toISOString(),
    }
    const tmp = `${target}.tmp-${process.pid}-${++tmpCounter}-${Date.now().toString(36)}`
    writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
    renameSync(tmp, target)
    return true
  } catch (error) {
    // Callers treat false as "show a warning"; log once so a silent disk failure
    // is diagnosable instead of only showing up as a rollback on restart.
    state.lastSaveError = error instanceof Error ? error.message : String(error)
    console.error(`[longbridge-trader] state save failed: ${state.lastSaveError}`)
    return false
  }
}
