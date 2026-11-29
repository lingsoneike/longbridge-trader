// White-box tests for lib/perf.js — performance readout, calibration nudge and
// per-pipeline ledger. Every fixture is local, `now` is always injected.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { performanceOf, calibrationFromTrades, pipelineLedger } from '../../lib/perf.js'

const s = suite('perf')

const DAY = 86_400_000
const HOUR = 3_600_000
const NOW = Date.UTC(2026, 0, 15, 12, 0, 0) // fixed; local time still well inside the day
const iso = (ms) => new Date(ms).toISOString()
const dayKey = (ms) => new Date(ms).toDateString()
const blankPool = (over = {}) => ({
  fills: 0, buys: 0, sells: 0, closes: 0, wins: 0, losses: 0, winRate: null,
  realized: 0, commission: 0, fees: 0, commissionOnly: 0, taxes: 0, volume: 0,
  openPositions: 0, openCost: 0, openValue: 0, shortUnrealized: 0, unrealized: 0,
  realizedToday: 0, lastFillAt: null, ...over,
})
const fill = (over = {}) => ({
  status: 'Filled', currency: 'HKD', ...over,
})

// ---------------------------------------------------------------- performanceOf

s.test('performanceOf: empty ledger yields blank pools, zero totals, no days', () => {
  const r = performanceOf({}, { now: NOW })
  assert.deepEqual(r.pools, {
    short: blankPool(), long: blankPool(), unassigned: blankPool(),
  })
  assert.deepEqual(r.byDay, [])
  assert.deepEqual(r.byRole, {})
  assert.deepEqual(r.byTier, {})
  assert.deepEqual(r.byPipeline, {})
  assert.deepEqual(r.byBook, {})
  assert.deepEqual(r.byCurrency, {})
  assert.deepEqual(r.totals, {
    fills: 0, realized: 0, fees: 0, commission: 0, commissionOnly: 0, taxes: 0,
    unrealized: 0, mixedCurrency: false, currencies: [],
  })
  assert.equal(r.days, 30)
})

s.test('performanceOf: one winning long round trip records exact P/L, fees and win rate', () => {
  const r = performanceOf({
    orders: [
      fill({ symbol: '700.HK', side: 'Buy', filledQuantity: 100, avgFillPrice: 10, commission: 5, feesTotal: 12, pool: 'long', role: 'long', pipeline: 'PL000001', filledAt: iso(NOW - 2 * HOUR) }),
      fill({ symbol: '700.HK', side: 'Sell', filledQuantity: 100, avgFillPrice: 12, commission: 5, feesTotal: 12, realizedPnl: 200, pool: 'long', role: 'long', pipeline: 'PL000001', filledAt: iso(NOW - HOUR) }),
    ],
  }, { now: NOW })
  assert.deepEqual(r.pools.long, blankPool({
    fills: 2, buys: 1, sells: 1, closes: 1, wins: 1, winRate: 1,
    realized: 200, commission: 24, fees: 24, commissionOnly: 10, taxes: 14,
    volume: 2200, realizedToday: 200, lastFillAt: iso(NOW - HOUR),
  }))
  assert.equal(r.pools.unassigned.fills, 0)
  assert.deepEqual(r.byRole.long, {
    fills: 2, buys: 1, sells: 1, wins: 1, losses: 0, winRate: 1, realized: 200,
  })
  assert.deepEqual(r.byTier.none, { closes: 1, wins: 1, losses: 0, winRate: 1, realized: 200 })
  assert.deepEqual(r.byPipeline.PL000001, {
    fills: 2, buys: 1, sells: 1, closes: 1, wins: 1, losses: 0, winRate: 1,
    realized: 200, commission: 24, commissionOnly: 10,
  })
  assert.deepEqual(r.byBook.paper, {
    fills: 2, buys: 1, sells: 1, closes: 1, wins: 1, losses: 0, winRate: 1,
    realized: 200, commission: 24, commissionOnly: 10,
  })
  assert.equal(r.byCurrency.HKD.realized, 200)
  assert.equal(r.byCurrency.HKD.taxes, 14)
  assert.equal(r.byCurrency.HKD.winRate, 1)
  assert.deepEqual(r.totals, {
    fills: 2, realized: 200, fees: 24, commission: 24, commissionOnly: 10, taxes: 14,
    unrealized: 0, mixedCurrency: false, currencies: ['HKD'],
  })
  assert.equal(r.byDay.length, 1)
  assert.deepEqual(r.byDay[0], { date: dayKey(NOW - HOUR), fills: 2, realized: 200, short: 0, long: 200 })
})

