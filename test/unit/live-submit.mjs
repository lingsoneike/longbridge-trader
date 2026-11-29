import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { buyingPowerRefusal, submitPayload } from '../../lib/live-submit.js'

const s = suite('live-submit')

s.test('sells and funded buys pass the power check', () => {
  assert.equal(buyingPowerRefusal({ side: 'Sell', power: 0, need: 1000, venueLabel: '实盘' }), null)
  assert.equal(buyingPowerRefusal({ side: 'Buy', power: 5000, need: 5000, venueLabel: '实盘' }), null)
})

s.test('an unknown balance refuses the buy, it does not pass', () => {
  const refusal = buyingPowerRefusal({ side: 'Buy', power: null, need: 1000, currency: 'HKD', venueLabel: '实盘' })
  assert.equal(refusal.code, 'LIVE_POWER_UNKNOWN')
  assert.equal(refusal.definitive, true)
  assert.match(refusal.message, /^\[LIVE_POWER_UNKNOWN\] 读不到 HKD 的实盘购买力/)
  assert.match(refusal.message, /不在未知余额上提交/)
})

s.test('an underfunded buy is refused with both numbers', () => {
  const refusal = buyingPowerRefusal({ side: 'Buy', power: 250.5, need: 1000, currency: 'HKD', venueLabel: '长桥模拟盘' })
  assert.equal(refusal.code, 'BUYING_POWER')
  assert.match(refusal.message, /这笔要 1000\.00 HKD，账户可用购买力只有 250\.50/)
})

s.test('the payload maps enums, keeps decimals as strings and always carries a remark', () => {
  const seen = []
  const decimal = (v) => {
    seen.push(v)
    return { d: v }
  }
  const mo = submitPayload({
    order: { symbol: '700.HK', side: 'Buy', orderType: 'MO', quantity: 100, price: 400 },
    clientRequestId: 'c1',
    remark: '',
    decimal,
  })
  assert.deepEqual(mo, {
    symbol: '700.HK',
    orderType: 3,
    side: 1,
    timeInForce: 1,
    submittedQuantity: { d: '100' },
    clientRequestId: 'c1',
    remark: 'dsh',
  })
  const lo = submitPayload({
    order: { symbol: '9988.HK', side: 'Sell', orderType: 'LO', quantity: 200, price: 88.5 },
    clientRequestId: 'c2',
    remark: 'lbt:T1',
    decimal,
  })
  assert.equal(lo.side, 2)
  assert.equal(lo.orderType, 1)
  assert.deepEqual(lo.submittedPrice, { d: '88.5' })
  assert.deepEqual(seen, ['100', '200', '88.5'])
})

await s.run()
