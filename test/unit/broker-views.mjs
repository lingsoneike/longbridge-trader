import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createBrokerViews } from '../../lib/broker-views.js'

const s = suite('broker-views')

function views(overrides = {}) {
  const calls = { orders: [], performance: [] }
  const load = createBrokerViews({
    ordersFor: async (trade, venue) => {
      calls.orders.push(venue)
      return { rows: [{ id: 'o1' }], counts: { today: 1 }, venue }
    },
    performanceFor: async (trade, venue) => {
      calls.performance.push([trade, venue])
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
  assert.deepEqual(calls.performance, [[trade, 'broker-paper']])
})

s.test('live reuses the OpenAPI trade chosen by the account reader', async () => {
  const trade = { name: 'live' }
  const { load, calls } = views()
  const result = await load('live', trade)
  assert.equal(result.brokerTrade, trade)
  assert.deepEqual(calls.orders, ['live'])
  assert.deepEqual(calls.performance, [[trade, 'live']])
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

s.test('reads never run when the broker-paper trade context is unavailable', async () => {
  const { load, calls } = views()
  const result = await load('broker-paper', null)
  assert.equal(result.brokerTrade, null)
  assert.match(result.brokerOrders.note, /长桥模拟凭证/)
  assert.deepEqual(calls, { orders: [], performance: [] })
})

await s.run()