s.test('performanceOf: losing round trip has winRate 0 and negative realized', () => {
  const r = performanceOf({
    orders: [
      fill({ symbol: 'A', side: 'Buy', filledQuantity: 100, avgFillPrice: 20, pool: 'short', filledAt: iso(NOW - 2 * HOUR) }),
      fill({ symbol: 'A', side: 'Sell', filledQuantity: 100, avgFillPrice: 15, realizedPnl: -500, pool: 'short', filledAt: iso(NOW - HOUR) }),
    ],
  }, { now: NOW })
  assert.equal(r.pools.short.losses, 1)
  assert.equal(r.pools.short.wins, 0)
  assert.equal(r.pools.short.closes, 1)
  assert.equal(r.pools.short.winRate, 0)
  assert.equal(r.pools.short.realized, -500)
  assert.equal(r.byDay[0].short, -500)
})

s.test('performanceOf: closing at exactly zero P/L is not a win and leaves winRate null', () => {
  const r = performanceOf({
    orders: [
      fill({ symbol: 'Z', side: 'Buy', filledQuantity: 100, avgFillPrice: 10, pool: 'long', filledAt: iso(NOW - 2 * HOUR) }),
      fill({ symbol: 'Z', side: 'Sell', filledQuantity: 100, avgFillPrice: 10, realizedPnl: 0, pool: 'long', filledAt: iso(NOW - HOUR) }),
    ],
  }, { now: NOW })
  assert.equal(r.pools.long.closes, 1)
  assert.equal(r.pools.long.wins, 0)
  assert.equal(r.pools.long.losses, 0)
  assert.equal(r.pools.long.winRate, null)
  assert.equal(r.pools.long.realized, 0)
})

s.test('performanceOf: a scale-out in two sells counts as one closed episode', () => {
  const r = performanceOf({
    orders: [
      fill({ symbol: 'S', side: 'Buy', filledQuantity: 300, avgFillPrice: 10, pool: 'long', filledAt: iso(NOW - 3 * HOUR) }),
      fill({ symbol: 'S', side: 'Sell', filledQuantity: 100, avgFillPrice: 11, realizedPnl: 100, pool: 'long', filledAt: iso(NOW - 2 * HOUR) }),
      fill({ symbol: 'S', side: 'Sell', filledQuantity: 200, avgFillPrice: 12, realizedPnl: 200, pool: 'long', filledAt: iso(NOW - HOUR) }),
    ],
  }, { now: NOW })
  assert.equal(r.pools.long.fills, 3)
  assert.equal(r.pools.long.sells, 2)
  assert.equal(r.pools.long.closes, 1, 'two sells are one decision, not two')
  assert.equal(r.pools.long.wins, 1)
  assert.equal(r.pools.long.realized, 300)
  assert.equal(r.pools.long.winRate, 1)
})

s.test('performanceOf: a partially sold position is still open (no close, no win)', () => {
  const r = performanceOf({
    orders: [
      fill({ symbol: 'P', side: 'Buy', filledQuantity: 100, avgFillPrice: 10, pool: 'long', filledAt: iso(NOW - 2 * HOUR) }),
      fill({ symbol: 'P', side: 'Sell', filledQuantity: 40, avgFillPrice: 11, realizedPnl: 40, pool: 'long', filledAt: iso(NOW - HOUR) }),
    ],
  }, { now: NOW })
  assert.equal(r.pools.long.realized, 40)
  assert.equal(r.pools.long.closes, 0)
  assert.equal(r.pools.long.winRate, null)
})

s.test('performanceOf: unknown pool falls into unassigned and role defaults to the pool id', () => {
  const r = performanceOf({
    orders: [
      fill({ symbol: 'U', side: 'Buy', filledQuantity: 10, avgFillPrice: 5, pool: 'weird', filledAt: iso(NOW - HOUR) }),
    ],
  }, { now: NOW })
  assert.equal(r.pools.unassigned.fills, 1)
  assert.equal(r.pools.weird, undefined)
  assert.equal(r.byRole.unassigned.fills, 1)
  assert.equal(r.pools.unassigned.volume, 50)
})

