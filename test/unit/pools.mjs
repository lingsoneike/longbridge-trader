// White-box unit tests for lib/pools.js — the short/long capital pools: weights,
// per-pool directives, the bounded re-allocation, and the exposure/budget helpers.
//
// Runnable on its own:  node test/unit/pools.mjs
import assert from 'node:assert/strict'
import path from 'node:path'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { suite } from './_harness.mjs'
import * as Pool from '../../lib/pools.js'

const s = suite('pools')

const NOW = Date.UTC(2026, 0, 2, 3, 4, 5)
const NOW_ISO = '2026-01-02T03:04:05.000Z'
const DAY_MS = 86400000
const RECENT = new Date(Date.now() - 1000).toISOString()

function fresh() {
  return Pool.defaultPools()
}

// Compare a loaded/default state against defaultPools() while tolerating the
// createdAt timestamp (defaultPools stamps "now" on every call).
function assertDefaults(state) {
  const { createdAt, ...rest } = state
  const { createdAt: _ignored, ...expected } = fresh()
  assert.deepEqual(rest, expected)
  assert.equal(new Date(createdAt).toISOString(), createdAt)
}

function ok(result) {
  assert.equal(result.ok, true, `expected ok, got ${JSON.stringify(result)}`)
  return result
}

function fails(result, code, contains) {
  assert.equal(result.ok, false, `expected failure ${code}, got ${JSON.stringify(result)}`)
  assert.equal(result.code, code, `expected code ${code}, got ${result.code}: ${result.message}`)
  if (contains) {
    assert.ok(
      String(result.message).includes(contains),
      `message ${JSON.stringify(result.message)} should include ${JSON.stringify(contains)}`,
    )
  }
  return result
}

const LONG_RATIONALE = '短线动量强，把更多资金放在短线池'

// ---------------------------------------------------------------------------
// constants & defaults
// ---------------------------------------------------------------------------

s.test('constants are the external contract', () => {
  assert.deepEqual(Pool.POOL_IDS, ['short', 'long'])
  assert.deepEqual(Pool.POOL_LABEL, { short: '短线池', long: '长线池', unassigned: '未归属', allocator: '策略调度' })
  assert.equal(Pool.MIN_WEIGHT, 0.05)
  assert.equal(Pool.MAX_WEIGHT, 0.95)
  assert.equal(Pool.MAX_STEP, 0.2)
  assert.equal(Pool.MAX_WEIGHT_CHANGES_PER_DAY, 1)
  assert.equal(Pool.MIN_RATIONALE, 8)
  assert.equal(Pool.MAX_RATIONALE, 800)
  assert.equal(Pool.MAX_NOTE, 200)
  assert.equal(Pool.MAX_FOCUS, 10)
  assert.equal(Pool.MAX_DECISIONS_KEPT, 50)
  assert.equal(Pool.MAX_WEIGHT_CHANGE_DAYS, 400)
})

s.test('defaultPools: four-fifths split, empty directives, empty logs', () => {
  const state = fresh()
  assert.equal(state.version, 1)
  assert.deepEqual(state.weights, { short: 0.4, long: 0.6 })
  assert.deepEqual(state.directives, {
    short: { note: '', focus: [], maxNewPositions: null, at: null },
    long: { note: '', focus: [], maxNewPositions: null, at: null },
  })
  assert.deepEqual(state.decisions, [])
  assert.deepEqual(state.weightChanges, [])
  assert.equal(new Date(state.createdAt).toISOString(), state.createdAt)
  // Every call hands out a fresh object (callers mutate their copy).
  const other = fresh()
  other.weights.short = 0.9
  other.directives.short.focus.push('700.HK')
  assert.equal(fresh().weights.short, 0.4)
  assert.deepEqual(fresh().directives.short.focus, [])
})

s.test('localDay is a human local calendar day, not a UTC one', () => {
  const at = new Date(2026, 0, 2, 23, 30).getTime()
  assert.equal(Pool.localDay(at), new Date(at).toDateString())
  assert.equal(Pool.localDay(new Date(2026, 0, 2, 0, 10).getTime()), new Date(2026, 0, 2).toDateString())
})

s.test('weightChangesToday counts only today, pruning stale and corrupt entries', () => {
  const now = new Date(2026, 0, 2, 12, 0).getTime()
  assert.equal(Pool.weightChangesToday(fresh(), now), 0)
  assert.equal(Pool.weightChangesToday(null, now), 0)
  const lastNight = new Date(2026, 0, 1, 23, 0).getTime()
  const state = fresh()
  state.weightChanges = [
    { at: new Date(now).toISOString() },
    { at: new Date(lastNight).toISOString() },
    { at: 'not-a-date' },
    { at: null },
    { at: new Date(now - 401 * DAY_MS).toISOString() },
  ]
  assert.equal(Pool.weightChangesToday(state, now), 1)
  assert.equal(Pool.weightChangesToday({ weightChanges: 'nope' }, now), 0)
})

// ---------------------------------------------------------------------------
// persistence
// ---------------------------------------------------------------------------

s.test('loadPools: a missing file yields defaults and reports where it looked', () => {
  const file = path.join(s.dir(), 'pools.json')
  const result = Pool.loadPools(file)
  assert.equal(result.file, file)
  assert.equal(result.recovered, null)
  assert.equal(result.migrated, null)
  assertDefaults(result.state)
})

s.test('loadPools: corrupt JSON is renamed aside and defaults are returned', () => {
  const file = path.join(s.dir(), 'pools.json')
  writeFileSync(file, '{ not json')
  const result = Pool.loadPools(file)
  assert.equal(result.recovered && existsSync(result.recovered), true)
  assert.equal(existsSync(file), false)
  assertDefaults(result.state)
})

