import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createPoolQuotaHint } from '../../lib/pool-quota.js'

const s = suite('pool-quota')

function make({ poolBase = [{ pool: 'short', budgetBase: 400000 }], convert, pipelines = [] } = {}) {
  return createPoolQuotaHint({
    poolIds: ['short', 'long'],
    poolView: () => ({ base: poolBase, fx: { base: 'HKD' } }),
    pipelineList: () => pipelines,
    labels: { short: '短线池', long: '长线池' },
    convert:
      convert ||
      ((row, currency) =>
        row ? { ok: true, value: row.budgetBase } : { ok: false, code: 'NO_POOL', message: 'no pool' }),
    money: (value, currency) => `${currency} ${Number(value).toFixed(2)}`,
  })
}

s.test('an unknown pool id is not this rule’s business', () => {
  assert.equal(make()('intraday', 'HKD', 1000), null)
})

s.test('a conversion failure blocks new commitments with the code', () => {
  const hint = make({ convert: () => ({ ok: false, code: 'NO_FX_RATE', message: '缺少汇率' }) })
  assert.equal(
    hint('short', 'JPY', 1000),
    '无法核实 short（JPY）预算：NO_FX_RATE，暂不能新增承诺额度。',
  )
})

s.test('caps that fit the budget return null', () => {
  const hint = make({
    pipelines: [{ id: 'PL1', currency: 'HKD', caps: { maxNotional: 200000 } }],
  })
  assert.equal(hint('short', 'HKD', 200000), null)
})

s.test('caps that exceed the budget name every term', () => {
  const hint = make({
    pipelines: [
      { id: 'PL1', currency: 'HKD', caps: { maxNotional: 300000 } },
      { id: 'PL2', currency: 'HKD', caps: { maxNotional: 150000 } },
      { id: 'PL3', currency: 'USD', caps: { maxNotional: 999999 } },
    ],
  })
  const text = hint('short', 'HKD', 100000)
  assert.match(text, /短线池（HKD）预算 HKD 400000\.00/)
  assert.match(text, /已分配给其它管线 HKD 450000\.00/)
  assert.match(text, /再加这条 HKD 100000\.00 会到 HKD 550000\.00/)
  assert.match(text, /先把别的管线调小\/删掉/)
})

s.test('the pipeline being edited, and other currencies, do not count', () => {
  const hint = make({
    pipelines: [
      { id: 'PL1', currency: 'HKD', caps: { maxNotional: 300000 } },
      { id: 'PL2', currency: 'HKD', caps: { maxNotional: 150000 } },
      { id: 'PL3', currency: 'USD', caps: { maxNotional: 999999 } },
    ],
  })
  assert.equal(hint('short', 'HKD', 200000, 'PL1'), null)
  const text = hint('short', 'HKD', 150000, 'PL2')
  assert.match(text, /已分配给其它管线 HKD 300000\.00/)
})

s.test('a junk addNotional counts as zero', () => {
  const hint = make({
    pipelines: [{ id: 'PL1', currency: 'HKD', caps: { maxNotional: 400000 } }],
  })
  assert.equal(hint('short', 'HKD', Number.NaN), null)
})

await s.run()
