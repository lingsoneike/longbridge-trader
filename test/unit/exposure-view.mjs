import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { totalBudgetBase, exposureBudgets, exposureBlock } from '../../lib/exposure-view.js'

const s = suite('exposure-view')

const currencyOf = (symbol) => (String(symbol).endsWith('.HK') ? 'HKD' : 'USD')

s.test('non-broker modes have no exposure block', () => {
  assert.equal(exposureBlock({ brokerLike: false }), null)
})

s.test('the total budget is summed in the base currency', () => {
  assert.equal(totalBudgetBase([{ budgetBase: 1000 }, { budgetBase: '2500' }, {}]), 3500)
  assert.equal(totalBudgetBase(null), 0)
})

s.test('each exposure currency gets a converted budget, or null', () => {
  const fx = { base: 'HKD', rates: { HKD: 1, USD: 7.8 } }
  const budgets = exposureBudgets(
    { currencies: ['HKD', 'USD', 'JPY'] },
    { base: [{ budgetBase: 10000 }], fx },
  )
  assert.equal(budgets.HKD, 10000)
  assert.equal(Math.round(budgets.USD), 1282)
  assert.equal(budgets.JPY, null, 'a missing rate must stay unknown, not zero')
})

s.test('the prospective currency gets a budget row before any exposure exists', () => {
  const fx = { base: 'HKD', rates: { HKD: 1, USD: 7.8 } }
  const view = { base: [{ budgetBase: 10000 }], fx }
  const budgets = exposureBudgets({ currencies: ['HKD'] }, view, { currency: 'USD', notional: 100 })
  assert.equal(Math.round(budgets.USD), 1282)
  const block = exposureBlock({
    brokerLike: true,
    positions: [],
    orders: [],
    baseRows: view.base,
    fx,
    prospective: { currency: 'USD', notional: 2000 },
    currencyOf,
  })
  assert.equal(block.gate.any, true, 'a first buy in a new currency is still compared with its budget')
  assert.match(block.gate.label, /USD/)
})

s.test('the block counts priced and unpriced positions and gates the buy', () => {
  const block = exposureBlock({
    brokerLike: true,
    positions: [{ symbol: '700.HK', quantity: 100, costPrice: 300 }],
    orders: [{ symbol: '700.HK', side: 'Buy', quantity: 100, price: 400, status: 'New' }],
    priceMap: { '700.HK': 412.4 },
    baseRows: [{ budgetBase: 100000 }],
    fx: { base: 'HKD', rates: { HKD: 1 } },
    prospective: { currency: 'HKD', notional: 999000 },
    currencyOf,
  })
  assert.equal(block.heldValue, 41240)
  assert.equal(block.openBuyNotional, 40000)
  assert.equal(block.unpriced.length, 0)
  assert.equal(block.gate.any, true, 'the prospective buy should be refused')
  assert.match(block.label, /^券商账户已占用：HKD 81240/)
})

await s.run()