s.test('performanceOf: fee fallback order is feesTotal -> fees.total -> commission, taxes is the rest', () => {
  const r = performanceOf({
    orders: [
      fill({ symbol: 'F1', side: 'Buy', filledQuantity: 10, avgFillPrice: 10, pool: 'long', feesTotal: 15, commission: 5, filledAt: iso(NOW - 3 * HOUR) }),
      fill({ symbol: 'F2', side: 'Buy', filledQuantity: 10, avgFillPrice: 10, pool: 'long', fees: { total: 8 }, filledAt: iso(NOW - 2 * HOUR) }),
      fill({ symbol: 'F3', side: 'Buy', filledQuantity: 10, avgFillPrice: 10, pool: 'long', commission: 6, filledAt: iso(NOW - HOUR) }),
    ],
  }, { now: NOW })
  assert.equal(r.pools.long.fills, 3)
  assert.equal(r.pools.long.fees, 29) // 15 + 8 + 6
  assert.equal(r.pools.long.commissionOnly, 11) // 5 + 0 + 6
  assert.equal(r.pools.long.taxes, 18) // (15-5) + (8-0) + (6-6)
  assert.equal(r.pools.long.commission, 29)
})

s.test('performanceOf: multi-currency keeps per-currency buckets and flags mixed totals', () => {
  const r = performanceOf({
    orders: [
      fill({ symbol: 'US1', side: 'Buy', filledQuantity: 10, avgFillPrice: 10, currency: 'usd', feesTotal: 8, pool: 'long', filledAt: iso(NOW - 2 * HOUR) }),
      fill({ symbol: 'HK1', side: 'Buy', filledQuantity: 10, avgFillPrice: 10, currency: 'HKD', feesTotal: 15, commission: 5, pool: 'short', filledAt: iso(NOW - HOUR) }),
    ],
  }, { now: NOW })
  assert.deepEqual(r.totals.currencies, ['HKD', 'USD'])
  assert.equal(r.totals.mixedCurrency, true)
  assert.equal(r.totals.fees, 23)
  assert.equal(r.totals.taxes, 18)
  assert.equal(r.byCurrency.USD.fees, 8)
  assert.equal(r.byCurrency.USD.taxes, 8)
  assert.equal(r.byCurrency.HKD.fees, 15)
  assert.equal(r.byCurrency.HKD.taxes, 10)
})

s.test('performanceOf: window filter uses injected now; the exact boundary is included', () => {
  const state = {
    orders: [
      fill({ symbol: 'OLD', side: 'Buy', filledQuantity: 10, avgFillPrice: 1, pool: 'long', filledAt: iso(NOW - 31 * DAY) }),
      fill({ symbol: 'EDGE', side: 'Buy', filledQuantity: 10, avgFillPrice: 1, pool: 'long', filledAt: iso(NOW - 30 * DAY) }),
      fill({ symbol: 'NEW', side: 'Buy', filledQuantity: 10, avgFillPrice: 1, pool: 'short', filledAt: iso(NOW - DAY) }),
    ],
  }
  const r = performanceOf(state, { now: NOW, days: 30 })
  assert.equal(r.pools.long.fills, 1, 'old fill excluded, exact-boundary fill kept')
  assert.equal(r.pools.short.fills, 1)
  assert.equal(r.byCurrency.HKD.fills, 2)
  assert.equal(r.byDay.length, 2)
  const r7 = performanceOf(state, { now: NOW, days: 7 })
  assert.equal(r7.totals.fills, 1)
  assert.equal(r7.days, 7)
})

