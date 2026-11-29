import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createProposalSnapshot } from '../../lib/proposal-snapshot.js'

const s = suite('proposal-snapshot')

function make(overrides = {}) {
  const calls = { cli: 0, creds: 0, openapi: 0, public: 0 }
  const base = {
    credentials: async () => {
      calls.creds += 1
      return overrides.creds ?? { creds: { token: 't' } }
    },
    cliQuoteMap: (symbols) => {
      calls.cli += 1
      return overrides.cli ? { [symbols[0]]: overrides.cli } : {}
    },
    quoteMap: (rows) => {
      calls.openapi += 1
      return rows
    },
    fetchQuotes: async () => ({ '700.HK': overrides.openapi ?? null }),
    publicQuoteMap: async (symbols) => {
      calls.public += 1
      return overrides.public ? { [symbols[0]]: overrides.public } : {}
    },
    num: (v) => (v === null || v === undefined || v === '' ? NaN : Number(v)),
    now: () => 1_700_000_000_000,
    CLI_SOURCE: 'cli',
    FEED_SOURCE: 'feed',
  }
  return { calls, base }
}

s.test('a CLI quote wins and keeps its board lot and fetch time', async () => {
  const { calls, base } = make({ cli: { lastDone: '412.4', prevClose: '410', lotSize: '100', timestamp: '1699999999000', source: 'cli' } })
  const snap = createProposalSnapshot(base)
  const got = await snap('700.HK')
  assert.deepEqual(got, {
    symbol: '700.HK',
    lastDone: 412.4,
    prevClose: 410,
    lotSize: 100,
    at: 1699999999000,
    quotedAt: null,
    source: 'cli',
  })
  assert.equal(calls.creds, 0)
})

s.test('the OpenAPI quote is used when the CLI has nothing, and invalid lots become null', async () => {
  const { base } = make({ openapi: { lastDone: 88.15, prevClose: 87, lotSize: '0', timestamp: '1699999998000' } })
  const snap = createProposalSnapshot(base)
  const got = await snap('700.HK')
  assert.equal(got.lastDone, 88.15)
  assert.equal(got.lotSize, null)
  assert.equal(got.source, 'openapi')
})

s.test('a failed live read falls back to the public feed with the request time', async () => {
  const { base } = make({ creds: { creds: null }, public: { lastDone: 412, prevClose: 409, lotSize: '500' } })
  const snap = createProposalSnapshot(base)
  const got = await snap('700.HK')
  assert.equal(got.source, 'feed')
  assert.equal(got.lotSize, 500)
  assert.equal(got.at, 1_700_000_000_000)
})

s.test('no quote anywhere returns null instead of inventing one', async () => {
  const { base } = make({})
  const snap = createProposalSnapshot(base)
  assert.equal(await snap('700.HK'), null)
})

await s.run()
