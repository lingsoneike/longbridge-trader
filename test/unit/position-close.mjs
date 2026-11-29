import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { positionCloseTarget, positionCloseSessionRefusal } from '../../lib/position-close.js'

const s = suite('position-close')

const long = { '700.HK': { quantity: 100, pool: 'long', pipeline: 'PL1', currency: 'HKD' } }
const short = { '700.HK': { quantity: 60, pool: 'short', pipeline: 'PL2', currency: 'HKD', book: 'shadow' } }

s.test('live and broker-paper close at the venue, not here', () => {
  assert.equal(positionCloseTarget({ mode: 'live', symbol: '700.HK' }).refusal.code, 'MODE_LIVE')
  assert.equal(positionCloseTarget({ mode: 'broker-paper', symbol: '700.HK' }).refusal.code, 'MODE_BROKER_PAPER')
})

s.test('a long position becomes a sell close', () => {
  const { target, refusal } = positionCloseTarget({
    mode: 'paper',
    symbol: '700.hk',
    positions: long,
    confirm: 'close 700.hk',
  })
  assert.equal(refusal, undefined)
  assert.deepEqual(target, {
    symbol: '700.HK',
    expected: 'CLOSE 700.HK',
    closingShort: false,
    quantity: 100,
    side: 'Sell',
    pool: 'long',
    pipeline: 'PL1',
    book: 'paper',
    currency: 'HKD',
  })
})

s.test('a short with no long becomes a buy cover', () => {
  const { target } = positionCloseTarget({ mode: 'paper', symbol: '700.HK', shorts: short, confirm: 'CLOSE 700.HK' })
  assert.equal(target.closingShort, true)
  assert.equal(target.side, 'Buy')
  assert.equal(target.book, 'shadow')
  assert.equal(target.quantity, 60)
})

s.test('a missing position or a bad confirm is refused before any quote', () => {
  assert.equal(positionCloseTarget({ mode: 'paper', symbol: '700.HK', positions: {} }).refusal.code, 'NO_POSITION')
  assert.equal(
    positionCloseTarget({ mode: 'paper', symbol: '700.HK', positions: long, confirm: 'CLOSE 9988.HK' }).refusal.code,
    'CONFIRM_REQUIRED',
  )
})

s.test('a zero-quantity long still hides the short (previous behaviour)', () => {
  const { refusal } = positionCloseTarget({
    mode: 'paper',
    symbol: '700.HK',
    positions: { '700.HK': { quantity: 0 } },
    shorts: short,
    confirm: 'CLOSE 700.HK',
  })
  assert.equal(refusal.code, 'NO_POSITION')
})

s.test('session gate says why the close waits', () => {
  assert.equal(positionCloseSessionRefusal('700.HK', { open: true }), null)
  const refusal = positionCloseSessionRefusal('700.HK', { open: false, reason: '周末休市' })
  assert.equal(refusal.code, 'MARKET_CLOSED')
  assert.match(refusal.message, /周末休市/)
  assert.match(positionCloseSessionRefusal('700.HK', {}).message, /休市/)
})

await s.run()
