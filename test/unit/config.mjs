// White-box tests for lib/config.js: the plugin's whole failure posture lives in
// this normalization. A bad config must fall back to a safe default, never to
// zero (which would mean "no limit") or to `NaN` (which compares false).
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import {
  clampNumber,
  countSetting,
  initialCashSetting,
  limitSetting,
  normalizeConfig,
  normalizeHolidays,
  realNumber,
} from '../../lib/config.js'
import { MIN_CONFIDENCE, TARGET_CONFIDENCE } from '../../lib/constants.js'

const s = suite('config')

s.test('realNumber keeps finite numbers and numeric strings', () => {
  assert.equal(realNumber(0), 0)
  assert.equal(realNumber(-3.5), -3.5)
  assert.equal(realNumber('12.5'), 12.5)
  assert.equal(realNumber(' 42 '), 42)
  assert.equal(realNumber(10n), 10)
  assert.equal(realNumber(true), 1)
  assert.equal(realNumber('0x10'), 16)
})

s.test('realNumber returns null for unusable values', () => {
  for (const value of [null, undefined, false, '', '   ', 'abc', '12abc', Number.NaN, Infinity, -Infinity, {}]) {
    assert.equal(realNumber(value), null, `realNumber(${String(value)}) must be null`)
  }
})

s.test('clampNumber clamps to both ends and keeps in-range values', () => {
  assert.equal(clampNumber(0.5, 0.05), 0.5)
  assert.equal(clampNumber(2, 0.05, { min: 0.0001, max: 1 }), 1)
  assert.equal(clampNumber(0, 0.05, { min: 0.0001, max: 1 }), 0.0001)
  assert.equal(clampNumber(-10, 0.05, { min: 0, max: 1 }), 0)
  assert.equal(clampNumber(1, 0.5, { max: 0 }), 0)
})

s.test('clampNumber returns the fallback for unusable input', () => {
  assert.equal(clampNumber(null, 0.05), 0.05)
  assert.equal(clampNumber('abc', 7), 7)
  assert.equal(clampNumber(undefined, undefined), undefined)
})

s.test('limitSetting accepts one number for every currency and treats 0 as "block"', () => {
  assert.equal(limitSetting(5000, 100000), 5000)
  assert.equal(limitSetting('5000', 100000), 5000)
  assert.equal(limitSetting(0, 100000), 0)
  assert.equal(limitSetting(-1, 100000), 100000)
  assert.equal(limitSetting('', 100000), 100000)
  assert.equal(limitSetting('abc', 100000), 100000)
  assert.equal(limitSetting(undefined, 100000), 100000)
})

s.test('limitSetting normalizes per-currency objects, dropping invalid rows', () => {
  assert.deepEqual(limitSetting({ hkd: 1000, usd: '2000', bad: 'x', neg: -5 }, 100000), { HKD: 1000, USD: 2000 })
  assert.deepEqual(limitSetting({ HKD: 0 }, 100000), { HKD: 0 })
  assert.equal(limitSetting({ bad: 'x' }, 100000), 100000)
  assert.equal(limitSetting({}, 100000), 100000)
})

s.test('initialCashSetting only accepts strictly positive seed cash', () => {
  assert.equal(initialCashSetting(undefined), 1000000)
  assert.equal(initialCashSetting(0), 1000000)
  assert.equal(initialCashSetting(-5), 1000000)
  assert.equal(initialCashSetting(500), 500)
  assert.equal(initialCashSetting('250.5'), 250.5)
  assert.deepEqual(initialCashSetting({ hkd: 5, usd: 0, cnh: -1 }), { HKD: 5 })
  assert.equal(initialCashSetting({ bad: 'x' }, 777), 777)
  assert.equal(initialCashSetting({}, 777), 777)
})

s.test('countSetting only accepts non-negative integers', () => {
  assert.equal(countSetting(5, 10), 5)
  assert.equal(countSetting('5', 10), 5)
  assert.equal(countSetting(0, 10), 0)
  assert.equal(countSetting(2.5, 10), 10)
  assert.equal(countSetting(-1, 10), 10)
  assert.equal(countSetting('abc', 10), 10)
  assert.equal(countSetting(null, 10), 10)
  assert.deepEqual(countSetting({ HKD: 3, USD: 2.5, CNH: '4' }, 10), { HKD: 3, CNH: 4 })
  assert.equal(countSetting({ HKD: 2.5 }, 10), 10)
  assert.equal(countSetting({}, 10), 10)
})

