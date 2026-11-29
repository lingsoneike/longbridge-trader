// Broker-mode figures: the panel used to show the local paper ledger in every
// mode. These checks pin the two replacements — realised P&L replayed from the
// broker's own fills, and exit rules computed from broker positions — because a
// wrong number here is read as account truth.
import assert from 'node:assert/strict'
import { brokerFillsFromOrders, matchFills, brokerPerformanceFromOrders } from '../lib/broker-perf.js'
import { brokerGuardRows } from '../lib/broker-guard.js'
import { brokerOrderRow, mergeBrokerOrders, BROKER_STATUS_LABEL } from '../lib/broker-orders.js'

let n = 0
const t = async (name, fn) => {
  await fn()
  n += 1
  console.log('ok  ', name)
}

const DAY = 86_400_000
const NOW = Date.UTC(2026, 10, 20, 8, 0, 0)
const order = (over) => ({
  orderId: 'X',
  symbol: '700.HK',
  side: 1,
  status: 'Filled',
  quantity: 100,
  executedQuantity: 100,
  executedPrice: 100,
  executedAt: NOW - 2 * DAY,
  ...over,
})

await t('a round trip books realised P&L gross of fees', () => {
  const orders = [
    order({ orderId: 'B1', side: 1, executedQuantity: 100, executedPrice: 100, feesTotal: 5, executedAt: NOW - 3 * DAY }),
    order({ orderId: 'S1', side: 2, executedQuantity: 100, executedPrice: 110, feesTotal: 7, executedAt: NOW - DAY }),
  ]
  const stats = brokerPerformanceFromOrders(orders, { now: NOW })
  assert.equal(stats.source, 'broker')
  assert.equal(stats.fills, 2)
  assert.equal(stats.closes, 1)
  assert.equal(stats.realized, 1000)
  assert.equal(stats.commission, 12)
  assert.equal(stats.wins, 1)
  assert.equal(stats.winRate, 1)
  assert.equal(stats.byCurrency.HKD.realized, 1000)
})

await t('a losing exit counts as a loss, not a win', () => {
  const orders = [
    order({ side: 1, executedQuantity: 100, executedPrice: 100, executedAt: NOW - 3 * DAY }),
    order({ side: 2, executedQuantity: 100, executedPrice: 96, executedAt: NOW - DAY }),
  ]
  const stats = brokerPerformanceFromOrders(orders, { now: NOW })
  assert.equal(stats.realized, -400)
  assert.equal(stats.losses, 1)
  assert.equal(stats.wins, 0)
})

await t('partial fills close only what was matched', () => {
  const orders = [
    order({ side: 1, executedQuantity: 100, executedPrice: 100, executedAt: NOW - 3 * DAY }),
    order({ side: 2, executedQuantity: 40, executedPrice: 120, executedAt: NOW - DAY }),
  ]
  const stats = brokerPerformanceFromOrders(orders, { now: NOW })
  assert.equal(stats.realized, 800)
  assert.equal(stats.fills, 2)
})

await t('a short (sell first) is matched, not dropped', () => {
  const orders = [
    order({ side: 2, executedQuantity: 100, executedPrice: 50, executedAt: NOW - 3 * DAY }),
    order({ side: 1, executedQuantity: 100, executedPrice: 40, executedAt: NOW - DAY }),
  ]
  const stats = brokerPerformanceFromOrders(orders, { now: NOW })
  assert.equal(stats.realized, 1000)
  assert.equal(stats.wins, 1)
})

await t('unfilled orders and fills outside the window are ignored', () => {
  const orders = [
    order({ side: 1, executedQuantity: 0, executedPrice: 0, executedAt: NOW - DAY }),
    order({ side: 1, executedQuantity: 100, executedPrice: 100, executedAt: NOW - 400 * DAY }),
    order({ side: 2, executedQuantity: 100, executedPrice: 100, executedAt: NOW - DAY }),
  ]
  const fills = brokerFillsFromOrders(orders, { days: 90, now: NOW })
  assert.equal(fills.length, 1)
  const stats = brokerPerformanceFromOrders(orders, { days: 90, now: NOW })
  // Only the sell is in the window, but the earlier equal-price buy supplies its basis.
  assert.equal(stats.fills, 1)
  assert.equal(stats.closes, 1)
  assert.equal(stats.realized, 0)
})

await t('two currencies stay in separate buckets', () => {
  const orders = [
    order({ symbol: '700.HK', side: 1, executedPrice: 100, executedAt: NOW - 3 * DAY }),
    order({ symbol: '700.HK', side: 2, executedPrice: 110, executedAt: NOW - DAY }),
    order({ symbol: 'AAPL.US', side: 1, executedPrice: 200, executedQuantity: 10, executedAt: NOW - 3 * DAY }),
    order({ symbol: 'AAPL.US', side: 2, executedPrice: 190, executedQuantity: 10, executedAt: NOW - DAY }),
  ]
  const stats = brokerPerformanceFromOrders(orders, { now: NOW, currencyOf: (symbol) => (symbol.endsWith('.US') ? 'USD' : 'HKD') })
  assert.equal(stats.mixedCurrency, true)
  assert.equal(stats.byCurrency.HKD.realized, 1000)
  assert.equal(stats.byCurrency.USD.realized, -100)
})

await t('a stop loss on a broker position is reported', () => {
  const positions = [{ symbol: '700.HK', quantity: 100, avgCost: 100 }]
  const { rows } = brokerGuardRows(positions, { priceMap: { '700.HK': { lastDone: 90 } }, stopLossPct: -0.08, takeProfitPct: 0.2 })
  assert.equal(rows.length, 1)
  assert.equal(rows[0].symbol, '700.HK')
  assert.deepEqual(rows[0].triggers, ['STOP_LOSS'])
  assert.equal(rows[0].pool, 'unassigned')
})

