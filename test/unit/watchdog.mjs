// White-box tests for lib/watchdog.js: deciding what a background pass does.
//
// The dangerous cases are the quiet ones: a broker position that looks closable,
// a closed session, an order for a quantity nobody knows. All of them must end
// up in `alerts` or `skipped`, never in `closes`.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import {
  WATCHDOG_DEFAULT_INTERVAL_MS,
  WATCHDOG_MAX_INTERVAL_MS,
  WATCHDOG_FAILURE_THRESHOLD,
  WATCHDOG_MAX_BACKOFF_MS,
  WATCHDOG_MIN_INTERVAL_MS,
  backoffDelay,
  circuitState,
  describeScheduler,
  describeWatchdog,
  nextRunState,
  normalizeWatchdog,
  planGuardActions,
} from '../../lib/watchdog.js'

const s = suite('watchdog')

const openSession = () => ({ open: true })
const row = (over = {}) => ({
  symbol: '700.HK',
  side: 'long',
  quantity: 100,
  pool: 'short',
  pipelineId: 'PL000001',
  triggers: ['STOP_LOSS'],
  pnlPct: -0.09,
  ...over,
})

s.test('normalizeWatchdog: on by default, one minute, auto-close on', () => {
  const w = normalizeWatchdog(null)
  assert.deepEqual(w, { enabled: true, intervalMs: WATCHDOG_DEFAULT_INTERVAL_MS, autoClose: true })
  assert.equal(WATCHDOG_DEFAULT_INTERVAL_MS, 60_000)
})

s.test('normalizeWatchdog: enabled false is respected, other junk is not', () => {
  assert.equal(normalizeWatchdog({ enabled: false }).enabled, false)
  assert.equal(normalizeWatchdog({ enabled: 'no' }).enabled, true, 'only an explicit false turns it off')
  assert.equal(normalizeWatchdog({ autoClose: false }).autoClose, false)
})

s.test('normalizeWatchdog: interval is clamped to a sane band', () => {
  assert.equal(normalizeWatchdog({ intervalMs: 1 }).intervalMs, WATCHDOG_MIN_INTERVAL_MS)
  assert.equal(normalizeWatchdog({ intervalMs: 10 * WATCHDOG_MAX_INTERVAL_MS }).intervalMs, WATCHDOG_MAX_INTERVAL_MS)
  assert.equal(normalizeWatchdog({ intervalMs: '120000' }).intervalMs, 120_000)
  assert.equal(normalizeWatchdog({ intervalMs: 'soon' }).intervalMs, WATCHDOG_DEFAULT_INTERVAL_MS)
  assert.equal(normalizeWatchdog({ intervalMs: 44_444.6 }).intervalMs, 44_445, 'rounded to whole ms')
})

s.test('planGuardActions: paper mode closes a long with a Sell', () => {
  const plan = planGuardActions({
    mode: 'paper',
    capabilities: { guard: 'local' },
    rows: [row()],
    sessionFor: openSession,
    autoClose: true,
  })
  assert.equal(plan.closes.length, 1)
  assert.equal(plan.closes[0].symbol, '700.HK')
  assert.equal(plan.closes[0].side, 'Sell')
  assert.equal(plan.closes[0].quantity, 100)
  assert.equal(plan.closes[0].action, 'close')
  assert.equal(plan.closes[0].pool, 'short')
  assert.equal(plan.closes[0].pipelineId, 'PL000001')
  assert.deepEqual(plan.alerts, [])
})

s.test('planGuardActions: a short is covered with a Buy', () => {
  const plan = planGuardActions({
    mode: 'paper',
    capabilities: { guard: 'local' },
    rows: [row({ side: 'short' })],
    sessionFor: openSession,
  })
  assert.equal(plan.closes[0].side, 'Buy')
})

