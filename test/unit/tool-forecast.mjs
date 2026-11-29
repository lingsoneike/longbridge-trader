import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createForecastTool } from '../../lib/tools/forecast.js'

const table = (rows) => rows.map((row) => row.join(' | ')).join('\n')

function harness({ items = [], saveOk = true, market = { price: 100 }, settlePrice = 110, stats = null, resolved = null } = {}) {
  const state = { items: [...items] }
  const calls = { audits: [], samples: 0, saved: 0, createArgs: null, settleArgs: null }
  const tool = createForecastTool({
    forecastsState: state,
    forecastsFile: '/tmp/forecasts.json',
    saveForecasts: () => {
      calls.saved += 1
      return saveOk
    },
    scopePipeline: (pipeline, crew) => (crew ? 'PL000009' : pipeline ? String(pipeline).toUpperCase() : null),
    confidenceFor: () => resolved || {
      resolved: { ok: true, effective: 0.7 },
      snapshot: { source: 'filing' },
    },
    confidenceLines: () => ['置信度：70%（证据封顶）'],
    marketPriceOf: async () => market,
    basePriceChoice: (marketQuote, callerPrice) => {
      if (marketQuote && marketQuote.price) return { price: marketQuote.price, source: 'feed', sourceKind: 'market' }
      if (callerPrice) return { price: callerPrice, source: 'caller', sourceKind: 'caller' }
      return { price: null, source: null, sourceKind: 'none' }
    },
    forecastBaseLine: ({ price, source }) => `基准价 ${price ? price.toFixed(2) : '—'}（来源：${source || 'none'}）`,
    settlePriceChoice: (marketQuote, callerPrice) => {
      if (marketQuote && marketQuote.price) return { settlePrice: marketQuote.price, priceSource: 'market' }
      if (callerPrice) return { settlePrice: Number(callerPrice), priceSource: 'caller' }
      return { settlePrice: null, priceSource: null }
    },
    settleSkewNote: ({ callerPrice, marketPrice }) =>
      callerPrice && marketPrice && Math.abs(callerPrice - marketPrice) / marketPrice > 0.05 ? '结算价比行情高 6%，注意' : null,
    createForecast: (target, input) => {
      calls.createArgs = input
      const item = {
        id: 'F000007',
        symbol: input.symbol,
        role: input.role,
        pipelineId: input.pipelineId,
        direction: input.direction,
        confidence: input.confidence,
        horizonDays: input.horizonDays,
        dueAt: 1800000000000,
        targetPrice: input.targetPrice ?? null,
      }
      target.items.push(item)
      return { ok: true, item }
    },
    settleForecast: (target, id, opts) => {
      calls.settleArgs = opts
      const item = target.items.find((row) => row.id === id)
      item.outcome = 'win'
      item.returnPct = 0.1
      item.role = 'allocator'
      return { ok: true, item }
    },
    recordForecastSamples: () => {
      calls.samples += 1
    },
    forecastStats: () => stats || { settled: 3, flats: 1, hitRate: 0.67, delta: 0.1, brier: 0.21 },
    audit: (file, entry) => calls.audits.push([file, entry]),
    auditFile: '/tmp/audit.jsonl',
    price: (value) => Number(value).toFixed(2),
    pct: (value) => `${(Number(value) * 100).toFixed(2)}%`,
    ts: (value) => `T${value}`,
    table,
    now: () => 1700000000000,
  })
  return { tool, state, calls }
}

const s = suite('tool-forecast')

s.test('create refuses unresolved confidence before touching the ledger', async () => {
  const h = harness({ resolved: { resolved: { ok: false, code: 'CONFIDENCE_UNSUPPORTED', message: '证据不够' } } })
  await assert.rejects(() => h.tool({ action: 'create', symbol: '700.HK' }), /\[CONFIDENCE_UNSUPPORTED\] 证据不够/)
  assert.equal(h.state.items.length, 0)
})

