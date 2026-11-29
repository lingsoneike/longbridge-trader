import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { normalizeProposalInput } from '../../lib/proposal-input.js'

const s = suite('proposal-input')

s.test('normalises role, symbol, side and a limit price', () => {
  const got = normalizeProposalInput({ role: ' Long ', symbol: ' 700.hk ', side: 'buy', quantity: '100', orderType: 'lo', price: '412.4' })
  assert.equal(got.role, 'long')
  assert.deepEqual(got.fields, { symbol: '700.HK', side: 'Buy', quantity: 100, orderType: 'LO', price: 412.4 })
})

s.test('a market order has no price and accepts a sell side', () => {
  const got = normalizeProposalInput({ role: 'short', symbol: '700.HK', side: 'SELL', quantity: 100, orderType: 'mo' })
  assert.deepEqual(got.fields, { symbol: '700.HK', side: 'Sell', quantity: 100, orderType: 'MO', price: null })
})

s.test('an unknown role or side is not coerced into something tradeable', () => {
  assert.throws(() => normalizeProposalInput({ role: 'swing', symbol: '700.HK', side: 'buy', quantity: 1 }), /role 只能是 short 或 long/)
  const got = normalizeProposalInput({ role: 'long', symbol: '700.HK', side: 'hold', quantity: 1 })
  assert.equal(got.fields.side, 'hold')
})

await s.run()
