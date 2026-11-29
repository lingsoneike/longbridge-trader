import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { localAccountView } from '../../lib/account-view.js'

const s = suite('account-view')

s.test('cash drops zero balances but keeps negative margin balances', () => {
  const view = localAccountView({ cash: { HKD: 100, USD: 0, CNH: -50 }, quotesKnown: true })
  assert.deepEqual(view.cash, [
    { currency: 'HKD', amount: 100 },
    { currency: 'CNH', amount: -50 },
  ])
})

s.test('long and short rows keep their side and priced fields', () => {
  const view = localAccountView({
    rows: [{ symbol: '700.HK', pool: 'long', quantity: 100, avgCost: 400, lastPrice: 410, currency: 'HKD', marketValue: 41000, unrealizedPnl: 1000, unrealizedPct: 0.025 }],
    shorts: [{ symbol: 'AAPL.US', pool: 'short', side: 'short', quantity: 5, avgCost: 200, lastPrice: 190, currency: 'USD', marketValue: -950, unrealizedPnl: 50 }],
    byCurrency: { HKD: { marketValue: 41000, unrealizedPnl: 1000 } },
    quotesKnown: true,
  })
  assert.equal(view.positions.length, 2)
  assert.equal(view.positions[0].side, 'long')
  assert.equal(view.positions[1].side, 'short')
  assert.equal(view.positions[1].unrealizedPct, undefined)
  assert.deepEqual(view.totals, [{ currency: 'HKD', marketValue: 41000, unrealizedPnl: 1000 }])
  assert.equal(view.note, null)
})

s.test('a missing position list stays empty instead of throwing', () => {
  const view = localAccountView({ quotesKnown: true })
  assert.deepEqual(view.positions, [])
  assert.deepEqual(view.totals, [])
  assert.deepEqual(view.cash, [])
})

s.test('no quote source produces the explanatory note', () => {
  assert.equal(localAccountView({ quotesKnown: false }).note, '没有行情来源：现价按成本价显示。')
})

await s.run()
