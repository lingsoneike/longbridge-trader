import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createExecRecheck } from '../../lib/exec-recheck.js'

const ok = (over = {}) => ({
  validateOrder: () => ({ ok: true }),
  settings: { marketHolidays: null },
  dailyCount: () => 0,
  dailyNotionalToday: () => 0,
  hashNonce: (value) => `h:${value}`,
  poolLabelFor: () => '长线池（HKD）',
  marketOf: () => 'HK',
  sessionState: () => 'open',
  sessionNow: () => 1_700_000_000_000,
  currencyOfSymbol: () => 'HKD',
  recentOrders: [],
  now: () => 1_700_000_000_000,
  ...over,
})

const pending = { role: 'long', fields: { symbol: '700.HK', side: 'Buy', quantity: 100, currency: 'HKD' }, nonceHash: 'n1' }
const args = { pending, ticketId: 'T1', confirm: '123456', brokerVenue: false, liveLike: true, quote: { lastDone: 400 }, allowance: { available: 1000, currency: 'HKD' }, riskReducing: false, shadowBroker: false, enforceLimits: true }

const s = suite('exec-recheck')
s.test('createExecRecheck needs its collaborators', () => {
  assert.throws(() => createExecRecheck({}), /validateOrder/)
})

s.test('the live pass checks the ticket nonce; the paper pass does not', () => {
  const calls = []
  const recheck = createExecRecheck(
    ok({
      validateOrder: (order, options) => {
        calls.push({ mode: options.mode, confirm: order.confirm, nonce: options.confirmNonceHash, input: options.confirmInputHash })
        return { ok: true }
      },
    }),
  )
  recheck(args)
  assert.deepEqual(calls[0], { mode: 'live', confirm: '123456', nonce: 'n1', input: 'h:123456' })
  assert.equal(calls[1].mode, 'paper')
  assert.equal(calls[1].confirm, undefined)
  assert.equal(calls[1].nonce, undefined)
})

s.test('the broker paper account has no confirmation code', () => {
  const calls = []
  const recheck = createExecRecheck(
    ok({
      validateOrder: (order, options) => {
        calls.push({ confirm: order.confirm, check: options.checkConfirm })
        return { ok: true }
      },
    }),
  )
  recheck({ ...args, brokerVenue: true })
  assert.deepEqual(calls[0], { confirm: undefined, check: false })
})

s.test('a live rule failure stops before the drift hook and the paper pass', () => {
  const calls = []
  const recheck = createExecRecheck(
    ok({
      validateOrder: (order, options) => (options.mode === 'live' ? { ok: false, code: 'BUYING_POWER', message: '不够。' } : { ok: true }),
    }),
  )
  assert.throws(
    () => recheck({ ...args, afterLive: () => calls.push('drift') }),
    /\[BUYING_POWER\]/,
  )
  assert.deepEqual(calls, [])
})

s.test('the paper pass runs after the live pass and the drift hook, in that order', () => {
  const calls = []
  const recheck = createExecRecheck(
    ok({
      validateOrder: (order, options) => {
        calls.push(options.mode)
        return { ok: true }
      },
    }),
  )
  recheck({ ...args, afterLive: () => calls.push('drift') })
  assert.deepEqual(calls, ['live', 'drift', 'paper'])
})

s.test('paper-only execution skips the live pass but still drifts and rechecks', () => {
  const calls = []
  const recheck = createExecRecheck(
    ok({
      validateOrder: (order, options) => {
        calls.push(options.mode)
        return { ok: true }
      },
    }),
  )
  recheck({ ...args, liveLike: false, afterLive: () => calls.push('drift') })
  assert.deepEqual(calls, ['drift', 'paper'])
})

s.test('a paper recheck failure surfaces its code', () => {
  const recheck = createExecRecheck(
    ok({
      validateOrder: (order, options) => (options.mode === 'paper' ? { ok: false, code: 'DAILY_LIMIT', message: '今天太多单。' } : { ok: true }),
    }),
  )
  assert.throws(() => recheck(args), /\[DAILY_LIMIT\]/)
})

await s.run()
