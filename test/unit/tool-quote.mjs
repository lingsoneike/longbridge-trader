import { suite } from './_harness.mjs'
import assert from 'node:assert/strict'
import { createQuoteHandler } from '../../lib/tools/quote.js'

const s = suite('tools/quote')
const settings = {
  publicQuotes: true,
  quoteTimeoutMs: 5000,
  marketHolidays: [],
  slippageBps: 5,
  maxQuoteAgeMs: 60000,
  participationRate: 0.1,
  fillOnTouch: true,
}
const num = (v) => Number(v || 0)
const price = (v) => (Number.isFinite(num(v)) ? num(v).toFixed(2) : '—')
const pct = (v) => (Number.isFinite(v) ? `${(v * 100).toFixed(2)}%` : '—')
const table = (rows) => rows.map((r) => r.join(' | ')).join('\n')
const filterQuoteRows = (rows, fields) => {
  if (!fields?.length) return rows
  const idx = { symbol: 0, lastDone: 1, prevClose: 2, changePct: 3, open: 4, high: 5, low: 6, volume: 7 }
  const pick = [0, ...fields.map((f) => idx[f])]
  return rows.map((r) => pick.map((i) => r[i]))
}

const quote = { '700.HK': { lastDone: 410, prevClose: 400, open: 402, high: 412, low: 399, volume: 12345, halted: false } }

function make(overrides = {}) {
  let swept = 0
  const paper = {
    sweep: () => {
      swept += 1
      return [{ id: 'P000001', symbol: '700.HK', side: 'Sell', quantity: 100, avgFillPrice: 410 }]
    },
    mark: () => {},
  }
  const handler = createQuoteHandler({
    settings,
    credentials: async () => ({ creds: { token: 'x' } }),
    cliQuoteMap: () => null,
    sourceLabel: () => '长桥 CLI',
    quoteMap: (rows) => rows,
    fetchQuotes: async () => quote,
    publicQuoteMap: async () => quote,
    credentialsHint: () => 'no creds',
    num,
    price,
    pct,
    filterQuoteRows,
    table,
    NL: '\n',
    cliKlines: () => [],
    PERIODS: { day: 'day' },
    contexts: () => ({ quote: { candlesticks: async () => [] } }),
    withTimeout: (p) => p,
    explainError: (e) => e.message,
    ts: (v) => String(v),
    qty: (v) => String(v),
    marketOf: () => 'HK',
    sessionState: () => ({ open: true }),
    paper,
    recordTradeSample: () => {},
    modeOf: () => 'paper',
    now: () => 1700000000000,
    ...overrides,
  })
  return { handler, swept: () => swept }
}

s.test('empty and oversized symbol lists are refused before any source call', async () => {
  const { handler } = make()
  await assert.rejects(handler({ symbols: [] }), /symbols 不能为空/)
  await assert.rejects(handler({ symbols: new Array(21).fill('700.HK') }), /一次最多查 20 个标的/)
})

s.test('the first line names the source and fields narrow the columns', async () => {
  const { handler } = make()
  const text = await handler({ symbols: ['700.HK'], fields: ['symbol', 'lastDone'] })
  assert.match(text, /^来源：/)
  assert.match(text, /700\.HK \| 410\.00/)
  assert.doesNotMatch(text, /昨收/)
})

s.test('public feed adds the no-K-line caveat', async () => {
  const { handler } = make({
    credentials: async () => ({ creds: null }),
    publicQuoteMap: async () => quote,
  })
  const text = await handler({ symbols: ['700.HK'] })
  assert.match(text, /腾讯公开行情/)
  assert.match(text, /公开行情只能看价格和涨跌/)
})

s.test('a K-line failure becomes a per-symbol note, not a failed quote call', async () => {
  const { handler } = make({
    cliQuoteMap: () => quote,
    cliKlines: () => {
      throw new Error('boom')
    },
  })
  const text = await handler({ symbols: ['700.HK'], count: 3 })
  assert.match(text, /700\.HK K 线获取失败：boom/)
})

s.test('paper mode sweeps resting orders and reports fills', async () => {
  const { handler, swept } = make()
  const text = await handler({ symbols: ['700.HK'] })
  assert.equal(swept(), 1)
  assert.match(text, /模拟盘挂单成交：/)
  assert.match(text, /P000001 700\.HK 卖出 100 @ 410\.00/)
})

s.test('broker modes never touch the paper ledger', async () => {
  const { handler, swept } = make({ modeOf: () => 'live' })
  const text = await handler({ symbols: ['700.HK'] })
  assert.equal(swept(), 0)
  assert.doesNotMatch(text, /模拟盘挂单成交/)
})

s.run()