s.test('normalizeHolidays keeps array values and uppercases market keys', () => {
  for (const invalid of [null, undefined, 'HK', 5, []]) {
    assert.deepEqual(normalizeHolidays(invalid), {})
  }
  assert.deepEqual(normalizeHolidays({ hk: ['2026-12-25'], US: ['a', 'b'], jp: 'x', cn: [1, 2] }), {
    HK: ['2026-12-25'],
    US: ['a', 'b'],
    CN: ['1', '2'],
  })
})

s.test('normalizeConfig fails closed to the local paper ledger on bad/legacy modes', () => {
  assert.equal(normalizeConfig().mode, 'paper')
  assert.equal(normalizeConfig(null).mode, 'paper')
  assert.equal(normalizeConfig({ mode: 'live' }).mode, 'live')
  assert.equal(normalizeConfig({ mode: 'broker-paper' }).mode, 'broker-paper')
  assert.equal(normalizeConfig({ mode: 'paper' }).mode, 'paper')
  for (const bad of ['LIVE', 'Live', 'debug', 'broker_paper', '', 1]) {
    assert.equal(normalizeConfig({ mode: bad }).mode, 'paper', `mode ${String(bad)} must fail closed`)
  }
  assert.equal(normalizeConfig({ runMode: 'live', debug: true }).mode, 'paper')
})

s.test('normalizeConfig fills the documented defaults', () => {
  const c = normalizeConfig()
  assert.equal(c.maxOrderNotional, 100000)
  assert.equal(c.maxDailyOrders, 10)
  assert.equal(c.maxDailyNotional, 300000)
  assert.deepEqual(c.allowedMarkets, ['HK', 'US'])
  assert.equal(c.credentialsFile, '')
  assert.equal(c.paperCredentialsFile, '')
  assert.equal(c.auditFile, '')
  assert.equal(c.paperFile, '')
  assert.equal(c.poolsFile, '')
  assert.equal(c.evidenceFile, '')
  assert.equal(c.forecastsFile, '')
  assert.equal(c.pipelinesFile, '')
  assert.equal(c.crewsFile, '')
  assert.equal(c.learningFile, '')
  assert.equal(c.paperInitialCash, 1000000)
  assert.equal(c.quoteTimeoutMs, 15000)
  assert.equal(c.maxPriceDriftPct, 0.05)
  assert.equal(c.maxQuoteAgeMs, 120000)
  assert.equal(c.minConfidence, MIN_CONFIDENCE)
  assert.equal(c.targetConfidence, TARGET_CONFIDENCE)
  assert.equal(c.publicQuotes, true)
  assert.equal(c.verifyEvidence, true)
  assert.equal(c.stateFile, '')
  assert.equal(c.backtestFile, '')
  assert.equal(c.cliPath, '')
  assert.equal(c.useCli, true)
  assert.equal(c.minDriftPct, 0.05)
  assert.equal(c.stopLossPct, -0.08)
  assert.equal(c.takeProfitPct, 0.2)
  assert.equal(c.maxHoldDays, 0)
  assert.equal(c.slippageBps, 5)
  assert.equal(c.orderTtlMs, 8 * 3600_000)
  assert.equal(c.allowShort, false)
  assert.equal(c.shortMarginRatio, 0.5)
  assert.equal(c.allowOffHoursOrders, false)
  assert.deepEqual(c.marketHolidays, {})
  assert.deepEqual(c.boardLots, {})
})