s.test('planGuardActions: broker modes only alert, even with autoClose on', () => {
  for (const mode of ['broker-paper', 'live']) {
    const plan = planGuardActions({
      mode,
      capabilities: { guard: 'report' },
      rows: [row()],
      sessionFor: openSession,
      autoClose: true,
    })
    assert.equal(plan.closes.length, 0, `${mode} must not place an order`)
    assert.equal(plan.alerts.length, 1)
    assert.equal(plan.alerts[0].action, 'alert')
    assert.equal(plan.alerts[0].reason, 'REPORT_ONLY')
  }
})

s.test('planGuardActions: autoClose false turns closes into alerts', () => {
  const plan = planGuardActions({
    mode: 'paper',
    capabilities: { guard: 'local' },
    rows: [row()],
    sessionFor: openSession,
    autoClose: false,
  })
  assert.equal(plan.closes.length, 0)
  assert.equal(plan.alerts[0].reason, 'AUTO_CLOSE_OFF')
})

s.test('planGuardActions: a closed session is skipped with a reason, not queued', () => {
  const plan = planGuardActions({
    mode: 'paper',
    capabilities: { guard: 'local' },
    rows: [row()],
    sessionFor: () => ({ open: false, session: 'closed' }),
  })
  assert.equal(plan.closes.length, 0)
  assert.equal(plan.skipped.length, 1)
  assert.equal(plan.skipped[0].reason, 'SESSION_CLOSED')
})

s.test('planGuardActions: an unknown quantity is skipped rather than closing 0', () => {
  const plan = planGuardActions({
    mode: 'paper',
    capabilities: { guard: 'local' },
    rows: [row({ quantity: 0 })],
    sessionFor: openSession,
  })
  assert.equal(plan.closes.length, 0)
  assert.equal(plan.skipped[0].reason, 'NO_QUANTITY')
  const nan = planGuardActions({
    mode: 'paper',
    capabilities: { guard: 'local' },
    rows: [row({ quantity: 'x' })],
    sessionFor: openSession,
  })
  assert.equal(nan.skipped[0].reason, 'NO_QUANTITY')
})

s.test('planGuardActions: one close per symbol per pass', () => {
  const plan = planGuardActions({
    mode: 'paper',
    capabilities: { guard: 'local' },
    rows: [row(), row({ side: 'short', quantity: 5 })],
    sessionFor: openSession,
  })
  assert.equal(plan.closes.length, 1, 'two rows for one symbol would open what the first closed')
  assert.equal(plan.skipped.length, 0)
})

s.test('planGuardActions: rows without a symbol and non-array input are ignored', () => {
  const plan = planGuardActions({
    mode: 'paper',
    capabilities: { guard: 'local' },
    rows: [{ quantity: 10 }, null, row({ symbol: '' })],
    sessionFor: openSession,
  })
  assert.deepEqual(plan, { closes: [], alerts: [], skipped: [] })
  assert.deepEqual(planGuardActions({ mode: 'paper', rows: null }), { closes: [], alerts: [], skipped: [] })
})

s.test('planGuardActions: a missing sessionFor is treated as an open session', () => {
  const plan = planGuardActions({
    mode: 'paper',
    capabilities: { guard: 'local' },
    rows: [row()],
  })
  assert.equal(plan.closes.length, 1)
})

s.test('describeWatchdog: off, on and mode are all visible', () => {
  assert.equal(describeWatchdog(null), '常驻巡检：未启用')
  assert.match(describeWatchdog({ enabled: false }), /常驻巡检：关/)
  const on = describeWatchdog({ enabled: true, intervalMs: 60_000, autoClose: true })
  assert.match(on, /每 60 秒/)
  assert.match(on, /纸面账本自动平仓/)
  const alertOnly = describeWatchdog({ enabled: true, intervalMs: 90_000, autoClose: false })
  assert.match(alertOnly, /每 90 秒/)
  assert.match(alertOnly, /只提醒/)
})

