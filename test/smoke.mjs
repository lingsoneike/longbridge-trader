// Smoke tests for the invariants this plugin relies on: crew tokens are not
// interchangeable with crew ids, a reopened crew never resurrects an old token,
// live mode does not pretend to enforce book-based caps, shadow orders never eat
// pool budget, and a reset kills open tickets.
//
// Run: node test/smoke.mjs   (no broker, no network, no state files touched)

import assert from 'node:assert/strict'

import {
  MAX_CREWS,
  crewByToken,
  crewById,
  defaultCrews,
  openCrew,
  closeCrew,
  rotateCrew,
} from '../lib/crews.js'
import { checkPipeline, createPipeline, defaultPipelines, updatePipeline } from '../lib/pipelines.js'
import { addEvidence, aggregate, scopeCounts } from '../lib/evidence.js'
import { createForecast, defaultForecastState, forecastStats, settleForecast } from '../lib/outlook.js'
import {
  DEFAULT_MODEL,
  MIN_SAMPLES,
  fitModel,
  fitSamples,
  normalizeSample,
  sampleFromForecast,
} from '../lib/learning.js'
import { createTicket, expireOpenTickets, getTicket, releaseTicket } from '../lib/tickets.js'
import { equityByCurrency, usageByPool, defaultPools } from '../lib/pools.js'

let passed = 0
function test(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`ok   ${name}`)
  } catch (error) {
    console.error(`FAIL ${name}`)
    console.error(error)
    process.exitCode = 1
  }
}

// ---- crews -----------------------------------------------------------------

const order = { symbol: '700.HK', side: 'Buy', quantity: 100, orderType: 'LO', limitPrice: 400 }
const paperState = {
  cash: { HKD: 1_000_000, USD: 100_000, CNH: 500_000 },
  positions: [{ symbol: '700.HK', quantity: 500, avgCost: 300, currency: 'HKD', pool: 'short', book: 'paper' }],
  orders: [],
}

test('crew id is not a token', () => {
  const crews = defaultCrews()
  const opened = openCrew(crews, { pipeline: 'PL000001', name: '测试团队' })
  assert.equal(opened.ok, true)
  assert.ok(opened.crew.token)
  assert.equal(crewById(crews, opened.crew.id)?.id, opened.crew.id)
  // looking a crew up by id must not hand back a trading credential
  assert.equal(crewByToken(crews, opened.crew.id), null)
  assert.equal(crewByToken(crews, opened.crew.token)?.id, opened.crew.id)
})

test('reopening a closed crew mints a new token', () => {
  const crews = defaultCrews()
  const first = openCrew(crews, { pipeline: 'PL000002' })
  const oldToken = first.crew.token
  closeCrew(crews, first.crew.id)
  assert.equal(first.crew.token, '')
  // The tool path cannot undo a close; only the panel passes allowReopen.
  const denied = openCrew(crews, { pipeline: 'PL000002' })
  assert.equal(denied.ok, false)
  assert.equal(denied.code, 'CREW_CLOSED')
  assert.equal(rotateCrew(crews, first.crew.id).ok, false)
  const second = openCrew(crews, { pipeline: 'PL000002' }, { allowReopen: true })
  assert.equal(second.reopened, true)
  assert.notEqual(second.crew.token, oldToken)
  assert.equal(crewByToken(crews, oldToken), null)
})

test('crew cap matches the pipeline cap', () => {
  assert.equal(MAX_CREWS, 12)
  const crews = defaultCrews()
  for (let i = 0; i < MAX_CREWS; i += 1) {
    assert.equal(openCrew(crews, { pipeline: `PL${String(i + 1).padStart(6, '0')}` }).ok, true)
  }
  const over = openCrew(crews, { pipeline: 'PL000099' })
  assert.equal(over.ok, false)
  assert.equal(over.code, 'TOO_MANY_CREWS')
})

// ---- pipelines -------------------------------------------------------------

