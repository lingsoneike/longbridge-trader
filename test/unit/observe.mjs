import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createObserveTool } from '../../lib/tools/observe.js'

const NOW = 1_800_000_000_000
const base = () => ({
  effectiveMode: () => 'paper',
  startedAt: NOW - 65_000,
  now: () => NOW,
  reconcile: () => ({ checked: true, revision: 3, unknown: 1, lastError: null }),
  unresolvedIntents: () => 2,
  locks: () => [{ venue: 'local', scope: 'global', code: 'STOPLOSS_GUARD', until: NOW + 60_000, reason: '3 笔亏损' }],
  watchdog: () => ({ circuit: null, lastError: null, lastRunAt: NOW - 5_000 }),
  audit: () => ({ sinceBoot: { calls: 12, errors: 1, slow: 0 }, recent: () => [{ seq: 12, at: new Date(NOW - 1_000).toISOString(), tool: 'lb_quote', ok: true, ms: 12 }] }),
  learning: { samples: [{ win: true }], generation: 2, history: [{ generation: 2, metrics: { brier: 0.2 } }] },
  currentModel: () => ({ label: 'fitted-v2', capSpan: 0.42 }),
  fitSamples: (samples) => ({ usable: samples, weak: 0 }),
  settings: { watchdog: { enabled: true } },
  bootId: () => 'boot-1',
})

const s = suite('unit-observe')

s.test('health text names the mode, locks and boot counters', async () => {
  const tool = createObserveTool(base())
  const text = await tool({})
  assert.match(text, /mode=paper/)
  assert.match(text, /STOPLOSS_GUARD|3 笔亏损/)
  assert.match(text, /12 次/)
})

s.test('json health carries schema, bootId and structured locks', async () => {
  const tool = createObserveTool(base())
  const payload = JSON.parse(await tool({ format: 'json' }))
  assert.equal(payload.ok, true)
  assert.equal(payload.view, 'health')
  assert.equal(payload.bootId, 'boot-1')
  assert.equal(payload.schemaVersion, 1)
  assert.equal(payload.data.mode, 'paper')
  assert.equal(payload.data.reconcile.revision, 3)
  assert.deepEqual(payload.data.locks, [{ venue: 'local', scope: 'global', code: 'STOPLOSS_GUARD', until: NOW + 60_000 }])
})

s.test('json events expose a monotonic cursor', async () => {
  const deps = base()
  deps.audit = () => ({
    sinceBoot: { calls: 1, errors: 0, slow: 0 },
    recent: () => [
      { seq: 7, at: new Date(NOW - 2_000).toISOString(), tool: 'lb_status', ok: true, ms: 3 },
      { seq: 8, at: new Date(NOW - 1_000).toISOString(), tool: 'lb_quote', ok: false, code: 'QUOTE_FAILED', ms: 4 },
    ],
  })
  const tool = createObserveTool(deps)
  const payload = JSON.parse(await tool({ view: 'events', format: 'json', since: 7 }))
  assert.equal(payload.data.events.length, 1)
  assert.equal(payload.data.events[0].seq, 8)
  assert.equal(payload.data.nextCursor, 8)
})

s.test('json learning reports the model generation and cap span', async () => {
  const tool = createObserveTool(base())
  const payload = JSON.parse(await tool({ view: 'learning', format: 'json' }))
  assert.equal(payload.data.samples, 1)
  assert.equal(payload.data.generation, 2)
  assert.equal(payload.data.capSpan, 0.42)
})

s.test('an unknown view is refused in both formats', async () => {
  const tool = createObserveTool(base())
  await assert.rejects(() => tool({ view: 'nope' }), /view 只能是/)
  await assert.rejects(() => tool({ view: 'nope', format: 'json' }), /view 只能是/)
})

