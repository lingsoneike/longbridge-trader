import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { basePriceChoice, settlePriceChoice, forecastBaseLine, settleSkewNote } from '../../lib/forecast-pricing.js'

const s = suite('forecast-pricing')

s.test('a market feed wins over a caller price', () => {
  assert.deepEqual(basePriceChoice({ price: 412.4, source: 'cli' }, 999), {
    price: 412.4,
    source: 'cli',
    sourceKind: 'market',
  })
})

s.test('a caller price is only the fallback', () => {
  assert.deepEqual(basePriceChoice(null, 410), { price: 410, source: '调用方提供', sourceKind: 'caller' })
  assert.deepEqual(basePriceChoice(null, 0), { price: null, source: null, sourceKind: null })
  assert.deepEqual(basePriceChoice({ price: 0 }, -1), { price: null, source: null, sourceKind: null })
})

s.test('settle uses the feed and reports the caller skew', () => {
  assert.deepEqual(settlePriceChoice({ price: 100, source: 'public' }, 110), {
    settlePrice: 100,
    priceSource: 'public',
    skewRatio: 0.1,
  })
  assert.deepEqual(settlePriceChoice(null, 88), { settlePrice: 88, priceSource: '调用方提供', skewRatio: null })
})

s.test('the base line names the source or the missing-price fallback', () => {
  const fmt = (v) => `${v} HKD`
  assert.equal(
    forecastBaseLine({ price: 412.4, source: 'cli', targetPrice: 500 }, { price: fmt }),
    '基准价 412.4 HKD（来源：cli），目标价 500 HKD',
  )
  assert.match(forecastBaseLine({ price: 412.4, source: 'cli' }, { price: fmt }), /未设目标价/)
  assert.match(forecastBaseLine({ price: null }, { price: fmt }), /基准价缺失/)
})

s.test('only a material caller skew produces the note', () => {
  const fmt = (v) => String(v)
  const pct = (v) => `${(v * 100).toFixed(1)}%`
  assert.equal(settleSkewNote({ callerPrice: 100, marketPrice: 100, price: fmt, pct }), null)
  assert.equal(settleSkewNote({ callerPrice: 104, marketPrice: 100, price: fmt, pct }), null)
  const note = settleSkewNote({ callerPrice: 110, marketPrice: 100, price: fmt, pct })
  assert.match(note, /差 10\.0%/)
  assert.match(note, /按行情价结算/)
})

await s.run()
