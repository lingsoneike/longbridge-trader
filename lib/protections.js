// Watchdog protections: freqtrade-style entry locks, evaluated as a pure
// function so the same numbers can be tested without a clock or a file.
//
// The plugin never opens positions on its own, so its protection is a proposal
// gate, not a trading lock. Closing is always allowed: if a stop already fired,
// blocking the exit would be the opposite of protection.

export const PROTECTION_DEFAULTS = {
  // Three stop-loss closes inside a day pause new entries for two hours.
  stoplossGuard: { enabled: false, lookbackHours: 24, tradeLimit: 3, stopMinutes: 120 },
  // A 10% drawdown from the window peak pauses new entries for a day.
  maxDrawdown: { enabled: false, lookbackDays: 7, limitPct: 10, stopHours: 24 },
  // Any close locks that symbol for thirty minutes.
  cooldown: { enabled: false, minutes: 30 },
}

const HOUR = 3_600_000
const DAY = 24 * HOUR

function number(value, fallback, { min = -Infinity, max = Infinity } = {}) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}

function positive(value, fallback) {
  return number(value, fallback, { min: 0.0001 })
}

/** Clamp every protection knob; unknown fields are dropped, not echoed. */
export function normalizeProtections(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const read = (name) => (source[name] && typeof source[name] === 'object' ? source[name] : {})
  const stop = read('stoplossGuard')
  const drawdown = read('maxDrawdown')
  const cooldown = read('cooldown')
  return {
    stoplossGuard: {
      enabled: stop.enabled === true,
      lookbackHours: number(stop.lookbackHours, PROTECTION_DEFAULTS.stoplossGuard.lookbackHours, { min: 1, max: 24 * 30 }),
      tradeLimit: Math.round(number(stop.tradeLimit, PROTECTION_DEFAULTS.stoplossGuard.tradeLimit, { min: 1, max: 100 })),
      stopMinutes: number(stop.stopMinutes, PROTECTION_DEFAULTS.stoplossGuard.stopMinutes, { min: 1, max: 24 * 60 * 30 }),
    },
    maxDrawdown: {
      enabled: drawdown.enabled === true,
      lookbackDays: number(drawdown.lookbackDays, PROTECTION_DEFAULTS.maxDrawdown.lookbackDays, { min: 1, max: 365 }),
      limitPct: number(drawdown.limitPct, PROTECTION_DEFAULTS.maxDrawdown.limitPct, { min: 0.1, max: 100 }),
      stopHours: number(drawdown.stopHours, PROTECTION_DEFAULTS.maxDrawdown.stopHours, { min: 1, max: 24 * 30 }),
    },
    cooldown: {
      enabled: cooldown.enabled === true,
      minutes: number(cooldown.minutes, PROTECTION_DEFAULTS.cooldown.minutes, { min: 1, max: 24 * 60 * 7 }),
    },
  }
}

/** @param {number} now @param {object} row */
function timeOf(row) {
  const at = Number(row?.closedAt ?? row?.at ?? row?.ts)
  return Number.isFinite(at) ? at : null
}

function tradePnl(row) {
  // `pnlPct` may be NaN when the ledger row never carried a percentage; `??`
  // would keep that NaN and hide the realized amount. Take the first finite one.
  for (const value of [row?.pnlPct, row?.pnlPctValue, row?.pnl]) {
    const pnl = Number(value)
    if (Number.isFinite(pnl)) return pnl
  }
  return null
}

/**
 * Evaluate which entry locks are active now.
 *
 * @param {object} input
 * @param {number} [input.now]
 * @param {Array<{symbol?:string, closedAt?:number, pnlPct?:number, stop?:boolean}>} [input.closedTrades]
 * @param {Array<{at:number, equity:number}>} [input.equityCurve]
 * @param {object} [input.config] normalizeProtections() output
 * @param {{active?:Array<object>, lastCloseAt?:Record<string,number>}} [input.state]
 * @param {number} [input.halfOpenMinutes] how long HALF_OPEN lasts after `until`
 * @returns {{active:Array<object>, nextState:object, states:Record<string,string>}}
 */
