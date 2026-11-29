import { suite } from './_harness.mjs'
import assert from 'node:assert/strict'
import { createPositionsTool } from '../../lib/tools/positions.js'

const s = suite('tools/positions')
const money = (v) => Number(v || 0).toFixed(2)
const signed = (v, c) => `${v >= 0 ? '+' : ''}${Number(v || 0).toFixed(2)} ${c}`
const table = (rows, fields) => `TABLE(${fields ? fields.join(',') : 'all'}):${rows.map((r) => r.symbol || r[0]).join(',')}`
const qty = (v) => String(v)
const price = (v) => Number(v || 0).toFixed(2)

function make(overrides = {}) {
  const paper = { state: { cash: { HKD: 1000 }, positions: {}, shorts: {} }, snapshot: () => ({ rows: [], shorts: [], byCurrency: {} }) }
  return createPositionsTool({
    modeOf: () => 'paper',
    brokerPaperAccount: async () => ({ creds: { token: 'p' }, trade: { accountBalance: async () => [] } }),
    brokerPaperPositions: async () => [],
    fetchQuotes: async () => [],
    quoteMap: () => ({}),
    num: (v) => Number(v || 0),
    money,
    signed,
    symbolNames: async () => new Map(),
    positionsTable: table,
    optionalQuotes: async () => ({}),
    paper,
    credentials: async () => ({ creds: null, source: null }),
    cliReady: () => false,
    cliPositions: () => [],
    cliAssets: () => ({}),
    settings: { quoteTimeoutMs: 5000 },
    contexts: () => ({ trade: { stockPositions: async () => ({ channels: [] }), accountBalance: async () => [] } }),
    withTimeout: (p) => p,
    qty,
    price,
    ...overrides,
  })
}

s.test('broker-paper marks holdings with feed quotes and renders balances', async () => {
  const text = await make({
    modeOf: () => 'broker-paper',
    brokerPaperAccount: async () => ({ creds: { token: 'p' }, trade: { accountBalance: async () => [{ currency: 'HKD', totalCash: 500, cashInfos: [{ availableCash: 400 }], buyPower: 800 }] } }),
    brokerPaperPositions: async () => [{ symbol: '700.HK', quantity: 100, avgCost: 400, currency: 'HKD' }],
    fetchQuotes: async () => [{ symbol: '700.HK', lastDone: 410 }],
    quoteMap: () => ({ '700.HK': { lastDone: 410 } }),
  })({ fields: ['symbol', 'quantity'] })
  assert.match(text, /【长桥模拟账户】/)
  assert.match(text, /HKD: 总现金 500\.00，可用 400\.00，购买力 800\.00/)
  assert.match(text, /TABLE\(symbol,quantity\):700\.HK/)
})

s.test('broker-paper keeps the list when quotes fail', async () => {
  const text = await make({
    modeOf: () => 'broker-paper',
    brokerPaperPositions: async () => [{ symbol: '700.HK', quantity: 100, avgCost: 400, currency: 'HKD' }],
    fetchQuotes: async () => {
      throw new Error('down')
    },
  })()
  assert.match(text, /700\.HK/)
})

s.test('paper shows cash, per-currency totals, names and the no-quote note', async () => {
  const text = await make({
    optionalQuotes: async () => null,
    paper: {
      state: { cash: { HKD: 1000, USD: 0 }, positions: {}, shorts: {} },
      snapshot: () => ({ rows: [{ symbol: '700.HK', quantity: 100 }], shorts: [], byCurrency: { HKD: { marketValue: 41000, unrealizedPnl: 500 } } }),
    },
    symbolNames: async () => new Map([['700.HK', '腾讯']]),
  })()
  assert.match(text, /【模拟盘】/)
  assert.match(text, /现金：HKD 1000\.00/)
  assert.match(text, /HKD 市值 41000\.00，浮盈 \+500\.00 HKD/)
  assert.match(text, /无行情：现价按成本价显示/)
})

s.test('live without creds falls back to the read-only CLI and labels the shadow book', async () => {
  const text = await make({
    modeOf: () => 'live',
    cliReady: () => true,
    cliPositions: () => [{ symbol: '700.HK', name: '腾讯', quantity: 300, available: 300, costPrice: 400, currency: 'HKD' }],
    cliAssets: () => ({ HKD: { netAssets: 500000, cash: 100000 } }),
    paper: { state: { cash: {}, positions: { '9988.HK': { symbol: '9988.HK', quantity: 100, avgCost: 80, currency: 'HKD', book: 'shadow' } }, shorts: {} }, snapshot: () => ({ rows: [], shorts: [], byCurrency: {} }) },
  })()
  assert.match(text, /没有长桥 OpenAPI 凭证/)
  assert.match(text, /【实盘账户（长桥 CLI）】/)
  assert.match(text, /HKD 净资产 500000\.00，现金 100000\.00/)
  assert.match(text, /【影子单持仓（模拟账本，不是真实持仓）】/)
  assert.match(text, /9988\.HK/)
})

s.test('live without creds and without a CLI says so instead of pretending', async () => {
  const text = await make({ modeOf: () => 'live', cliReady: () => false })()
  assert.match(text, /本机也没有可用的长桥 CLI/)
})

s.test('live with creds marks positions and separates shadow quantities', async () => {
  const text = await make({
    modeOf: () => 'live',
    credentials: async () => ({ creds: { token: 'l' }, source: 'OpenAPI' }),
    contexts: () => ({
      trade: {
        stockPositions: async () => ({ channels: [{ positions: [{ symbol: '700.HK', symbolName: '腾讯', quantity: 200, availableQuantity: 100, costPrice: 390, currency: 'HKD' }] }] }),
        accountBalance: async () => [{ currency: 'HKD', totalCash: 1000, buyPower: 2000 }],
      },
    }),
    fetchQuotes: async () => [{ symbol: '700.HK', lastDone: 410 }],
    quoteMap: () => ({ '700.HK': { lastDone: 410 } }),
    paper: {
      state: { cash: {}, positions: { '9988.HK': { symbol: '9988.HK', quantity: 50, avgCost: 80, book: 'shadow' } }, shorts: { 'AAPL.US': { symbol: 'AAPL.US', quantity: 10, avgPrice: 200, book: 'shadow' } } },
      snapshot: () => ({ rows: [], shorts: [], byCurrency: {} }),
    },
  })()
  assert.match(text, /【实盘账户】/)
  assert.match(text, /HKD: 总现金 1000\.00，可用 0\.00，购买力 2000\.00/)
  assert.match(text, /【影子仓（仅模拟账本，不是券商持仓）】/)
  assert.match(text, /9988\.HK 多 50 股，成本 80\.00/)
  assert.match(text, /AAPL\.US 空 10 股，成本 200\.00/)
})

s.run()
