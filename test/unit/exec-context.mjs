import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createExecContext } from '../../lib/exec-context.js'
import { quoteAgeMs } from '../../lib/feed.js'

const fixedNow = 1_700_000_000_000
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
  now: () => fixedNow,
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

const pilotArgs = {
  pending, mode: 'paper', liveLike: false, brokerVenue: false, brokerPaperResolved: null,
  creds: { kind: 'live' }, ticketId: 'T1', pilotMaxMarketDataAgeMs: 1000,
}
const atAge = (age, lastDone = 413) => ({ lastDone, timestamp: fixedNow - age })
const for700 = (quote) => ({ '700.HK': quote })
const teamQuoteError = (error) => error.code === 'TEAM_QUOTE' && error.definitive === true && error.message.startsWith('[TEAM_QUOTE]')

s.test('pilot rejects fetch-only CLI, keeps SDK at the team age boundary and budgets using that quote', async () => {
  const sdkQuote = { lastDone: 413, timestamp: new Date(fixedNow - 1000) }
  const calls = []
  const prepare = createExecContext(ok({
    quoteAgeMs,
    cliQuoteMap: () => for700({ ...atAge(0, 412.4), quotedAtSource: 'fetch' }),
    fetchQuotes: async (creds, symbols) => { calls.push([creds, symbols]); return for700(sdkQuote) },
    publicQuoteMap: async () => { calls.push('public'); return for700(atAge(0, 414)) },
    poolAllowance: (role, symbol, mode, priceMap, ticketId) => {
      assert.deepEqual({ role, symbol, mode, priceMap, ticketId }, { role: 'long', symbol: '700.HK', mode: 'paper', priceMap: for700(sdkQuote), ticketId: 'T1' })
      return { available: 1000, currency: 'HKD' }
    },
  }))
  const out = await prepare(pilotArgs)
  assert.equal(out.quote, sdkQuote)
  assert.equal(out.livePrice, 413)
  assert.deepEqual(calls, [[pilotArgs.creds, ['700.HK']]])
})

s.test('pilot can use a genuinely fresh public quote if SDK is stale, unavailable, or not configured', async () => {
  const publicQuote = { lastDone: 414, quotedAt: new Date(fixedNow - 500).toISOString(), quotedAtSource: 'exchange', source: 'public' }
  for (const sdkResult of ['stale', 'error', 'no credentials']) {
    const calls = []
    const prepare = createExecContext(ok({
      quoteAgeMs,
      cliQuoteMap: () => for700({ lastDone: 412.4 }),
      fetchQuotes: async () => {
        calls.push('sdk')
        if (sdkResult === 'error') throw new Error('offline fixture')
        return for700(atAge(1001))
      },
      publicQuoteMap: async () => { calls.push('public'); return for700(publicQuote) },
    }))
    const noCredentials = sdkResult === 'no credentials'
    const out = await prepare({ ...pilotArgs, creds: noCredentials ? null : pilotArgs.creds })
    assert.equal(out.quote, publicQuote)
    assert.deepEqual(calls, noCredentials ? ['public'] : ['sdk', 'public'])
  }
})

s.test('pilot refuses unavailable or ineligible feeds before allowance, never using snapshot', async () => {
  for (const publicQuote of [null, { lastDone: 414 }, atAge(15 * 60_000, 414), atAge(-121_000), atAge(0, 0), atAge(0, Infinity)]) {
    let publicCalls = 0
    let allowanceCalls = 0
    const prepare = createExecContext(ok({
      quoteAgeMs,
      cliQuoteMap: () => for700({ ...atAge(0), quotedAtSource: 'fetch' }),
      fetchQuotes: async () => for700({ lastDone: 413 }),
      publicQuoteMap: async () => { publicCalls += 1; return for700(publicQuote) },
      poolAllowance: () => { allowanceCalls += 1; return {} },
    }))
    await assert.rejects(() => prepare(pilotArgs), teamQuoteError)
    assert.equal(publicCalls, 1)
    assert.equal(allowanceCalls, 0)
  }
})

s.test('pilot option leaves broker and live paths using their original quote policy', async () => {
  const cliQuote = { ...atAge(0), quotedAtSource: 'fetch' }
  const calls = []
  const prepare = createExecContext(ok({
    cliQuoteMap: () => for700(cliQuote),
    fetchQuotes: async () => { calls.push('sdk'); return {} },
    publicQuoteMap: async () => { calls.push('public'); return {} },
  }))
  for (const mode of ['broker-paper', 'live']) {
    const out = await prepare({ ...pilotArgs, mode, liveLike: true, brokerVenue: mode === 'broker-paper' })
    assert.equal(out.quote, cliQuote)
  }
  assert.deepEqual(calls, [])
})

s.test('broker paper preflight skips fetch-only CLI quotes and never falls back to public data', async () => {
  const creds = { kind: 'paper' }
  const args = { ...pilotArgs, mode: 'broker-paper', liveLike: true, brokerVenue: true, brokerPaperPreflight: true, creds }
  let sdkQuote = atAge(60_001)
  const prepare = createExecContext(ok({
    quoteAgeMs,
    cliQuoteMap: () => for700({ ...atAge(0), quotedAtSource: 'fetch' }),
    fetchQuotes: async (resolved) => { assert.equal(resolved, creds); return for700(sdkQuote) },
    publicQuoteMap: async () => assert.fail('broker preflight must not fall back to public data'),
  }))
  await assert.rejects(() => prepare(args), /^Error: \[STALE_QUOTE\]/)
  sdkQuote = atAge(60_000)
  assert.equal((await prepare(args)).quote, sdkQuote)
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
