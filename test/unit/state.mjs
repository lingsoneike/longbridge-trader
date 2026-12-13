// White-box tests for lib/state.js: the crash-safe daily quotas, pipeline counters,
// live-order memory and the load/save migration rules.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { suite } from './_harness.mjs'
import {
  CURRENCIES,
  STATE_VERSION,
  bumpDaily,
  bumpPipelineDaily,
  dailyOf,
  emptyState,
  loadState,
  pipelineDailyOf,
  saveState,
  todayKey,
  tradingDay,
  unbumpDaily,
  unbumpPipelineDaily,
} from '../../lib/state.js'
import { exportKey } from '../../lib/tickets.js'

const s = suite('state')

// 2026-01-05T04:00:00Z: 12:00 in Hong Kong/Shanghai, 23:00 on Jan 4 in New York.
// Chosen so HKD/CNH already ticked to the next trading day while USD has not.
const NOW = Date.UTC(2026, 0, 5, 4, 0, 0)
const DAY = tradingDay('HKD', NOW)

function rawState(overrides = {}) {
  return { version: STATE_VERSION, ...overrides }
}

s.test('emptyState has the documented version-2 shape', () => {
  assert.deepEqual(emptyState(), {
    version: 2,
    key: null,
    keySealed: false,
    tickets: [],
    daily: { byCurrency: {} },
    paperDaily: { byCurrency: {} },
    pipelineDaily: { byPipeline: {} },
    paperPipelineDaily: { byPipeline: {} },
    liveOrders: [],
    protections: { active: [], lastCloseAt: {}, equityCurve: [] },
    mode: null,
    savedAt: null,
  })
  assert.equal(STATE_VERSION, 2)
  assert.deepEqual(CURRENCIES, ['HKD', 'USD', 'CNH'])
})

s.test('todayKey is the local calendar day, zero padded', () => {
  assert.equal(todayKey(new Date(2026, 8, 9, 23, 59).getTime()), '2026-09-09')
  assert.equal(todayKey(new Date(2026, 0, 5, 0, 0).getTime()), '2026-01-05')
})

s.test('tradingDay resolves the exchange-local day per currency', () => {
  assert.equal(tradingDay('HKD', NOW), '2026-01-05')
  assert.equal(tradingDay('CNH', NOW), '2026-01-05')
  assert.equal(tradingDay('USD', NOW), '2026-01-04')
  // market codes and an empty currency both fall back to the HK exchange
  assert.equal(tradingDay('HK', NOW), '2026-01-05')
  assert.equal(tradingDay('', NOW), '2026-01-05')
  assert.equal(tradingDay('USD', NOW), tradingDay('USD', NOW))
})

s.test('dailyOf creates, reuses and rolls over a per-currency bucket', () => {
  const state = emptyState()
  const bucket = dailyOf(state, 'hkd', NOW)
  assert.deepEqual(bucket, { date: '2026-01-05', count: 0, notional: 0 })
  assert.equal(dailyOf(state, 'HKD', NOW), bucket)
  // unknown/blank currency is treated as HKD
  assert.equal(dailyOf(state, '', NOW), bucket)
  assert.equal(dailyOf(state, undefined, NOW), bucket)
  // a stale date starts a fresh bucket
  state.daily.byCurrency.HKD = { date: '2000-01-01', count: 9, notional: 999 }
  const fresh = dailyOf(state, 'HKD', NOW)
  assert.deepEqual(fresh, { date: '2026-01-05', count: 0, notional: 0 })
  // a state that lost its daily structure is repaired in place
  const broken = {}
  assert.equal(dailyOf(broken, 'USD', NOW).date, '2026-01-04')
  assert.ok(broken.daily.byCurrency.USD)
})

s.test('bumpDaily adds orders and only finite notionals', () => {
  const state = emptyState()
  bumpDaily(state, 'HKD', { notional: 100, now: NOW })
  bumpDaily(state, 'HKD', { notional: '50', now: NOW })
  const bucket = bumpDaily(state, 'HKD', { notional: Number.NaN, now: NOW })
  assert.equal(bucket.count, 3)
  assert.equal(bucket.notional, 150)
  // different currencies do not share the counter
  assert.equal(bumpDaily(state, 'USD', { now: NOW }).count, 1)
  assert.equal(dailyOf(state, 'HKD', NOW).count, 3)
})

