// White-box tests for lib/order-format.js: the two detail blocks.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { formatLiveOrderDetail, formatPaperOrderDetail } from '../../lib/order-format.js'

const s = suite('order-format')

s.test('paper detail names the book, side, fill and commission', () => {
  const text = formatPaperOrderDetail({
    id: 'P000001', symbol: '700.HK', side: 'Buy', quantity: 100, filledQuantity: 40,
    limitPrice: 400, avgFillPrice: 399.5, status: 'Filled', commission: 2.5,
    currency: 'HKD', createdAt: Date.UTC(2026, 10, 27, 1), filledAt: Date.UTC(2026, 10, 27, 2),
  })
  assert.match(text, /订单号：P000001（模拟盘）/)
  assert.match(text, /代码：700\.HK（HKD）/)
  assert.match(text, /方向：买入/)
  assert.match(text, /数量：100，已成 40/)
  assert.match(text, /委托价：400\.00，成交价：399\.50/)
  assert.match(text, /状态：Filled/)
  assert.match(text, /佣金（估算）：2\.50 HKD/)
  assert.match(text, /成交：/)
})

s.test('paper shadow orders and market orders are labelled', () => {
  const text = formatPaperOrderDetail({
    id: 'P2', symbol: 'AAPL.US', side: 'Sell', quantity: 1, filledQuantity: 0,
    limitPrice: 0, avgFillPrice: null, status: 'New', book: 'shadow',
    createdAt: Date.UTC(2026, 10, 27, 1), currency: 'USD',
  })
  assert.match(text, /影子单：实盘模式下的模拟账本/)
  assert.match(text, /方向：卖出/)
  assert.match(text, /委托价：市价，成交价：未成交/)
})

s.test('live detail maps side 2 to sell and keeps the broker status', () => {
  const text = formatLiveOrderDetail({
    orderId: 'OID1', symbol: '700.HK', stockName: '腾讯控股', side: 2, quantity: 200,
    executedQuantity: 200, price: 400, executedPrice: 399.8, status: 'Filled',
    submittedAt: Date.UTC(2026, 10, 27, 1), msg: 'ok',
  })
  assert.match(text, /订单号：OID1/)
  assert.match(text, /代码：700\.HK 腾讯控股/)
  assert.match(text, /方向：卖出/)
  assert.match(text, /数量：200，已成 200/)
  assert.match(text, /成交均价：399\.80/)
  assert.match(text, /备注：ok/)
})

await s.run()