s.test('performanceOf: zero-fill orders are skipped, partial fills still count', () => {
  const r = performanceOf({
    orders: [
      fill({ symbol: 'C', side: 'Buy', status: 'Canceled', filledQuantity: 5, avgFillPrice: 2, pool: 'long', filledAt: iso(NOW - 2 * HOUR) }),
      fill({ symbol: 'P', side: 'Buy', status: 'Pending', quantity: 10, filledQuantity: 0, avgFillPrice: 2, pool: 'short', filledAt: iso(NOW - HOUR) }),
      fill({ symbol: 'N', side: 'Buy', quantity: 10, avgFillPrice: 3, pool: 'long', filledAt: iso(NOW - HOUR) }),
    ],
  }, { now: NOW })
  assert.equal(r.pools.long.fills, 2) // canceled-with-fill + filled order without filledQuantity
  assert.equal(r.pools.short.fills, 0)
  assert.equal(r.pools.long.volume, 5 * 2 + 10 * 3)
})

s.test('performanceOf: open longs and shorts mark to priceMap and carry unrealized P/L', () => {
  const r = performanceOf({
    orders: [],
    positions: {
      '700.HK': { symbol: '700.HK', quantity: 10, avgCost: 100, pool: 'long', currency: 'HKD' },
      'ZERO.HK': { symbol: 'ZERO.HK', quantity: 0, avgCost: 5, pool: 'long', currency: 'HKD' },
      'NOPRICE.HK': { symbol: 'NOPRICE.HK', quantity: 2, avgCost: 50, pool: 'weird', currency: 'HKD' },
    },
    shorts: {
      '5.HK': { symbol: '5.HK', quantity: 10, avgPrice: 50, pool: 'short', currency: 'HKD' },
    },
  }, { now: NOW, priceMap: { '700.HK': { lastDone: 110 }, '5.HK': { lastDone: 40 } } })
  assert.equal(r.pools.long.openPositions, 1)
  assert.equal(r.pools.long.openCost, 1000)
  assert.equal(r.pools.long.openValue, 1100)
  assert.equal(r.pools.long.unrealized, 100)
  assert.equal(r.pools.unassigned.openPositions, 1) // no price -> mark = avgCost
  assert.equal(r.pools.unassigned.unrealized, 0)
  assert.equal(r.pools.short.openPositions, 1)
  assert.equal(r.pools.short.shortUnrealized, 100)
  assert.equal(r.pools.short.unrealized, 100)
  assert.equal(r.totals.unrealized, 200)
})

s.test('performanceOf: short open/cover uses OpenShort/CloseShort, not side', () => {
  const r = performanceOf({
    orders: [
      fill({ symbol: 'SH', side: 'Sell', filledQuantity: 100, avgFillPrice: 20, effect: 'OpenShort', pool: 'short', filledAt: iso(NOW - 2 * HOUR) }),
      fill({ symbol: 'SH', side: 'Buy', filledQuantity: 100, avgFillPrice: 18, effect: 'CloseShort', realizedPnl: 200, pool: 'short', filledAt: iso(NOW - HOUR) }),
    ],
  }, { now: NOW })
  assert.equal(r.pools.short.buys, 1, 'a cover is a buy trade')
  assert.equal(r.pools.short.sells, 1)
  assert.equal(r.pools.short.closes, 1)
  assert.equal(r.pools.short.wins, 1)
  assert.equal(r.pools.short.realized, 200)
  assert.equal(r.byDay[0].short, 200)
  assert.equal(r.byDay[0].long, 0)
})

s.test('performanceOf: dividends are realized P/L; wrong kind, zero net and stale ones are ignored', () => {
  const r = performanceOf({
    orders: [],
    adjustments: [
      {
        kind: 'dividend',
        at: iso(NOW - HOUR),
        records: [
          { net: 50, pool: 'long', currency: 'USD', pipeline: 'PL000009' },
          { net: 0, pool: 'long', currency: 'USD' },
          { net: 25, pool: 'odd', currency: 'HKD' },
        ],
      },
      { kind: 'split', at: iso(NOW - HOUR), records: [{ net: 99, pool: 'long' }] },
      { kind: 'dividend', at: iso(NOW - 40 * DAY), records: [{ net: 77, pool: 'long' }] },
      { kind: 'dividend', at: 'not-a-date', records: [{ net: 11, pool: 'long' }] },
    ],
  }, { now: NOW, days: 30 })
  assert.equal(r.pools.long.realized, 50)
  assert.equal(r.pools.unassigned.realized, 25)
  assert.equal(r.pools.long.realizedToday, 50)
  assert.equal(r.byCurrency.USD.realized, 50)
  assert.equal(r.byCurrency.HKD.realized, 25)
  assert.equal(r.byPipeline.PL000009.realized, 50)
  assert.equal(r.byDay.length, 1)
  assert.equal(r.byDay[0].realized, 75)
})