s.test('loadPools: unsupported version / missing weights are treated as corruption', () => {
  const dir = s.dir()
  const wrongVersion = s.json('v2.json', { version: 2, weights: { short: 0.5, long: 0.5 } }, dir)
  const r1 = Pool.loadPools(wrongVersion)
  assert.ok(r1.recovered && existsSync(r1.recovered))
  assert.deepEqual(r1.state.weights, { short: 0.4, long: 0.6 })

  const noWeights = s.json('noweights.json', { version: 1, decisions: [] }, dir)
  const r2 = Pool.loadPools(noWeights)
  assert.ok(r2.recovered)
  assertDefaults(r2.state)
})

s.test('loadPools: valid file keeps weights, sanitizes directives and caps the logs', () => {
  const focusMany = Array.from({ length: 12 }, (_, i) => `${1000 + i}.hk`)
  const file = s.json('pools.json', {
    version: 1,
    weights: { short: 0.3, long: 0.7 },
    directives: {
      short: { note: 'n'.repeat(220), focus: ['700.HK', 'bad', 'aapl.us', '700.HK', ...focusMany], maxNewPositions: 25, at: '2026-01-01T00:00:00.000Z' },
      long: { note: 'x', focus: ['AAPL.US'], maxNewPositions: 3 },
    },
    decisions: Array.from({ length: 60 }, (_, i) => ({ at: `t${i}`, weightsChanged: i % 2 === 0 })),
    weightChanges: [{ at: 'garbage' }, { at: null }, { at: RECENT }],
  })
  const result = Pool.loadPools(file)
  assert.equal(result.recovered, null)
  assert.deepEqual(result.state.weights, { short: 0.3, long: 0.7 })
  const short = result.state.directives.short
  assert.equal(short.note.length, Pool.MAX_NOTE)
  assert.deepEqual(short.focus, ['700.HK', 'AAPL.US', '700.HK', '1000.HK', '1001.HK', '1002.HK', '1003.HK', '1004.HK', '1005.HK', '1006.HK'])
  assert.equal(short.maxNewPositions, null)
  assert.equal(short.at, '2026-01-01T00:00:00.000Z') // the directive's timestamp survives a reload
  assert.deepEqual(result.state.directives.long, {
    note: 'x',
    focus: ['AAPL.US'],
    maxNewPositions: 3,
    at: null,
  })
  assert.equal(result.state.decisions.length, Pool.MAX_DECISIONS_KEPT)
  assert.equal(result.state.decisions.at(-1).at, 't59')
  assert.deepEqual(result.state.weightChanges, [{ at: RECENT }])
})

s.test('loadPools: invalid weights fall back to the documented defaults', () => {
  const cases = [
    { short: 1.2, long: -0.2 },
    { short: 0.5, long: 0.4 },
    { short: 'x', long: 0.7 },
    { short: 0.99, long: 0.01 },
  ]
  for (const weights of cases) {
    const file = s.json('weights.json', { version: 1, weights })
    assert.deepEqual(Pool.loadPools(file).state.weights, { short: 0.4, long: 0.6 }, `weights ${JSON.stringify(weights)}`)
  }
})

s.test('loadPools: a legacy file derives weightChanges from the decision log', () => {
  const stamp = new Date(Date.now() - 2 * DAY_MS).toISOString()
  const file = s.json('legacy.json', {
    version: 1,
    weights: { short: 0.4, long: 0.6 },
    decisions: [
      { at: stamp, weightsChanged: true },
      { at: 'nope', weightsChanged: true },
      { at: RECENT, weightsChanged: false },
    ],
    // no weightChanges key at all
  })
  const state = Pool.loadPools(file).state
  assert.equal(state.weightChanges.length, 1)
  assert.equal(state.weightChanges[0].at, stamp)
  // Legacy files may not carry a directives object either.
  assert.deepEqual(state.directives, fresh().directives)
})

s.test('loadPools: re-reads its own save (weight and directive round trip)', () => {
  const file = path.join(s.dir(), 'pools.json')
  const state = fresh()
  state.weights = { short: 0.25, long: 0.75 }
  state.directives.long.note = '长期只做龙头'
  state.directives.long.focus = ['AAPL.US']
  state.directives.long.maxNewPositions = 2
  assert.equal(Pool.savePools(file, state), true)
  const text = readFileSync(file, 'utf8')
  assert.ok(text.endsWith('\n'))
  const loaded = Pool.loadPools(file).state
  assert.deepEqual(loaded.weights, { short: 0.25, long: 0.75 })
  assert.equal(loaded.directives.long.note, '长期只做龙头')
  assert.deepEqual(loaded.directives.long.focus, ['AAPL.US'])
  assert.equal(loaded.directives.long.maxNewPositions, 2)
})

s.test('savePools returns false when the path cannot be written', () => {
  const dir = s.dir()
  const blocker = path.join(dir, 'blocker')
  writeFileSync(blocker, 'x')
  assert.equal(Pool.savePools(path.join(blocker, 'pools.json'), fresh()), false)
})

// ---------------------------------------------------------------------------
// allocate — bounded re-allocation
// ---------------------------------------------------------------------------

s.test('allocate: a legal weight move updates weights, records a decision and does not mutate the input', () => {
  const state = fresh()
  const result = ok(
    Pool.allocate(state, { weights: { short: 0.5, long: 0.5 }, rationale: LONG_RATIONALE, now: NOW }),
  )
  assert.deepEqual(result.state.weights, { short: 0.5, long: 0.5 })
  assert.deepEqual(result.changes, ['权重 40/60 → 50/50'])
  assert.equal(result.weightsChanged, true)
  assert.equal(result.state.updatedAt, NOW_ISO)
  assert.equal(result.state.decisions.length, 1)
  const decision = result.state.decisions[0]
  assert.equal(decision.weightsChanged, true)
  assert.equal(decision.at, NOW_ISO)
  assert.deepEqual(decision.before, { short: 0.4, long: 0.6 })
  assert.deepEqual(decision.after, { short: 0.5, long: 0.5 })
  assert.equal(decision.rationale, LONG_RATIONALE)
  assert.equal(decision.confidence, null)
  assert.deepEqual(result.state.weightChanges, [{ at: NOW_ISO }])
  // Input state is untouched.
  assert.deepEqual(state.weights, { short: 0.4, long: 0.6 })
  assert.deepEqual(state.decisions, [])
  assert.deepEqual(state.weightChanges, [])
})

