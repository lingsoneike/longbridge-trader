import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createExecContext } from '../../lib/exec-context.js'

const quote700 = { lastDone: 412.4, at: 1 }
const ok = (over = {}) => ({
  cliQuoteMap: () => ({ '700.HK': quote700 }),
  quoteMap: (rows) => rows || {},
  fetchQuotes: async () => ({ '700.HK': { lastDone: 413 } }),
  publicQuoteMap: async () => ({ '700.HK': { lastDone: 414 } }),
  poolAllowance: () => ({ available: 1000, currency: 'HKD' }),
  assertPoolAllowance: () => {},
  quoteAgeMs: () => 1000,
  marketOf: () => 'HK',
  staleQuoteMessage: () => null,
  brokerPaperHeldQty: async () => 300,
  liveHeldQty: async () => 200,
  reducesRisk: (fields, { mode, liveHeld }) => ({ fields, mode, liveHeld }),
  settings: { maxQuoteAgeMs: 60000 },
  num: (value) => Number(value),
  now: () => 1_700_000_000_000,
  ...over,
})

const pending = {
  fields: { symbol: '700.HK', side: 'Buy', currency: 'HKD' },
  snapshot: { lastDone: 410 },
  role: 'long',
}

const s = suite('exec-context')
s.test('createExecContext validates its collaborators', () => {
  assert.throws(() => createExecContext({}), /cliQuoteMap/)
})

s.test('CLI quote wins and the allowance is computed from it', async () => {
  let seen = null
  const prepare = createExecContext(
    ok({
      poolAllowance: (role, symbol, mode, priceMap, exclude) => {
        seen = { role, symbol, mode, priceMap, exclude }
        return { available: 1000, currency: 'HKD' }
      },
    }),
  )
  const out = await prepare({ pending, mode: 'paper', liveLike: false, brokerVenue: false, brokerPaperResolved: null, creds: null, ticketId: 'T1' })
  assert.equal(seen.symbol, '700.HK')
  assert.deepEqual(seen.priceMap, { '700.HK': quote700 })
  assert.equal(seen.exclude, 'T1')
  assert.equal(out.hasLive, true)
  assert.equal(out.snapshotPrice, 410)
  assert.equal(out.allowance.available, 1000)
})

s.test('without a CLI quote the broker quote is used, then the public feed', async () => {
  let fetched = 0
  const prepare = createExecContext(
    ok({
      cliQuoteMap: () => null,
      fetchQuotes: async () => {
        fetched += 1
        return { '700.HK': { lastDone: 413 } }
      },
      publicQuoteMap: async () => ({ '700.HK': { lastDone: 414 } }),
    }),
  )
  const out = await prepare({ pending, mode: 'paper', liveLike: false, brokerVenue: false, brokerPaperResolved: null, creds: { kind: 'paper' }, ticketId: 'T1' })
  assert.equal(fetched, 1)
  assert.equal(out.livePrice, 413)
  const paper = createExecContext(
    ok({
      cliQuoteMap: () => null,
      publicQuoteMap: async () => ({ '700.HK': { lastDone: 414 } }),
    }),
  )
  const out2 = await paper({ pending, mode: 'paper', liveLike: false, brokerVenue: false, brokerPaperResolved: null, creds: null, ticketId: 'T1' })
  assert.equal(out2.livePrice, 414)
})

s.test('a stale live quote is refused even though the drift math would run', async () => {
  const prepare = createExecContext(ok({ staleQuoteMessage: () => '[QUOTE_STALE] 行情太旧。' }))
  await assert.rejects(
    () => prepare({ pending, mode: 'live', liveLike: true, brokerVenue: false, brokerPaperResolved: null, creds: { kind: 'live' }, ticketId: 'T1' }),
    /QUOTE_STALE/,
  )
})

s.test('live without a quote is NO_QUOTE (and names the venue)', async () => {
  const prepare = createExecContext(
    ok({
      cliQuoteMap: () => null,
      quoteMap: () => ({}),
      fetchQuotes: async () => ({}),
    }),
  )
  await assert.rejects(
    () => prepare({ pending, mode: 'live', liveLike: true, brokerVenue: true, brokerPaperResolved: {}, creds: { kind: 'paper' }, ticketId: 'T1' }),
    (error) => error.message.startsWith('[NO_QUOTE] 长桥模拟盘执行前'),
  )
})

s.test('live without a proposal snapshot is NO_SNAPSHOT, not a silent pass', async () => {
  const prepare = createExecContext(ok())
  await assert.rejects(
    () =>
      prepare({
        pending: { ...pending, snapshot: null },
        mode: 'live',
        liveLike: true,
        brokerVenue: false,
        brokerPaperResolved: null,
        creds: { kind: 'live' },
        ticketId: 'T9',
      }),
    /\[NO_SNAPSHOT\] 票据 T9/,
  )
})

s.test('a Sell reads the venue holding; non-Sells do not', async () => {
  const calls = []
  const prepare = createExecContext(
    ok({
      brokerPaperHeldQty: async (symbol) => {
        calls.push(['paper', symbol])
        return 300
      },
      liveHeldQty: async (symbol) => {
        calls.push(['live', symbol])
        return 200
      },
    }),
  )
  const sell = { ...pending, fields: { ...pending.fields, side: 'Sell' } }
  const out = await prepare({ pending: sell, mode: 'live', liveLike: true, brokerVenue: false, brokerPaperResolved: null, creds: { kind: 'live' }, ticketId: 'T1' })
  assert.deepEqual(calls, [['live', '700.HK']])
  assert.equal(out.liveHeld, 200)
  assert.equal(out.riskReducing.liveHeld, 200)
  calls.length = 0
  const buy = await prepare({ pending, mode: 'live', liveLike: true, brokerVenue: false, brokerPaperResolved: null, creds: { kind: 'live' }, ticketId: 'T1' })
  assert.deepEqual(calls, [])
  assert.equal(buy.liveHeld, null)
})

await s.run()