s.test('unbumpDaily floors at zero', () => {
  const state = emptyState()
  bumpDaily(state, 'HKD', { notional: 100, now: NOW })
  assert.equal(unbumpDaily(state, 'HKD', { notional: 40, now: NOW }).notional, 60)
  unbumpDaily(state, 'HKD', { notional: 1000, now: NOW })
  const bucket = unbumpDaily(state, 'HKD', { notional: Number.NaN, now: NOW })
  assert.equal(bucket.count, 0)
  assert.equal(bucket.notional, 0)
})

s.test('pipeline counters are independent per pipeline and reset daily', () => {
  const state = emptyState()
  const a = bumpPipelineDaily(state, 'PL000001', 'USD', { notional: 700, now: NOW })
  const b = bumpPipelineDaily(state, 'PL000002', 'USD', { notional: 300, now: NOW })
  assert.equal(a.count, 1)
  assert.equal(a.notional, 700)
  assert.equal(b.count, 1)
  assert.equal(b.notional, 300)
  // blank pipeline id gets its own "" bucket
  const blank = bumpPipelineDaily(state, undefined, 'HKD', { now: NOW })
  assert.equal(blank.count, 1)
  assert.equal(pipelineDailyOf(state, 'PL000001', 'USD', NOW).count, 1)
  assert.equal(unbumpPipelineDaily(state, 'PL000001', 'USD', { notional: 700, now: NOW }).notional, 0)
  // next trading day rolls the bucket over
  state.pipelineDaily.byPipeline.PL000001 = { date: '2000-01-01', count: 4, notional: 9 }
  // Buckets also record their currency: the trading day is per-currency, so a
  // pipeline that switches market mid-day used to reset its counters.
  assert.deepEqual(pipelineDailyOf(state, 'PL000001', 'USD', NOW), {
    date: '2026-01-04',
    count: 0,
    notional: 0,
    currency: 'USD',
  })
})

s.test('loadState on a missing file returns a fresh keyed state', () => {
  const file = path.join(s.dir(), 'state.json')
  const { state, notes, recovered } = loadState(file, { now: NOW })
  assert.deepEqual(notes, [])
  assert.equal(recovered, null)
  assert.equal(state.version, 2)
  assert.equal(typeof state.key, 'string')
  assert.ok(state.key.length > 0)
  assert.deepEqual(state.daily, { byCurrency: {} })
  assert.equal(state.mode, null)
})

s.test('loadState with a blank path uses the default state file', () => {
  const dir = s.dir()
  const saved = process.env.USERPROFILE
  process.env.USERPROFILE = dir
  try {
    const { state, notes } = loadState('', { now: NOW })
    assert.deepEqual(notes, [])
    assert.equal(typeof state.key, 'string')
  } finally {
    if (saved === undefined) delete process.env.USERPROFILE
    else process.env.USERPROFILE = saved
  }
})

s.test('loadState renames an unreadable file and says so', () => {
  const dir = s.dir()
  const file = path.join(dir, 'state.json')
  writeFileSync(file, '{ this is not json')
  const { state, notes, recovered } = loadState(file, { now: NOW })
  assert.equal(notes.length, 1)
  assert.equal(notes[0], 'state.json 读不出来，已改名备份，票据与当日计数从零开始。')
  assert.ok(recovered && recovered.startsWith(`${file}.corrupt-`))
  assert.ok(existsSync(recovered))
  assert.equal(existsSync(file), false)
  assert.deepEqual(state.daily, { byCurrency: {} })
})

s.test('loadState still starts fresh when the corrupt backup cannot be renamed', () => {
  const realNow = Date.now
  Date.now = () => 777
  try {
    const dir = s.dir()
    const file = path.join(dir, 'state.json')
    writeFileSync(file, '{ broken')
    // Occupy the backup name with a directory so renameSync must fail.
    mkdirSync(`${file}.corrupt-777`, { recursive: true })
    const { state, notes, recovered } = loadState(file, { now: NOW })
    assert.equal(recovered, null)
    assert.equal(notes[0], 'state.json 读不出来，已改名备份，票据与当日计数从零开始。')
    assert.equal(existsSync(file), true)
    assert.deepEqual(state.daily, { byCurrency: {} })
  } finally {
    Date.now = realNow
  }
})

s.test('loadState treats a JSON null document as a first run', () => {
  const file = s.json('state.json', null)
  const { state, notes, recovered } = loadState(file, { now: NOW })
  assert.deepEqual(notes, [])
  assert.equal(recovered, null)
  assert.equal(typeof state.key, 'string')
})