s.test('allocate: a 20-point step is allowed, anything larger is not', () => {
  const exactlyMax = ok(
    Pool.allocate(fresh(), { weights: { short: 0.6, long: 0.4 }, rationale: LONG_RATIONALE, now: NOW }),
  )
  assert.deepEqual(exactlyMax.state.weights, { short: 0.6, long: 0.4 })
  fails(
    Pool.allocate(fresh(), { weights: { short: 0.61, long: 0.39 }, rationale: LONG_RATIONALE, now: NOW }),
    'STEP_TOO_LARGE',
    '幅度上限 0.2（20 个百分点）',
  )
  const message = Pool.allocate(fresh(), {
    weights: { short: 0.95, long: 0.05 },
    rationale: LONG_RATIONALE,
    now: NOW,
  }).message
  assert.ok(message.includes('55.0 个百分点'))
})

s.test('allocate: confidence is stored as a number when provided', () => {
  const result = ok(
    Pool.allocate(fresh(), {
      weights: { short: 0.5, long: 0.5 },
      rationale: LONG_RATIONALE,
      confidence: '0.8',
      now: NOW,
    }),
  )
  assert.equal(result.state.decisions[0].confidence, 0.8)
})

s.test('allocate: rationale is mandatory, bounded and trimmed', () => {
  fails(Pool.allocate(fresh(), { weights: { short: 0.5, long: 0.5 }, now: NOW }), 'RATIONALE_REQUIRED', '必须写 rationale')
  fails(
    Pool.allocate(fresh(), { weights: { short: 0.5, long: 0.5 }, rationale: '  短  ', now: NOW }),
    'RATIONALE_REQUIRED',
    '至少 8 个字',
  )
  fails(
    Pool.allocate(fresh(), { weights: { short: 0.5, long: 0.5 }, rationale: 'x'.repeat(801), now: NOW }),
    'RATIONALE_TOO_LONG',
    '最多 800 字',
  )
})

s.test('allocate: must ask for something', () => {
  fails(
    Pool.allocate(fresh(), { rationale: LONG_RATIONALE, now: NOW }),
    'NOTHING_TO_CHANGE',
    '既没有给 weights，也没有给 directives',
  )
})

s.test('allocate: weight values and sum are validated', () => {
  fails(
    Pool.allocate(fresh(), { weights: { short: 0.5 }, rationale: LONG_RATIONALE, now: NOW }),
    'BAD_WEIGHT',
    '必须同时给出 short 和 long',
  )
  fails(
    Pool.allocate(fresh(), { weights: { short: 0.5, long: 'x' }, rationale: LONG_RATIONALE, now: NOW }),
    'BAD_WEIGHT',
    '且是数字',
  )
  fails(
    Pool.allocate(fresh(), { weights: { short: 0.96, long: 0.04 }, rationale: LONG_RATIONALE, now: NOW }),
    'BAD_WEIGHT',
    '超出允许区间',
  )
  fails(
    Pool.allocate(fresh(), { weights: { short: 0.04, long: 0.96 }, rationale: LONG_RATIONALE, now: NOW }),
    'BAD_WEIGHT',
    '超出允许区间',
  )
  fails(
    Pool.allocate(fresh(), { weights: { short: 0.5, long: 0.4 }, rationale: LONG_RATIONALE, now: NOW }),
    'WEIGHT_SUM',
    '收到 0.9000',
  )
})

s.test('allocate: a no-op weight call does not burn the daily quota', () => {
  const state = fresh()
  state.weightChanges = [{ at: NOW_ISO }] // today's change is already used
  fails(
    Pool.allocate(state, { weights: { short: 0.4, long: 0.6 }, rationale: LONG_RATIONALE, now: NOW }),
    'WEIGHTS_UNCHANGED',
    '没有改动',
  )
})

s.test('allocate: only one weight change per local day; directives still allowed', () => {
  const state = fresh()
  const first = ok(Pool.allocate(state, { weights: { short: 0.5, long: 0.5 }, rationale: LONG_RATIONALE, now: NOW }))
  fails(
    Pool.allocate(first.state, { weights: { short: 0.6, long: 0.4 }, rationale: LONG_RATIONALE, now: NOW }),
    'DAILY_DECISION_LIMIT',
    '今天已经调过 1 次权重（上限 1 次）',
  )
  // Same day, directive-only: allowed.
  const directive = ok(
    Pool.allocate(first.state, {
      directives: { short: { note: '今天只改指令' } },
      rationale: LONG_RATIONALE,
      now: NOW,
    }),
  )
  assert.equal(directive.weightsChanged, false)
  assert.equal(directive.state.directives.short.note, '今天只改指令')
})

s.test('allocate: the daily limit resets on the next local day', () => {
  const state = fresh()
  const first = ok(Pool.allocate(state, { weights: { short: 0.5, long: 0.5 }, rationale: LONG_RATIONALE, now: NOW }))
  const nextDay = NOW + DAY_MS
  const second = ok(
    Pool.allocate(first.state, { weights: { short: 0.4, long: 0.6 }, rationale: LONG_RATIONALE, now: nextDay }),
  )
  assert.deepEqual(second.state.weights, { short: 0.4, long: 0.6 })
  assert.equal(second.state.weightChanges.length, 2)
  assert.deepEqual(second.state.weightChanges.at(-1), { at: new Date(nextDay).toISOString() })
})