test('capital pipeline derives caps from the money', () => {
  const pipelines = defaultPipelines()
  const made = createPipeline(pipelines, {
    pool: 'short',
    name: '烟雾测试短线',
    theme: '测试',
    capital: 100_000,
    currency: 'HKD',
    symbols: ['700.HK'],
  })
  assert.equal(made.ok, true)
  assert.equal(made.pipeline.caps.maxNotional, 100_000)
  assert.equal(made.pipeline.caps.maxOrderNotional, 25_000)
  assert.equal(made.pipeline.caps.maxPositions, 5)
})

test('currency of a funded pipeline cannot be swapped', () => {
  const pipelines = defaultPipelines()
  createPipeline(pipelines, { pool: 'short', name: '锁定币种', capital: 50_000, currency: 'HKD' })
  const bad = updatePipeline(pipelines, 'PL000001', { currency: 'USD' }, { allowCapital: true })
  assert.equal(bad.ok, false)
})

test('paper mode enforces total size, live says it does not', () => {
  const pipelines = defaultPipelines()
  createPipeline(pipelines, { pool: 'short', name: '总额压线', capital: 10_000, currency: 'HKD', symbols: ['700.HK'] })
  const pipeline = pipelines.items[0]
  // already holding 9,000 of a 10,000 cap (exposure is keyed by symbol and tagged with the pipeline id)
  const state = {
    cash: { HKD: 1_000_000 },
    positions: {
      '700.HK': { symbol: '700.HK', quantity: 20, avgCost: 450, lastPrice: 450, currency: 'HKD', pool: 'short', pipeline: pipeline.id },
    },
    orders: [],
  }
  const quote = { lastDone: 450 }
  const buy = { symbol: '700.HK', side: 'Buy', quantity: 5, orderType: 'LO', limitPrice: 450 }
  const paper = checkPipeline({ pipeline, order: buy, quote, paperState: state, mode: 'paper' })
  assert.equal(paper.ok, false)
  assert.match(paper.code, /PIPELINE_/)
  const live = checkPipeline({ pipeline, order: buy, quote, paperState: state, mode: 'live' })
  assert.equal(live.ok, true)
  assert.equal(live.enforced, false)
})

test('daily count counts sells too', () => {
  const pipelines = defaultPipelines()
  createPipeline(pipelines, { pool: 'short', name: '日笔数', capital: 100_000, currency: 'HKD', symbols: ['700.HK'] })
  const pipeline = pipelines.items[0]
  const sell = { symbol: '700.HK', side: 'Sell', quantity: 10, orderType: 'LO', limitPrice: 400 }
  const result = checkPipeline({
    pipeline,
    order: sell,
    quote: { lastDone: 400 },
    paperState,
    daily: { count: pipeline.caps.maxDailyOrders, notional: 0 },
  })
  assert.equal(result.ok, false)
  assert.match(result.code, /DAILY/)
})

// ---- tickets ---------------------------------------------------------------

test('reset expires open tickets and only used tickets can be released', () => {
  const ticket = createTicket({
    role: 'short',
    pipeline: 'PL000001',
    fields: { symbol: '700.HK', side: 'Buy', quantity: 100, orderType: 'LO', price: 400 },
    thesis: '烟雾测试用，不真的下单。',
    snapshot: { lastDone: 400 },
    confidence: { claimed: 0.7, effective: 0.7, cap: 0.7, clamped: false },
    evidenceIds: [],
  })
  const id = ticket.id
  assert.ok(id)
  assert.equal(releaseTicket(id).code, 'NOT_USED')
  const count = expireOpenTickets(Date.now(), { reason: 'smoke' })
  assert.ok(count >= 1)
  assert.equal(getTicket(id).status, 'expired')
})

// ---- pools -----------------------------------------------------------------