s.test('normalizeConfig keeps explicitly configured limits and files', () => {
  const c = normalizeConfig({
    mode: 'live',
    maxOrderNotional: { hkd: 5000, usd: 1000 },
    maxDailyOrders: { HKD: 3 },
    maxDailyNotional: 0,
    allowedMarkets: ['US'],
    credentialsFile: 'c.json',
    paperCredentialsFile: 'p.json',
    auditFile: 'a.jsonl',
    stateFile: 's.json',
    cliPath: 'C:/bin/longbridge.exe',
    minConfidence: 0.7,
    targetConfidence: 0.95,
    quoteTimeoutMs: '9000',
    maxQuoteAgeMs: 500,
    orderTtlMs: 60000,
    shortMarginRatio: '0.3',
    slippageBps: 0,
    stopLossPct: -0.05,
    takeProfitPct: 0.3,
    maxHoldDays: 10,
  })
  assert.deepEqual(c.maxOrderNotional, { HKD: 5000, USD: 1000 })
  assert.deepEqual(c.maxDailyOrders, { HKD: 3 })
  assert.equal(c.maxDailyNotional, 0)
  assert.deepEqual(c.allowedMarkets, ['US'])
  assert.equal(c.credentialsFile, 'c.json')
  assert.equal(c.paperCredentialsFile, 'p.json')
  assert.equal(c.auditFile, 'a.jsonl')
  assert.equal(c.stateFile, 's.json')
  assert.equal(c.cliPath, 'C:/bin/longbridge.exe')
  assert.equal(c.minConfidence, 0.7)
  assert.equal(c.targetConfidence, 0.95)
  assert.equal(c.quoteTimeoutMs, 9000)
  assert.equal(c.maxQuoteAgeMs, 500)
  assert.equal(c.orderTtlMs, 60000)
  assert.equal(c.shortMarginRatio, 0.3)
  assert.equal(c.slippageBps, 0)
  assert.equal(c.stopLossPct, -0.05)
  assert.equal(c.takeProfitPct, 0.3)
  assert.equal(c.maxHoldDays, 10)
})

s.test('blank allowedMarkets and non-string cliPath fall back', () => {
  assert.deepEqual(normalizeConfig({ allowedMarkets: [] }).allowedMarkets, ['HK', 'US'])
  assert.deepEqual(normalizeConfig({ allowedMarkets: 'US' }).allowedMarkets, ['HK', 'US'])
  assert.equal(normalizeConfig({ cliPath: 42 }).cliPath, '')
  assert.equal(normalizeConfig({ cliPath: 'C:/lb' }).cliPath, 'C:/lb')
})

s.test('clamped numbers bound confidence and drift', () => {
  assert.equal(normalizeConfig({ maxPriceDriftPct: 2 }).maxPriceDriftPct, 1)
  assert.equal(normalizeConfig({ maxPriceDriftPct: 0 }).maxPriceDriftPct, 0.0001)
  assert.equal(normalizeConfig({ minDriftPct: -1 }).minDriftPct, 0.0001)
  assert.equal(normalizeConfig({ minConfidence: 0.5 }).minConfidence, 0.5)
  assert.equal(normalizeConfig({ minConfidence: 2 }).minConfidence, 1)
  assert.equal(normalizeConfig({ minConfidence: 0 }).minConfidence, 0.01)
  assert.equal(normalizeConfig({ minConfidence: 'bad' }).minConfidence, MIN_CONFIDENCE)
  assert.equal(normalizeConfig({ targetConfidence: 3 }).targetConfidence, 1)
  assert.equal(normalizeConfig({ targetConfidence: 0 }).targetConfidence, 0.01)
  assert.equal(normalizeConfig({ targetConfidence: null }).targetConfidence, TARGET_CONFIDENCE)
})

s.test('positive-only timers keep their defaults on zero/negative/garbage', () => {
  for (const bad of [0, -1, '', 'abc', null, undefined]) {
    assert.equal(normalizeConfig({ quoteTimeoutMs: bad }).quoteTimeoutMs, 15000)
    assert.equal(normalizeConfig({ maxQuoteAgeMs: bad }).maxQuoteAgeMs, 120000)
    assert.equal(normalizeConfig({ orderTtlMs: bad }).orderTtlMs, 8 * 3600_000)
    assert.equal(normalizeConfig({ shortMarginRatio: bad }).shortMarginRatio, 0.5)
  }
  assert.equal(normalizeConfig({ shortMarginRatio: 0.3 }).shortMarginRatio, 0.3)
})