s.test('allocate: directive-only update records a non-weight decision', () => {
  const state = fresh()
  const result = ok(
    Pool.allocate(state, {
      directives: { short: { note: '只做当日强势股', focus: ['700.HK'], maxNewPositions: 2 } },
      rationale: LONG_RATIONALE,
      now: NOW,
    }),
  )
  assert.equal(result.weightsChanged, false)
  assert.deepEqual(result.changes, ['短线池指令已更新'])
  assert.deepEqual(result.state.directives.short, {
    note: '只做当日强势股',
    focus: ['700.HK'],
    maxNewPositions: 2,
    at: NOW_ISO,
  })
  assert.deepEqual(result.state.directives.long, { note: '', focus: [], maxNewPositions: null, at: null })
  assert.deepEqual(result.state.weights, { short: 0.4, long: 0.6 })
  assert.deepEqual(result.state.weightChanges, [])
  const decision = result.state.decisions[0]
  assert.equal(decision.weightsChanged, false)
  assert.deepEqual(decision.before, { short: 0.4, long: 0.6 })
  assert.deepEqual(decision.after, { short: 0.4, long: 0.6 })
  assert.equal('confidence' in decision, false)
})

s.test('allocate: directives for both pools are applied in one call', () => {
  const result = ok(
    Pool.allocate(fresh(), {
      directives: { short: { note: '短线' }, long: { note: '长线', maxNewPositions: 0 } },
      rationale: LONG_RATIONALE,
      now: NOW,
    }),
  )
  assert.deepEqual(result.changes, ['短线池指令已更新', '长线池指令已更新'])
  assert.equal(result.state.directives.short.note, '短线')
  assert.equal(result.state.directives.long.note, '长线')
  assert.equal(result.state.directives.long.maxNewPositions, 0)
  assert.equal(result.state.decisions.length, 1)
})

s.test('allocate: weights and directives together make one weight decision', () => {
  const result = ok(
    Pool.allocate(fresh(), {
      weights: { short: 0.5, long: 0.5 },
      directives: { short: { note: '加短线' } },
      rationale: LONG_RATIONALE,
      now: NOW,
    }),
  )
  assert.equal(result.weightsChanged, true)
  assert.deepEqual(result.changes, ['权重 40/60 → 50/50', '短线池指令已更新'])
  assert.equal(result.state.decisions.length, 1)
  assert.equal(result.state.decisions[0].weightsChanged, true)
  assert.equal(result.state.directives.short.note, '加短线')
})

s.test('allocate: focus accepts a list or a separated string, upper-cased', () => {
  const list = ok(
    Pool.allocate(fresh(), {
      directives: { short: { focus: ['700.hk', ' aapl.us ', '9988.HK'] } },
      rationale: LONG_RATIONALE,
      now: NOW,
    }),
  )
  assert.deepEqual(list.state.directives.short.focus, ['700.HK', 'AAPL.US', '9988.HK'])
  const text = ok(
    Pool.allocate(fresh(), {
      directives: { long: { focus: '700.HK, AAPL.US 9988.HK' } },
      rationale: LONG_RATIONALE,
      now: NOW,
    }),
  )
  assert.deepEqual(text.state.directives.long.focus, ['700.HK', 'AAPL.US', '9988.HK'])
  const chinese = ok(
    Pool.allocate(fresh(), {
      directives: { long: { focus: '700.HK，AAPL.US' } },
      rationale: LONG_RATIONALE,
      now: NOW,
    }),
  )
  assert.deepEqual(chinese.state.directives.long.focus, ['700.HK', 'AAPL.US'])
  const cleared = ok(
    Pool.allocate(fresh(), { directives: { short: { focus: [] } }, rationale: LONG_RATIONALE, now: NOW }),
  )
  assert.deepEqual(cleared.state.directives.short.focus, [])
})

s.test('allocate: focus has to be a short, well-formed symbol list', () => {
  fails(
    Pool.allocate(fresh(), {
      directives: { short: { focus: Array.from({ length: 11 }, (_, i) => `${1000 + i}.HK`) } },
      rationale: LONG_RATIONALE,
      now: NOW,
    }),
    'FOCUS_TOO_LONG',
    '最多 10 个标的',
  )
  fails(
    Pool.allocate(fresh(), {
      directives: { short: { focus: ['700.HK', 'NOT-A-SYMBOL'] } },
      rationale: LONG_RATIONALE,
      now: NOW,
    }),
    'BAD_FOCUS',
    '700.HK / AAPL.US',
  )
})

s.test('allocate: maxNewPositions accepts 0..20 (and null clears it)', () => {
  const zero = ok(
    Pool.allocate(fresh(), {
      directives: { short: { maxNewPositions: 0 } },
      rationale: LONG_RATIONALE,
      now: NOW,
    }),
  )
  assert.equal(zero.state.directives.short.maxNewPositions, 0)
  const stringy = ok(
    Pool.allocate(fresh(), {
      directives: { short: { maxNewPositions: '5' } },
      rationale: LONG_RATIONALE,
      now: NOW,
    }),
  )
  assert.equal(stringy.state.directives.short.maxNewPositions, 5)
  const state = fresh()
  state.directives.short.maxNewPositions = 4
  const cleared = ok(
    Pool.allocate(state, { directives: { short: { maxNewPositions: null } }, rationale: LONG_RATIONALE, now: NOW }),
  )
  assert.equal(cleared.state.directives.short.maxNewPositions, null)
  fails(
    Pool.allocate(fresh(), {
      directives: { short: { maxNewPositions: 21 } },
      rationale: LONG_RATIONALE,
      now: NOW,
    }),
    'BAD_MAX_POSITIONS',
    '0 到 20 的整数',
  )
  fails(
    Pool.allocate(fresh(), {
      directives: { short: { maxNewPositions: 3.5 } },
      rationale: LONG_RATIONALE,
      now: NOW,
    }),
    'BAD_MAX_POSITIONS',
    '0 到 20 的整数',
  )
})

s.test('allocate: note length is bounded', () => {
  fails(
    Pool.allocate(fresh(), {
      directives: { short: { note: 'x'.repeat(201) } },
      rationale: LONG_RATIONALE,
      now: NOW,
    }),
    'NOTE_TOO_LONG',
    '最多 200 字',
  )
})

