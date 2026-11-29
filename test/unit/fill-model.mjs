// White-box tests for lib/fill-model.js: the two realism knobs on paper fills.
//
// The model answers two questions the old ledger answered with "yes":
//  - is there traded volume left for this order today?
//  - was the limit price crossed, or merely touched?
// Both defaults are conservative, so a missing input must reduce fills, never
// increase them.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import {
  DEFAULT_PARTICIPATION_RATE,
  crossesQueue,
  describeFillLimits,
  volumeBaseline,
  volumeDayKey,
  volumeRoom,
} from '../../lib/fill-model.js'

const s = suite('fill-model')

s.test('DEFAULT_PARTICIPATION_RATE is the conservative five percent', () => {
  assert.equal(DEFAULT_PARTICIPATION_RATE, 0.05)
})

s.test('volumeRoom: no traded volume means the cap is unknown, not zero', () => {
  const room = volumeRoom({ quantity: 100, volume: null, participationRate: 0.05 })
  assert.equal(room.known, false)
  assert.equal(room.room, null)
  assert.equal(room.rate, 0.05)
  const missing = volumeRoom({ quantity: 100 })
  assert.equal(missing.known, false)
})

s.test('volumeRoom: five percent of a million shares allows 50k, minus what is filled', () => {
  const room = volumeRoom({ quantity: 1000, filledQuantity: 0, volume: 1_000_000, participationRate: 0.05 })
  assert.equal(room.known, true)
  assert.equal(room.allowedTotal, 50_000)
  assert.equal(room.room, 50_000)
  const partial = volumeRoom({ quantity: 1000, filledQuantity: 1000, volume: 1_000_000, participationRate: 0.05 })
  assert.equal(partial.room, 49_000)
})

s.test('volumeRoom: the baseline is subtracted so one order cannot re-spend the same volume', () => {
  // 30k shares had already traded when this order joined the queue; only the
  // remaining 70k of the day's volume counts toward its 5%.
  const room = volumeRoom({ quantity: 1000, volume: 100_000, baseline: 30_000, participationRate: 0.1 })
  assert.equal(room.allowedTotal, 7_000)
  assert.equal(room.room, 7_000)
})

s.test('volumeRoom: a baseline above the volume cannot make the room negative', () => {
  const room = volumeRoom({ quantity: 10, volume: 1000, baseline: 5000, participationRate: 0.05 })
  assert.equal(room.allowedTotal, 0)
  assert.equal(room.room, 0)
})

s.test('volumeRoom: a zero or bogus rate falls back to the default, never to unlimited', () => {
  const zero = volumeRoom({ quantity: 10, volume: 1_000_000, participationRate: 0 })
  assert.equal(zero.rate, DEFAULT_PARTICIPATION_RATE)
  const junk = volumeRoom({ quantity: 10, volume: 1_000_000, participationRate: 'lots' })
  assert.equal(junk.rate, DEFAULT_PARTICIPATION_RATE)
  const huge = volumeRoom({ quantity: 10, volume: 1_000_000, participationRate: 4 })
  assert.equal(huge.rate, 1, 'above 100% is nonsense; cap it')
})

s.test('volumeRoom: volume of zero means no room at all', () => {
  const room = volumeRoom({ quantity: 10, volume: 0, participationRate: 0.05 })
  assert.equal(room.known, true)
  assert.equal(room.room, 0)
})

s.test('volumeBaseline: same day keeps the baseline, a new day resets it', () => {
  const order = { volumeAtPlace: 12_000, volumeDate: '2026-11-28' }
  assert.deepEqual(
    volumeBaseline({ order, volume: 50_000, dayKey: '2026-11-28', previousDayKey: '2026-11-28' }),
    { baseline: 12_000, reset: false },
  )
  assert.deepEqual(
    volumeBaseline({ order, volume: 50_000, dayKey: '2026-11-29', previousDayKey: '2026-11-28' }),
    { baseline: 0, reset: true },
  )
})

s.test('volumeBaseline: an order with no stored date resets instead of subtracting stale volume', () => {
  assert.deepEqual(volumeBaseline({ order: {}, volume: 1000, dayKey: '2026-11-29' }), { baseline: 0, reset: true })
  assert.deepEqual(volumeBaseline({ order: null, volume: 1000, dayKey: 'x' }), { baseline: 0, reset: true })
  assert.deepEqual(volumeBaseline({ order: null, volume: 1000 }), { baseline: 0, reset: true })
})

s.test('volumeBaseline: an unparseable stored volume is not a baseline', () => {
  const order = { volumeAtPlace: 'lots', volumeDate: '2026-11-29' }
  assert.deepEqual(
    volumeBaseline({ order, volume: 1000, dayKey: '2026-11-29', previousDayKey: '2026-11-29' }),
    { baseline: 0, reset: false },
  )
})

s.test('volumeDayKey: UTC day, stable within the day', () => {
  assert.equal(volumeDayKey(new Date('2026-11-29T00:00:00Z')), '2026-11-29')
  assert.equal(volumeDayKey(new Date('2026-11-29T23:59:59Z')), '2026-11-29')
  assert.equal(volumeDayKey(new Date('2026-11-30T00:00:01Z')), '2026-11-30')
  assert.equal(volumeDayKey(new Date(NaN)), null)
})

s.test('crossesQueue: default needs a crossed price, a touch is not enough', () => {
  // Buy: you must be able to buy cheaper than your limit.
  assert.equal(crossesQueue({ side: 'Buy', last: 100, limit: 100 }), false)
  assert.equal(crossesQueue({ side: 'Buy', last: 99.9, limit: 100 }), true)
  assert.equal(crossesQueue({ side: 'Buy', last: 100.1, limit: 100 }), false)
  // Sell: you must be able to sell above your limit.
  assert.equal(crossesQueue({ side: 'Sell', last: 100, limit: 100 }), false)
  assert.equal(crossesQueue({ side: 'Sell', last: 100.1, limit: 100 }), true)
  assert.equal(crossesQueue({ side: 'Sell', last: 99.9, limit: 100 }), false)
})

s.test('crossesQueue: fillOnTouch restores the old touch semantics', () => {
  assert.equal(crossesQueue({ side: 'Buy', last: 100, limit: 100, fillOnTouch: true }), true)
  assert.equal(crossesQueue({ side: 'Sell', last: 100, limit: 100, fillOnTouch: true }), true)
  assert.equal(crossesQueue({ side: 'Buy', last: 101, limit: 100, fillOnTouch: true }), false)
})

s.test('crossesQueue: unknown side or price never fills', () => {
  assert.equal(crossesQueue({ side: 'Hold', last: 1, limit: 2 }), false)
  assert.equal(crossesQueue({ side: 'Buy', last: NaN, limit: 2 }), false)
  assert.equal(crossesQueue({ side: 'Buy', last: 1, limit: null }), false)
  assert.equal(crossesQueue({}), false)
})

s.test('describeFillLimits: both knobs are stated in one line', () => {
  const strict = describeFillLimits({ participationRate: 0.05, fillOnTouch: false })
  assert.match(strict, /5%/, 'the participation rate must be visible as a percent')
  assert.match(strict, /穿价/)
  const loose = describeFillLimits({ participationRate: 0.2, fillOnTouch: true })
  assert.match(loose, /20%/)
  assert.match(loose, /触及/)
  // Missing config still describes the defaults rather than printing NaN.
  const empty = describeFillLimits({})
  assert.match(empty, /5%/)
})

await s.run()
