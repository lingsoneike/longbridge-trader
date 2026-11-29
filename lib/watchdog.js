// Standing risk watchdog: the part of `guard` that does not need the panel open.
//
// Background: `guard` used to run only when someone called `lb_guard` or the
// panel polled. A stop-loss configured at -8% therefore did nothing while the
// panel was closed, while the settings page still read "止损 -8%" — the most
// expensive kind of mismatch between what the UI promises and what the system
// does.
//
// Scope, deliberately narrow:
//  - paper mode: may close positions (configurable, on by default — it is
//    simulated money, and the whole point is protection without a human).
//  - broker modes: alert only. The ledger here cannot see the broker's position
//    cost basis reliably and the panel never places broker orders on its own.
//
// Everything below `planGuardActions` is pure: sessions and rows come in, a list
// of intended closes comes out. The timer lives in `index.js` so this module
// stays testable without a fake clock.

export const WATCHDOG_MIN_INTERVAL_MS = 15_000
export const WATCHDOG_MAX_INTERVAL_MS = 30 * 60_000
export const WATCHDOG_DEFAULT_INTERVAL_MS = 60_000

/**
 * @param {{enabled?:boolean, intervalMs?:number, autoClose?:boolean}|null} raw
 * @returns {{enabled:boolean, intervalMs:number, autoClose:boolean}}
 */
export function normalizeWatchdog(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const interval = Number(source.intervalMs)
  return {
    // On by default: a protection feature that must be discovered is not a
    // protection feature. Operators who dislike background quote reads turn it
    // off explicitly.
    enabled: source.enabled !== false,
    intervalMs: Number.isFinite(interval)
      ? Math.min(WATCHDOG_MAX_INTERVAL_MS, Math.max(WATCHDOG_MIN_INTERVAL_MS, Math.round(interval)))
      : WATCHDOG_DEFAULT_INTERVAL_MS,
    // On by default in paper mode only; `planGuardActions` never closes anything
    // when the mode is not the local paper ledger.
    autoClose: source.autoClose !== false,
  }
}

/**
 * What one watchdog pass intends to do. Pure.
 *
 * @param {object} input
 * @param {'paper'|'broker-paper'|'live'} input.mode
 * @param {{guard?:string}|null} input.capabilities
 * @param {Array<object>} input.rows guardScanDetailed rows (already threshold-filtered)
 * @param {(symbol:string) => {open:boolean, reason?:string, session?:string}} input.sessionFor
 * @param {boolean} [input.autoClose]
 * @returns {{closes:Array<object>, alerts:Array<object>, skipped:Array<object>}}
 */
export function planGuardActions({ mode, capabilities, rows = [], sessionFor, autoClose = true }) {
  const closes = []
  const alerts = []
  const skipped = []
  // `guard: 'report'` is the broker-mode contract: the plugin never closes a
  // position it did not open, so a trigger there is an alert even when autoClose
  // is on.
  const reportOnly = mode !== 'paper' || capabilities?.guard === 'report'
  const seen = new Set()
  for (const row of Array.isArray(rows) ? rows : []) {
    const symbol = String(row?.symbol || '')
    if (!symbol) continue
    // One close per symbol per pass: guardScan returns one row per side, and two
    // rows for the same symbol would make the second order open a position the
    // first one just closed.
    if (seen.has(symbol)) continue
    seen.add(symbol)
    const base = {
      symbol,
      side: row.side === 'short' ? 'Buy' : 'Sell',
      quantity: Number(row.quantity) || 0,
      pool: row.pool,
      pipelineId: row.pipelineId || null,
      triggers: Array.isArray(row.triggers) ? row.triggers : [],
      pnlPct: row.pnlPct,
    }
    if (reportOnly || !autoClose) {
      alerts.push({ ...base, action: 'alert', reason: reportOnly ? 'REPORT_ONLY' : 'AUTO_CLOSE_OFF' })
      continue
    }
    if (!(base.quantity > 0)) {
      skipped.push({ ...base, reason: 'NO_QUANTITY' })
      continue
    }
    const session = typeof sessionFor === 'function' ? sessionFor(symbol) : { open: true }
    if (!session?.open) {
      // Refuse rather than queue: a stop that silently waits for the next open is
      // a different risk than the one the operator configured.
      skipped.push({ ...base, reason: 'SESSION_CLOSED', detail: session?.reason || null })
      continue
    }
    closes.push({ ...base, action: 'close' })
  }
  return { closes, alerts, skipped }
}

