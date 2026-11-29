import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { rebalanceTitle, rebalanceRows } from '../../lib/rebalance-view.js'

const s = suite('rebalance-view')

const poolLabel = { short: '短线池', long: '长线池' }
const money = (value, currency) => `${Number(value).toFixed(2)} ${currency}`

s.test('the title spells out weights and the drift threshold in pp', () => {
  assert.equal(
    rebalanceTitle({ short: 0.4, long: 0.6 }, 0.05),
    '目标权重：短线 40% / 长线 60%（偏离阈值 5pp）',
  )
})

s.test('rows keep the eight-column order and two-decimal percentages', () => {
  const rows = rebalanceRows(
    [
      { pool: 'long', currency: 'HKD', value: 120000, share: 0.6, target: 0.4, drift: 0.2, action: 'TRIM', amount: 40000 },
      { pool: 'short', currency: 'HKD', value: 100000, share: 0.1, target: 0.15, drift: -0.05, action: 'ADD', amount: 5000 },
    ],
    { poolLabel, money },
  )
  assert.deepEqual(rows[0], ['资金池', '币种', '持仓市值', '占比', '目标', '偏离', '动作', '应调整'])
  assert.deepEqual(rows[1], ['长线池', 'HKD', '120000.00 HKD', '60.00%', '40.00%', '+20.0pp', '减仓', '40000.00 HKD'])
  assert.deepEqual(rows[2], ['短线池', 'HKD', '100000.00 HKD', '10.00%', '15.00%', '-5.0pp', '加仓（仅建议）', '5000.00 HKD'])
})

s.test('an OK row substitutes dashes for the action and the amount', () => {
  const rows = rebalanceRows(
    [{ pool: 'short', currency: 'USD', value: 10, share: 0.4, target: 0.4, drift: 0, action: 'OK', amount: 0 }],
    { poolLabel, money },
  )
  assert.deepEqual(rows[1], ['短线池', 'USD', '10.00 USD', '40.00%', '40.00%', '+0.0pp', '—', '—'])
})

s.test('no plan rows leaves only the header', () => {
  assert.deepEqual(rebalanceRows([], { poolLabel, money }), [
    ['资金池', '币种', '持仓市值', '占比', '目标', '偏离', '动作', '应调整'],
  ])
})

await s.run()