s.test('performanceOf: split attribution credits every pipeline and tier, closes counted once each', () => {
  const r = performanceOf({
    orders: [
      fill({ symbol: 'X', side: 'Buy', filledQuantity: 100, avgFillPrice: 10, pool: 'long', pipeline: 'PL000001', filledAt: iso(NOW - 3 * HOUR) }),
      fill({
        symbol: 'X', side: 'Sell', filledQuantity: 100, avgFillPrice: 12, pool: 'long', pipeline: 'PL000001',
        realizedPnl: 100, realizedByPipeline: { PL000001: 60, PL000002: 40 },
        realizedByTier: { wire: 60, filing: -10 }, filledAt: iso(NOW - HOUR),
      }),
    ],
  }, { now: NOW })
  assert.deepEqual(r.byPipeline.PL000001, {
    fills: 2, buys: 1, sells: 1, closes: 1, wins: 1, losses: 0, winRate: 1,
    realized: 60, commission: 0, commissionOnly: 0,
  })
  assert.deepEqual(r.byPipeline.PL000002, {
    fills: 0, buys: 0, sells: 0, closes: 1, wins: 1, losses: 0, winRate: 1,
    realized: 40, commission: 0, commissionOnly: 0,
  })
  assert.deepEqual(r.byTier.wire, { closes: 1, wins: 1, losses: 0, winRate: 1, realized: 60 })
  assert.deepEqual(r.byTier.filing, { closes: 1, wins: 0, losses: 1, winRate: 0, realized: -10 })
  assert.equal(r.pools.long.realized, 100)
})

s.test('performanceOf: an empty pipeline split falls back to the order pipeline and books a loss', () => {
  // lib/perf.js:192-209 — the order names a pipeline but credits nothing (an empty
  // split object), so the whole order P/L lands on its own pipeline. Line 239 then
  // books that negative amount as a loss on the per-pipeline bucket.
  const r = performanceOf({
    orders: [
      fill({ symbol: 'FALL', side: 'Buy', filledQuantity: 100, avgFillPrice: 10, pool: 'long', pipeline: 'PL000009', filledAt: iso(NOW - 3 * HOUR) }),
      fill({
        symbol: 'FALL', side: 'Sell', filledQuantity: 100, avgFillPrice: 12, pool: 'long', pipeline: 'PL000009',
        realizedPnl: -50, realizedByPipeline: {}, filledAt: iso(NOW - HOUR),
      }),
    ],
  }, { now: NOW })
  assert.deepEqual(r.byPipeline.PL000009, {
    fills: 2, buys: 1, sells: 1, closes: 1, wins: 0, losses: 1, winRate: 0,
    realized: -50, commission: 0, commissionOnly: 0,
  })
  assert.deepEqual(r.byTier.none, { closes: 1, wins: 0, losses: 1, winRate: 0, realized: -50 })
  assert.equal(r.pools.long.realized, -50)
  assert.equal(r.pools.long.losses, 1)
  assert.equal(r.pools.long.winRate, 0)
})

s.test('performanceOf: shadow fills are kept in their own book bucket', () => {
  const r = performanceOf({
    orders: [
      fill({ symbol: 'SHADOW', side: 'Buy', filledQuantity: 10, avgFillPrice: 10, book: 'shadow', pool: 'long', filledAt: iso(NOW - 2 * HOUR) }),
      fill({ symbol: 'PAPER', side: 'Buy', filledQuantity: 10, avgFillPrice: 10, pool: 'long', filledAt: iso(NOW - HOUR) }),
    ],
  }, { now: NOW })
  assert.equal(r.byBook.shadow.fills, 1)
  assert.equal(r.byBook.shadow.buys, 1)
  assert.equal(r.byBook.paper.fills, 1)
  assert.equal(r.pools.long.fills, 2)
})

