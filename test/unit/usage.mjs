// White-box checks for lib/usage.js — the per-currency daily counters and the
// per-pipeline counters that guard reserved live slots.
//
// The functions themselves are thin wrappers over lib/state.js, so these checks
// pin the wrapper contract: which currency key is used, what a bump returns,
// that a rejected order's slot can be given back (including the floor at zero),
// and that a pipeline id of '' is a no-op rather than a bucket named "".
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createUsage } from '../../lib/usage.js'
import { emptyState, tradingDay } from '../../lib/state.js'

const s = suite('usage')

const SETTINGS = {
  maxDailyOrders: { HKD: 3, USD: 2 },
  maxDailyNotional: { HKD: 50_000, default: 10_000 },
}

/** Fresh usage service with a save counter so persistence can be asserted. */
function makeUsage({ persisted = emptyState(), settings = SETTINGS, now } = {}) {
  let saves = 0
  const usage = createUsage({
    persisted,
    settings,
    persistState: () => { saves += 1 },
    ...(now ? { now } : {}),
  })
  return { usage, persisted, saves: () => saves }
}

s.test('dailyUsage exposes one bucket per currency with its own limits', () => {
  const { usage } = makeUsage()
  const daily = usage.dailyUsage()
  assert.deepEqual(Object.keys(daily), ['HKD', 'USD', 'CNH'])
  assert.equal(daily.HKD.limit, 3)
  assert.equal(daily.HKD.notionalLimit, 50_000)
  assert.equal(daily.USD.limit, 2)
  // USD falls back to the default notional cap when maxDailyNotional has no USD key.
  assert.equal(daily.USD.notionalLimit, 10_000)
  // CNH appears in neither map: the limit must be null ("not configured"), not 0 or a default.
  assert.equal(daily.CNH.limit, null)
  assert.equal(daily.CNH.notionalLimit, 10_000)
  for (const currency of ['HKD', 'USD', 'CNH']) {
    assert.equal(daily[currency].count, 0)
    assert.equal(daily[currency].notional, 0)
    assert.equal(typeof daily[currency].date, 'string')
    assert.ok(daily[currency].date.length > 0)
  }
})

s.test('a scalar limit applies to every currency, and an explicit zero stays zero', () => {
  const { usage } = makeUsage({ settings: { maxDailyOrders: 0, maxDailyNotional: 0 } })
  const daily = usage.dailyUsage()
  // 0 is a valid "block everything" cap; it must not be replaced by a default.
  assert.equal(daily.HKD.limit, 0)
  assert.equal(daily.USD.limit, 0)
  assert.equal(daily.CNH.notionalLimit, 0)
})

s.test('bumpDaily increments count and notional and persists each time', () => {
  const { usage, persisted, saves } = makeUsage()
  assert.equal(usage.dailyCount(), 0)
  assert.equal(usage.dailyNotionalToday(), 0)

  assert.equal(usage.bumpDaily(1_000), 1)
  assert.equal(usage.bumpDaily(250.5), 2)
  assert.equal(usage.dailyCount(), 2)
  assert.equal(usage.dailyNotionalToday(), 1_250.5)
  assert.equal(usage.dailyCount('HKD'), 2)
  assert.equal(persisted.daily.byCurrency.HKD.count, 2)
  assert.equal(saves(), 2)
})

s.test('bumpDaily keys by currency, so HKD and USD quotas do not mix', () => {
  const { usage } = makeUsage()
  usage.bumpDaily(1_000, 'HKD')
  usage.bumpDaily(99, 'USD')
  usage.bumpDaily(5, 'USD')
  assert.equal(usage.dailyCount('HKD'), 1)
  assert.equal(usage.dailyCount('USD'), 2)
  assert.equal(usage.dailyNotionalToday('HKD'), 1_000)
  assert.equal(usage.dailyNotionalToday('USD'), 104)
  // No CNH order yet: a read must not invent usage.
  assert.equal(usage.dailyCount('CNH'), 0)
  assert.equal(usage.dailyNotionalToday('CNH'), 0)
})