// Known minor defect: an empty per-pool patch still stamps `at` and records a
// directive decision even though nothing changed. Pinned to document it.
s.test('allocate: an empty directive object is still counted as a change (documented defect)', () => {
  const result = ok(Pool.allocate(fresh(), { directives: { short: {} }, rationale: LONG_RATIONALE, now: NOW }))
  assert.deepEqual(result.changes, ['短线池指令已更新'])
  assert.deepEqual(result.state.decisions, [
    {
      at: NOW_ISO,
      weightsChanged: false,
      before: { short: 0.4, long: 0.6 },
      after: { short: 0.4, long: 0.6 },
      rationale: LONG_RATIONALE,
    },
  ])
})

s.test('allocate: unknown directive keys change nothing', () => {
  fails(
    Pool.allocate(fresh(), {
      directives: { allocator: { note: '不该被写' } },
      rationale: LONG_RATIONALE,
      now: NOW,
    }),
    'WEIGHTS_UNCHANGED',
    '没有改动',
  )
})

s.test('allocate: the decision log is capped and old weight changes are pruned', () => {
  const state = fresh()
  state.decisions = Array.from({ length: Pool.MAX_DECISIONS_KEPT }, (_, i) => ({ at: `old${i}`, weightsChanged: false }))
  state.weightChanges = [{ at: new Date(NOW - 401 * DAY_MS).toISOString() }]
  const result = ok(
    Pool.allocate(state, { weights: { short: 0.5, long: 0.5 }, rationale: LONG_RATIONALE, now: NOW }),
  )
  assert.equal(result.state.decisions.length, Pool.MAX_DECISIONS_KEPT)
  assert.equal(result.state.decisions[0].at, 'old1')
  assert.equal(result.state.decisions.at(-1).at, NOW_ISO)
  assert.deepEqual(result.state.weightChanges, [{ at: NOW_ISO }])
})

s.test('allocate: a state without a weightChanges array still works', () => {
  const state = fresh()
  delete state.weightChanges
  const result = ok(
    Pool.allocate(state, { weights: { short: 0.5, long: 0.5 }, rationale: LONG_RATIONALE, now: NOW }),
  )
  assert.deepEqual(result.state.weightChanges, [{ at: NOW_ISO }])
})

// ---------------------------------------------------------------------------
// exposure helpers
// ---------------------------------------------------------------------------

s.test('equityByCurrency marks longs, subtracts shorts, skips shadow and empty rows', () => {
  const paperState = {
    cash: { HKD: 100000, USD: 5000 },
    positions: {
      '700.HK': { symbol: '700.HK', quantity: 10, avgCost: 300, currency: 'HKD' },
      'AAPL.US': { symbol: 'AAPL.US', quantity: 2, avgCost: 100, currency: 'USD' },
      '0005.HK': { symbol: '0005.HK', quantity: 4, avgCost: 50, currency: 'HKD', book: 'shadow' },
      '0001.HK': { symbol: '0001.HK', quantity: 0, avgCost: 10, currency: 'HKD' },
    },
    shorts: {
      '9988.HK': { symbol: '9988.HK', quantity: 3, avgPrice: 350, currency: 'HKD' },
      'TSLA.US': { symbol: 'TSLA.US', quantity: 1, avgPrice: 200, currency: 'USD', book: 'shadow' },
      '0002.HK': { symbol: '0002.HK', quantity: 0, avgPrice: 10, currency: 'HKD' },
    },
  }
  const equity = Pool.equityByCurrency(paperState, { '700.HK': { lastDone: 400 } })
  assert.deepEqual(equity, { HKD: 102950, USD: 5200 })
  // priceMap with no usable last price falls back to average cost (300 → 3000).
  assert.deepEqual(Pool.equityByCurrency(paperState, { '700.HK': { lastDone: 0 } }), { HKD: 101950, USD: 5200 })
  assert.deepEqual(Pool.equityByCurrency({}, {}), {})
})

s.test('restingNotionalOf prefers the stored notional, then limit, then last price', () => {
  assert.equal(Pool.restingNotionalOf(null), 0)
  assert.equal(Pool.restingNotionalOf({}), 0)
  assert.equal(Pool.restingNotionalOf({ quantity: 5, notional: 100, limitPrice: 1 }), 100)
  assert.equal(Pool.restingNotionalOf({ quantity: 5, notional: 0, limitPrice: 10 }), 50)
  assert.equal(Pool.restingNotionalOf({ quantity: -5, limitPrice: 10 }), 50)
  assert.equal(Pool.restingNotionalOf({ quantity: 5 }, 7), 35)
  assert.equal(Pool.restingNotionalOf({ quantity: 5, notional: 'abc', limitPrice: '2' }), 10)
  assert.equal(Pool.restingNotionalOf({ quantity: 5, notional: 0, limitPrice: 0 }, null), 0)
})

s.test('isRestingBuy only treats buy-side orders as budget reservations', () => {
  assert.equal(Pool.isRestingBuy({ side: 'Buy' }), true)
  assert.equal(Pool.isRestingBuy({ side: 'buy' }), true)
  assert.equal(Pool.isRestingBuy({ side: ' BUY ' }), true)
  assert.equal(Pool.isRestingBuy({ side: 'Sell' }), false)
  assert.equal(Pool.isRestingBuy({}), false)
  assert.equal(Pool.isRestingBuy(null), false)
})