s.test('performanceOf: realizedToday only counts fills from today', () => {
  const r = performanceOf({
    orders: [
      fill({ symbol: 'Y1', side: 'Buy', filledQuantity: 10, avgFillPrice: 10, pool: 'long', filledAt: iso(NOW - 2 * DAY) }),
      fill({ symbol: 'Y1', side: 'Sell', filledQuantity: 10, avgFillPrice: 11, realizedPnl: 10, pool: 'long', filledAt: iso(NOW - 2 * DAY + HOUR) }),
      fill({ symbol: 'Y2', side: 'Buy', filledQuantity: 10, avgFillPrice: 10, pool: 'long', filledAt: iso(NOW - HOUR) }),
      fill({ symbol: 'Y2', side: 'Sell', filledQuantity: 10, avgFillPrice: 11, realizedPnl: 20, pool: 'long', filledAt: iso(NOW - 30 * 60_000) }),
    ],
  }, { now: NOW })
  assert.equal(r.pools.long.realized, 30)
  assert.equal(r.pools.long.realizedToday, 20)
})

s.test('performanceOf: an episode that reopens with a new buy closes independently', () => {
  const orders = [
    fill({ symbol: 'R', side: 'Buy', filledQuantity: 10, avgFillPrice: 10, pool: 'long', filledAt: iso(NOW - 5 * HOUR) }),
    fill({ symbol: 'R', side: 'Sell', filledQuantity: 10, avgFillPrice: 11, realizedPnl: 10, pool: 'long', filledAt: iso(NOW - 4 * HOUR) }),
    fill({ symbol: 'R', side: 'Buy', filledQuantity: 10, avgFillPrice: 10, pool: 'long', filledAt: iso(NOW - 3 * HOUR) }),
    fill({ symbol: 'R', side: 'Sell', filledQuantity: 10, avgFillPrice: 9, realizedPnl: -10, pool: 'long', filledAt: iso(NOW - 2 * HOUR) }),
  ]
  const r = performanceOf({ orders }, { now: NOW })
  assert.equal(r.pools.long.closes, 2)
  assert.equal(r.pools.long.wins, 1)
  assert.equal(r.pools.long.losses, 1)
  assert.equal(r.pools.long.realized, 0)
  assert.equal(r.pools.long.winRate, 0.5)
})

s.test('performanceOf: byDay rows are sorted by actual day, not by weekday string', () => {
  // The date label starts with the weekday ("Fri Jan 16 2026"), so a string
  // compare put Friday before Thursday; rows are now parsed before sorting.
  const now = Date.UTC(2026, 0, 17, 12, 0, 0)
  const r = performanceOf({
    orders: [],
    adjustments: [
      { kind: 'dividend', at: iso(now - 2 * DAY), records: [{ net: 10, pool: 'long' }] }, // Thu Jan 15
      { kind: 'dividend', at: iso(now - DAY), records: [{ net: 20, pool: 'long' }] }, // Fri Jan 16
    ],
  }, { now })
  assert.equal(r.byDay.length, 2)
  assert.equal(r.byDay[0].date, dayKey(now - 2 * DAY))
  assert.equal(r.byDay[0].realized, 10)
  assert.equal(r.byDay[1].date, dayKey(now - DAY))
  assert.equal(r.byDay[1].realized, 20)
})

// ------------------------------------------------------- calibrationFromTrades

s.test('calibrationFromTrades: empty performance yields empty role/tier maps', () => {
  assert.deepEqual(calibrationFromTrades({}), { roles: {}, tiers: {}, minSample: 5 })
  assert.deepEqual(calibrationFromTrades({ byRole: {}, byTier: {} }), { roles: {}, tiers: {}, minSample: 5 })
})