s.test('create records a market-priced forecast with its audit trail', async () => {
  const h = harness()
  const text = await h.tool({ action: 'create', symbol: '700.hk', direction: 'up', horizonDays: 5, confidence: 0.8, crew: 'CR1', thesis: '突破' })
  assert.match(text, /预判 F000007 已记录：700\.HK up，5 天后（T1800000000000）结算/)
  assert.match(text, /基准价 100\.00（来源：feed）/)
  assert.match(text, /置信度：70%/)
  assert.match(text, /理由：突破/)
  assert.equal(h.calls.createArgs.pipelineId, 'PL000009')
  assert.equal(h.calls.createArgs.baseSource, 'market')
  assert.equal(h.calls.audits[0][1].event, 'forecast.created')
  assert.equal(h.calls.audits[0][1].baseSource, 'feed')
})

s.test('create falls back to the caller price and marks it', async () => {
  const h = harness({ market: null })
  const text = await h.tool({ action: 'create', symbol: 'AAPL.US', direction: 'down', horizonDays: 3, price: 200 })
  assert.match(text, /基准价 200\.00（来源：caller）/)
  assert.equal(h.calls.createArgs.baseSource, 'caller')
})

s.test('a failed write rolls the forecast ledger back', async () => {
  const h = harness({ saveOk: false })
  await assert.rejects(() => h.tool({ action: 'create', symbol: '700.HK' }), /\[SAVE_FAILED\] 预判没能写入 \/tmp\/forecasts\.json/)
  assert.equal(h.state.items.length, 0)
})

s.test('settle rejects unknown ids and missing prices', async () => {
  const h = harness()
  await assert.rejects(() => h.tool({ action: 'settle', forecastId: 'F9' }), /\[NOT_FOUND\] 没有预判 F9/)
  const h2 = harness({ items: [{ id: 'F1', symbol: '700.HK', role: 'allocator' }], market: null })
  await assert.rejects(() => h2.tool({ action: 'settle', forecastId: 'F1' }), /结算需要一个价格/)
})

s.test('settle labels the outcome, records samples and reports calibration', async () => {
  const h = harness({ items: [{ id: 'F1', symbol: '700.HK', role: 'allocator', direction: 'up', pipelineId: null }] })
  const text = await h.tool({ action: 'settle', forecastId: 'f1', price: 110 })
  assert.match(text, /F1 结算为「判对」/)
  assert.match(text, /结算价 100\.00（来源：market）/)
  assert.match(text, /结算价比行情高 6%/)
  assert.match(text, /区间涨跌 10\.00%/)
  assert.match(text, /已结算 3 条（另有 1 条持平，不计分）/)
  assert.equal(h.calls.samples, 1)
  assert.equal(h.calls.audits[0][1].event, 'forecast.settled')
})

s.test('list filters by scope, shows due labels and Brier', async () => {
  const h = harness({
    items: [
      { id: 'F1', symbol: '700.HK', role: 'short', pipelineId: 'PL000001', direction: 'up', confidence: 0.5, createdAt: 1, dueAt: 500, outcome: 'win' },
      { id: 'F2', symbol: null, role: 'long', pipelineId: null, direction: 'down', confidence: 0.8, createdAt: 2, dueAt: 900 },
      { id: 'F3', symbol: null, role: 'long', pipelineId: 'PL000002', direction: 'down', confidence: 0.8, createdAt: 3, dueAt: 100 },
    ],
  })
  const text = await h.tool({ action: 'list', pipeline: 'pl000001' })
  assert.match(text, /F1 \| 700\.HK \| short \| PL000001/)
  assert.match(text, /F2 \|  \| long \| 全账户 \| down \| 80%/)
  assert.doesNotMatch(text, /F3 /)
  assert.match(text, /已结算 3 条，命中率 67%，Brier 0\.21/)
  await assert.rejects(() => h.tool({ action: 'list', crew: 'bad' }).then(() => h.tool({ action: 'nope' })), /action 只能是 create \/ settle \/ list/)
})

await s.run()