s.test('usageByPool buckets positions, shorts and resting buys by pool and currency', () => {
  const paperState = {
    positions: {
      '700.HK': { symbol: '700.HK', quantity: 10, avgCost: 300, currency: 'HKD', pool: 'short' },
      'AAPL.US': { symbol: 'AAPL.US', quantity: 2, avgCost: 100, currency: 'USD', pool: 'long' },
      '0005.HK': { symbol: '0005.HK', quantity: 5, avgCost: 60, currency: 'HKD' },
      '0006.HK': { symbol: '0006.HK', quantity: 1, lastPrice: 10, currency: 'HKD', pool: 'short', book: 'shadow' },
      '0007.HK': { symbol: '0007.HK', quantity: 0, lastPrice: 10, currency: 'HKD', pool: 'short' },
    },
    shorts: {
      '9988.HK': { symbol: '9988.HK', quantity: 2, avgPrice: 350, currency: 'HKD', pool: 'short' },
      '700.HK': { symbol: '700.HK', quantity: 1, avgPrice: 300, currency: 'HKD', pool: 'short' },
      'TSLA.US': { symbol: 'TSLA.US', quantity: 1, avgPrice: 200, currency: 'USD', pool: 'long', book: 'shadow' },
    },
    orders: [
      { status: 'New', side: 'Buy', symbol: '700.HK', pool: 'short', currency: 'HKD', quantity: 2, notional: 500 },
      { status: 'New', side: 'Sell', symbol: '700.HK', pool: 'short', currency: 'HKD', quantity: 3, limitPrice: 400 },
      { status: 'New', side: 'Buy', symbol: 'AAPL.US', pool: 'long', currency: 'USD', quantity: 1, limitPrice: 50 },
      { status: 'Filled', side: 'Buy', symbol: '700.HK', pool: 'short', currency: 'HKD', quantity: 9, limitPrice: 400 },
      { status: 'New', side: 'Buy', symbol: '0005.HK', currency: 'HKD', quantity: 1, limitPrice: 7 },
      { status: 'New', side: 'Buy', symbol: '0006.HK', pool: 'short', currency: 'HKD', quantity: 1, limitPrice: 1, book: 'shadow' },
    ],
  }
  const usage = Pool.usageByPool(paperState, { '700.HK': { lastDone: 400 }, 'AAPL.US': { lastDone: 150 } })
  assert.deepEqual(usage.short, {
    // long 700.HK 10 × 400 = 4000; short 9988.HK 2 × 350 = 700; short 700.HK marked at the
    // live last (400 × 1) rather than its average price = 400.
    byCurrency: { HKD: { marketValue: 4000 + 700 + 400, resting: 500, notional: 500 } },
    symbols: ['700.HK', '9988.HK'],
  })
  assert.deepEqual(usage.long, {
    // AAPL.US 2 × lastDone 150 = 300 (live mark beats average cost).
    byCurrency: { USD: { marketValue: 300, resting: 50, notional: 50 } },
    symbols: ['AAPL.US'],
  })
  assert.deepEqual(usage.unassigned, {
    byCurrency: { HKD: { marketValue: 300, resting: 7, notional: 7 } },
    symbols: ['0005.HK'],
  })
  assert.deepEqual(Pool.usageByPool({}, {}), {
    short: { byCurrency: {}, symbols: [] },
    long: { byCurrency: {}, symbols: [] },
    unassigned: { byCurrency: {}, symbols: [] },
  })
})

s.test('budgetRows: budget = equity × weight; used = market value + resting', () => {
  const state = { weights: { short: 0.4, long: 0.6 } }
  const equity = { HKD: 100000, USD: 10000 }
  const usage = {
    short: { byCurrency: { HKD: { marketValue: 10000, resting: 5000 } }, symbols: [] },
    long: {
      byCurrency: {
        USD: { marketValue: 2000, resting: 0, notional: 0 },
        EUR: { marketValue: 100, resting: 0, notional: 0 },
      },
      symbols: [],
    },
    unassigned: { byCurrency: {}, symbols: [] },
  }
  const rows = Pool.budgetRows(state, equity, usage)
  assert.equal(rows.length, 5)
  assert.deepEqual(rows[0], {
    pool: 'short',
    currency: 'HKD',
    weight: 0.4,
    equity: 100000,
    budget: 40000,
    used: 15000,
    marketValue: 10000,
    resting: 5000,
    notional: 5000,
    available: 25000,
    utilization: 15000 / 40000,
    base: null,
    fxRate: null,
    fxMissing: false,
    equityBase: null,
    budgetBase: null,
    usedBase: null,
    availableBase: null,
  })
  assert.deepEqual(rows[1], {
    pool: 'short',
    currency: 'USD',
    weight: 0.4,
    equity: 10000,
    budget: 4000,
    used: 0,
    marketValue: 0,
    resting: 0,
    notional: 0,
    available: 4000,
    utilization: 0,
    base: null,
    fxRate: null,
    fxMissing: false,
    equityBase: null,
    budgetBase: null,
    usedBase: null,
    availableBase: null,
  })
  assert.deepEqual(rows[2], {
    pool: 'long',
    currency: 'HKD',
    weight: 0.6,
    equity: 100000,
    budget: 60000,
    used: 0,
    marketValue: 0,
    resting: 0,
    notional: 0,
    available: 60000,
    utilization: 0,
    base: null,
    fxRate: null,
    fxMissing: false,
    equityBase: null,
    budgetBase: null,
    usedBase: null,
    availableBase: null,
  })
  assert.deepEqual(rows[3], {
    pool: 'long',
    currency: 'USD',
    weight: 0.6,
    equity: 10000,
    budget: 6000,
    used: 2000,
    marketValue: 2000,
    resting: 0,
    notional: 0,
    available: 4000,
    utilization: 2000 / 6000,
    base: null,
    fxRate: null,
    fxMissing: false,
    equityBase: null,
    budgetBase: null,
    usedBase: null,
    availableBase: null,
  })
  // A currency the pool spent but that has no equity: budget 0, utilization pinned to 1.
  assert.deepEqual(rows[4], {
    pool: 'long',
    currency: 'EUR',
    weight: 0.6,
    equity: 0,
    budget: 0,
    used: 100,
    marketValue: 100,
    resting: 0,
    notional: 0,
    available: -100,
    utilization: 1,
    base: null,
    fxRate: null,
    fxMissing: false,
    equityBase: null,
    budgetBase: null,
    usedBase: null,
    availableBase: null,
  })
})

