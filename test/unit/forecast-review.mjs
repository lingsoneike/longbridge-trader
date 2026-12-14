import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createForecast, defaultForecastState, settleForecast, forecastStats } from '../../lib/outlook.js'
import { forecastReview } from '../../lib/forecast-review.js'

const s = suite('forecast-review')
const now = Date.parse('2026-12-13T16:00:00Z'), day = 86_400_000
let seq = 0
function make({ price=110, at=now, delay=0, source='长桥 OpenAPI', ...options } = {}) {
  const state = defaultForecastState()
  state.seq = seq++
  const { item } = createForecast(state, { role:'short', symbol:'SECRET.HK', direction:'up', basePrice:100,
    baseSource:'market', confidence:0.9, effectiveConfidence:0.75, horizonDays:1, now:at-delay-day,
    thesis:'SECRET_REASON', ...options })
  if (price !== null) assert.ok(settleForecast(state,item.id,{ price, now:at, priceSource:source }).ok)
  return item
}
const review = (...items) => forecastReview({items},{now, days:7})

s.test('all calls in the interval contribute, including row 21 and the exact cutoff', () => {
  const items = [make({price:90,at:now-7*day}), ...Array.from({length:20},()=>make()), make({price:90,at:now-7*day-1})]
  const result = review(...items), short = result.roles[0]
  assert.equal(result.prior,1)
  assert.equal(short.n,21)
  assert.equal(short.hits,20)
  assert.equal(short.claimed.misses,1)
  assert.equal(short.claimed.high,21)
  assert.equal(short.effective.high,0)
  assert.ok(Math.abs(short.claimed.brier-(0.81+20*0.01)/21)<1e-12)
  assert.ok(Math.abs(short.effective.brier-(0.5625+20*0.0625)/21)<1e-12)
  assert.doesNotMatch(JSON.stringify(result),/SECRET|F0000/)
})
s.test('one day late allowed, later and weak records excluded once; flats are not losses', () => {
  const late = make({delay:day+1})
  delete late.late; delete late.priceWeak
  const {roles:[short]} = review(make({delay:day}), late, make({source:'调用方提供'}), make({source:'未知'}),
    make({baseSource:'caller'}),make({price:100}),make({source:'公开行情',price:90,confidence:0.8,effectiveConfidence:0.8}))
  assert.deepEqual([short.n,short.hits,short.flat,short.weak,short.late],[2,1,1,3,1])
  assert.deepEqual([short.effective.high,short.effective.misses],[1,1])
})
s.test('roles remain separate; all outstanding calls are visible but never scored', () => {
  const {roles:[short,long,allocator]} = review(make({price:null,at:now-9*day}),make({price:null,at:now+day}),
    make({role:'long',direction:'down',targetPrice:85,price:90}),make({role:'allocator',direction:'sideways',price:105}))
  assert.deepEqual([short.open,short.overdue,short.n,short.hitRate,short.effective.brier],[2,1,0,null,null])
  assert.deepEqual([long.hits,long.n,allocator.hits,allocator.n],[0,1,1,1])
})
s.test('future, early, conflicting, duplicate and malformed entries cannot manufacture a hit', () => {
  const a = make(), copy = { ...a,role:'long',settledAt:now-9*day }
  const items = [null,a,copy,make({at:now+1}),...[
    {settledAt:now-1},{outcome:'unknown'},{outcome:'loss'},{returnPct:0.8},{confidence:NaN},{effectiveConfidence:1},
    {targetPrice:99},{role:'SECRET'},{dueAt:0},{basePrice:-1},{actualPrice:'110'},{outcome:null},
  ].map(x=>({...make(),...x}))]
  const result = review(...items)
  assert.equal(result.invalid,items.length)
  assert.ok(result.roles.every(x=> !x.n && !x.open && x.claimed.brier === null))
})
s.test('the audit is repeatable on frozen data and leaves proposal calibration untouched', () => {
  const items = Object.freeze(Array.from({length:5},()=>Object.freeze(make({at:now-8*day}))))
  const before = forecastStats({items},{now})
  assert.equal(before.delta,0.03)
  assert.equal(review(...items).roles[0].n,0)
  const month = forecastReview({items},{now,days:30})
  assert.equal(month.roles[0].n,5)
  assert.deepEqual(forecastReview({items},{now,days:30}),month)
  assert.deepEqual(forecastStats({items},{now}),before)
})
await s.run()