s.test('poll a burst in order, surface a truncated ring and never expose raw fields', async () => {
  const rows = Array.from({ length: 9 }, (_, i) => ({ seq: i+4, at: new Date(NOW).toISOString(), tool: 'call_'+i, ok: true, secret:'private' }))
  const tool = createObserveTool({ ...base(), audit:()=>({recent:rows.slice(-5)}), recentEvents: n=>rows.slice(-n) })
  async function page(since) { return JSON.parse(await tool({view:'events',format:'json',since,limit:3})).data }
  const first = await page(1)
  assert.deepEqual(first.events.map(x=>x.seq), [4,5,6])
  assert.equal(first.gap,true)
  assert.equal(first.more,true)
  assert.doesNotMatch(JSON.stringify(first),/private/)
  const second = await page(first.nextCursor)
  assert.deepEqual(second.events.map(x=>x.seq),[7,8,9])
  assert.equal(second.gap,false)
  assert.equal((await page(second.nextCursor)).more,false)
  assert.equal((await page()).nextCursor,12)
  assert.equal((await page(NOW)).nextCursor,6)
  assert.deepEqual((await page(NOW+1)).events,[])
  assert.match(await tool({view:'events',since:1,limit:3}),/缓存范围[\s\S]*since=6[\s\S]*call_0/)
})

