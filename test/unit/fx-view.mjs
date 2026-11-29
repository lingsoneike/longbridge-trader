import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { fxView } from '../../lib/fx-view.js'

const s = suite('fx-view')
const fx = { base: 'HKD', source: 'static', rates: { HKD: 1, USD: 7.8 } }

s.test('carries totals and missing rates when equity was valued', () => {
  const view = fxView(fx, { total: 50000, byCurrency: { HKD: 30000, USD: 20000 }, missing: [] }, () => 'HKD · 静态')
  assert.equal(view.total, 50000)
  assert.deepEqual(view.byCurrency, { HKD: 30000, USD: 20000 })
  assert.deepEqual(view.missing, [])
  assert.equal(view.label, 'HKD · 静态')
  assert.deepEqual(view.rates, fx.rates)
})

s.test('unvalued equity stays null instead of zero', () => {
  const view = fxView(fx, null, () => 'x')
  assert.equal(view.total, null)
  assert.deepEqual(view.byCurrency, {})
  assert.deepEqual(view.missing, [])
})

s.test('missing rates are passed through for the panel warning', () => {
  const view = fxView(fx, { total: 1, byCurrency: { HKD: 1 }, missing: ['USD'] }, () => 'x')
  assert.deepEqual(view.missing, ['USD'])
})

await s.run()
