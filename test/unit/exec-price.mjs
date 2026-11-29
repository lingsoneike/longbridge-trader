import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { staleQuoteMessage, priceDriftMessage } from '../../lib/exec-price.js'

const s = suite('exec-price')

s.test('missing quote timestamp is refused rather than assumed fresh', () => {
  const msg = staleQuoteMessage({ symbol: '700.HK', age: null, maxQuoteAgeMs: 30000 })
  assert.match(msg, /\[STALE_QUOTE\] 700\.HK 的行情没有时间戳/)
})

s.test('an old quote names its age and the configured limit', () => {
  const msg = staleQuoteMessage({ symbol: '700.HK', age: 120000, maxQuoteAgeMs: 60000 })
  assert.match(msg, /2 分钟前的/)
  assert.match(msg, /maxQuoteAgeMs=60 秒/)
})

s.test('a fresh quote passes', () => {
  assert.equal(staleQuoteMessage({ symbol: '700.HK', age: 1000, maxQuoteAgeMs: 60000 }), null)
})

s.test('drift inside the threshold passes', () => {
  assert.equal(
    priceDriftMessage({
      symbol: '700.HK',
      snapshotPrice: 100,
      livePrice: 102,
      maxDriftPct: 0.05,
      price: (n) => String(n),
      pct: (n) => `${(n * 100).toFixed(2)}%`,
    }),
    null,
  )
})

s.test('drift over the threshold reports both prices and the limit', () => {
  const msg = priceDriftMessage({
    symbol: '700.HK',
    snapshotPrice: 100,
    livePrice: 110,
    maxDriftPct: 0.05,
    price: (n) => String(n),
    pct: (n) => `${(n * 100).toFixed(2)}%`,
  })
  assert.match(msg, /\[PRICE_DRIFT\] 700\.HK 已从提案时的 100 走到 110/)
  assert.match(msg, /10\.00%，阈值 5\.00%/)
})

s.test('a zero snapshot is not a drift comparison', () => {
  assert.equal(
    priceDriftMessage({
      symbol: '700.HK',
      snapshotPrice: 0,
      livePrice: 100,
      maxDriftPct: 0.05,
      price: (n) => String(n),
      pct: (n) => String(n),
    }),
    null,
  )
})

await s.run()
