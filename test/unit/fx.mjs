// White-box tests for lib/fx.js: the conversion layer pool budgets depend on.
//
// Two behaviours matter more than the arithmetic:
//  - a missing rate must never be treated as 1 (that silently rescales a budget);
//  - the builtin table must announce itself, so "current" numbers can be told
//    apart from a static snapshot someone forgot to update.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import {
  BUILTIN_FX_RATES,
  DEFAULT_BASE_CURRENCY,
  describeFx,
  equityInBase,
  fxRate,
  normalizeFx,
  toBase,
  toCurrency,
} from '../../lib/fx.js'

const s = suite('fx')
const near = (actual, expected, eps = 1e-9) =>
  assert.ok(Math.abs(Number(actual) - expected) <= eps, `${actual} != ${expected}`)

s.test('normalizeFx: no config means the builtin table, labelled as builtin', () => {
  const fx = normalizeFx(null)
  assert.equal(fx.base, DEFAULT_BASE_CURRENCY)
  assert.equal(fx.source, 'builtin')
  assert.deepEqual(fx.rates, BUILTIN_FX_RATES)
  assert.equal(fx.rates[fx.base], 1)
  assert.ok(typeof fx.at === 'string' && fx.at.length > 0)
})

s.test('normalizeFx: configured rates win and the base is forced to 1', () => {
  const fx = normalizeFx({ base: 'USD', rates: { HKD: 0.128, CNH: 0.14, USD: 9 } })
  assert.equal(fx.base, 'USD')
  assert.equal(fx.source, 'config')
  assert.equal(fx.rates.USD, 1, 'a base that is not 1 would double-convert every number')
  assert.equal(fx.rates.HKD, 0.128)
})

s.test('normalizeFx: a rate that is not a positive number is dropped, not zeroed', () => {
  const fx = normalizeFx({ rates: { USD: 0, EUR: -1, GBp: 'x', JPY: 0.05 } })
  assert.equal(fx.rates.USD, undefined)
  assert.equal(fx.rates.EUR, undefined)
  assert.equal(fx.rates.GBp, undefined)
  assert.equal(fx.rates.JPY, 0.05)
})

s.test('normalizeFx: currency codes are upper-cased so usd and USD cannot disagree', () => {
  const fx = normalizeFx({ base: 'hkd', rates: { usd: 7.8 } })
  assert.equal(fx.base, 'HKD')
  assert.equal(fx.rates.USD, 7.8)
})

s.test('fxRate: base is 1, missing codes are null rather than 1', () => {
  const fx = normalizeFx({ base: 'HKD', rates: { USD: 7.8 } })
  assert.equal(fxRate(fx, 'HKD'), 1)
  assert.equal(fxRate(fx, 'usd'), 7.8)
  assert.equal(fxRate(fx, 'JPY'), null)
  assert.equal(fxRate(null, 'USD'), null)
  assert.equal(fxRate(fx, ''), null)
})

s.test('toBase/toCurrency round trip and refuse unknown currencies', () => {
  const fx = normalizeFx({ base: 'HKD', rates: { USD: 7.8 } })
  const base = toBase(100, 'USD', fx)
  assert.deepEqual(base, { value: 780, rate: 7.8 })
  const back = toCurrency(780, 'USD', fx)
  assert.deepEqual(back, { value: 100, rate: 7.8 })
  assert.equal(toBase(1, 'JPY', fx), null)
  assert.equal(toCurrency(1, 'JPY', fx), null)
  // A string amount is coerced; a garbage amount is null, not NaN.
  assert.deepEqual(toBase('10', 'USD', fx), { value: 78, rate: 7.8 })
  assert.equal(toBase('abc', 'USD', fx), null)
})

s.test('equityInBase: total only sums convertible currencies and names the rest', () => {
  const fx = normalizeFx({ base: 'HKD', rates: { USD: 7.8 } })
  const result = equityInBase({ HKD: 1000, USD: 100, JPY: 50000 }, fx)
  assert.equal(result.base, 'HKD')
  near(result.total, 1780)
  assert.deepEqual(result.missing, ['JPY'])
  assert.deepEqual(result.byCurrency.USD, { amount: 100, rate: 7.8, value: 780 })
  // Listed with a null rate: the panel can say which currency it could not
  // convert instead of leaving a hole the reader has to notice.
  assert.deepEqual(result.byCurrency.JPY, { amount: 50000, rate: null, value: null })
})

s.test('equityInBase: an empty or missing book is zero, not a crash', () => {
  const fx = normalizeFx({})
  assert.equal(equityInBase({}, fx).total, 0)
  assert.deepEqual(equityInBase({}, fx).missing, [])
  assert.equal(equityInBase(null, fx).total, 0)
  assert.equal(equityInBase({ HKD: 'x' }, fx).total, 0)
})

s.test('describeFx: builtin and configured sources read differently', () => {
  assert.equal(describeFx(null), '未配置汇率')
  const builtin = describeFx(normalizeFx(null))
  assert.match(builtin, /内置静态汇率/)
  assert.match(builtin, /基准 HKD/)
  assert.match(builtin, /1 USD = 7\.8000 HKD/)
  const configured = describeFx(normalizeFx({ base: 'HKD', rates: { USD: 7.85 } }))
  assert.match(configured, /配置汇率/)
  assert.match(configured, /1 USD = 7\.8500 HKD/)
  // A base-only config says so instead of printing an empty list.
  assert.match(describeFx(normalizeFx({ base: 'HKD', rates: {} })), /只有基准币种/)
})

await s.run()
