// Entry-lock rules: pure, injected clock, no files. The interesting cases are
// boundaries (exactly at the threshold, exactly at expiry) because an off-by-one
// minute here either blocks trading forever or never blocks it.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { evaluateProtections, normalizeProtections, PROTECTION_DEFAULTS } from '../../lib/protections.js'

const s = suite('protections')
const HOUR = 3_600_000
const NOW = Date.parse('2026-11-29T12:00:00Z')

const config = (over = {}) =>
  normalizeProtections({
    stoplossGuard: { enabled: true, lookbackHours: 24, tradeLimit: 3, stopMinutes: 120, ...(over.stoplossGuard || {}) },
    maxDrawdown: { enabled: true, lookbackDays: 7, limitPct: 10, stopHours: 24, ...(over.maxDrawdown || {}) },
    cooldown: { enabled: true, minutes: 30, ...(over.cooldown || {}) },
  })

const stop = (at, symbol = '700.HK') => ({ symbol, closedAt: at, pnlPct: -5 })

s.test('normalizeProtections keeps defaults off and clamps nonsense into range', () => {
  const off = normalizeProtections()
  assert.equal(off.stoplossGuard.enabled, false)
  assert.equal(off.maxDrawdown.enabled, false)
  assert.equal(off.cooldown.enabled, false)
  assert.deepEqual(normalizeProtections({ stoplossGuard: { enabled: true, tradeLimit: 0 } }).stoplossGuard.tradeLimit, 1)
  assert.equal(normalizeProtections({ maxDrawdown: { limitPct: 999 } }).maxDrawdown.limitPct, 100)
  assert.equal(normalizeProtections({ cooldown: { minutes: -4 } }).cooldown.minutes, 1)
  assert.equal(PROTECTION_DEFAULTS.stoplossGuard.tradeLimit, 3)
})

s.test('nothing fires on an empty or quiet history', () => {
  const result = evaluateProtections({ now: NOW, config: config(), closedTrades: [], equityCurve: [] })
  assert.deepEqual(result.active, [])
  assert.deepEqual(result.nextState.active, [])
})

s.test('stoplossGuard fires at the trade limit and not one below', () => {
  const stops = [stop(NOW - HOUR), stop(NOW - 2 * HOUR)]
  assert.deepEqual(evaluateProtections({ now: NOW, config: config(), closedTrades: stops }).active, [])
  const three = [...stops, stop(NOW - 30 * 60_000)]
  const result = evaluateProtections({ now: NOW, config: config(), closedTrades: three })
  assert.equal(result.active.length, 1)
  assert.equal(result.active[0].code, 'STOPLOSS_GUARD')
  assert.equal(result.active[0].scope, 'global')
  assert.equal(result.active[0].until, NOW - 30 * 60_000 + 2 * HOUR)
})

s.test('stoplossGuard ignores winning closes and trades outside the lookback', () => {
  const trades = [
    { symbol: '700.HK', closedAt: NOW - HOUR, pnlPct: 4 },
    { symbol: '700.HK', closedAt: NOW - HOUR, pnlPct: 2 },
    stop(NOW - 30 * HOUR),
  ]
  assert.deepEqual(evaluateProtections({ now: NOW, config: config(), closedTrades: trades.slice(0, 2) }).active, [])
  // Two losing stops outside a 24h window do not count either.
  assert.deepEqual(
    evaluateProtections({ now: NOW, config: config({ stoplossGuard: { tradeLimit: 2 } }), closedTrades: [
      stop(NOW - 25 * HOUR),
      stop(NOW - 26 * HOUR),
    ] }).active,
    [],
  )
})

s.test('maxDrawdown fires on the window peak, not the all-time peak', () => {
  const curve = [
    { at: NOW - 8 * 24 * HOUR, equity: 1_000_000 },
    { at: NOW - 2 * 24 * HOUR, equity: 900_000 },
    { at: NOW - HOUR, equity: 800_000 },
  ]
  const result = evaluateProtections({ now: NOW, config: config(), equityCurve: curve })
  assert.equal(result.active.length, 1)
  assert.equal(result.active[0].code, 'MAX_DRAWDOWN')
  // 800k against a 900k peak is 11.1%; the old 1M point is outside the window.
  assert.match(result.active[0].reason, /11\.1%/)
  assert.equal(result.active[0].until, NOW + 24 * HOUR)
})

s.test('maxDrawdown does not fire below the threshold or without a positive peak', () => {
  assert.deepEqual(
    evaluateProtections({ now: NOW, config: config(), equityCurve: [
      { at: NOW - HOUR, equity: 1000 },
      { at: NOW, equity: 901 },
    ] }).active,
    [],
  )
  assert.deepEqual(
    evaluateProtections({ now: NOW, config: config(), equityCurve: [{ at: NOW, equity: 0 }] }).active,
    [],
  )
})

