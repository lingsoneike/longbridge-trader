import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { cancelTarget, brokerCancelMessage } from '../../lib/panel-cancel.js'

const s = suite('panel-cancel')

s.test('a blank id is a bad input', () => {
  assert.equal(cancelTarget({ mode: 'paper', orderId: '  ' }).refusal.code, 'BAD_INPUT')
})

s.test('broker-paper only cancels its own recorded order', () => {
  const liveOrders = [{ orderId: 'B1', venue: 'broker-paper' }]
  const { target } = cancelTarget({ mode: 'broker-paper', orderId: 'B1', liveOrders })
  assert.equal(target.kind, 'broker-paper')

  const foreign = cancelTarget({ mode: 'broker-paper', orderId: 'B2', liveOrders })
  assert.equal(foreign.refusal.code, 'ORDER_NOT_OURS')
  assert.match(foreign.refusal.message, /模拟盘只撤自己提交的单/)

  const wrongVenue = cancelTarget({ mode: 'broker-paper', orderId: 'B1', liveOrders: [{ orderId: 'B1', venue: 'live' }] })
  assert.equal(wrongVenue.refusal.code, 'ORDER_NOT_OURS')
})

s.test('live only cancels an order this plugin journaled', () => {
  const liveOrders = [{ orderId: 'L1', venue: 'live' }]
  assert.equal(cancelTarget({ mode: 'live', orderId: 'L1', liveOrders }).target.kind, 'live')

  const manual = cancelTarget({ mode: 'live', orderId: 'L9', liveOrders })
  assert.equal(manual.refusal.code, 'ORDER_NOT_OURS')
  assert.match(manual.refusal.message, /券商 App/)
})

s.test('paper finds the local order or reports it unknown', () => {
  const paperOrders = [{ id: 'P1', symbol: '700.HK' }]
  const { target } = cancelTarget({ mode: 'paper', orderId: 'P1', paperOrders })
  assert.equal(target.order.id, 'P1')

  const missing = cancelTarget({ mode: 'paper', orderId: 'P2', paperOrders })
  assert.equal(missing.refusal.status, 404)
  assert.equal(missing.refusal.code, 'ORDER_UNKNOWN')
  assert.match(missing.refusal.message, /没有 P2/)
})

s.test('broker success text names the venue', () => {
  assert.match(brokerCancelMessage('broker-paper', 'B1'), /长桥模拟账户.*B1/)
  assert.match(brokerCancelMessage('live', 'L1'), /长桥.*L1/)
  assert.equal(brokerCancelMessage('paper', 'P1'), null)
})

s.test('empty journals refuse instead of throwing', () => {
  assert.equal(cancelTarget({ mode: 'broker-paper', orderId: 'X' }).refusal.code, 'ORDER_NOT_OURS')
  assert.equal(cancelTarget({ mode: 'live', orderId: 'X' }).refusal.code, 'ORDER_NOT_OURS')
  assert.equal(cancelTarget({ mode: 'paper', orderId: 'X' }).refusal.code, 'ORDER_UNKNOWN')
})

await s.run()
