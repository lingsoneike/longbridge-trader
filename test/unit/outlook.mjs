// White-box tests for lib/outlook.js — the forecast ledger: validation, scoring,
// per-role/pipeline stats, Brier, confidence audit and persistence.
// All clocks are injected; file fixtures live in throwaway temp dirs.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { suite } from './_harness.mjs'
import {
  MAX_FORECASTS, MAX_HORIZON_DAYS, SIDEWAYS_BAND, DUPLICATE_WINDOW_MS,
  MAX_SETTLE_LATE_MS, ROLE_IDS, defaultForecastState, loadForecasts, saveForecasts,
  createForecast, settleForecast, forecastStats, confidenceAudit,
} from '../../lib/outlook.js'

const s = suite('outlook')

const DAY = 86_400_000
const NOW = Date.UTC(2026, 0, 15, 12, 0, 0)
const iso = (ms) => new Date(ms).toISOString()

// Create one forecast with a deterministic clock, then return it.
let seq = 0
function make(state, over = {}) {
  seq += 1
  const input = {
    symbol: over.symbol || `S${seq}.HK`,
    role: 'long',
    direction: 'up',
    confidence: 0.8,
    horizonDays: 1,
    basePrice: 100,
    baseSource: 'market',
    now: NOW,
    ...over,
  }
  const r = createForecast(state, input)
  assert.equal(r.ok, true, `fixture create failed: ${r.code}`)
  return r.item
}

// Create then settle at the due time (plus an hour unless overridden). A market
// price source is the default so the sample is Brier-eligible; pass
// `priceSource: null` explicitly to exercise the weak-price path.
function settle(state, item, over = {}) {
  const r = settleForecast(state, item.id, { price: 100, priceSource: 'market', now: item.dueAt + 3_600_000, ...over })
  assert.equal(r.ok, true, `fixture settle failed: ${r.code}`)
  return r.item
}

// ---------------------------------------------------------------- constants

s.test('constants: forecast limits and bands are exported', () => {
  assert.equal(MAX_FORECASTS, 200)
  assert.equal(MAX_HORIZON_DAYS, 365)
  assert.equal(SIDEWAYS_BAND, 0.05)
  assert.equal(DUPLICATE_WINDOW_MS, DAY)
  assert.equal(MAX_SETTLE_LATE_MS, 30 * DAY)
  assert.deepEqual(ROLE_IDS, ['short', 'long', 'allocator'])
})

s.test('defaultForecastState: a clean versioned ledger', () => {
  assert.deepEqual(defaultForecastState(), { version: 1, seq: 0, items: [] })
})

// -------------------------------------------------------------- persistence

s.test('loadForecasts: missing file returns an empty ledger', () => {
  const file = join(s.dir('fc'), 'forecasts.json')
  const r = loadForecasts(file)
  assert.equal(r.file, file)
  assert.equal(r.recovered, null)
  assert.deepEqual(r.state, { version: 1, seq: 0, items: [] })
})

s.test('loadForecasts: a valid file keeps seq and items', () => {
  const file = s.json('fc.json', { seq: 7, items: [{ id: 'F000007' }] })
  const r = loadForecasts(file)
  assert.equal(r.recovered, null)
  assert.equal(r.state.seq, 7)
  assert.deepEqual(r.state.items, [{ id: 'F000007' }])
  assert.equal(r.state.version, 1)
})

s.test('loadForecasts: corrupt JSON and a non-array items field are both quarantined', () => {
  const dir = s.dir('fc')
  const bad = join(dir, 'bad.json')
  writeFileSync(bad, '{ nope', 'utf8')
  const r = loadForecasts(bad)
  assert.deepEqual(r.state, defaultForecastState())
  assert.ok(r.recovered.startsWith(`${bad}.corrupt-`))
  const wrongShape = s.json('wrong.json', { seq: 2, items: 'nope' })
  const r2 = loadForecasts(wrongShape)
  assert.ok(r2.recovered.startsWith(`${wrongShape}.corrupt-`))
  assert.equal(r2.state.seq, 0)
})