s.test('calibrationFromTrades: applies +3pp/-5pp/0 at the documented thresholds', () => {
  const r = calibrationFromTrades({
    byRole: {
      good: { wins: 4, losses: 1, winRate: 0.8, realized: 100 },
      bad: { wins: 2, losses: 3, winRate: 0.4 },
      middle: { wins: 3, losses: 2, winRate: 0.6 },
      empty: { wins: 0, losses: 0, winRate: null },
      small: { wins: 3, losses: 0, winRate: 1 },
    },
    byTier: { wire: { wins: 5, losses: 0, winRate: 1, realized: 50 } },
  })
  assert.deepEqual(r.roles.good, { delta: 0.03, sample: 5, winRate: 0.8, realized: 100, closed: 5 })
  // realized is copied verbatim from the bucket, so a bucket without it yields
  // an explicit `undefined` here.
  assert.deepEqual(r.roles.bad, { delta: -0.05, sample: 5, winRate: 0.4, realized: undefined, closed: 5 })
  assert.deepEqual(r.roles.middle, { delta: 0, sample: 5, winRate: 0.6, realized: undefined, closed: 5 })
  assert.deepEqual(r.roles.empty, { delta: 0, sample: 0, winRate: null, realized: undefined, closed: 0 })
  assert.deepEqual(r.roles.small, { delta: 0, sample: 3, winRate: 1, realized: undefined, closed: 3 })
  assert.deepEqual(r.tiers.wire, { delta: 0.03, sample: 5, winRate: 1, realized: 50, closed: 5 })
  assert.equal(r.minSample, 5)
})

s.test('calibrationFromTrades: custom minSample suppresses every adjustment', () => {
  const r = calibrationFromTrades({
    byRole: { good: { wins: 5, losses: 0, winRate: 1, realized: 10 } },
    byTier: { filing: { wins: 6, losses: 0, winRate: 1 } },
  }, { minSample: 10 })
  assert.equal(r.roles.good.delta, 0)
  assert.equal(r.tiers.filing.delta, 0)
  assert.equal(r.minSample, 10)
})

// ------------------------------------------------------------ pipelineLedger

s.test('pipelineLedger: unknown pipeline and null ledger give empty stats', () => {
  const emptyStats = {
    fills: 0, buys: 0, sells: 0, closes: 0, wins: 0, losses: 0, winRate: null,
    realized: 0, commission: 0, volume: 0, avgHoldDays: null,
    firstFillAt: null, lastFillAt: null, best: null, worst: null, bySymbol: {},
  }
  const r = pipelineLedger({}, 'nope')
  assert.equal(r.pipelineId, 'NOPE')
  assert.deepEqual(r.fills, [])
  assert.deepEqual(r.stats, emptyStats)
  const rNull = pipelineLedger(null, 'x')
  assert.deepEqual(rNull.stats, emptyStats)
})

s.test('pipelineLedger: builds fills, holding period, best/worst and per-symbol stats', () => {
  const state = {
    orders: [
      fill({ id: 'b1', pipeline: 'PL000001', symbol: 'X', side: 'Buy', filledQuantity: 50, avgFillPrice: 10, commission: 2, filledAt: iso(NOW - 4 * DAY) }),
      fill({ id: 'b2', pipeline: 'pl000001', symbol: 'X', side: 'Buy', filledQuantity: 50, avgFillPrice: 12, commission: 2, filledAt: iso(NOW - 2 * DAY) }),
      fill({ id: 's1', pipeline: 'PL000001', symbol: 'X', side: 'Sell', filledQuantity: 60, avgFillPrice: 15, commission: 3, realizedPnl: 250, filledAt: iso(NOW) }),
      fill({
        id: 's2', pipeline: 'PL000002', symbol: 'Y', side: 'Sell', filledQuantity: 10, avgFillPrice: 5,
        commission: 1, realizedPnl: -30, realizedByPipeline: { PL000002: -20, PL000001: -10 }, filledAt: iso(NOW - DAY),
      }),
      fill({ id: 'p1', status: 'Partial', pipeline: 'PL000001', symbol: 'Z', side: 'Buy', filledQuantity: 5, avgFillPrice: 1, filledAt: iso(NOW) }),
    ],
  }
  const r = pipelineLedger(state, 'pl000001')
  assert.equal(r.pipelineId, 'PL000001')
  assert.equal(r.stats.fills, 4)
  assert.equal(r.stats.buys, 2)
  assert.equal(r.stats.sells, 2)
  assert.equal(r.stats.closes, 2)
  assert.equal(r.stats.wins, 1)
  assert.equal(r.stats.losses, 1)
  assert.equal(r.stats.winRate, 0.5)
  assert.equal(r.stats.realized, 240) // 250 + (-10) shared slice
  assert.equal(r.stats.commission, 8)
  assert.equal(r.stats.volume, 500 + 600 + 900 + 50)
  assert.equal(r.stats.avgHoldDays, 3) // 4 days on 50 shares + 2 days on 10 shares
  assert.equal(r.stats.firstFillAt, iso(NOW - 4 * DAY))
  assert.equal(r.stats.lastFillAt, iso(NOW))
  assert.deepEqual(r.stats.best, { id: 's1', symbol: 'X', at: iso(NOW), realized: 250 })
  assert.deepEqual(r.stats.worst, { id: 's2', symbol: 'Y', at: iso(NOW - DAY), realized: -10 })
  assert.deepEqual(r.stats.bySymbol.X, {
    symbol: 'X', fills: 3, closes: 1, wins: 1, losses: 0, realized: 250, buyNotional: 1100,
  })
  assert.deepEqual(r.stats.bySymbol.Y, {
    symbol: 'Y', fills: 1, closes: 1, wins: 0, losses: 1, realized: -10, buyNotional: 0,
  })
  assert.deepEqual(r.fills.map((f) => f.id), ['s1', 's2', 'b2', 'b1'])
  assert.equal(r.fills[0].realized, 250)
  assert.deepEqual(r.fills[2], {
    id: 'b2', at: iso(NOW - 2 * DAY), symbol: 'X', side: 'Buy', quantity: 50, price: 12,
    notional: 600, commission: 2, realized: null, book: 'paper', pool: null,
    currency: 'HKD', ticketId: null, role: null,
  })
})