test('shadow orders never eat pool budget', () => {
  const pools = defaultPools()
  const clean = { cash: { HKD: 1_000_000 }, positions: [], orders: [] }
  const withShadow = {
    cash: { HKD: 1_000_000 },
    positions: [{ symbol: '700.HK', quantity: 100, book: 'shadow', pool: 'short', currency: 'HKD', lastPrice: 400 }],
    orders: [{ symbol: '9988.HK', side: 'Buy', book: 'shadow', pool: 'short', quantity: 100, limitPrice: 80 }],
  }
  const a = equityByCurrency(clean, {})
  const b = equityByCurrency(withShadow, {})
  assert.equal(a.HKD, b.HKD)
  const usageA = usageByPool(clean, {})
  const usageB = usageByPool(withShadow, {})
  assert.equal(usageA.short.HKD, usageB.short.HKD)
})

// ---- scoped research -------------------------------------------------------

test('evidence is scoped: another pipeline cannot borrow it', () => {
  const state = { version: 1, seq: 0, items: [] }
  const filing = addEvidence(state, {
    symbol: '700.HK',
    url: 'https://www.hkexnews.hk/listedco/listconews/sehk/2026/0101/2026010100001.pdf',
    title: '测试公告：只属于 PL000001 的功课',
    direction: 'bullish',
    pipelineId: 'PL000001',
  })
  assert.equal(filing.ok, true)
  assert.equal(filing.item.pipelineId, 'PL000001')

  const own = aggregate(state.items, { symbol: '700.HK', scope: 'PL000001' })
  const other = aggregate(state.items, { symbol: '700.HK', scope: 'PL000005' })
  assert.ok(own.strength > 0, '自己的证据要算进自己的上限')
  assert.equal(other.strength, 0, '别的线的证据不能抬自己的上限')

  const market = addEvidence(state, {
    symbol: '700.HK',
    url: 'https://www.reuters.com/technology/example-2026-01-01/',
    title: '全账户级：市场层面的消息',
    direction: 'bullish',
  })
  assert.equal(market.ok, true)
  assert.equal(market.item.pipelineId, null)
  const otherNow = aggregate(state.items, { symbol: '700.HK', scope: 'PL000005' })
  assert.ok(otherNow.strength > 0, '全账户级证据两边都能用')
  assert.ok(otherNow.strength < own.strength, '借来的不该比自己全量还高')
  assert.equal(scopeCounts(state.items).PL000001, 1)
  assert.equal(scopeCounts(state.items).global, 1)
})

test('forecasts are scoped but account-level calls count for all', () => {
  const state = defaultForecastState()
  const mine = createForecast(state, { symbol: '700.HK', direction: 'up', horizonDays: 5, confidence: 0.7, pipelineId: 'PL000001' })
  const shared = createForecast(state, { symbol: '9988.HK', direction: 'down', horizonDays: 5, confidence: 0.6 })
  assert.equal(mine.ok, true)
  assert.equal(shared.ok, true)
  assert.equal(mine.item.pipelineId, 'PL000001')
  assert.equal(shared.item.pipelineId, null)
  assert.equal(forecastStats(state, { pipelineId: 'PL000001' }).total, 2)
  assert.equal(forecastStats(state, { pipelineId: 'PL000005' }).total, 1)
  assert.equal(forecastStats(state).total, 2)
})

test('learning samples keep their pipeline for attribution', () => {
  const sample = normalizeSample({
    at: Date.now(),
    source: 'trade',
    role: 'short',
    pipelineId: 'pl000001',
    symbol: '700.HK',
    claimed: 0.7,
    snapshot: [],
    win: true,
    ref: 'T1',
  })
  assert.equal(sample.pipelineId, 'PL000001')
  assert.equal(sample.role, 'short')
})

// ---- forecast hygiene ------------------------------------------------------