s.test('saveForecasts: round-trips a ledger and fails cleanly on an impossible path', () => {
  const file = join(s.dir('fc'), 'nested', 'fc.json')
  const state = defaultForecastState()
  state.seq = 3
  state.items = [{ id: 'F000003' }]
  assert.equal(saveForecasts(file, state), true)
  const loaded = loadForecasts(file)
  assert.equal(loaded.state.seq, 3)
  assert.deepEqual(loaded.state.items, [{ id: 'F000003' }])
  const blocker = s.json('blocker.json', {})
  assert.equal(saveForecasts(join(blocker, 'nested', 'fc.json'), state), false)
})

// ------------------------------------------------------------- createForecast

s.test('createForecast: validation order is symbol, role, direction, confidence, horizon', () => {
  const state = defaultForecastState()
  assert.equal(createForecast(state, {}).code, 'SYMBOL_REQUIRED')
  assert.equal(createForecast(state, { symbol: '700.HK' }).code, 'BAD_DIRECTION')
  assert.equal(createForecast(state, { symbol: '700.HK', direction: 'sideways', confidence: 0.8, horizonDays: 1 }).ok, true)

  const role = createForecast(state, { symbol: 'X', direction: 'up', role: 'chief' })
  assert.equal(role.code, 'BAD_ROLE')
  assert.equal(createForecast(state, { symbol: 'X', direction: 'up', confidence: 0.49 }).code, 'BAD_CONFIDENCE')
  assert.equal(createForecast(state, { symbol: 'X', direction: 'up', confidence: 1.01 }).code, 'BAD_CONFIDENCE')
  assert.equal(createForecast(state, { symbol: 'X', direction: 'up', confidence: Number.NaN }).code, 'BAD_CONFIDENCE')
  assert.equal(createForecast(state, { symbol: 'X', direction: 'up', confidence: 0.8, horizonDays: 0 }).code, 'BAD_HORIZON')
  assert.equal(createForecast(state, { symbol: 'X', direction: 'up', confidence: 0.8, horizonDays: 366 }).code, 'BAD_HORIZON')
  assert.equal(createForecast(state, { symbol: 'X', direction: 'up', confidence: 0.8, horizonDays: Number.NaN }).code, 'BAD_HORIZON')
})

s.test('createForecast: a directional target needs a base and must sit on the right side', () => {
  const state = defaultForecastState()
  const ok = { confidence: 0.8, horizonDays: 1, now: NOW }
  assert.equal(createForecast(state, { ...ok, symbol: 'X', direction: 'up', targetPrice: 120 }).code, 'BASE_REQUIRED')
  assert.equal(createForecast(state, { ...ok, symbol: 'X', direction: 'down', targetPrice: 80 }).code, 'BASE_REQUIRED')
  assert.equal(createForecast(state, { ...ok, symbol: 'X', direction: 'up', targetPrice: 120, basePrice: 100 }).ok, true)
  const below = createForecast(state, { ...ok, symbol: 'Y', direction: 'up', targetPrice: 90, basePrice: 100 })
  assert.equal(below.code, 'BAD_TARGET')
  assert.equal(below.message, '看涨的目标价 90 必须高于现价 100。')
  assert.equal(createForecast(state, { ...ok, symbol: 'Y', direction: 'down', targetPrice: 110, basePrice: 100 }).code, 'BAD_TARGET')
  // A non-positive target is treated as "no target" and skips the side check.
  assert.equal(createForecast(state, { ...ok, symbol: 'Z', direction: 'up', targetPrice: 0, basePrice: 100 }).ok, true)
  // Sideways calls are judged against the band, so a target is not checked.
  assert.equal(createForecast(state, { ...ok, symbol: 'W', direction: 'sideways', targetPrice: 90, basePrice: 100 }).ok, true)
})