s.test('pipelineLedger: a shared sell credits its slice to a pipeline that did not place it', () => {
  const r = pipelineLedger({
    orders: [
      fill({ symbol: 'S', side: 'Sell', filledQuantity: 10, avgFillPrice: 5, realizedPnl: 0, realizedByPipeline: { PL000001: 33 }, pipeline: 'PL000002', filledAt: iso(NOW) }),
    ],
  }, 'PL000001')
  assert.equal(r.stats.fills, 1)
  assert.equal(r.stats.sells, 1)
  assert.equal(r.stats.realized, 33)
  assert.equal(r.stats.wins, 1)
})

s.test('pipelineLedger: a sell without a matching buy still counts but has no holding period', () => {
  const r = pipelineLedger({
    orders: [
      fill({ symbol: 'Q', side: 'Sell', filledQuantity: 10, avgFillPrice: 5, realizedPnl: -7, pipeline: 'PL000001', filledAt: iso(NOW) }),
    ],
  }, 'PL000001')
  assert.equal(r.stats.closes, 1)
  assert.equal(r.stats.losses, 1)
  assert.equal(r.stats.avgHoldDays, null)
})

s.test('pipelineLedger: LIMIT newest-first is clamped to 1..500', () => {
  const orders = Array.from({ length: 501 }, (_, i) => fill({
    id: `o${i}`, pipeline: 'PL000001', symbol: 'X', side: 'Buy', filledQuantity: 1,
    avgFillPrice: 1, filledAt: iso(NOW - (500 - i) * 60_000),
  }))
  const r = pipelineLedger({ orders }, 'PL000001')
  assert.equal(r.stats.fills, 501)
  assert.equal(r.fills.length, 50, 'default limit is 50')
  assert.equal(r.fills[0].id, 'o500')
  assert.equal(pipelineLedger({ orders }, 'PL000001', { limit: 2 }).fills.length, 2)
  assert.equal(pipelineLedger({ orders }, 'PL000001', { limit: 0 }).fills.length, 50, '0 falls back to the default 50')
  assert.equal(pipelineLedger({ orders }, 'PL000001', { limit: -1 }).fills.length, 1)
  assert.equal(pipelineLedger({ orders }, 'PL000001', { limit: 1e9 }).fills.length, 500, 'capped at 500')
})

s.test('pipelineLedger: orders without timestamps are included but first/last fill stay null', () => {
  const r = pipelineLedger({
    orders: [
      { id: 'nt', status: 'Filled', pipeline: 'PL000001', symbol: 'N', side: 'Buy', filledQuantity: 3, avgFillPrice: 2 },
    ],
  }, 'PL000001')
  assert.equal(r.stats.fills, 1)
  assert.equal(r.fills[0].at, null)
  assert.equal(r.stats.firstFillAt, null)
  assert.equal(r.stats.lastFillAt, null)
})

await s.run()
