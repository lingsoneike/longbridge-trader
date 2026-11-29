import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { pipelineView } from '../../lib/pipeline-view.js'

const s = suite('pipeline-view')

const base = {
  id: 'PL000001',
  name: '港股半导体',
  pool: 'short',
  currency: 'HKD',
  direction: { theme: '港股半导体', kind: 'equity', riskLevel: 'high' },
  markets: ['HK'],
  capital: { amount: 200000, currency: 'HKD' },
  symbols: ['700.HK'],
  crewRequired: true,
  caps: { maxOrderNotional: 50000 },
  enabled: true,
  note: '只做龙头',
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-02T00:00:00.000Z',
}

const exposure = { marketValue: 12345, quantity: 100, restingNotional: 500, restingCount: 1 }
const daily = { count: 2, notional: 8000 }
const stats = { fills: 3, realizedPnl: 12.5 }

s.test('maps the pipeline, merges caps and formats labels', () => {
  const view = pipelineView({ pipeline: base, exposure, daily, stats })
  assert.equal(view.id, 'PL000001')
  assert.equal(view.poolLabel, '短线池')
  assert.equal(view.direction, '港股半导体 · 股票 · 高风险')
  assert.equal(view.capitalText, '200000.00 HKD')
  assert.equal(view.markets[0], 'HK')
  assert.equal(view.caps.maxOrderNotional, 50000)
  assert.ok(view.caps.maxNotional > 0)
  assert.match(view.capsText, /总额/)
  assert.equal(view.crewRequired, true)
  assert.equal(view.exposure.marketValue, 12345)
  assert.equal(view.exposure.restingCount, 1)
  assert.deepEqual(view.daily, { count: 2, notional: 8000 })
  assert.equal(view.stats.realizedPnl, 12.5)
  assert.equal(view.enabled, true)
  assert.equal(view.note, '只做龙头')
})

s.test('defaults are stable when optional fields are missing', () => {
  const view = pipelineView({ pipeline: { id: 'PL2', name: 'x', pool: 'long', currency: 'USD' }, exposure: {}, daily: {}, stats: {} })
  assert.equal(view.theme, '')
  assert.equal(view.kind, 'mixed')
  assert.equal(view.riskLevel, 'medium')
  assert.equal(view.capital, null)
  assert.equal(view.capitalText, '')
  assert.deepEqual(view.symbols, [])
  assert.equal(view.crew, null)
  assert.equal(view.enabled, true)
  assert.equal(view.note, '')
  assert.equal(view.daily.count, 0)
  assert.equal(view.daily.notional, 0)
  assert.equal(view.exposure.marketValue, undefined)
})

s.test('crew is reduced to the panel fields and disabled crews stay visible', () => {
  const view = pipelineView({
    pipeline: base,
    exposure,
    daily,
    stats,
    crew: { id: 'C1', name: '团队', enabled: false, updatedAt: '2026-11-03T00:00:00.000Z', secret: 'x' },
  })
  assert.deepEqual(view.crew, { id: 'C1', name: '团队', enabled: false, updatedAt: '2026-11-03T00:00:00.000Z' })
  assert.equal('secret' in view.crew, false)
})

s.test('explicit disabled pipeline is reported as disabled, not defaulted on', () => {
  const view = pipelineView({ pipeline: { ...base, enabled: false }, exposure, daily, stats })
  assert.equal(view.enabled, false)
})

await s.run()