s.test('createForecast: builds the documented item with upper-cased ids and truncation', () => {
  const state = defaultForecastState()
  const input = {
    symbol: ' 700.hk ', role: 'short', direction: 'UP', confidence: 0.8,
    horizonDays: 3.4, basePrice: 100, baseSource: 'market', targetPrice: 110,
    pipelineId: ' pl000001 ', effectiveConfidence: 0.75,
    evidenceIds: Array.from({ length: 25 }, (_, i) => `E${i}`),
    evidenceSnapshot: Array.from({ length: 9 }, (_, i) => ({ tier: 'wire', i })),
    thesis: 'x'.repeat(900), now: NOW,
  }
  const r = createForecast(state, input)
  assert.equal(r.ok, true)
  assert.equal(state.seq, 1)
  assert.deepEqual(r.item, {
    id: 'F000001',
    symbol: '700.HK',
    role: 'short',
    pipelineId: 'PL000001',
    direction: 'up',
    targetPrice: 110,
    horizonDays: 3,
    basePrice: 100,
    baseSource: 'market',
    confidence: 0.8,
    effectiveConfidence: 0.75,
    evidenceIds: Array.from({ length: 20 }, (_, i) => `E${i}`),
    evidenceSnapshot: Array.from({ length: 6 }, (_, i) => ({ tier: 'wire', i })),
    evidenceProfile: null,
    thesis: 'x'.repeat(800),
    createdAt: NOW,
    basisAt: NOW,
    dueAt: NOW + 3 * DAY,
    settledAt: null,
    outcome: null,
    actualPrice: null,
    returnPct: null,
  })
  assert.equal(state.items.length, 1)
})

s.test('createForecast: defaults role/direction-independent fields and caller base source', () => {
  const state = defaultForecastState()
  const r = createForecast(state, { symbol: 'x.hk', direction: 'down', confidence: 0.6, horizonDays: 1, now: NOW })
  assert.equal(r.ok, true)
  assert.equal(r.item.role, 'allocator')
  assert.equal(r.item.pipelineId, null)
  assert.equal(r.item.baseSource, 'caller')
  assert.equal(r.item.effectiveConfidence, 0.6, 'falls back to confidence')
  assert.deepEqual(r.item.evidenceIds, [])
  assert.equal(r.item.targetPrice, null)
})

s.test('createForecast: a full ledger refuses with the settled count in the message', () => {
  const state = defaultForecastState()
  state.items = Array.from({ length: MAX_FORECASTS }, (_, i) => ({ id: `F${i}`, outcome: i < 3 ? 'win' : null }))
  const r = createForecast(state, { symbol: 'X', direction: 'up', confidence: 0.8, horizonDays: 1, now: NOW })
  assert.equal(r.ok, false)
  assert.equal(r.code, 'FORECAST_FULL')
  assert.match(r.message, /已有 200 条预判（其中 3 条已结算）/)
})

s.test('createForecast: one open call per symbol+direction inside 24h', () => {
  const state = defaultForecastState()
  const first = make(state, { symbol: '700.HK', direction: 'up', now: NOW })
  const dup = createForecast(state, { symbol: '700.HK', direction: 'up', confidence: 0.7, horizonDays: 1, now: NOW + 1000 })
  assert.equal(dup.ok, false)
  assert.equal(dup.code, 'DUPLICATE_FORECAST')
  assert.match(dup.message, new RegExp(first.id))
  // Exactly 24h later the window has passed (strict `<` comparison).
  assert.equal(createForecast(state, { symbol: '700.HK', direction: 'up', confidence: 0.7, horizonDays: 1, now: NOW + DAY }).ok, true)
  // A different direction, or a settled call, is not a duplicate.
  assert.equal(createForecast(state, { symbol: '700.HK', direction: 'down', confidence: 0.7, horizonDays: 1, now: NOW }).ok, true)
  const settledState = defaultForecastState()
  const item = make(settledState, { symbol: 'AAPL.US', direction: 'up', now: NOW })
  settle(settledState, item, { price: 101 })
  assert.equal(createForecast(settledState, { symbol: 'AAPL.US', direction: 'up', confidence: 0.7, horizonDays: 1, now: NOW + 1000 }).ok, true)
})

