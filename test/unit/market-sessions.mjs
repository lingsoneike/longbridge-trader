import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { marketSessions } from '../../lib/market-sessions.js'

const s = suite('market-sessions')

s.test('maps each market through the injected session reader', () => {
  const seen = []
  const out = marketSessions(['HK', 'US'], {
    now: 123,
    holidays: ['2026-12-25'],
    sessionOf: (market, now, options) => {
      seen.push([market, now, options])
      return { session: `${market}-open`, open: true, reason: null, date: '2026-11-30', time: '10:00' }
    },
  })
  assert.deepEqual(out.HK, { session: 'HK-open', open: true, reason: null, date: '2026-11-30', time: '10:00' })
  assert.deepEqual(out.US.session, 'US-open')
  assert.deepEqual(seen[0], ['HK', 123, { holidays: ['2026-12-25'] }])
})

s.test('skips empty market entries', () => {
  const out = marketSessions(['HK', null, undefined, 'US'], {
    sessionOf: (market) => ({ session: market, open: false, reason: '周末', date: 'x', time: 'y' }),
  })
  assert.deepEqual(Object.keys(out), ['HK', 'US'])
})

s.test('an empty list yields an empty map', () => {
  assert.deepEqual(marketSessions(null), {})
  assert.deepEqual(marketSessions([]), {})
})

await s.run()