test('a re-typed forecast is not a second sample', () => {
  const state = defaultForecastState()
  const first = createForecast(state, { symbol: '700.HK', direction: 'up', horizonDays: 5, confidence: 0.7, now: 1_000 })
  assert.equal(first.ok, true)
  const again = createForecast(state, { symbol: '700.HK', direction: 'up', horizonDays: 5, confidence: 0.7, now: 1_000 + 3_600_000 })
  assert.equal(again.ok, false)
  assert.equal(again.code, 'DUPLICATE_FORECAST')
  // a different view on the same name is a different call
  assert.equal(createForecast(state, { symbol: '700.HK', direction: 'down', horizonDays: 5, confidence: 0.7, now: 1_000 }).ok, true)
  // once the first call is settled, the name is free again
  assert.equal(settleForecast(state, first.item.id, { price: 800, now: first.item.dueAt + 1, priceSource: 'longbridge' }).ok, true)
  assert.equal(createForecast(state, { symbol: '700.HK', direction: 'up', horizonDays: 5, confidence: 0.7, now: first.item.dueAt + 2 }).ok, true)
})

test('samples that cannot move the model are marked weak', () => {
  const noSnapshot = sampleFromForecast({ id: 'F900001', outcome: 'win', confidence: 0.9, effectiveConfidence: 0.9, evidenceSnapshot: [], priceSource: 'longbridge' })
  assert.equal(noSnapshot.weak, true)
  assert.ok(noSnapshot.weakReasons.includes('no-snapshot'))
  const typedPrice = sampleFromForecast({
    id: 'F900002',
    outcome: 'loss',
    confidence: 0.9,
    effectiveConfidence: 0.9,
    evidenceSnapshot: [{ tier: 'filing', freshness: 0.9, site: 'hkexnews.hk', direction: 'bullish' }],
    priceSource: '调用方提供',
  })
  assert.equal(typedPrice.weak, true)
  assert.ok(typedPrice.weakReasons.includes('caller-price'))
  const clean = sampleFromForecast({
    id: 'F900003',
    outcome: 'win',
    confidence: 0.9,
    effectiveConfidence: 0.9,
    evidenceSnapshot: [{ tier: 'filing', freshness: 0.9, site: 'hkexnews.hk', direction: 'bullish' }],
    priceSource: 'longbridge',
  })
  assert.equal(clean.weak, false)
  assert.deepEqual(clean.weakReasons, [])
})

test('weak samples do not count towards the fit threshold', () => {
  const samples = Array.from({ length: MIN_SAMPLES + 5 }, (_, i) =>
    normalizeSample({ source: 'forecast', symbol: '700.HK', claimed: 0.8, snapshot: [], win: i % 2 === 0, at: i, ref: `W${i}` }),
  )
  const graded = fitSamples(samples)
  assert.equal(graded.settled, samples.length)
  assert.equal(graded.weak, samples.length)
  assert.equal(graded.usable.length, 0)
  const fitted = fitModel(samples)
  assert.equal(fitted.ok, false)
  assert.equal(fitted.code, 'NOT_ENOUGH_SAMPLES')
  assert.match(fitted.message, /弱样本/)
})

test('the fit only moves the cap span and source weights', () => {
  const samples = Array.from({ length: MIN_SAMPLES + 6 }, (_, i) =>
    normalizeSample({
      source: 'trade',
      symbol: '700.HK',
      claimed: 0.9,
      snapshot: [{ tier: 'filing', freshness: 0.9, site: 'hkexnews.hk', direction: 'bullish' }],
      win: i % 3 !== 0,
      at: i,
      ref: `S${i}`,
    }),
  )
  const fitted = fitModel(samples)
  assert.equal(fitted.ok, true)
  // tier bases are a judgement call, not something 26 outcomes can estimate
  assert.deepEqual(fitted.model.tiers, DEFAULT_MODEL.tiers)
  // capSpan bounds are 0.3..0.45 now; the floor/ceiling split must stay inside them.
  assert.ok(fitted.model.capSpan >= 0.3 && fitted.model.capSpan <= 0.45)
  assert.ok(fitted.model.weights[1] >= 0.4 && fitted.model.weights[1] <= 0.8)
  assert.ok(fitted.model.weights[2] >= 0.2 && fitted.model.weights[2] <= 0.6)
})

if (!process.exitCode) console.log(`\n${passed} smoke checks passed`)