// ------------------------------------------------------------- settleForecast

s.test('settleForecast: rejects unknown ids, double settles and bad prices', () => {
  const state = defaultForecastState()
  assert.equal(settleForecast(state, 'F999999', { price: 100 }).code, 'NOT_FOUND')
  const item = make(state, { direction: 'up' })
  const bad = settleForecast(state, item.id, { price: 0, now: item.dueAt })
  assert.equal(bad.code, 'BAD_PRICE')
  assert.equal(settleForecast(state, item.id, { price: -5, now: item.dueAt }).code, 'BAD_PRICE')
  assert.equal(settleForecast(state, item.id, { price: 'x', now: item.dueAt }).code, 'BAD_PRICE')
  assert.equal(settleForecast(state, item.id, { price: undefined, now: item.dueAt }).code, 'BAD_PRICE')
  settle(state, item, { price: 101 })
  const again = settleForecast(state, item.id, { price: 101, now: item.dueAt + DAY })
  assert.equal(again.code, 'ALREADY_SETTLED')
  assert.match(again.message, /已经结算为 win/)
})

s.test('settleForecast: the horizon gate rejects early settles and the 30-day lateness cap', () => {
  const state = defaultForecastState()
  const item = make(state, { horizonDays: 5 })
  const early = settleForecast(state, item.id, { price: 100, now: item.dueAt - 1000 })
  assert.equal(early.code, 'NOT_DUE')
  assert.match(early.message, new RegExp(iso(item.dueAt)))
  // Exactly due is allowed; exactly 30 days late is still allowed.
  assert.equal(settleForecast(state, item.id, { price: 100, now: item.dueAt }).ok, true)

  const late = make(state, { symbol: 'LATE.HK' })
  const tooLate = settleForecast(state, late.id, { price: 100, now: late.dueAt + MAX_SETTLE_LATE_MS + 1 })
  assert.equal(tooLate.code, 'TOO_LATE')
  const edge = make(state, { symbol: 'EDGE.HK' })
  assert.equal(settleForecast(state, edge.id, { price: 100, now: edge.dueAt + MAX_SETTLE_LATE_MS }).ok, true)
})

s.test('settleForecast: up without a target uses the 0.1% flat band', () => {
  const state = defaultForecastState()
  const win = settle(state, make(state, { direction: 'up' }), { price: 105 })
  assert.equal(win.outcome, 'win')
  assert.equal(win.returnPct, 0.05)
  const loss = settle(state, make(state, { direction: 'up' }), { price: 95 })
  assert.equal(loss.outcome, 'loss')
  const flat = settle(state, make(state, { direction: 'up' }), { price: 100.05 })
  assert.equal(flat.outcome, 'flat')
  const noiseUp = settle(state, make(state, { direction: 'up' }), { price: 100.1 + 0.0001 })
  assert.equal(noiseUp.outcome, 'win')
})

s.test('settleForecast: up with a target is scored against the target, not the return', () => {
  const state = defaultForecastState()
  const target = make(state, { direction: 'up', targetPrice: 110, basePrice: 100 })
  const r = settle(state, target, { price: 110 })
  assert.equal(r.outcome, 'win', 'reaching the target exactly is a win')
  assert.equal(r.actualPrice, 110)
  const miss = settle(state, make(state, { direction: 'up', targetPrice: 110, basePrice: 100 }), { price: 109.99 })
  assert.equal(miss.outcome, 'loss')
})

