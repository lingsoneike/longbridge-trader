// White-box tests for lib/session.js: symbol → market session with holidays and
// an injectable clock.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { sessionFor } from '../../lib/session.js'

const s = suite('session')
const FRIDAY_10AM_HKT = new Date('2026-11-27T10:00:00+08:00').getTime()
const SUNDAY_NOON_HKT = new Date('2026-11-29T12:00:00+08:00').getTime()

s.test('HK symbol reports the market and is open on a Friday morning', () => {
  const row = sessionFor('700.HK', { now: FRIDAY_10AM_HKT })
  assert.equal(row.market, 'HK')
  assert.equal(row.session, 'open')
  assert.equal(row.open, true)
})

s.test('weekends are closed regardless of clock time', () => {
  const row = sessionFor('700.HK', { now: SUNDAY_NOON_HKT })
  assert.equal(row.session, 'closed')
  assert.equal(row.open, false)
  assert.match(row.reason, /周末/)
})

s.test('a market holiday list closes the day', () => {
  const row = sessionFor('700.HK', { now: FRIDAY_10AM_HKT, holidays: { HK: ['2026-11-27'] } })
  assert.equal(row.session, 'closed')
  assert.match(row.reason, /节假日/)
})

s.test('US symbols resolve to the US market', () => {
  assert.equal(sessionFor('AAPL.US', { now: SUNDAY_NOON_HKT }).market, 'US')
})

await s.run()