s.test('loadState notes a version migration and keeps savedAt', () => {
  const file = s.json('state.json', rawState({ version: 1, savedAt: '2025-12-31T00:00:00.000Z' }))
  const { state, notes } = loadState(file, { now: NOW })
  assert.deepEqual(notes, ['state.json 版本是 1，已按新结构迁移。'])
  assert.equal(state.savedAt, '2025-12-31T00:00:00.000Z')
})

s.test('loadState never restores a persisted signing key', () => {
  const file = s.json('state.json', rawState({ key: 'c2VjcmV0' }))
  const { state, notes } = loadState(file, { now: NOW })
  assert.deepEqual(notes, ['旧版本落盘的票据签名密钥已忽略；未执行的票据不跨重启，需重新提案。'])
  assert.notEqual(state.key, 'c2VjcmV0')
  assert.equal(state.keySealed, false)
})

s.test('loadState counts dropped tickets and reports the shortfall', () => {
  const file = s.json('state.json', rawState({ tickets: [{ id: 'T000001' }] }))
  const { state, notes } = loadState(file, { now: NOW })
  assert.deepEqual(notes, ['恢复了 0/1 张票据，其余已过期或签名失效。'])
  assert.deepEqual(state.tickets, [])
})

s.test('loadState imports a still-signed ticket from disk', async () => {
  // Simulate a restart: a second module instance shares the signing key but has
  // no in-process confirmation codes, so the restored proposal must expire.
  const tickets2 = await import('../../lib/tickets.js?state-restart=1')
  assert.equal(tickets2.importKey(exportKey()), true)
  const restarted = tickets2.createTicket({
    role: 'short',
    fields: { symbol: '700.HK', side: 'buy', quantity: 100, price: 300 },
    thesis: 'test fixture',
    mode: 'paper',
    now: NOW,
  })
  const file = s.json('state.json', rawState({ tickets: tickets2.exportTickets() }))
  const { state, notes } = loadState(file, { now: NOW })
  assert.equal(state.tickets.length, 1)
  assert.equal(state.tickets[0].id, restarted.id)
  // without the in-process confirmation code an imported proposal is expired
  assert.equal(state.tickets[0].status, 'expired')
  assert.equal(state.tickets[0].expireReason, 'restart: confirmation code is not persisted')
  assert.deepEqual(notes, [])
})

s.test('loadState restores same-day counters, clamps bad numbers and the mode', () => {
  const file = s.json(
    'state.json',
    rawState({
      mode: 'live',
      daily: {
        byCurrency: {
          HKD: { date: tradingDay('HKD', NOW), count: -2, notional: '1500.5' },
          USD: { date: tradingDay('USD', NOW), count: '3.4', notional: -9 },
          CNH: { date: '2000-01-01', count: 99, notional: 99 },
          SGD: { date: tradingDay('HKD', NOW), count: 1 },
        },
      },
    }),
  )
  const { state } = loadState(file, { now: NOW })
  assert.equal(state.mode, 'live')
  assert.deepEqual(state.daily.byCurrency.HKD, { date: '2026-01-05', count: 0, notional: 1500.5 })
  assert.deepEqual(state.daily.byCurrency.USD, { date: '2026-01-04', count: 3, notional: 0 })
  assert.equal(state.daily.byCurrency.CNH, undefined)
  assert.equal(state.daily.byCurrency.SGD, undefined)
})

s.test('loadState restores every known mode and rejects unknown ones', () => {
  const broker = s.json('b.json', rawState({ mode: 'broker-paper' }))
  assert.equal(loadState(broker, { now: NOW }).state.mode, 'broker-paper')
  const garbage = s.json('g.json', rawState({ mode: 'LIVE' }))
  assert.equal(loadState(garbage, { now: NOW }).state.mode, null)
  const paper = s.json('p.json', rawState({ mode: 'paper' }))
  assert.equal(loadState(paper, { now: NOW }).state.mode, 'paper')
  const live = s.json('l.json', rawState({ mode: 'live' }))
  assert.equal(loadState(live, { now: NOW }).state.mode, 'live')
})