export function evaluateProtections({
  now = Date.now(),
  closedTrades = [],
  equityCurve = [],
  config = normalizeProtections(),
  state = {},
  halfOpenMinutes = 5,
  // Locks belong to the venue that produced them: a loss on the local sandbox
  // book must not stop live entries, and a broker drawdown must not mute paper.
  venue = 'local',
} = {}) {
  const settings = normalizeProtections(config)
  const persisted = Array.isArray(state.active) ? state.active : []
  const byKey = new Map()

  const put = (lock) => {
    const key = `${lock.venue || 'local'}:${lock.scope}:${lock.code}`
    const existing = byKey.get(key)
    // Keep the later unlock: two triggers of the same kind extend the pause.
    if (!existing || Number(lock.until) > Number(existing.until)) byKey.set(key, lock)
  }

  // A lock that survived a restart is still a lock even if the trade history
  // that produced it was trimmed.
  for (const lock of persisted) {
    if (!lock || typeof lock !== 'object') continue
    const lockVenue = String(lock.venue || 'local')
    if (lockVenue !== venue) continue
    put({
      venue: lockVenue,
      scope: String(lock.scope || 'global'),
      code: String(lock.code || 'UNKNOWN'),
      reason: String(lock.reason || '保护策略'),
      since: Number(lock.since) || now,
      until: Number(lock.until) || 0,
    })
  }

  const trades = (Array.isArray(closedTrades) ? closedTrades : [])
    .map((row) => ({ ...row, at: timeOf(row) }))
    .filter((row) => row.at !== null && row.at <= now)
    .sort((a, b) => a.at - b.at)

  if (settings.stoplossGuard.enabled) {
    const since = now - settings.stoplossGuard.lookbackHours * HOUR
    const stops = trades.filter((row) => row.at >= since && (row.stop === true || (tradePnl(row) !== null && tradePnl(row) < 0)))
    if (stops.length >= settings.stoplossGuard.tradeLimit) {
      const last = stops[stops.length - 1]
      put({
        venue,
        scope: 'global',
        code: 'STOPLOSS_GUARD',
        reason: `${settings.stoplossGuard.lookbackHours} 小时内 ${stops.length} 笔亏损平仓（阈值 ${settings.stoplossGuard.tradeLimit}）`,
        since: last.at,
        until: last.at + settings.stoplossGuard.stopMinutes * 60_000,
      })
    }
  }

  if (settings.maxDrawdown.enabled) {
    const since = now - settings.maxDrawdown.lookbackDays * DAY
    const points = (Array.isArray(equityCurve) ? equityCurve : [])
      .map((point) => ({ at: Number(point?.at), equity: Number(point?.equity) }))
      .filter((point) => Number.isFinite(point.at) && Number.isFinite(point.equity) && point.at >= since && point.at <= now)
      .sort((a, b) => a.at - b.at)
    const peak = points.reduce((best, point) => (point.equity > best.equity ? point : best), { at: since, equity: -Infinity })
    const last = points[points.length - 1]
    if (last && peak.equity > 0) {
      const drawdown = ((peak.equity - last.equity) / peak.equity) * 100
      if (drawdown >= settings.maxDrawdown.limitPct) {
        put({
          venue,
          scope: 'global',
          code: 'MAX_DRAWDOWN',
          reason: `${settings.maxDrawdown.lookbackDays} 天回撤 ${drawdown.toFixed(1)}%（阈值 ${settings.maxDrawdown.limitPct}%）`,
          since: last.at,
          until: now + settings.maxDrawdown.stopHours * HOUR,
        })
      }
    }
  }

  if (settings.cooldown.enabled) {
    const lastCloseAt = state.lastCloseAt && typeof state.lastCloseAt === 'object' ? state.lastCloseAt : {}
    for (const [key, value] of Object.entries(lastCloseAt)) {
      const at = Number(value)
      if (!Number.isFinite(at)) continue
      // Legacy keys carry no venue prefix and belong to the local book.
      const colon = key.indexOf(':')
      const keyVenue = colon > 0 ? key.slice(0, colon) : 'local'
      if (keyVenue !== venue) continue
      const symbolKey = colon > 0 ? key.slice(colon + 1) : key
      put({
        venue,
        scope: symbolKey === 'global' ? 'global' : String(symbolKey).toUpperCase(),
        code: 'COOLDOWN',
        reason: `最近一次平仓在 ${new Date(at).toISOString()}，冷却 ${settings.cooldown.minutes} 分钟`,
        since: at,
        until: at + settings.cooldown.minutes * 60_000,
      })
    }
  }

  const states = {}
  const active = []
  for (const lock of byKey.values()) {
    if (lock.until <= now) continue
    // HALF_OPEN starts when the lock is nearly over: entries stay blocked, but
    // the panel can show that the pause is about to lift.
    const halfOpenAt = Math.max(Number(lock.since) || now, lock.until - halfOpenMinutes * 60_000)
    const phase = now >= halfOpenAt ? 'HALF_OPEN' : 'OPEN'
    const row = { ...lock, status: phase }
    states[`${row.venue}:${row.scope}:${row.code}`] = phase
    active.push(row)
  }

  // Persist only the locks, not the derived status: status is a function of now.
  const nextState = {
    active: active.map(({ venue: v, scope, code, reason, since, until }) => ({ venue: v || venue, scope, code, reason, since, until })),
    lastCloseAt: state.lastCloseAt || {},
  }
  return { active, nextState, states }
}

/** Format one refusal line for a proposal gate. */
export function describeProtection(lock) {
  return `${lock.code}：${lock.reason}；解除时间 ${new Date(lock.until).toISOString()}`
}