// A dead quote source must not turn the watchdog into a busy loop: the point of
// the backoff is that a broken feed costs a handful of requests, not thousands.
s.test('backoffDelay: first failure doubles the interval, later ones keep growing', () => {
  assert.equal(backoffDelay({ failures: 0, intervalMs: 60_000 }), 60_000)
  assert.equal(backoffDelay({ failures: 1, intervalMs: 60_000 }), 120_000)
  assert.equal(backoffDelay({ failures: 3, intervalMs: 60_000 }), 480_000)
  assert.equal(backoffDelay({ failures: 9, intervalMs: 60_000 }), WATCHDOG_MAX_BACKOFF_MS)
  assert.equal(backoffDelay({ failures: 1, intervalMs: 60_000, maxMs: 90_000 }), 90_000)
})

s.test('backoffDelay: a garbage interval falls back to the default and never goes below the floor', () => {
  assert.equal(backoffDelay({ failures: 0, intervalMs: 'x' }), WATCHDOG_DEFAULT_INTERVAL_MS)
  // 0 is "unset", not "as fast as possible" — the truthiness fallback already
  // means a typo cannot turn the watchdog into a busy loop.
  assert.equal(backoffDelay({ failures: 0, intervalMs: 0 }), WATCHDOG_DEFAULT_INTERVAL_MS)
  assert.equal(backoffDelay({ failures: 0, intervalMs: 1_000 }), WATCHDOG_MIN_INTERVAL_MS)
  assert.equal(backoffDelay({ failures: 0, intervalMs: 99_999_999 }), WATCHDOG_MAX_INTERVAL_MS)
  assert.equal(backoffDelay({}), WATCHDOG_DEFAULT_INTERVAL_MS)
  assert.equal(backoffDelay({ failures: -3, intervalMs: 60_000 }), 60_000)
})

s.test('circuitState: ok, degraded, then open at the threshold', () => {
  assert.equal(circuitState({ failures: 0 }), 'ok')
  assert.equal(circuitState({ failures: 1 }), 'degraded')
  assert.equal(circuitState({ failures: WATCHDOG_FAILURE_THRESHOLD - 1 }), 'degraded')
  assert.equal(circuitState({ failures: WATCHDOG_FAILURE_THRESHOLD }), 'open')
  assert.equal(circuitState({ failures: 99, threshold: 2 }), 'open')
  assert.equal(circuitState({}), 'ok')
})

s.test('nextRunState: a good run clears the streak and reschedules at the base interval', () => {
  const NOW = 1_800_000_000_000
  const out = nextRunState({ state: { failures: 4 }, ok: true, now: NOW, intervalMs: 60_000 })
  assert.deepEqual(out, { failures: 0, delay: 60_000, nextAt: NOW + 60_000, circuit: 'ok' })
})

s.test('nextRunState: each bad run adds one failure and widens the wait', () => {
  const NOW = 1_800_000_000_000
  const one = nextRunState({ state: { failures: 0 }, ok: false, now: NOW, intervalMs: 60_000 })
  assert.equal(one.failures, 1)
  assert.equal(one.delay, 120_000)
  assert.equal(one.nextAt, NOW + 120_000)
  assert.equal(one.circuit, 'degraded')
  const five = nextRunState({ state: { failures: 4 }, ok: false, now: NOW, intervalMs: 60_000 })
  assert.equal(five.failures, 5)
  assert.equal(five.circuit, 'open')
  assert.equal(five.delay, WATCHDOG_MAX_BACKOFF_MS)
})

s.test('describeScheduler: silent while healthy, loud once it starts failing', () => {
  assert.equal(describeScheduler({ failures: 0 }), null)
  assert.equal(describeScheduler(null), null)
  const retrying = describeScheduler({ failures: 2, nextAt: Date.now() + 240_000 })
  assert.match(retrying, /连续失败 2 次/)
  assert.match(retrying, /重试中/)
  assert.match(retrying, /再试/)
  const open = describeScheduler({ failures: WATCHDOG_FAILURE_THRESHOLD, nextAt: Date.now() - 1_000 })
  assert.match(open, /已熔断/)
  assert.match(open, /即将再试/)
})

await s.run()