s.test('loadState restores unexpired protection locks and drops expired ones', () => {
  const file = s.json(
    'p.json',
    rawState({
      protections: {
        active: [
          { scope: 'global', code: 'MAX_DRAWDOWN', reason: '回撤 11%', since: NOW - 3_600_000, until: NOW + 3_600_000 },
          { scope: '700.HK', code: 'COOLDOWN', reason: '刚平仓', until: NOW - 1 },
        ],
        lastCloseAt: { '700.HK': NOW - 60_000, BAD: 'soon', '9988.HK': NOW + 60_000 },
        equityCurve: Array.from({ length: 600 }, (_, index) => ({ at: NOW - index * 1000, equity: 1000 })),
      },
    }),
  )
  const { state, notes } = loadState(file, { now: NOW })
  assert.equal(state.protections.active.length, 1)
  assert.equal(state.protections.active[0].code, 'MAX_DRAWDOWN')
  assert.equal(state.protections.lastCloseAt['700.HK'], NOW - 60_000)
  assert.equal(state.protections.lastCloseAt.BAD, undefined)
  assert.equal(state.protections.lastCloseAt['9988.HK'], undefined)
  assert.equal(state.protections.equityCurve.length, 500)
  assert.ok(notes.some((note) => note.includes('保护锁')))
})

s.test('loadState spreads a v1 mixed-currency counter across every currency', () => {
  const file = s.json(
    'state.json',
    rawState({ daily: { date: tradingDay('HKD', NOW), count: 2, notional: 500 } }),
  )
  const { state, notes } = loadState(file, { now: NOW })
  assert.deepEqual(notes, ['旧版 state.json 的混合币种日计数已按最保守方式分摊到各币种（不会重置额度）。'])
  for (const currency of CURRENCIES) {
    assert.deepEqual(state.daily.byCurrency[currency], {
      date: tradingDay(currency, NOW),
      count: 2,
      notional: 500,
    })
  }
})

s.test('loadState resets an old v1 counter and explains why', () => {
  const file = s.json('state.json', rawState({ daily: { date: '2000-01-01', count: 2, notional: 500 } }))
  const { state, notes } = loadState(file, { now: NOW })
  assert.deepEqual(notes, ['当日计数随新的一天重置（上次是 2000-01-01）。'])
  assert.deepEqual(state.daily.byCurrency, {})
})

s.test('loadState trusts the stored date of a pipeline counter', () => {
  const file = s.json(
    'state.json',
    rawState({ pipelineDaily: { byPipeline: { PL1: { date: '2000-01-01', count: -1, notional: '20' }, bad: null } } }),
  )
  const { state } = loadState(file, { now: NOW })
  assert.deepEqual(state.pipelineDaily.byPipeline.PL1, { date: '2000-01-01', count: 0, notional: 20 })
  assert.equal(state.pipelineDaily.byPipeline.bad, undefined)
})

s.test('loadState keeps unverified legacy orders and drops blank rows', () => {
  const cutoff = NOW - 30 * 86_400_000
  const rows = [
    { orderId: 'OLD', updatedAt: new Date(cutoff - 1).toISOString() },
    { orderId: '' },
    { clientRequestId: 'CR-1' },
    null,
    { orderId: 'KEEP' },
    { orderId: 'BAD-DATE', updatedAt: 'nonsense' },
  ]
  const file = s.json('state.json', rawState({ liveOrders: rows }))
  const { state } = loadState(file, { now: NOW })
  assert.deepEqual(state.liveOrders.map((row) => row.orderId ?? row.clientRequestId), ['OLD', 'CR-1', 'KEEP', 'BAD-DATE'])
})

s.test('loadState retains unverified live orders and caps recent-order memory at 200', () => {
  const liveOrders = []
  for (let i = 0; i < 505; i += 1) liveOrders.push({ orderId: `o${i}` })
  const recentOrders = []
  for (let i = 0; i < 205; i += 1) recentOrders.push({ fingerprint: `f${i}`, at: NOW - 1000 })
  const file = s.json('state.json', rawState({ liveOrders, recentOrders }))
  const { state } = loadState(file, { now: NOW })
  assert.equal(state.liveOrders.length, 505)
  assert.equal(state.liveOrders[0].orderId, 'o0')
  assert.equal(state.liveOrders.at(-1).orderId, 'o504')
  assert.equal(state.recentOrders.length, 200)
  assert.equal(state.recentOrders[0].fingerprint, 'f5')
})

s.test('loadState keeps only recent, fingerprinted idempotency rows', () => {
  const rows = [
    { fingerprint: 'recent', at: NOW - 60_000 },
    { fingerprint: 'stale', at: NOW - 11 * 60 * 1000 },
    { at: NOW },
    { fingerprint: 42, at: NOW },
    null,
  ]
  const file = s.json('state.json', rawState({ recentOrders: rows }))
  const { state } = loadState(file, { now: NOW })
  assert.deepEqual(state.recentOrders, [{ fingerprint: 'recent', at: NOW - 60_000 }])
})