/** Short label for the panel and tool output. */
export function describeWatchdog(state) {
  if (!state) return '常驻巡检：未启用'
  if (!state.enabled) return '常驻巡检：关（只在打开面板或调用 lb_guard 时检查）'
  const every = Math.round(state.intervalMs / 1000)
  const mode = state.autoClose ? '纸面账本自动平仓' : '只提醒，不自动平仓'
  return `常驻巡检：开，每 ${every} 秒；${mode}`
}

// ---- backoff and circuit breaker -------------------------------------------
//
// A quote source that keeps failing used to be retried at the full cadence
// forever: a dead token meant a failed HTTP round trip, and one audit line, per
// minute for as long as the panel stayed open. Backoff doubles the wait after
// each consecutive failure up to a ceiling, and after `threshold` failures the
// loop is parked at the ceiling until a run succeeds again.

export const WATCHDOG_MAX_BACKOFF_MS = 15 * 60_000
export const WATCHDOG_FAILURE_THRESHOLD = 5

/**
 * Wait before the next attempt.
 * @param {{failures?:number, intervalMs?:number, maxMs?:number}} input
 */
export function backoffDelay({ failures = 0, intervalMs = WATCHDOG_DEFAULT_INTERVAL_MS, maxMs = WATCHDOG_MAX_BACKOFF_MS } = {}) {
  const base = Math.min(WATCHDOG_MAX_INTERVAL_MS, Math.max(WATCHDOG_MIN_INTERVAL_MS, Math.round(Number(intervalMs) || WATCHDOG_DEFAULT_INTERVAL_MS)))
  const count = Math.max(0, Math.floor(Number(failures) || 0))
  if (!count) return base
  const grown = base * 2 ** Math.min(count, 16)
  return Math.min(maxMs, Math.max(base, Math.round(grown)))
}

/**
 * Circuit state from the failure streak.
 * @param {{failures?:number, threshold?:number}} input
 * @returns {'ok'|'degraded'|'open'}
 */
export function circuitState({ failures = 0, threshold = WATCHDOG_FAILURE_THRESHOLD } = {}) {
  const count = Math.max(0, Math.floor(Number(failures) || 0))
  const limit = Math.max(1, Math.floor(Number(threshold) || WATCHDOG_FAILURE_THRESHOLD))
  if (!count) return 'ok'
  return count >= limit ? 'open' : 'degraded'
}

/**
 * Fold one run's outcome into the scheduler state.
 *
 * @param {object} input
 * @param {{failures:number, nextAt:number|null}} [input.state]
 * @param {boolean} input.ok did this run reach the quote source
 * @param {number} [input.now]
 * @param {number} [input.intervalMs]
 * @param {number} [input.maxMs]
 * @returns {{failures:number, nextAt:number|null, delay:number, circuit:'ok'|'degraded'|'open'}}
 */
export function nextRunState({ state, ok, now = Date.now(), intervalMs, maxMs } = {}) {
  const failures = ok ? 0 : Math.max(0, Math.floor(Number(state?.failures) || 0)) + 1
  const delay = backoffDelay({ failures, intervalMs, maxMs })
  return {
    failures,
    delay,
    nextAt: now + delay,
    circuit: circuitState({ failures }),
  }
}

/** Panel label for the scheduler: says what is wrong and when it will retry. */
export function describeScheduler(state) {
  const failures = Math.max(0, Math.floor(Number(state?.failures) || 0))
  const circuit = circuitState({ failures })
  if (circuit === 'ok') return null
  const wait = Math.max(0, Math.round((Number(state?.nextAt) - Date.now()) / 1000))
  const label = circuit === 'open' ? '已熔断' : '重试中'
  return `行情连续失败 ${failures} 次，${label}：${wait > 0 ? `${wait} 秒后` : '即将'}再试（退避上限 15 分钟）。`
}