s.test('bumpDaily still counts an order whose notional is not a number', () => {
  const { usage } = makeUsage()
  usage.bumpDaily(100)
  // A missing/NaN notional must not corrupt the running total; the order still counts.
  assert.equal(usage.bumpDaily('not-a-number'), 2)
  assert.equal(usage.dailyCount(), 2)
  assert.equal(usage.dailyNotionalToday(), 100)
  assert.equal(usage.bumpDaily(null), 3) // Number(null) is 0: counted, notional unchanged
  assert.equal(usage.dailyNotionalToday(), 100)
})

s.test('unbumpDaily gives a reserved slot back and floors the notional at zero', () => {
  const { usage } = makeUsage()
  usage.bumpDaily(500)
  usage.bumpDaily(500)
  assert.equal(usage.dailyCount(), 2)
  usage.unbumpDaily(200)
  assert.equal(usage.dailyCount(), 1)
  assert.equal(usage.dailyNotionalToday(), 800)
  // Refunding more than was recorded cannot drive the counter negative.
  usage.unbumpDaily(10_000)
  assert.equal(usage.dailyCount(), 0)
  assert.equal(usage.dailyNotionalToday(), 0)
  usage.unbumpDaily()
  assert.equal(usage.dailyCount(), 0)
  usage.unbumpDaily(0, 'USD')
  assert.equal(usage.dailyCount('USD'), 0)
})

s.test('dailyFor rolls over on the exchange trading day of the injected clock', () => {
  const day = 86_400_000
  const base = Date.UTC(2026, 10, 18, 4, 0, 0) // 12:00 in Hong Kong
  let clock = base
  const persisted = emptyState()
  persisted.daily.byCurrency.HKD = { date: tradingDay('HKD', base), count: 3, notional: 900 }
  const { usage } = makeUsage({ persisted, now: () => clock })

  assert.equal(usage.dailyCount('HKD'), 3)
  assert.equal(usage.dailyNotionalToday('HKD'), 900)
  assert.equal(usage.dailyFor('HKD').count, 3)

  clock = base + 2 * day
  // Same persisted object, new exchange day: the bucket starts empty again.
  assert.equal(usage.dailyCount('HKD'), 0)
  assert.equal(usage.dailyNotionalToday('HKD'), 0)
  assert.equal(persisted.daily.byCurrency.HKD.date, tradingDay('HKD', clock))
})

s.test('the injected clock only drives reads — reported as usage.js:33/44', () => {
  // Known inconsistency: dailyFor/dailyCount use the injected `now`, while
  // bumpDaily/unbumpDaily call state.js without forwarding it (they use the wall
  // clock). Under a fake clock a bump lands in a different bucket than the read.
  // This check pins the current behaviour so a fix has to update it deliberately.
  const fake = Date.now() - 5 * 86_400_000
  const { usage } = makeUsage({ now: () => fake })
  assert.equal(usage.dailyCount('HKD'), 0)
  const bumped = usage.bumpDaily(10, 'HKD')
  assert.equal(bumped, 1) // bumpStateDaily saw the real trading day
  assert.equal(usage.dailyCount('HKD'), 0) // while the injected read still sees its own day
})

s.test('pipelineDailyOf starts empty and bumpPipelineDaily is per pipeline', () => {
  const { usage, persisted, saves } = makeUsage()
  const empty = usage.pipelineDailyOf('PL000001')
  assert.equal(empty.count, 0)
  assert.equal(empty.notional, 0)
  assert.equal(typeof empty.date, 'string')

  usage.bumpPipelineDaily('PL000001', 500)
  usage.bumpPipelineDaily('PL000001')
  usage.bumpPipelineDaily('PL000002', 900, 'USD')
  assert.equal(usage.pipelineDailyOf('PL000001').count, 2)
  assert.equal(usage.pipelineDailyOf('PL000001').notional, 500)
  assert.equal(usage.pipelineDailyOf('PL000002', 'USD').count, 1)
  assert.equal(usage.pipelineDailyOf('PL000002', 'USD').notional, 900)
  // Quirk pinned for the report: state.js keys the pipeline bucket by id only
  // but stamps it with the *currency's* trading day, so a read in another
  // currency rolls the same counter over. Callers must read with the pipeline's
  // own currency (the pipeline config fixes one).
  assert.equal(usage.pipelineDailyOf('PL000002').count, 0)
  // A pipeline id is the key: a read for an unknown pipeline is a fresh bucket.
  assert.equal(usage.pipelineDailyOf('PL000099').count, 0)
  assert.equal(persisted.pipelineDaily.byPipeline.PL000001.count, 2)
  assert.equal(saves(), 3)
})

