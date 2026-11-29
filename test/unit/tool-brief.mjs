import { suite } from './_harness.mjs'
import assert from 'node:assert/strict'
import { createBriefHandler } from '../../lib/tools/brief.js'

const s = suite('tools/brief')
const settings = { quoteTimeoutMs: 5000 }
const money = (v) => Number(v || 0).toFixed(2)
const signed = (v, c) => `${v >= 0 ? '+' : ''}${Number(v || 0).toFixed(2)} ${c}`
const price = (v) => (Number.isFinite(Number(v)) ? Number(v).toFixed(2) : '—')
const pct = (v) => `${(v * 100).toFixed(2)}%`
const table = (rows) => rows.map((r) => r.join(' | ')).join('\n')
const positionsTable = (rows) => rows.map((r) => `${r.symbol} ${r.quantity}`).join('\n')

function make(overrides = {}) {
  const paper = {
    state: { cash: { HKD: 1000 }, orders: [] },
    availableCash: () => 800,
    snapshot: () => ({ rows: [], byCurrency: {} }),
  }
  return createBriefHandler({
    settings,
    credentials: async () => ({ creds: { token: 'x' }, source: 'OpenAPI' }),
    optionalQuotes: async () => ({}),
    paper,
    money,
    signed,
    symbolNames: async () => new Map(),
    positionsTable,
    currencyOfSymbol: () => 'HKD',
    tradingDayKey: (currency, at) => new Date(at).toISOString().slice(0, 10),
    num: (v) => Number(v || 0),
    price,
    pct,
    table,
    brokerPaperAccount: async () => ({ creds: { token: 'p' } }),
    requireCredentials: async () => ({ token: 'l' }),
    contexts: () => ({ trade: { accountBalance: async () => [], stockPositions: async () => ({ channels: [] }) } }),
    withTimeout: (p) => p,
    modeOf: () => 'paper',
    now: () => Date.parse('2026-11-30T02:00:00Z'),
    ...overrides,
  })
}

s.test('paper brief shows spendable cash, float and today order counts', async () => {
  const text = await make()()
  assert.match(text, /模式：插件模拟盘/)
  assert.match(text, /凭证：已配置（OpenAPI）/)
  assert.match(text, /现金：HKD 1000\.00（可用 HKD 800\.00）/)
  assert.match(text, /今日委托 0 笔：成交 0，挂单 0，拒绝 0/)
  assert.doesNotMatch(text, /持仓 \d+ 只；/)
})

s.test('paper full detail renders the position table with names', async () => {
  const text = await make({
    paper: {
      state: { cash: { HKD: 0 }, orders: [] },
      availableCash: () => 0,
      snapshot: () => ({ rows: [{ symbol: '700.HK', quantity: 100 }], byCurrency: { HKD: { marketValue: 41000, unrealizedPnl: 1000 } } }),
    },
    symbolNames: async () => new Map([['700.HK', '腾讯']]),
  })({ detail: 'full' })
  assert.match(text, /HKD 持仓市值 41000\.00，浮盈 \+1000\.00 HKD/)
  assert.match(text, /700\.HK 100/)
})

s.test('today counts filter by trading day and by status', async () => {
  const today = '2026-11-30T02:00:00Z'
  const text = await make({
    paper: {
      state: {
        cash: { HKD: 1 },
        orders: [
          { status: 'Filled', createdAt: today, symbol: '700.HK' },
          { status: 'New', createdAt: today, symbol: '700.HK' },
          { status: 'Rejected', createdAt: today, symbol: '700.HK' },
          { status: 'Filled', createdAt: '2026-11-20T02:00:00Z', symbol: '700.HK' },
        ],
      },
      availableCash: () => 1,
      snapshot: () => ({ rows: [], byCurrency: {} }),
    },
  })()
  assert.match(text, /今日委托 3 笔：成交 1，挂单 1，拒绝 1/)
})

s.test('focus renders a quote table when the source returns data', async () => {
  const text = await make({
    optionalQuotes: async () => ({ '700.HK': { lastDone: 410, prevClose: 400 } }),
  })({ focus: ['700.hk'] })
  assert.match(text, /关注：/)
  assert.match(text, /700\.HK \| 410\.00 \| 2\.50%/)
})

s.test('broker-paper reads balances and holdings from the broker account', async () => {
  const text = await make({
    modeOf: () => 'broker-paper',
    contexts: () => ({
      trade: {
        accountBalance: async () => [{ currency: 'HKD', totalCash: 100000, buyPower: 200000 }],
        stockPositions: async () => ({ channels: [{ positions: [{}, {}] }] }),
      },
    }),
  })()
  assert.match(text, /模式：长桥模拟盘/)
  assert.match(text, /HKD：总现金 100000\.00，购买力 200000\.00/)
  assert.match(text, /持仓 2 只/)
})

s.test('live mode requires live credentials and never reads the paper ledger', async () => {
  let required = 0
  const text = await make({
    modeOf: () => 'live',
    requireCredentials: async () => {
      required += 1
      return { token: 'l' }
    },
    paper: {
      state: { cash: { HKD: 999 }, orders: [{ status: 'Filled', createdAt: '2026-11-30T02:00:00Z' }] },
      availableCash: () => 1,
      snapshot: () => ({ rows: [], byCurrency: {} }),
    },
    contexts: () => ({
      trade: {
        accountBalance: async () => [{ currency: 'USD', totalCash: 50, buyPower: 60 }],
        stockPositions: async () => ({ channels: [] }),
      },
    }),
  })()
  assert.equal(required, 1)
  assert.match(text, /模式：实盘/)
  assert.match(text, /USD：总现金 50\.00，购买力 60\.00/)
  assert.doesNotMatch(text, /今日委托/)
})

s.run()