s.test('availableFor finds the pool/currency row or returns null', () => {
  const rows = Pool.budgetRows(
    { weights: { short: 0.5, long: 0.5 } },
    { HKD: 100 },
    {
      short: { byCurrency: {}, symbols: [] },
      long: { byCurrency: {}, symbols: [] },
      unassigned: { byCurrency: {}, symbols: [] },
    },
  )
  assert.equal(Pool.availableFor(rows, 'short', 'HKD'), 50)
  assert.equal(Pool.availableFor(rows, 'long', 'HKD'), 50)
  assert.equal(Pool.availableFor(rows, 'mid', 'HKD'), null)
  assert.equal(Pool.availableFor(rows, 'short', 'USD'), null)
})

s.test('openPositionsIn returns open longs and shorts of one pool', () => {
  const paperState = {
    positions: {
      A: { symbol: 'A.HK', quantity: 1, pool: 'short' },
      B: { symbol: 'B.HK', quantity: 1, pool: 'long' },
      C: { symbol: 'C.HK', quantity: 1 },
      D: { symbol: 'D.HK', quantity: 1, pool: 'short', book: 'shadow' },
      E: { symbol: 'E.HK', quantity: 0, pool: 'short' },
    },
    shorts: {
      F: { symbol: 'F.HK', quantity: 2, pool: 'short' },
      G: { symbol: 'G.HK', quantity: 2 },
      H: { symbol: 'H.HK', quantity: 2, pool: 'short', book: 'shadow' },
    },
  }
  assert.deepEqual(Pool.openPositionsIn(paperState, 'short').map((row) => row.symbol), ['A.HK', 'F.HK'])
  assert.deepEqual(Pool.openPositionsIn(paperState, 'long').map((row) => row.symbol), ['B.HK'])
  assert.deepEqual(Pool.openPositionsIn(paperState, 'unassigned').map((row) => row.symbol), ['C.HK', 'G.HK'])
  assert.deepEqual(Pool.openPositionsIn({}, 'short'), [])
  assert.deepEqual(Pool.openPositionsIn(undefined, 'short'), [])
})

// ---------------------------------------------------------------------------
// checkDirectives — the allocator's standing instructions
// ---------------------------------------------------------------------------

s.test('checkDirectives: defaults allow anything', () => {
  assert.deepEqual(Pool.checkDirectives(fresh(), { role: 'short', symbol: '700.HK' }), {
    ok: true,
    note: null,
    focus: [],
    warnings: [],
  })
  assert.deepEqual(Pool.checkDirectives({}, { role: 'short', symbol: '700.HK' }), {
    ok: true,
    note: null,
    focus: [],
    warnings: [],
  })
  assert.deepEqual(Pool.checkDirectives(null, { role: 'long', symbol: 'AAPL.US' }), {
    ok: true,
    note: null,
    focus: [],
    warnings: [],
  })
})

s.test('checkDirectives: role must be a pool id', () => {
  fails(Pool.checkDirectives(fresh(), { role: 'allocator', symbol: '700.HK' }), 'BAD_ROLE', 'short 或 long')
  fails(Pool.checkDirectives(fresh(), { role: '', symbol: '700.HK' }), 'BAD_ROLE', 'short 或 long')
  fails(Pool.checkDirectives(fresh(), { role: 'mid' }), 'BAD_ROLE', 'short 或 long')
})

s.test('checkDirectives: a focus list is a hard whitelist', () => {
  const state = fresh()
  state.directives.short.focus = ['700.HK', '9988.HK']
  fails(
    Pool.checkDirectives(state, { role: 'short', symbol: '0005.HK' }),
    'FOCUS_MISMATCH',
    '0005.HK 不在名单里',
  )
  assert.ok(
    Pool.checkDirectives(state, { role: 'short', symbol: '9988.HK' }).ok,
  )
  // The symbol is compared upper-cased; the focus list may be hand-edited lower-case.
  state.directives.short.focus = ['700.hk']
  const matched = ok(Pool.checkDirectives(state, { role: 'short', symbol: '700.hk' }))
  assert.deepEqual(matched.focus, ['700.HK'])
  // An empty symbol gets a warning (not a rejection).
  const warned = ok(Pool.checkDirectives(state, { role: 'short', symbol: '' }))
  assert.deepEqual(warned.warnings, ['本池有 focus 名单，但没有给标的。'])
  // The other pool's focus does not apply.
  assert.equal(Pool.checkDirectives(fresh(), { role: 'long', symbol: '0005.HK' }).ok, true)
})

s.test('checkDirectives: maxNewPositions is a hard open-position cap', () => {
  const state = fresh()
  state.directives.long.maxNewPositions = 2
  fails(
    Pool.checkDirectives(state, { role: 'long', symbol: 'AAPL.US', openCount: 2 }),
    'MAX_POSITIONS',
    '最多同时持有 2 个新仓，当前已有 2 个',
  )
  assert.equal(Pool.checkDirectives(state, { role: 'long', symbol: 'AAPL.US', openCount: 1 }).ok, true)
  // Zero freezes the pool.
  state.directives.long.maxNewPositions = 0
  fails(Pool.checkDirectives(state, { role: 'long', symbol: 'AAPL.US', openCount: 0 }), 'MAX_POSITIONS', '最多同时持有 0 个新仓')
  // A non-numeric cap is ignored (state can be hand-edited).
  state.directives.long.maxNewPositions = 'not-a-number'
  assert.equal(Pool.checkDirectives(state, { role: 'long', symbol: 'AAPL.US', openCount: 5 }).ok, true)
})

s.test('checkDirectives: closing bypasses focus and the position cap', () => {
  const state = fresh()
  state.directives.long.focus = ['9988.HK']
  state.directives.long.maxNewPositions = 0
  // Same symbol, same over-full pool: refused as an entry...
  fails(Pool.checkDirectives(state, { role: 'long', symbol: '700.HK', openCount: 0 }), 'FOCUS_MISMATCH')
  fails(Pool.checkDirectives(state, { role: 'long', symbol: '9988.HK', openCount: 0 }), 'MAX_POSITIONS')
  // ...allowed as an exit the caller has already proved risk-reducing.
  assert.equal(
    Pool.checkDirectives(state, { role: 'long', symbol: '700.HK', openCount: 0, closing: true }).ok,
    true,
  )
})


