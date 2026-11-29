import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createQuoteFeed } from '../../lib/quote-feed.js'

const s = suite('quote-feed')

function feed(overrides = {}) {
  const calls = { credentials: 0, fetch: 0, public: 0 }
  const optionalQuotes = createQuoteFeed({
    paperPositions: () => [{ symbol: '700.HK' }],
    cliQuotes: () => null,
    credentials: async () => {
      calls.credentials += 1
      return { creds: { token: 't' } }
    },
    fetchQuotes: async (creds, symbols) => {
      calls.fetch += 1
      return symbols.map((symbol) => ({ symbol, lastDone: 400 }))
    },
    toQuoteMap: (rows) => Object.fromEntries(rows.map((row) => [row.symbol, row])),
    publicQuotes: () => {
      calls.public += 1
      return { PUBLIC: true }
    },
    ...overrides,
  })
  return { optionalQuotes, calls }
}

s.test('no symbols at all means no quote request', async () => {
  const { optionalQuotes, calls } = feed({ paperPositions: () => [] })
  assert.equal(await optionalQuotes([]), null)
  assert.equal(calls.credentials, 0)
})

s.test('the CLI wins and the broker is not called', async () => {
  const { optionalQuotes, calls } = feed({ cliQuotes: () => ({ CLI: true }) })
  assert.deepEqual(await optionalQuotes(['aapl.us']), { CLI: true })
  assert.equal(calls.credentials, 0)
  assert.equal(calls.public, 0)
})

s.test('symbols are unioned and upper-cased before lookup', async () => {
  let seen = null
  const { optionalQuotes } = feed({
    paperPositions: () => [{ symbol: '700.HK' }],
    cliQuotes: (symbols) => {
      seen = symbols
      return {}
    },
  })
  await optionalQuotes(['aapl.us', '700.HK'])
  assert.deepEqual(seen, ['700.HK', 'AAPL.US'])
})

s.test('an OpenAPI read maps the response', async () => {
  const { optionalQuotes } = feed()
  assert.deepEqual(await optionalQuotes(['aapl.us']), {
    '700.HK': { symbol: '700.HK', lastDone: 400 },
    'AAPL.US': { symbol: 'AAPL.US', lastDone: 400 },
  })
})

s.test('a failed broker read falls back to the public feed', async () => {
  const { optionalQuotes, calls } = feed({
    fetchQuotes: async () => {
      throw new Error('down')
    },
  })
  assert.deepEqual(await optionalQuotes(['aapl.us']), { PUBLIC: true })
  assert.equal(calls.public, 1)
})

s.test('no credentials skips straight to the public feed', async () => {
  const { optionalQuotes, calls } = feed({
    credentials: async () => {
      calls.credentials += 1
      return { creds: null }
    },
  })
  assert.deepEqual(await optionalQuotes(['aapl.us']), { PUBLIC: true })
  assert.equal(calls.fetch, 0)
})

await s.run()