await t('a take profit is reported and a healthy position is not', () => {
  const hot = brokerGuardRows([{ symbol: '700.HK', quantity: 100, avgCost: 100 }], {
    priceMap: { '700.HK': { lastDone: 130 } }, stopLossPct: -0.08, takeProfitPct: 0.2,
  })
  assert.deepEqual(hot.rows[0].triggers, ['TAKE_PROFIT'])
  const calm = brokerGuardRows([{ symbol: '700.HK', quantity: 100, avgCost: 100 }], {
    priceMap: { '700.HK': { lastDone: 105 } }, stopLossPct: -0.08, takeProfitPct: 0.2,
  })
  assert.equal(calm.rows.length, 0)
})

await t('holding-too-long never fires for a broker position', () => {
  // The broker does not report an open date; maxHoldDays would have to be invented.
  const { rows } = brokerGuardRows([{ symbol: '700.HK', quantity: 100, avgCost: 100 }], {
    priceMap: { '700.HK': { lastDone: 101 } }, stopLossPct: -0.08, takeProfitPct: 0.2,
  })
  assert.equal(rows.length, 0)
})

await t('positions without a usable cost are skipped, not alerted', () => {
  const { rows } = brokerGuardRows([{ symbol: '700.HK', quantity: 100 }], {
    priceMap: { '700.HK': { lastDone: 50 } }, stopLossPct: -0.08, takeProfitPct: 0.2,
  })
  assert.equal(rows.length, 0)
})

await t('order rows carry a readable status and only our own open orders cancel', () => {
  const statusName = (value) => ({ 1: 'New', 2: 'Filled' })[value] || 'Unknown'
  const open = brokerOrderRow({ orderId: 'A1', symbol: '700.hk', side: 1, quantity: 100, executedQuantity: 20, price: 380, status: 1 }, { venue: 'broker-paper', ours: true, pool: 'PL000001', statusName })
  assert.equal(open.symbol, '700.HK')
  assert.equal(open.statusLabel, BROKER_STATUS_LABEL.New)
  assert.equal(open.open, true)
  assert.equal(open.cancelable, true)
  assert.equal(open.executed, 20)
  assert.equal(open.pool, 'PL000001')

  // A broker-app order is visible but not ours to cancel.
  const theirs = brokerOrderRow({ orderId: 'B2', symbol: '9988.HK', side: 2, quantity: 100, status: 1 }, { venue: 'broker-paper', ours: false, statusName })
  assert.equal(theirs.cancelable, false)
  assert.equal(theirs.side, 'Sell')

  // A filled order is closed, so nothing to cancel even if we placed it.
  const filled = brokerOrderRow({ orderId: 'C3', symbol: '700.HK', quantity: 100, status: 2 }, { venue: 'broker-paper', ours: true, statusName })
  assert.equal(filled.open, false)
  assert.equal(filled.cancelable, false)

  // A market order has no price, and must not render as 0.
  const market = brokerOrderRow({ orderId: 'D4', symbol: '700.HK', quantity: 100, price: null, status: 1 }, { venue: 'broker-paper', statusName })
  assert.equal(market.price, null)
})

await t('an intent the broker never acknowledged still shows up', () => {
  const statusName = () => 'New'
  const rows = [brokerOrderRow({ orderId: 'A1', symbol: '700.HK', quantity: 100, status: 1 }, { venue: 'broker-paper', ours: true, statusName })]
  const intents = [
    { venue: 'broker-paper', symbol: 'NVDA.US', side: 'Buy', quantity: 5, state: 'submitting', clientRequestId: 'abcdef1234567890', at: NOW },
    // Already rejected: it is not a pending unknown any more.
    { venue: 'broker-paper', symbol: 'TSLA.US', quantity: 5, state: 'rejected' },
    // Belongs to the live venue, so it must not leak into the paper view.
    { venue: 'live', symbol: 'AMD.US', quantity: 5 },
  ]
  const merged = mergeBrokerOrders({ rows, intents, venue: 'broker-paper', now: NOW })
  assert.equal(merged.counts.total, 2)
  assert.equal(merged.counts.open, 2)
  assert.equal(merged.counts.filled, 0)
  assert.equal(merged.rows.length, 2)
  const unknown = merged.rows.find((row) => row.unknown)
  assert.equal(unknown.symbol, 'NVDA.US')
  assert.equal(unknown.quantity, 5)
  assert.equal(unknown.statusLabel, '提交中/未知')
  assert.equal(unknown.cancelable, false)
  assert.equal(unknown.note, 'crid abcdef12')
})

await t('counts separate filled from rejected and hide closed rows', () => {
  const statusName = (value) => ({ 1: 'New', 2: 'Filled', 3: 'Rejected' })[value] || 'Unknown'
  const rows = [
    brokerOrderRow({ orderId: 'A1', status: 1 }, { venue: 'broker-paper', statusName }),
    brokerOrderRow({ orderId: 'A2', status: 2 }, { venue: 'broker-paper', statusName }),
    brokerOrderRow({ orderId: 'A3', status: 3 }, { venue: 'broker-paper', statusName }),
  ]
  const merged = mergeBrokerOrders({ rows, intents: [], venue: 'broker-paper' })
  assert.equal(merged.counts.total, 3)
  assert.equal(merged.counts.open, 1)
  assert.equal(merged.counts.filled, 1)
  assert.equal(merged.counts.rejected, 1)
  assert.deepEqual(merged.rows.map((row) => row.id), ['A1'])
})

console.log(n, 'mode checks passed')