s.test('stop-loss / take-profit / hold-day semantics only accept the safe sign', () => {
  // A blank or 0 stop must not silently become "stop disabled".
  for (const bad of ['', null, undefined, 0, 0.1, 'abc']) {
    assert.equal(normalizeConfig({ stopLossPct: bad }).stopLossPct, -0.08)
  }
  for (const bad of ['', null, undefined, 0, -1, 'abc']) {
    assert.equal(normalizeConfig({ takeProfitPct: bad }).takeProfitPct, 0.2)
  }
  assert.equal(normalizeConfig({ stopLossPct: -0.12 }).stopLossPct, -0.12)
  assert.equal(normalizeConfig({ takeProfitPct: '0.5' }).takeProfitPct, 0.5)
  assert.equal(normalizeConfig({ takeProfitPct: 0.1 }).takeProfitPct, 0.1)
  assert.equal(normalizeConfig({ maxHoldDays: 0 }).maxHoldDays, 0)
  assert.equal(normalizeConfig({ maxHoldDays: 5 }).maxHoldDays, 5)
  assert.equal(normalizeConfig({ maxHoldDays: -1 }).maxHoldDays, 0)
  assert.equal(normalizeConfig({ slippageBps: -5 }).slippageBps, 5)
  assert.equal(normalizeConfig({ slippageBps: 2.5 }).slippageBps, 2.5)
})

s.test('boolean switches only turn off on an explicit false/true', () => {
  assert.equal(normalizeConfig({ publicQuotes: false }).publicQuotes, false)
  assert.equal(normalizeConfig({ publicQuotes: 'no' }).publicQuotes, true)
  assert.equal(normalizeConfig({ verifyEvidence: false }).verifyEvidence, false)
  assert.equal(normalizeConfig({ verifyEvidence: 0 }).verifyEvidence, true)
  assert.equal(normalizeConfig({ useCli: false }).useCli, false)
  assert.equal(normalizeConfig({ useCli: 0 }).useCli, true)
  assert.equal(normalizeConfig({ allowShort: true }).allowShort, true)
  assert.equal(normalizeConfig({ allowShort: 'true' }).allowShort, false)
  assert.equal(normalizeConfig({ allowOffHoursOrders: true }).allowOffHoursOrders, true)
  assert.equal(normalizeConfig({ allowOffHoursOrders: 1 }).allowOffHoursOrders, false)
})

s.test('marketHolidays and boardLots pass through only in the expected shape', () => {
  const holidays = normalizeConfig({ marketHolidays: { hk: ['2026-12-25'] } }).marketHolidays
  assert.deepEqual(holidays, { HK: ['2026-12-25'] })
  assert.deepEqual(normalizeConfig({ marketHolidays: ['x'] }).marketHolidays, {})
  const lots = { HK: { '700.HK': 100 } }
  assert.equal(normalizeConfig({ boardLots: lots }).boardLots, lots)
  assert.deepEqual(normalizeConfig({ boardLots: 'nope' }).boardLots, {})
  assert.deepEqual(normalizeConfig({ boardLots: null }).boardLots, {})
})

s.test('tool exposure defaults to full and custom needs explicit group flags', () => {
  const defaults = normalizeConfig({})
  assert.equal(defaults.toolExposure, 'full')
  assert.deepEqual(defaults.toolsets, {
    market: false,
    trade: false,
    config: false,
    intel: false,
    admin: false,
  })
  assert.equal(defaults.toolExposureWarning, null)

  const readOnly = normalizeConfig({ toolExposure: 'read-only' })
  assert.equal(readOnly.toolExposure, 'read-only')

  const custom = normalizeConfig({ toolExposure: 'custom', toolsets: { market: true, trade: true, admin: 'yes' } })
  assert.equal(custom.toolExposure, 'custom')
  assert.deepEqual(custom.toolsets, {
    market: true,
    trade: true,
    config: false,
    intel: false,
    admin: false,
  })

  const typo = normalizeConfig({ toolExposure: 'readonly' })
  assert.equal(typo.toolExposure, 'read-only')
  assert.match(typo.toolExposureWarning, /readonly/)
})

s.test('paperOnly is only enabled by an explicit true', () => {
  assert.equal(normalizeConfig({}).paperOnly, false)
  assert.equal(normalizeConfig({ paperOnly: 'true' }).paperOnly, false)
  assert.equal(normalizeConfig({ paperOnly: 1 }).paperOnly, false)
  assert.equal(normalizeConfig({ paperOnly: true }).paperOnly, true)
})

await s.run()