s.test('settleForecast: down mirrors up and uses its own flat band', () => {
  const state = defaultForecastState()
  assert.equal(settle(state, make(state, { direction: 'down' }), { price: 95 }).outcome, 'win')
  assert.equal(settle(state, make(state, { direction: 'down' }), { price: 100.05 }).outcome, 'flat')
  assert.equal(settle(state, make(state, { direction: 'down' }), { price: 105 }).outcome, 'loss')
  assert.equal(settle(state, make(state, { direction: 'down', targetPrice: 90, basePrice: 100 }), { price: 90 }).outcome, 'win')
  assert.equal(settle(state, make(state, { direction: 'down', targetPrice: 90, basePrice: 100 }), { price: 90.01 }).outcome, 'loss')
})

s.test('settleForecast: sideways is judged by the +-5% band and goes flat without a base', () => {
  const state = defaultForecastState()
  const win = settle(state, make(state, { direction: 'sideways' }), { price: 104 })
  assert.equal(win.outcome, 'win')
  assert.equal(win.returnPct, 0.04)
  assert.equal(settle(state, make(state, { direction: 'sideways' }), { price: 105 }).outcome, 'win')
  assert.equal(settle(state, make(state, { direction: 'sideways' }), { price: 106 }).outcome, 'loss')
  const flat = settle(state, make(state, { direction: 'sideways', basePrice: undefined }), { price: 100 })
  assert.equal(flat.outcome, 'flat')
  assert.equal(flat.returnPct, null)
})

s.test('settleForecast: the grading price source decides priceWeak', () => {
  const state = defaultForecastState()
  const market = settle(state, make(state, { direction: 'up' }), { price: 105, priceSource: 'market' })
  assert.equal(market.priceSource, 'market')
  assert.equal(market.priceWeak, undefined)
  const caller = settle(state, make(state, { direction: 'up' }), { price: 105, priceSource: '调用方提供' })
  assert.equal(caller.priceWeak, true)
  assert.equal(caller.priceSource, '调用方提供')
  const unknown = settle(state, make(state, { direction: 'up' }), { price: 105, priceSource: 'N/A' })
  assert.equal(unknown.priceWeak, true)
  const blank = settle(state, make(state, { direction: 'up' }), { price: 105, priceSource: '   ' })
  assert.equal(blank.priceWeak, true)
  assert.equal(blank.priceSource, '未注明来源', 'a blank source is labelled, not dropped')
  const longSource = settle(state, make(state, { direction: 'up' }), { price: 105, priceSource: `  ${'s'.repeat(60)}  ` })
  assert.equal(longSource.priceSource.length, 40)
  assert.equal(longSource.priceWeak, undefined)
})

// -------------------------------------------------------------- forecastStats

s.test('forecastStats: empty ledger has null rates and a zero calibration delta', () => {
  assert.deepEqual(forecastStats(defaultForecastState(), { now: NOW }), {
    role: null, pipelineId: null, total: 0, settled: 0, open: 0, wins: 0, flats: 0,
    hitRate: null, eligible: 0, eligibleHitRate: null, brier: null, delta: 0, overdue: [],
  })
})

s.test('forecastStats: mixed outcomes produce explicit hitRate and Brier numbers', () => {
  const state = defaultForecastState()
  // A: up + target, win at 112, conf .9
  settle(state, make(state, { symbol: 'A', direction: 'up', targetPrice: 110, basePrice: 100, confidence: 0.9, role: 'short', pipelineId: 'PL000001' }), { price: 112 })
  // B: up, loss at 99, conf .8
  settle(state, make(state, { symbol: 'B', direction: 'up', confidence: 0.8, role: 'short' }), { price: 99 })
  // C: down, win at 90, conf .9
  settle(state, make(state, { symbol: 'C', direction: 'down', confidence: 0.9, role: 'long', pipelineId: 'PL000002' }), { price: 90 })
  // D/E: sideways win at 104 and loss at 110, conf .8
  settle(state, make(state, { symbol: 'D', direction: 'sideways', confidence: 0.8, role: 'long' }), { price: 104 })
  settle(state, make(state, { symbol: 'E', direction: 'sideways', confidence: 0.8, role: 'long' }), { price: 110 })
  // F: still open, due in the past relative to the stats clock.
  make(state, { symbol: 'F', direction: 'up', confidence: 0.7, role: 'allocator' })

  const r = forecastStats(state, { now: NOW + 2 * DAY })
  assert.equal(r.role, null)
  assert.equal(r.pipelineId, null)
  assert.equal(r.total, 6)
  assert.equal(r.settled, 5)
  assert.equal(r.open, 1)
  assert.equal(r.wins, 3)
  assert.equal(r.flats, 0)
  assert.equal(r.hitRate, 0.6)
  // (0.1^2 * 3 wins + 0.8^2 * 2 losses) / 5 = 0.268
  assert.equal(r.brier, 0.268)
  assert.equal(r.delta, 0, 'five settled at 60% is not a -5pp adjustment')
  assert.equal(r.overdue.length, 1)
  assert.equal(r.overdue[0].symbol, 'F')
})

