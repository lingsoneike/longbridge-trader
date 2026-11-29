// White-box tests for lib/ledger-view.js: summary passthrough and strength text.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { ledgerStrengths, ledgerSummary } from '../../lib/ledger-view.js'

const s = suite('ledger-view')

const stats = {
  fills: 4, closes: 2, wins: 1, losses: 1, winRate: 0.5, realized: 120.5,
  commission: 3.2, avgHoldDays: 1.5, lastFillAt: '2026-11-28T00:00:00.000Z',
  best: { symbol: '700.HK', realized: 200 }, worst: { symbol: '5.HK', realized: -79.5 },
  bySymbol: {
    '700.HK': { symbol: '700.HK', closes: 1, realized: 200, wins: 1, losses: 0 },
    '5.HK': { symbol: '5.HK', closes: 1, realized: -79.5, wins: 0, losses: 1 },
  },
}

s.test('summary keeps the fields the panel needs and nothing else', () => {
  const out = ledgerSummary({ ...stats, unexpected: 1 })
  assert.deepEqual(out, {
    fills: 4, closes: 2, wins: 1, losses: 1, winRate: 0.5, realized: 120.5,
    commission: 3.2, avgHoldDays: 1.5, lastFillAt: stats.lastFillAt,
    best: stats.best, worst: stats.worst,
  })
})

s.test('strengths names the best and worst symbol', () => {
  const out = ledgerStrengths(stats, { currency: 'HKD' })
  assert.equal(out.bestSymbols[0].symbol, '700.HK')
  assert.equal(out.worstSymbols[0].symbol, '5.HK')
  assert.match(out.lines.join('\n'), /最擅长 700\.HK/)
  assert.match(out.lines.join('\n'), /最吃亏 5\.HK/)
  assert.equal(out.sample, 2)
  assert.equal(out.thin, true)
})

s.test('no closes but fills says so', () => {
  const out = ledgerStrengths({ ...stats, closes: 0, bySymbol: {} })
  assert.match(out.lines.join('\n'), /还没有平仓/)
  assert.equal(out.bestSymbols.length, 0)
})

s.test('no fills gets the empty-state sentence', () => {
  const out = ledgerStrengths({ fills: 0, closes: 0, bySymbol: {} })
  assert.match(out.lines.join('\n'), /还没有成交记录/)
})

s.test('a positive-only book has no worst symbols', () => {
  const out = ledgerStrengths({ ...stats, bySymbol: { '700.HK': stats.bySymbol['700.HK'] } })
  assert.equal(out.worstSymbols.length, 0)
})

await s.run()