s.test('checkDirectives: unlimited bypasses focus and the position cap', () => {
  const state = fresh()
  state.directives.short.focus = ['700.HK']
  state.directives.short.maxNewPositions = 0
  const result = ok(
    Pool.checkDirectives(state, { role: 'short', symbol: '0005.HK', openCount: 9, unlimited: true }),
  )
  assert.equal(result.ok, true)
})

s.test('checkDirectives: the directive note is passed back to the caller', () => {
  const state = fresh()
  state.directives.short.note = '只做当日强势股'
  const result = ok(Pool.checkDirectives(state, { role: 'short', symbol: '700.HK' }))
  assert.equal(result.note, '只做当日强势股')
})

// ---- base-currency budget (FX) -------------------------------------------
// The pool weight is a share of the *portfolio*, so the number the panel leads
// with has to be converted. These tests pin the conversion and, more importantly,
// the refusal to guess when a rate is missing.

const FX = { base: 'HKD', rates: { HKD: 1, USD: 7.8 }, source: 'config', at: NOW_ISO }
const near = (actual, expected, eps = 0.01) =>
  assert.ok(Math.abs(Number(actual) - expected) <= eps, `${actual} != ${expected}`)

s.test('poolBaseRows: weights apply to the converted portfolio, not per currency', () => {
  const state = { weights: { short: 0.4, long: 0.6 } }
  const equity = { HKD: 1000, USD: 100 }
  const usage = {
    short: { byCurrency: {}, symbols: [] },
    long: { byCurrency: { USD: { marketValue: 20, resting: 0 } }, symbols: [] },
    unassigned: { byCurrency: {}, symbols: [] },
  }
  const rows = Pool.poolBaseRows(state, equity, usage, FX)
  const short = rows.find((row) => row.pool === 'short')
  const long = rows.find((row) => row.pool === 'long')
  // 1000 HKD + 100 USD × 7.8 = 1780 HKD
  near(short.equityBase, 1780)
  near(short.budgetBase, 712)
  near(short.availableBase, 712)
  assert.deepEqual(short.currencies, ['HKD', 'USD'])
  assert.equal(short.complete, true)
  assert.deepEqual(short.missing, [])
  near(long.usedBase, 156)
  near(long.availableBase, 1068 - 156)
  assert.equal(long.base, 'HKD')
  assert.equal(short.weight, 0.4)
})

s.test('poolBaseRows: an unconvertible currency marks the row incomplete instead of shrinking it', () => {
  const state = { weights: { short: 0.5, long: 0.5 } }
  const equity = { HKD: 1000, JPY: 50000 }
  const usage = { short: { byCurrency: {} }, long: { byCurrency: {} }, unassigned: { byCurrency: {} } }
  const rows = Pool.poolBaseRows(state, equity, usage, FX)
  const short = rows.find((row) => row.pool === 'short')
  assert.equal(short.complete, false)
  assert.deepEqual(short.missing, ['JPY'])
  near(short.equityBase, 1000, 0.001)
})

s.test('poolBaseRows: identical empty books produce equal rows and zero utilization', () => {
  const state = { weights: { short: 0.5, long: 0.5 } }
  const rows = Pool.poolBaseRows(state, {}, { short: {}, long: {}, unassigned: {} }, FX)
  assert.equal(rows.length, 2)
  for (const row of rows) {
    assert.equal(row.equityBase, 0)
    assert.equal(row.budgetBase, 0)
    assert.equal(row.utilization, 0)
  }
})

s.test('availableInCurrency: converts the base budget into the order currency', () => {
  const baseRow = { pool: 'short', availableBase: 712, complete: true, missing: [] }
  const result = Pool.availableInCurrency(baseRow, 'USD', FX)
  assert.equal(result.ok, true)
  near(result.value, 712 / 7.8, 0.0001)
  assert.equal(result.rate, 7.8)
  const hkd = Pool.availableInCurrency(baseRow, 'HKD', FX)
  near(hkd.value, 712, 0.0001)
})

s.test('availableInCurrency: no rate, no row, or an incomplete budget all fail closed', () => {
  const noRate = Pool.availableInCurrency({ availableBase: 100, complete: true, missing: [] }, 'JPY', FX)
  assert.equal(noRate.ok, false)
  assert.equal(noRate.code, 'NO_FX_RATE')
  assert.deepEqual(noRate.missing, ['JPY'])
  const incomplete = Pool.availableInCurrency({ availableBase: 100, complete: false, missing: ['JPY'] }, 'HKD', FX)
  assert.equal(incomplete.ok, false)
  assert.equal(incomplete.code, 'NO_FX_RATE')
  assert.deepEqual(incomplete.missing, ['JPY'])
  const noPool = Pool.availableInCurrency(null, 'HKD', FX)
  assert.equal(noPool.ok, false)
  assert.equal(noPool.code, 'NO_POOL')
})

s.test('budgetRows: with fx, each row carries its converted columns', () => {
  const state = { weights: { short: 0.4, long: 0.6 } }
  const equity = { HKD: 1000, USD: 100, JPY: 1000 }
  const usage = {
    short: { byCurrency: { HKD: { marketValue: 100, resting: 0 } } },
    long: { byCurrency: {} },
    unassigned: { byCurrency: {} },
  }
  const rows = Pool.budgetRows(state, equity, usage, FX)
  const hkd = rows.find((row) => row.pool === 'short' && row.currency === 'HKD')
  assert.equal(hkd.base, 'HKD')
  assert.equal(hkd.fxRate, 1)
  assert.equal(hkd.fxMissing, false)
  near(hkd.equityBase, 1000)
  near(hkd.budgetBase, 400)
  near(hkd.usedBase, 100)
  const jpy = rows.find((row) => row.pool === 'short' && row.currency === 'JPY')
  assert.equal(jpy.fxRate, null)
  assert.equal(jpy.fxMissing, true)
  assert.equal(jpy.equityBase, null)
  // The legacy per-currency numbers are unchanged: existing callers keep working.
  near(jpy.budget, 400)
})

await s.run()
