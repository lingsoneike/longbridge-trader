import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { poolView, poolAllowance } from '../../lib/pool-view.js'
import { defaultPools } from '../../lib/pools.js'

const s = suite('pool-view')

const NOW = 1_764_000_000_000
const papers = (over = {}) => ({ cash: { HKD: 100000 }, positions: {}, shorts: {}, ...over })
const currencyOf = () => 'HKD'

s.test('paper view exposes per-currency and base rows with the weights', () => {
  const view = poolView({
    mode: 'paper',
    paperState: papers(),
    poolsState: defaultPools(),
    fx: { base: 'HKD', rates: { HKD: 1 } },
    enforced: true,
  })
  assert.equal(view.rows.length, 2)
  assert.equal(view.rows.find((row) => row.pool === 'short').budget, 40000)
  assert.equal(view.rows.find((row) => row.pool === 'long').budget, 60000)
  assert.equal(view.base.length, 2)
  assert.equal(view.fxTotal.total, 100000)
  assert.equal(view.enforced, true)
})

s.test('broker modes have no equity view but keep usage rows', () => {
  const view = poolView({ mode: 'live', paperState: papers(), poolsState: defaultPools(), fx: null, enforced: false })
  assert.deepEqual(view.equity, {})
  assert.deepEqual(view.base, [])
  assert.equal(view.fxTotal, null)
  assert.ok(view.rows.length >= 0)
})

s.test('allowance is disabled when pools are not enforced', () => {
  const got = poolAllowance({
    poolId: 'short',
    symbol: '700.HK',
    mode: 'live',
    paperState: papers(),
    poolsState: defaultPools(),
    enforced: false,
    currencyOf,
    poolIds: ['short', 'long'],
    now: NOW,
  })
  assert.deepEqual(got, { available: null, currency: 'HKD', enforced: false, pending: 0, view: null })
})

s.test('allowance subtracts approved pending tickets from the base budget', () => {
  const tickets = [
    { id: 'T1', status: 'approved', role: 'short', pipeline: 'PL1', expiresAt: NOW + 60_000, fields: { symbol: '700.HK', notional: 5000 } },
  ]
  const got = poolAllowance({
    poolId: 'short',
    symbol: '700.HK',
    mode: 'paper',
    paperState: papers(),
    poolsState: defaultPools(),
    fx: { base: 'HKD', rates: { HKD: 1 } },
    enforced: true,
    tickets,
    poolIds: ['short', 'long'],
    currencyOf,
    now: NOW,
  })
  assert.equal(got.enforced, true)
  assert.equal(got.pending, 5000)
  assert.equal(got.available, 35000)
  assert.ok(got.view)
})

s.test('missing fx fails closed with the rate hint', () => {
  const got = poolAllowance({
    poolId: 'short',
    symbol: 'AAPL.US',
    mode: 'paper',
    paperState: papers({ cash: { USD: 1000 } }),
    poolsState: defaultPools(),
    fx: { base: 'HKD', rates: { HKD: 1 } },
    enforced: true,
    currencyOf: () => 'USD',
    poolIds: ['short', 'long'],
    now: NOW,
  })
  assert.equal(got.available, 0)
  assert.equal(got.blocked, 'NO_FX_RATE')
  assert.match(got.message, /缺少汇率/)
  assert.match(got.message, /fx\.rates/)
})

s.test('unknown pool reports the missing budget row', () => {
  const got = poolAllowance({
    poolId: 'nope',
    symbol: '700.HK',
    mode: 'paper',
    paperState: papers(),
    poolsState: defaultPools(),
    fx: { base: 'HKD', rates: { HKD: 1 } },
    enforced: true,
    currencyOf,
    poolIds: ['short', 'long'],
    now: NOW,
  })
  assert.equal(got.blocked, 'NO_POOL')
  assert.match(got.message, /找不到资金池 nope/)
})

await s.run()
