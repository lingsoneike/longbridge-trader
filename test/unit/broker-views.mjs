import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createBrokerViews } from '../../lib/broker-views.js'

const s = suite('broker-views')

function views(overrides = {}) {
  const calls = { orders: [], performance: [] }
  const load = createBrokerViews({
    credentials: async () => ({ creds: null }),
    contexts: () => ({ trade: null }),
    ordersFor: async (trade, venue) => {
      calls.orders.push(venue)
      return { rows: [{ id: 'o1' }], counts: { today: 1 }, venue }
    },
    performanceFor: async (trade) => {
      calls.performance.push(trade)
      return { stats: { fills: 1 } }
    },
    ...overrides,
  })
  return { load, calls }
}

s.test('paper mode has no broker book', async () => {
  const { load } = views()
  const result = await load('paper')
  assert.deepEqual(result, { brokerTrade: null, brokerOrders: null, brokerPerf: null })
})

s.test('broker-paper reuses the account trade and asks for the paper venue', async () => {
  const { load, calls } = views()
  const trade = { name: 'paper' }
  const result = await load('broker-paper', trade)
  assert.equal(result.brokerTrade, trade)
  assert.deepEqual(result.brokerOrders, { rows: [{ id: 'o1' }], counts: { today: 1 }, venue: 'broker-paper' })
  assert.deepEqual(calls.orders, ['broker-paper'])
  assert.deepEqual(calls.performance, [trade])
})

s.test('live resolves a trade from OpenAPI credentials', async () => {
  const trade = { name: 'live' }
  const { load, calls } = views({
    credentials: async () => ({ creds: { token: 't' } }),
    contexts: () => ({ trade }),
  })
  const result = await load('live')
  assert.equal(result.brokerTrade, trade)
  assert.deepEqual(calls.orders, ['live'])
})

s.test('live without credentials explains what is missing', async () => {
  const { load } = views()
  const result = await load('live')
  assert.equal(result.brokerTrade, null)
  assert.deepEqual(result.brokerOrders, {
    rows: [],
    counts: null,
    note: '实盘委托需要 OpenAPI 凭证；CLI 只读持仓与资产。',
  })
  assert.deepEqual(result.brokerPerf, {
    stats: null,
    note: '实盘业绩需要 OpenAPI 凭证，读不到成交历史。',
  })
})

s.test('a credential read failure is treated as no trade context', async () => {
  const { load } = views({
    credentials: async () => {
      throw new Error('vault locked')
    },
  })
  const result = await load('live', { name: 'stale' })
  assert.equal(result.brokerTrade, null)
  assert.match(result.brokerOrders.note, /OpenAPI 凭证/)
})

await s.run()