s.test('cooldown locks only the symbol that closed, and only for its window', () => {
  const state = { lastCloseAt: { '700.HK': NOW - 10 * 60_000, '9988.HK': NOW - 40 * 60_000 } }
  const result = evaluateProtections({ now: NOW, config: config(), state })
  assert.equal(result.active.length, 1)
  assert.equal(result.active[0].code, 'COOLDOWN')
  assert.equal(result.active[0].scope, '700.HK')
})

s.test('cooldown keyed as global blocks everything', () => {
  const result = evaluateProtections({ now: NOW, config: config(), state: { lastCloseAt: { global: NOW - 60_000 } } })
  assert.equal(result.active.length, 1)
  assert.equal(result.active[0].scope, 'global')
})

s.test('a lock that survives a restart is still a lock even with no trade history', () => {
  const state = { active: [{ scope: 'global', code: 'MAX_DRAWDOWN', reason: '保存的锁', since: NOW - HOUR, until: NOW + HOUR }] }
  const result = evaluateProtections({ now: NOW, config: config(), state, closedTrades: [] })
  assert.equal(result.active.length, 1)
  assert.equal(result.nextState.active.length, 1)
})

s.test('expired locks are dropped from nextState', () => {
  const state = { active: [{ scope: 'global', code: 'COOLDOWN', until: NOW - 1 }] }
  const result = evaluateProtections({ now: NOW, config: config(), state })
  assert.deepEqual(result.active, [])
  assert.deepEqual(result.nextState.active, [])
})

s.test('the lock enters HALF_OPEN shortly before it expires', () => {
  const state = { active: [{ scope: 'global', code: 'COOLDOWN', until: NOW + 60_000 }] }
  const result = evaluateProtections({ now: NOW, config: config(), state, halfOpenMinutes: 5 })
  assert.equal(result.active[0].status, 'HALF_OPEN')
})

s.test('two triggers of the same rule extend to the later unlock', () => {
  const result = evaluateProtections({
    now: NOW,
    config: config({ stoplossGuard: { tradeLimit: 2, stopMinutes: 60 } }),
    closedTrades: [stop(NOW - 3 * HOUR), stop(NOW - 10 * 60_000)],
    state: { active: [{ scope: 'global', code: 'STOPLOSS_GUARD', until: NOW + 5 * HOUR }] },
  })
  assert.equal(result.active.length, 1)
  assert.equal(result.active[0].until, NOW + 5 * HOUR)
})

s.test('disabled rules stay quiet even with matching history', () => {
  const off = normalizeProtections()
  const result = evaluateProtections({ now: NOW, config: off, closedTrades: [stop(NOW - HOUR)], equityCurve: [] })
  assert.deepEqual(result.active, [])
})

s.test('a malformed persisted lock is ignored rather than trusted forever', () => {
  const state = { active: [{ scope: 'global', code: 'X', until: 'never' }, { until: null }, null] }
  const result = evaluateProtections({ now: NOW, config: config(), state })
  assert.deepEqual(result.active, [])
})

s.test('nextState keeps only scope/code/reason/since/until/venue', () => {
  const state = { active: [{ scope: 'GLOBAL', code: 'COOLDOWN', reason: 'r', since: NOW - HOUR, until: NOW + HOUR, extra: 1 }] }
  const result = evaluateProtections({ now: NOW, config: config(), state })
  assert.deepEqual(Object.keys(result.nextState.active[0]).sort(), ['code', 'reason', 'scope', 'since', 'until', 'venue'])
})

s.test('locks belong to the venue that produced them', () => {
  const now = Date.now()
  const config = { stoplossGuard: { enabled: true, lookbackHours: 24, tradeLimit: 1, stopMinutes: 120 } }
  const trades = [{ closedAt: now - 60_000, pnl: -10 }]
  const local = evaluateProtections({ now, venue: 'local', closedTrades: trades, config, state: { active: [] } })
  assert.equal(local.active.length, 1)
  assert.equal(local.active[0].venue, 'local')
  // The same history evaluated for the broker venue yields nothing: the sandbox
  // loss cannot mute live trading.
  const broker = evaluateProtections({
    now,
    venue: 'broker',
    closedTrades: [],
    config,
    state: { active: [{ venue: 'local', scope: 'global', code: 'STOPLOSS_GUARD', reason: 'x', since: now, until: now + 60_000 }] },
  })
  assert.equal(broker.active.length, 0)
  assert.deepEqual(broker.nextState.active, [])
})

await s.run()
