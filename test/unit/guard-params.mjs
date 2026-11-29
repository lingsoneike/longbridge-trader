import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { guardThresholds, maxHoldDaysOf, guardSkippedLines, guardEmptyMessage } from '../../lib/guard-params.js'

const s = suite('guard-params')

s.test('empty and zero arguments fall back to the configured thresholds', () => {
  const settings = { stopLossPct: -0.08, takeProfitPct: 0.2, maxHoldDays: 30 }
  assert.deepEqual(guardThresholds({}, settings), { stopLossPct: -0.08, takeProfitPct: 0.2 })
  assert.deepEqual(guardThresholds({ stopLossPct: 0, takeProfitPct: '' }, settings), {
    stopLossPct: -0.08,
    takeProfitPct: 0.2,
  })
})

s.test('a positive stop loss or a negative take profit is refused', () => {
  const settings = { stopLossPct: -0.08, takeProfitPct: 0.2 }
  assert.throws(() => guardThresholds({ stopLossPct: 0.05 }, settings), /stopLossPct 必须是/)
  assert.throws(() => guardThresholds({ stopLossPct: -1.2 }, settings), /stopLossPct 必须是/)
  assert.throws(() => guardThresholds({ takeProfitPct: -0.1 }, settings), /takeProfitPct 必须是正数/)
})

s.test('maxHoldDays 0 disables the time rule while negative values are refused', () => {
  assert.equal(maxHoldDaysOf({ maxHoldDays: 0 }, { maxHoldDays: 30 }), 0)
  assert.equal(maxHoldDaysOf({}, { maxHoldDays: 30 }), 30)
  assert.throws(() => maxHoldDaysOf({ maxHoldDays: -1 }, { maxHoldDays: 30 }), /maxHoldDays 必须是/)
  assert.throws(() => maxHoldDaysOf({ maxHoldDays: 'abc' }, { maxHoldDays: 30 }), /maxHoldDays 必须是/)
})

s.test('skipped rows explain why every position was not evaluated', () => {
  assert.deepEqual(
    guardSkippedLines([
      { symbol: '700.HK', side: 'long', reason: 'NO_QUOTE' },
      { symbol: '9988.HK', side: 'short', reason: 'NO_COST' },
    ]),
    [
      '未评估：700.HK（多头）没有可用行情，止损/止盈判断不了。',
      '未评估：9988.HK（空头）没有有效成本价，止损/止盈判断不了。',
    ],
  )
  assert.deepEqual(guardSkippedLines(null), [])
})

s.test('the empty-result line names the thresholds that were actually used', () => {
  assert.equal(
    guardEmptyMessage({ stopLossPct: -0.08, takeProfitPct: 0.2, maxHoldDays: 0 }),
    '没有触发止损/止盈/持有到期的仓位（止损 -8%、止盈 20%、最长持有 不限 天）。',
  )
  assert.match(
    guardEmptyMessage({ stopLossPct: -0.1, takeProfitPct: 0.3, maxHoldDays: 30 }),
    /止损 -10%、止盈 30%、最长持有 30 天/,
  )
})

await s.run()
