// White-box tests for lib/sizing-lines.js: the Kelly explanation block.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { sizingLines } from '../../lib/sizing-lines.js'

const s = suite('sizing-lines')
const plan = { source: '提案目标/止损', riskPct: 0.1 }
const sizing = {
  ok: true, p: 0.6, b: 2, breakevenWinRate: 0.5, edge: 0.2,
  raw: 0.3, half: 0.15, recommendedFraction: 0.1,
  suggestedNotional: 10000, orderNotional: 12000, ratio: 1.2,
  verdict: 'aligned', maxLossAtStop: 1200, caveat: '凯利假设独立下注',
}

s.test('an unpriced or invalid sizing says it skipped the check', () => {
  assert.deepEqual(sizingLines(plan, null, 0, 'HKD'), ['量化交叉验证：输入不足，跳过凯利校验。'])
  assert.deepEqual(sizingLines(plan, { ok: false }, 0, 'HKD'), ['量化交叉验证：输入不足，跳过凯利校验。'])
})

s.test('known equity prints the suggested and actual notional', () => {
  const text = sizingLines(plan, sizing, 100000, 'HKD').join('\n')
  assert.match(text, /胜率假设 60\.0%/)
  assert.match(text, /盈亏比 2\.00/)
  assert.match(text, /建议名义 10,000\.00 HKD/)
  assert.match(text, /本单 12,000\.00 HKD（1\.20×，同量级/)
})

s.test('unknown equity gives ratios without an amount', () => {
  const text = sizingLines(plan, { ...sizing, suggestedNotional: null }, null, 'HKD').join('\n')
  assert.match(text, /账户权益未读取，无法给建议金额/)
  assert.doesNotMatch(text, /建议名义/)
})

await s.run()