s.test('forecastStats: role and pipeline scopes filter the population independently', () => {
  const state = defaultForecastState()
  settle(state, make(state, { symbol: 'A', direction: 'up', role: 'short', pipelineId: 'PL000001' }), { price: 105 })
  settle(state, make(state, { symbol: 'B', direction: 'up', role: 'long', pipelineId: 'PL000002' }), { price: 95 })
  make(state, { symbol: 'C', direction: 'up', role: 'allocator' }) // account-level open call

  const byRole = forecastStats(state, { role: 'short', now: NOW + 2 * DAY })
  assert.equal(byRole.total, 1)
  assert.equal(byRole.settled, 1)
  assert.equal(byRole.wins, 1)
  assert.equal(byRole.hitRate, 1)

  const byPipeline = forecastStats(state, { pipelineId: ' pl000001 ', now: NOW + 2 * DAY })
  assert.equal(byPipeline.pipelineId, 'PL000001')
  assert.equal(byPipeline.total, 2, 'PL000001 own call + the account-level call')
  assert.equal(byPipeline.settled, 1)
  assert.equal(byPipeline.wins, 1)
  assert.equal(forecastStats(state, { pipelineId: 'PL000002', now: NOW + 2 * DAY }).total, 2)
})

s.test('forecastStats: sinceDays drops old settled rows but keeps open calls', () => {
  const state = defaultForecastState()
  settle(state, make(state, { symbol: 'OLD', direction: 'up' }), { price: 105 })
  make(state, { symbol: 'OPEN', direction: 'up' })
  const r = forecastStats(state, { now: NOW + 2 * DAY, sinceDays: 0 })
  assert.equal(r.settled, 0, 'settledAt < cutoff with a zero window')
  assert.equal(r.open, 1)
  assert.equal(r.total, 1)
})

s.test('forecastStats: weak prices count as settled but are excluded from Brier', () => {
  const state = defaultForecastState()
  settle(state, make(state, { symbol: 'W', direction: 'up', confidence: 0.9 }), { price: 105, priceSource: null })
  const r = forecastStats(state, { now: NOW + 2 * DAY })
  assert.equal(r.settled, 1)
  assert.equal(r.wins, 1)
  assert.equal(r.hitRate, 1)
  assert.equal(r.brier, null, 'the only settled call has an unverifiable price')
  assert.equal(r.delta, 0, 'fewer than five settled calls')
})

s.test('forecastStats: flats are counted separately and earn a calibration bonus at 70%', () => {
  const state = defaultForecastState()
  for (let i = 0; i < 5; i += 1) {
    const item = settle(state, make(state, { symbol: `W${i}`, direction: 'up' }), { price: 105 })
    item.confidence = 0.9
  }
  const flat = settle(state, make(state, { symbol: 'FLAT', direction: 'sideways', basePrice: undefined }), { price: 100 })
  assert.equal(flat.outcome, 'flat')
  const r = forecastStats(state, { now: NOW + 2 * DAY })
  assert.equal(r.flats, 1)
  assert.equal(r.settled, 5)
  assert.equal(r.hitRate, 1)
  assert.equal(r.brier, 0.04) // (0.8 effective - 1)^2, five times: the cap is judged, not the raw 0.9
  assert.equal(r.delta, 0.03, 'five wins at 100% earns +3pp')
})