s.test('teams require the locked simulator and a matching source',async()=>{
  for(const [mode,locked] of [['live',true],['paper',false],['broker-paper',false]]) {
    let calls=0
    const tool=createObserveTool({...base(),effectiveMode:()=>mode,settings:{paperOnly:locked},teams:()=>{calls++}})
    await assert.rejects(()=>tool({view:'teams'}),/锁定实盘/)
    assert.equal(calls,0)
  }
  const mixed=createObserveTool({...base(),settings:{paperOnly:true},teams:()=>({mode:'broker-paper'})})
  await assert.rejects(()=>mixed({view:'teams',format:'json'}),/尚未核实/)
})
s.test('a previous report never falls back to today from an older provider or another mode', async()=>{
  let calls=0
  const report=()=>{calls++;return {available:true,day:{},week:{}}}
  for(const mode of ['broker-paper','live','paper']) {
    const tool=createObserveTool({...base(),effectiveMode:()=>mode,settings:{paperOnly:true},report})
    for(const format of ['json','text']) await assert.rejects(()=>tool({view:'report',period:'previous',format}),
      mode==='paper'?/上期报告尚未核实/:/仅支持本地模拟/)
  }
  assert.equal(calls,2)
})
s.test('watch JSON measures the complete envelope and leaves outputs at 23999/24000 untouched', async()=>{
  const deepFreeze = (value) => {
    if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value
    Object.freeze(value)
    for (const child of Object.values(value)) deepFreeze(child)
    return value
  }
  const filler = (bytes) => {
    const unit = '测😀'
    const unitBytes = Buffer.byteLength(unit)
    const whole = Math.floor(bytes / unitBytes)
    assert.ok(whole > 0 && bytes >= unitBytes, 'filler needs at least one multibyte unit')
    return unit.repeat(whole) + 'a'.repeat(bytes - whole * unitBytes)
  }
  const watchData = (note = '') => ({
    mode: 'paper',
    at: NOW,
    source: 'local-ledger',
    pending: 0,
    overdue: 0,
    invalid: 0,
    stale: false,
    gapAt: null,
    coverage: {
      available: true,
      mode: 'paper',
      timeZone: 'Asia/Shanghai',
      unit: 'completed-minute',
      previousWeek: { markets: [{ market: 'HK', periods: [{ date: '2025-01-05', phase: 'closed', from: '00:00', until: '00:01', minutes: 1, checked: 1, failed: 0, flagged: 0, note }] }] },
      week: { markets: [{ market: 'HK', periods: [] }] },
      day: { markets: [{ market: 'HK', periods: [] }] },
    },
    transitions: [],
  })
  let baseCalls = 0
  const baseTool = createObserveTool({ ...base(), watch: () => { baseCalls++; return watchData() } })
  const baseRaw = await baseTool({ view: 'watch', format: 'json' })
  const baseBytes = Buffer.byteLength(baseRaw, 'utf8')
  for (const target of [23999, 24000, 24001]) {
    const data = watchData(filler(target - baseBytes))
    deepFreeze(data)
    const original = JSON.stringify({
      ok: true,
      view: 'watch',
      generatedAt: new Date(NOW).toISOString(),
      bootId: 'boot-1',
      schemaVersion: 1,
      data,
    })
    assert.equal(Buffer.byteLength(original, 'utf8'), target)
    let calls = 0
    const tool = createObserveTool({ ...base(), watch: () => { calls++; return data } })
    const raw = await tool({ view: 'watch', format: 'json' })
    assert.equal(calls, 1, `watch must be called once for ${target}`)
    assert.ok(Buffer.byteLength(JSON.stringify(data), 'utf8') < 24000, `data alone stays under 24000 for ${target}`)
    if (target <= 24000) {
      assert.equal(raw, original, `${target} bytes must keep the original serialization`)
      assert.equal(raw.includes('"truncated"'), false)
    } else {
      assert.ok(Buffer.byteLength(raw, 'utf8') <= 24000)
      assert.ok(raw.length < 24000, 'multibyte response has fewer characters than bytes')
      const parsed = JSON.parse(raw)
      assert.equal(parsed.ok, true)
      assert.equal(parsed.view, 'watch')
      assert.equal(parsed.generatedAt, new Date(NOW).toISOString())
      assert.equal(parsed.bootId, 'boot-1')
      assert.equal(parsed.schemaVersion, 1)
      assert.equal(parsed.data.truncated, true)
      assert.equal(parsed.data.omitted.periods.previousWeek, 1)
      assert.equal(parsed.data.coverage.previousWeek.markets[0].periods, undefined)
      assert.deepEqual(parsed.data.coverage.week.markets[0].periods, [])
      assert.deepEqual(parsed.data.coverage.day.markets[0].periods, [])
      assert.equal(raw.includes('测😀'), false)
    }
  }
  assert.equal(baseCalls, 1)
})
s.test('watch JSON omits windows in order, trims transitions to a suffix and falls back without inventing risks', async()=>{
  const clone = (value) => JSON.parse(JSON.stringify(value))
  const envelope = (data) => ({
    ok: true,
    view: 'watch',
    generatedAt: new Date(NOW).toISOString(),
    bootId: 'boot-1',
    schemaVersion: 1,
    data,
  })
  const size = (data) => Buffer.byteLength(JSON.stringify(envelope(data)), 'utf8')
  const boundary = {
    kind: 'close', at: '2026-01-02T08:00:00.000Z', missing: null, intervalMs: 60_000,
    failed: false, flagged: false,
  }
  const period = (note = '') => ({
    date: '2026-01-02', phase: 'open',
    from: '2026-01-02T01:30:00.000Z', until: '2026-01-02T02:00:00.000Z',
    minutes: 1, checked: 1, failed: 0, flagged: 1,
    boundary: { ...boundary }, note,
  })
  const market = (name, periods, { absent = false } = {}) => {
    const item = {
      market: name, open: 1, checked: 1, failed: 0, flagged: 1,
      longestGap: null, recentGaps: [], gapCount: 0,
      phases: { open: { minutes: 1, checked: 1, missing: 0, failed: 0, flagged: 1 } },
      boundaries: {
        total: 1, paired: 1, delayed: 0, failed: 0, flagged: 1,
        last: { ...boundary }, lastIssue: { ...boundary },
      },
      missing: 0,
    }
    if (!absent) item.periods = periods
    return item
  }
  const part = (start, markets) => ({
    start, until: '2026-01-09T00:00:00.000Z', elapsed: 604_800_000,
    checked: 32, failed: 1, flagged: 2, longestGap: null, recentGaps: [], gapCount: 0,
    interruptions: 1, lastRecovery: { before: NOW - 2_000, after: NOW - 1_000 },
    missing: 0, markets,
  })
  const coverage = (previousWeek, week, day) => ({
    available: true, mode: 'paper', timeZone: 'Asia/Shanghai', unit: 'completed-minute',
    previousWeek, week, day,
  })
  const transitions = (note = '') => Array.from({ length: 32 }, (_, i) => ({
    at: NOW - (32 - i) * 1_000, market: 'HK', date: '2026-01-02', time: '10:00',
    phase: 'open', source: 'local-ledger', pending: i % 3, overdue: 0, invalid: 0, note,
  }))
  const watch = ({ coverage: cov, transitions: changes = [], sessions, ...rest } = {}) => ({
    mode: 'paper', at: NOW,
    sessions: sessions ?? [{ market: 'HK', date: '2026-01-02', time: '10:00', phase: 'open' }],
    source: 'local-ledger', pending: 1, overdue: 0, invalid: 0, stale: false, gapAt: null,
    ...(cov === undefined ? {} : { coverage: cov }),
    transitions: changes,
    ...rest,
  })
  const deepFreeze = (value) => {
    if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value
    Object.freeze(value)
    for (const child of Object.values(value)) deepFreeze(child)
    return value
  }
  const withoutPeriods = (original, windows) => {
    const copy = clone(original)
    for (const name of windows) {
      for (const item of copy[name]?.markets ?? []) {
        if (Array.isArray(item.periods) && item.periods.length) delete item.periods
      }
    }
    return copy
  }
  const normalTop = ['mode', 'at', 'sessions', 'source', 'pending', 'overdue', 'invalid',
    'unknown', 'unverifiedPaperOrders', 'stale', 'gapAt', 'unavailable']
  const fallbackTop = ['mode', 'at', 'source', 'stale', 'gapAt', 'pending', 'overdue', 'invalid',
    'unknown', 'unverifiedPaperOrders']
  const assertTop = (original, result, fallback) => {
    for (const key of fallback ? fallbackTop : normalTop) {
      if (Object.hasOwn(original, key)) assert.deepEqual(result[key], original[key], key)
      else assert.equal(Object.hasOwn(result, key), false, `${key} must not be fabricated`)
    }
  }
  const read = async (data, mode = 'paper') => {
    const before = JSON.stringify(data)
    deepFreeze(data)
    let calls = 0
    const tool = createObserveTool({
      ...base(),
      effectiveMode: () => mode,
      watch: () => { calls++; return data },
    })
    const raw = await tool({ view: 'watch', format: 'json' })
    assert.equal(calls, 1)
    assert.equal(JSON.stringify(data), before)
    assert.ok(Buffer.byteLength(raw, 'utf8') <= 24_000)
    return { raw, parsed: JSON.parse(raw) }
  }

  const prevPeriods = [period(), period()]
  const prevCoverage = coverage(
    part('2026-01-05', [
      market('HK', prevPeriods), market('US', []), market('SG', undefined, { absent: true }),
    ]),
    part('2026-01-12', [market('HK', [period()])]),
    part('2026-01-13', [market('US', [period()])]),
  )
  const prevData = watch({ coverage: prevCoverage, transitions: transitions() })
  const prevBase = size(prevData)
  assert.ok(prevBase < 23_500, `previous-week fixture base ${prevBase}`)
  prevPeriods[0].note = 'x'.repeat(24_000 - prevBase + 500)
  assert.ok(size(prevData) > 24_000)
  const prevResult = await read(prevData)
  assert.equal(prevResult.parsed.data.truncated, true)
  assert.deepEqual(prevResult.parsed.data.omitted, {
    periods: { previousWeek: 2, week: 0, day: 0 }, transitions: 0,
  })
  assert.deepEqual(prevResult.parsed.data.coverage, withoutPeriods(prevCoverage, ['previousWeek']))
  assert.deepEqual(prevResult.parsed.data.transitions, prevData.transitions)
  assertTop(prevData, prevResult.parsed.data, false)

  const weekPeriods = [period(), period()]
  const weekCoverage = coverage(
    part('2026-01-05', [market('HK', []), market('US', undefined, { absent: true })]),
    part('2026-01-12', [market('HK', weekPeriods), market('US', [])]),
    part('2026-01-13', [market('HK', [period()])]),
  )
  const weekData = watch({ coverage: weekCoverage, transitions: transitions() })
  const weekBase = size(weekData)
  assert.ok(weekBase < 23_500, `week fixture base ${weekBase}`)
  weekPeriods[0].note = 'x'.repeat(24_000 - weekBase + 500)
  assert.ok(size(weekData) > 24_000)
  const weekResult = await read(weekData)
  assert.deepEqual(weekResult.parsed.data.omitted, {
    periods: { previousWeek: 0, week: 2, day: 0 }, transitions: 0,
  })
  assert.deepEqual(weekResult.parsed.data.coverage, withoutPeriods(weekCoverage, ['week']))
  assert.deepEqual(weekResult.parsed.data.transitions, weekData.transitions)
  assertTop(weekData, weekResult.parsed.data, false)

  const dayPeriods = [period()]
  const dayCoverage = coverage(
    part('2026-01-05', [market('HK', [])]),
    part('2026-01-12', [market('HK', undefined, { absent: true })]),
    part('2026-01-13', [market('HK', dayPeriods)]),
  )
  const dayData = watch({ coverage: dayCoverage, transitions: transitions() })
  const dayBase = size(dayData)
  assert.ok(dayBase < 23_500, `day fixture base ${dayBase}`)
  dayPeriods[0].note = 'x'.repeat(24_000 - dayBase + 500)
  assert.ok(size(dayData) > 24_000)
  const dayResult = await read(dayData)
  assert.deepEqual(dayResult.parsed.data.omitted, {
    periods: { previousWeek: 0, week: 0, day: 1 }, transitions: 0,
  })
  assert.deepEqual(dayResult.parsed.data.coverage, withoutPeriods(dayCoverage, ['day']))
  assert.deepEqual(dayResult.parsed.data.transitions, dayData.transitions)
  assertTop(dayData, dayResult.parsed.data, false)

  const changeCoverage = coverage(
    part('2026-01-05', [market('HK', [])]),
    part('2026-01-12', [market('HK', undefined, { absent: true })]),
    part('2026-01-13', [market('HK', [])]),
  )
  const changeRows = transitions()
  const changeData = watch({ coverage: changeCoverage, transitions: changeRows })
  const changePer = Math.max(1, Math.ceil((24_000 - size(changeData) + 2_000) / 32))
  for (const row of changeRows) row.note = 'x'.repeat(changePer)
  assert.ok(size(changeData) > 24_000)
  const changeBefore = clone(changeRows)
  const changeResult = await read(changeData)
  assert.deepEqual(changeResult.parsed.data.omitted.periods, { previousWeek: 0, week: 0, day: 0 })
  assert.ok(changeResult.parsed.data.omitted.transitions > 0)
  assert.ok(changeResult.parsed.data.omitted.transitions < 32)
  assert.equal(changeResult.parsed.data.transitions.length + changeResult.parsed.data.omitted.transitions, 32)
  assert.deepEqual(changeResult.parsed.data.transitions, changeBefore.slice(changeResult.parsed.data.omitted.transitions))
  assert.deepEqual(changeResult.parsed.data.coverage, changeCoverage)
  assertTop(changeData, changeResult.parsed.data, false)

  const localCoverage = coverage(
    part('2026-01-05', [market('HK', [period(), period()])]),
    part('2026-01-12', [market('HK', [period()])]),
    part('2026-01-13', [market('HK', [])]),
  )
  const localData = watch({
    coverage: localCoverage,
    transitions: transitions(),
    sessions: [{
      market: 'HK', date: '2026-01-02', time: '10:00', phase: 'open',
      note: 'SENTINEL-LOCAL-' + 'x'.repeat(26_000),
    }],
    pending: 3, overdue: 2, invalid: 1, gapAt: NOW - 12_345,
  })
  assert.ok(size(localData) > 24_000)
  const localResult = await read(localData)
  assert.equal(localResult.raw.includes('SENTINEL-LOCAL'), false)
  assert.equal(localResult.parsed.data.unavailable, true)
  assert.equal(localResult.parsed.data.code, 'WATCH_OUTPUT_LIMIT')
  assert.equal(localResult.parsed.data.truncated, true)
  assert.deepEqual(localResult.parsed.data.omitted, {
    periods: { previousWeek: 2, week: 1, day: 0 }, transitions: 32,
  })
  assertTop(localData, localResult.parsed.data, true)
  for (const key of ['coverage', 'sessions', 'transitions', 'unknown', 'unverifiedPaperOrders']) {
    assert.equal(Object.hasOwn(localResult.parsed.data, key), false, `${key} must be absent in fallback`)
  }

  const brokerData = {
    mode: 'broker-paper', at: NOW,
    sessions: [{
      market: 'HK', date: '2026-01-02', time: '10:00', phase: 'open',
      note: 'SENTINEL-BROKER-' + 'x'.repeat(26_000),
    }],
    source: 'intent-journal', pending: 2, unknown: 4, unverifiedPaperOrders: 1,
    stale: true, gapAt: null, transitions: [],
  }
  assert.ok(size(brokerData) > 24_000)
  const brokerResult = await read(brokerData, 'broker-paper')
  assert.equal(brokerResult.raw.includes('SENTINEL-BROKER'), false)
  assert.equal(brokerResult.parsed.data.unavailable, true)
  assert.equal(brokerResult.parsed.data.code, 'WATCH_OUTPUT_LIMIT')
  assert.deepEqual(brokerResult.parsed.data.omitted, {
    periods: { previousWeek: 0, week: 0, day: 0 }, transitions: 0,
  })
  assertTop(brokerData, brokerResult.parsed.data, true)
  for (const key of ['coverage', 'sessions', 'transitions', 'overdue', 'invalid']) {
    assert.equal(Object.hasOwn(brokerResult.parsed.data, key), false, `${key} must be absent in broker fallback`)
  }

  const staleRows = transitions()
  const staleData = {
    mode: 'paper', at: NOW, sessions: [], source: 'local-ledger',
    unavailable: true, stale: true, gapAt: NOW - 54_321, transitions: staleRows,
  }
  const stalePer = Math.max(1, Math.ceil((24_000 - size(staleData) + 2_000) / 32))
  for (const row of staleRows) row.note = 'x'.repeat(stalePer)
  assert.ok(size(staleData) > 24_000)
  const staleBefore = clone(staleRows)
  const staleResult = await read(staleData)
  assert.equal(Object.hasOwn(staleResult.parsed.data, 'coverage'), false)
  assert.equal(staleResult.parsed.data.unavailable, true)
  assert.equal(staleResult.parsed.data.stale, true)
  assert.equal(staleResult.parsed.data.gapAt, staleData.gapAt)
  assert.deepEqual(staleResult.parsed.data.omitted.periods, { previousWeek: 0, week: 0, day: 0 })
  assert.ok(staleResult.parsed.data.omitted.transitions > 0)
  assert.ok(staleResult.parsed.data.omitted.transitions < 32)
  assert.deepEqual(staleResult.parsed.data.transitions, staleBefore.slice(staleResult.parsed.data.omitted.transitions))
  for (const key of ['pending', 'overdue', 'invalid', 'unknown', 'unverifiedPaperOrders']) {
    assert.equal(Object.hasOwn(staleResult.parsed.data, key), false, `${key} must stay absent`)
  }
  assertTop(staleData, staleResult.parsed.data, false)
})
await s.run()