s.test('saveState writes a version-2 document atomically', () => {
  const dir = s.dir()
  const file = path.join(dir, 'state.json')
  const state = emptyState()
  state.mode = 'broker-paper'
  state.daily.byCurrency.HKD = { date: '2026-01-05', count: 2, notional: 300 }
  state.pipelineDaily.byPipeline.PL1 = { date: '2026-01-05', count: 1, notional: 100 }
  state.liveOrders = Array.from({ length: 510 }, (_, i) => ({ orderId: `o${i}` }))
  state.recentOrders = Array.from({ length: 210 }, (_, i) => ({ fingerprint: `f${i}`, at: NOW }))
  assert.equal(saveState(file, state, { now: NOW }), true)
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(saved.version, 2)
  assert.equal(saved.key, null)
  assert.equal(saved.keySealed, false)
  assert.deepEqual(saved.daily, { byCurrency: { HKD: { date: '2026-01-05', count: 2, notional: 300 } } })
  assert.deepEqual(saved.paperDaily, { byCurrency: {} })
  assert.deepEqual(saved.pipelineDaily, { byPipeline: { PL1: { date: '2026-01-05', count: 1, notional: 100 } } })
  assert.deepEqual(saved.paperPipelineDaily, { byPipeline: {} })
  assert.equal(saved.liveOrders.length, 510)
  assert.equal(saved.liveOrders[0].orderId, 'o0')
  assert.equal(saved.recentOrders.length, 200)
  // every selectable mode survives a restart; only unknown values are dropped
  assert.equal(saved.mode, 'broker-paper')
  assert.equal(saved.savedAt, new Date(NOW).toISOString())
  // temp file was renamed into place
  assert.deepEqual(readdirSync(dir), ['state.json'])
})

s.test('saveState round-trips through loadState', () => {
  const dir = s.dir()
  const file = path.join(dir, 'state.json')
  const state = emptyState()
  state.mode = 'paper'
  state.daily.byCurrency.USD = { date: tradingDay('USD', NOW), count: 1, notional: 250 }
  assert.equal(saveState(file, state, { now: NOW }), true)
  const { state: loaded, notes } = loadState(file, { now: NOW })
  assert.deepEqual(notes, [])
  assert.equal(loaded.mode, 'paper')
  assert.equal(loaded.daily.byCurrency.USD.count, 1)
  assert.equal(loaded.daily.byCurrency.USD.notional, 250)
  assert.equal(loaded.savedAt, new Date(NOW).toISOString())
})

s.test('saveState with a blank path writes the default state file', () => {
  const dir = s.dir()
  const saved = process.env.USERPROFILE
  process.env.USERPROFILE = dir
  try {
    assert.equal(saveState('', emptyState(), { now: NOW }), true)
    const expected = path.join(dir, '.dsh', 'longbridge-trader', 'state.json')
    assert.ok(existsSync(expected))
    assert.equal(JSON.parse(readFileSync(expected, 'utf8')).version, 2)
  } finally {
    if (saved === undefined) delete process.env.USERPROFILE
    else process.env.USERPROFILE = saved
  }
})

s.test('saveState returns false, records lastSaveError and never throws', () => {
  const dir = s.dir()
  const blocker = path.join(dir, 'blocked')
  writeFileSync(blocker, 'not a directory')
  const state = emptyState()
  const errors = []
  const original = console.error
  console.error = (...args) => { errors.push(args.join(' ')) }
  let result
  try {
    result = saveState(path.join(blocker, 'state.json'), state, { now: NOW })
  } finally {
    console.error = original
  }
  assert.equal(result, false)
  assert.equal(typeof state.lastSaveError, 'string')
  assert.match(state.lastSaveError, /EEXIST|ENOTDIR|ENOENT/)
  assert.equal(errors.length, 1)
  assert.match(errors[0], /\[longbridge-trader\] state save failed: /)
})

s.test('loadState backs up a corrupt state.json instead of losing the process', () => {
  const dir = s.dir()
  const file = path.join(dir, 'state.json')
  writeFileSync(file, '{"version": 2, "tickets": [')
  const result = loadState(file, { now: NOW })
  assert.equal(result.recovered !== null, true)
  assert.equal(existsSync(result.recovered), true)
  assert.ok(result.notes.some((note) => note.includes('读不出来')))
  assert.equal(result.state.version, STATE_VERSION)
  assert.deepEqual(result.state.tickets, [])
  assert.equal(existsSync(file), false)
})

await s.run()