// ------------------------------------------------------------ confidenceAudit

s.test('confidenceAudit: empty ledger explains that nothing can be judged yet', () => {
  const r = confidenceAudit(defaultForecastState(), { items: [] })
  assert.deepEqual(r.rows, [])
  assert.equal(r.overconfident, 0)
  assert.equal(r.note, '还没有结算的预判，无法判断置信度是否虚高。')
  assert.equal(r.evidenceCount, 0)
  assert.equal(confidenceAudit(defaultForecastState(), undefined).evidenceCount, 0)
})

s.test('confidenceAudit: rows mark overconfident losers and the note counts them', () => {
  const state = {
    items: [
      { id: 'F1', symbol: 'A', confidence: 0.9, outcome: 'loss', returnPct: -0.1 },
      { id: 'F2', symbol: 'B', confidence: 0.9, outcome: 'win', returnPct: 0.2 },
      { id: 'F3', symbol: 'C', confidence: 0.5, outcome: 'loss', returnPct: -0.2 },
      { id: 'F4', symbol: 'D', confidence: 0.95, outcome: null, returnPct: null },
      { id: 'F5', symbol: 'E', confidence: 0.85, outcome: 'loss', returnPct: -0.05 },
    ],
  }
  const r = confidenceAudit(state, { items: [{}, {}] })
  assert.equal(r.rows.length, 4)
  assert.deepEqual(r.rows[0], {
    id: 'F1', symbol: 'A', confidence: 0.9, settled: 'loss', returnPct: -0.1, overconfidence: true,
  })
  assert.equal(r.rows[1].overconfidence, false)
  assert.equal(r.rows[2].overconfidence, false, '.5 is not high confidence')
  assert.equal(r.rows[3].overconfidence, true, '.85 losing is flagged')
  assert.equal(r.overconfident, 2)
  assert.equal(r.note, '4 条已结算，其中 2 条是「高置信度但判错」。')
  assert.equal(r.evidenceCount, 2)
})

s.test('confidenceAudit: limit keeps the newest rows (limit 0 means no slicing)', () => {
  const state = {
    items: Array.from({ length: 5 }, (_, i) => ({ id: `F${i}`, symbol: `S${i}`, confidence: 0.7, outcome: 'win', returnPct: 0.01 })),
  }
  assert.deepEqual(confidenceAudit(state, { items: [] }, { limit: 2 }).rows.map((r) => r.id), ['F3', 'F4'])
  // slice(-0) === slice(0), so limit 0 returns everything. Documented current behaviour.
  assert.deepEqual(confidenceAudit(state, { items: [] }, { limit: 0 }).rows.map((r) => r.id), ['F0', 'F1', 'F2', 'F3', 'F4'])
})

await s.run()

s.test('settleForecast: a settle more than a day late is weak, not evidence', () => {
  const state = defaultForecastState()
  const r = createForecast(state, { symbol: '700.hk', direction: 'up', confidence: 0.7, horizonDays: 1, basePrice: 100, baseSource: 'market', now: NOW })
  assert.equal(r.ok, true)
  const settled = settleForecast(state, r.item.id, { price: 105, now: NOW + DAY + 25 * 60 * 60 * 1000, priceSource: '腾讯财经' })
  assert.equal(settled.ok, true)
  assert.equal(settled.item.late, true)
  assert.equal(settled.item.priceWeak, true)
  const early = settleForecast(state, r.item.id, { price: 106, now: NOW + DAY + 60_000, priceSource: '腾讯财经' })
  assert.equal(early.code, 'ALREADY_SETTLED')
})

await s.run()