s.test('bumpPipelineDaily ignores an empty pipeline id instead of creating a bucket', () => {
  const { usage, persisted, saves } = makeUsage()
  usage.bumpPipelineDaily('', 100)
  usage.bumpPipelineDaily(null, 100)
  usage.bumpPipelineDaily(undefined, 100)
  assert.equal(persisted.pipelineDaily.byPipeline[''], undefined)
  assert.equal(saves(), 0)
})

s.test('unbumpPipelineDaily reverses a reservation, floors it, and skips empty ids', () => {
  const { usage } = makeUsage()
  usage.bumpPipelineDaily('PL000001', 400)
  usage.bumpPipelineDaily('PL000001', 600)
  usage.unbumpPipelineDaily('PL000001', 250)
  assert.equal(usage.pipelineDailyOf('PL000001').count, 1)
  assert.equal(usage.pipelineDailyOf('PL000001').notional, 750)
  usage.unbumpPipelineDaily('PL000001', 99_999)
  assert.equal(usage.pipelineDailyOf('PL000001').count, 0)
  assert.equal(usage.pipelineDailyOf('PL000001').notional, 0)
  usage.unbumpPipelineDaily('', 100)
  usage.unbumpPipelineDaily(null, 100)
  // unbumpPipelineDaily does not persist by itself (unlike unbumpDaily); pin it.
  assert.equal(usage.pipelineDailyOf('PL000001').count, 0)
})

s.test('paper and broker venues keep independent counters', () => {
  const persisted = emptyState()
  let venue = 'broker'
  const usage = createUsage({
    persisted,
    settings: SETTINGS,
    persistState: () => {},
    venueOf: () => venue,
  })
  usage.bumpDaily(1000, 'HKD')
  usage.bumpPipelineDaily('PL000001', 1000, 'HKD')
  assert.equal(usage.dailyCount('HKD'), 1)
  assert.equal(usage.pipelineDailyOf('PL000001').count, 1)

  venue = 'paper'
  assert.equal(usage.venue(), 'paper')
  // The sandbox starts empty even though the broker day already has one order.
  assert.equal(usage.dailyCount('HKD'), 0)
  assert.equal(usage.pipelineDailyOf('PL000001').count, 0)
  usage.bumpDaily(500, 'HKD')
  usage.bumpPipelineDaily('PL000001', 500, 'HKD')
  assert.equal(usage.dailyCount('HKD'), 1)

  venue = 'broker'
  assert.equal(usage.venue(), 'broker')
  assert.equal(usage.dailyCount('HKD'), 1, 'broker usage is unchanged by paper trading')
  assert.equal(usage.dailyNotionalToday('HKD'), 1000)
  assert.equal(usage.pipelineDailyOf('PL000001').notional, 1000)
  // Both stores persist side by side.
  assert.deepEqual(Object.keys(persisted.daily.byCurrency), ['HKD'])
  assert.deepEqual(Object.keys(persisted.paperDaily.byCurrency), ['HKD'])
  assert.equal(persisted.paperDaily.byCurrency.HKD.notional, 500)
})

s.test('an unknown venueOf value falls back to the broker store', () => {
  const persisted = emptyState()
  const usage = createUsage({ persisted, settings: SETTINGS, persistState: () => {}, venueOf: () => 'live' })
  assert.equal(usage.venue(), 'broker')
  usage.bumpDaily(100, 'HKD')
  assert.equal(persisted.daily.byCurrency.HKD.count, 1)
  assert.deepEqual(persisted.paperDaily.byCurrency, {})
})

await s.run()
