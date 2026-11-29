// White-box suite for lib/quant.js — Kelly fraction, sizing cross-check and
// risk-budget share count. Pure math with fixed inputs.
import assert from 'node:assert/strict'
import { kellyFraction, sizingCheck, riskBudgetShares } from '../../lib/quant.js'
import { suite } from './_harness.mjs'

const s = suite('quant')

const near = (actual, expected, eps = 1e-12) => assert.ok(Math.abs(actual - expected) < eps, `${actual} !~ ${expected}`)

s.test('kellyFraction：p=0.6,b=2 的完整数值', () => {
  const k = kellyFraction(0.6, 2)
  assert.deepEqual(k, {
    p: 0.6,
    b: 2,
    q: 0.4,
    edge: 0.7999999999999999,
    raw: 0.39999999999999997,
    half: 0.19999999999999998,
    quarter: 0.09999999999999999,
    breakevenWinRate: 0.3333333333333333,
  })
  near(k.half, k.raw / 2)
  near(k.breakevenWinRate, 1 / 3)
})

s.test('kellyFraction：公平赔率边缘为零', () => {
  const even = kellyFraction(0.5, 1)
  assert.equal(even.edge, 0)
  assert.equal(even.raw, 0)
  assert.equal(even.half, 0)
  assert.equal(even.quarter, 0)
  assert.equal(even.breakevenWinRate, 0.5)
})

s.test('kellyFraction：p=0.7,b=1.5 的正边缘', () => {
  const k = kellyFraction(0.7, 1.5)
  near(k.edge, 0.75)
  near(k.raw, 0.5)
  near(k.half, 0.25)
  near(k.quarter, 0.125)
  near(k.breakevenWinRate, 0.4)
})

s.test('kellyFraction：负数/非法输入返回 null', () => {
  assert.equal(kellyFraction(0, 2), null) // p 必须 > 0
  assert.equal(kellyFraction(1, 2), null) // p 必须 < 1
  assert.equal(kellyFraction(-0.1, 2), null)
  assert.equal(kellyFraction(1.1, 2), null)
  assert.equal(kellyFraction(NaN, 2), null)
  assert.equal(kellyFraction(0.6, 0), null) // b 必须 > 0
  assert.equal(kellyFraction(0.6, -1), null)
  assert.equal(kellyFraction(0.6, Infinity), null) // b 必须有限
  assert.equal(kellyFraction(0.6, NaN), null)
  assert.equal(kellyFraction(0.6), null)
  assert.equal(kellyFraction(), null)
})

s.test('kellyFraction：字符串输入被 Number 强制转换', () => {
  const k = kellyFraction('0.5', '1')
  assert.equal(k.p, 0.5)
  assert.equal(k.b, 1)
  assert.equal(k.edge, 0)
})

s.test('sizingCheck：合法输入的正常路径（仓位偏小）', () => {
  const r = sizingCheck({ equity: 100_000, notional: 5000, confidence: 0.6, rewardRisk: 2 })
  assert.equal(r.ok, true)
  near(r.recommendedFraction, 0.2) // raw 0.4 * fraction 0.5
  near(r.suggestedNotional, 20_000)
  assert.equal(r.orderNotional, 5000)
  near(r.ratio, 0.25)
  near(r.maxLossAtStop, 400) // 5000 * 8%
  assert.equal(r.verdict, 'undersized')
  assert.equal(r.caveat.includes('不构成收益承诺'), true)
})

s.test('sizingCheck：ratio 在 [0.5,1.5] 内为 aligned', () => {
  const aligned = sizingCheck({ equity: 100_000, notional: 20_000, confidence: 0.6, rewardRisk: 2 })
  assert.equal(aligned.verdict, 'aligned')
  near(aligned.ratio, 1)
  const edgeUpper = sizingCheck({ equity: 100_000, notional: 30_000, confidence: 0.6, rewardRisk: 2 })
  near(edgeUpper.ratio, 1.5)
  assert.equal(edgeUpper.verdict, 'aligned') // 恰好 1.5 不算超
})

s.test('sizingCheck：仓位过大为 oversized', () => {
  const r = sizingCheck({ equity: 100_000, notional: 50_000, confidence: 0.6, rewardRisk: 2 })
  near(r.ratio, 2.5)
  assert.equal(r.verdict, 'oversized')
  near(r.maxLossAtStop, 4000)
})

s.test('sizingCheck：equity 未知/非法时不给金额，判 unknown-equity', () => {
  for (const equity of [null, undefined, 0, -1000, NaN, 'abc']) {
    const r = sizingCheck({ equity, notional: 5000, confidence: 0.6, rewardRisk: 2 })
    assert.equal(r.ok, true)
    assert.equal(r.suggestedNotional, null, `equity=${String(equity)}`)
    assert.equal(r.ratio, null)
    assert.equal(r.verdict, 'unknown-equity')
    near(r.maxLossAtStop, 400) // 金额缺失也能算止损额
  }
  const r = sizingCheck({ notional: 5000, confidence: 0.6, rewardRisk: 2 })
  assert.equal(r.verdict, 'unknown-equity')
})

s.test('sizingCheck：负边缘 → 推荐 0，判 negative-edge', () => {
  const r = sizingCheck({ equity: 100_000, notional: 50_000, confidence: 0.3, rewardRisk: 1 })
  near(r.edge, -0.4)
  assert.equal(r.recommendedFraction, 0)
  assert.equal(r.suggestedNotional, 0)
  assert.equal(r.ratio, null) // suggestedNotional 为 0 时不计算 ratio
  assert.equal(r.verdict, 'negative-edge')
  near(r.maxLossAtStop, 4000)
})

s.test('sizingCheck：非法输入返回 BAD_SIZING_INPUT', () => {
  assert.deepEqual(sizingCheck(), { ok: false, code: 'BAD_SIZING_INPUT' })
  assert.deepEqual(sizingCheck({}), { ok: false, code: 'BAD_SIZING_INPUT' })
  assert.deepEqual(sizingCheck({ confidence: 0.6 }), { ok: false, code: 'BAD_SIZING_INPUT' }) // 缺 rewardRisk
  assert.deepEqual(sizingCheck({ confidence: 0, rewardRisk: 2 }), { ok: false, code: 'BAD_SIZING_INPUT' })
  assert.deepEqual(sizingCheck({ confidence: 1, rewardRisk: 2 }), { ok: false, code: 'BAD_SIZING_INPUT' })
  assert.deepEqual(sizingCheck({ confidence: 0.6, rewardRisk: 0 }), { ok: false, code: 'BAD_SIZING_INPUT' })
})

s.test('sizingCheck：fraction 与 maxFraction 的夹取', () => {
  // fraction 0.2 → 0.4 * 0.2 = 0.08。
  const small = sizingCheck({ equity: 100_000, notional: 1000, confidence: 0.6, rewardRisk: 2, fraction: 0.2 })
  near(small.recommendedFraction, 0.08)
  near(small.suggestedNotional, 8000)
  // maxFraction 0.1 封顶。
  const capped = sizingCheck({ equity: 100_000, notional: 1000, confidence: 0.6, rewardRisk: 2, maxFraction: 0.1 })
  near(capped.recommendedFraction, 0.1)
  near(capped.suggestedNotional, 10_000)
  // fraction 2 夹到 1：0.4*1 = 0.4，再被 maxFraction 0.25 封顶。
  const big = sizingCheck({ equity: 100_000, notional: 1000, confidence: 0.6, rewardRisk: 2, fraction: 2 })
  near(big.recommendedFraction, 0.25)
  // maxFraction 2 夹到 1，但仍然按 0.2 的推荐值。
  const loose = sizingCheck({ equity: 100_000, notional: 1000, confidence: 0.6, rewardRisk: 2, maxFraction: 2 })
  near(loose.recommendedFraction, 0.2)
  // 显式 fraction=0 表示"不要建仓"，不再被 `|| 0.5` 顶回默认值。
  const zeroFraction = sizingCheck({ equity: 100_000, notional: 1000, confidence: 0.6, rewardRisk: 2, fraction: 0 })
  near(zeroFraction.recommendedFraction, 0)
  // maxFraction=0 同理：允许表达"这一笔完全不加"。
  const zeroCap = sizingCheck({ equity: 100_000, notional: 1000, confidence: 0.6, rewardRisk: 2, maxFraction: 0 })
  near(zeroCap.recommendedFraction, 0)
})

s.test('sizingCheck：停止百分比为 0/负/非法时 maxLossAtStop 为 null', () => {
  for (const stopPct of [0, -0.08, NaN, 'abc']) {
    const r = sizingCheck({ equity: 100_000, notional: 5000, confidence: 0.6, rewardRisk: 2, stopPct })
    assert.equal(r.maxLossAtStop, null, `stopPct=${String(stopPct)}`)
  }
  // notional 不可解析时 maxLossAtStop 为 null（曾是 NaN，一路传进风险判断）。
  const nanNotional = sizingCheck({ equity: 100_000, notional: NaN, confidence: 0.6, rewardRisk: 2 })
  assert.equal(nanNotional.maxLossAtStop, null)
  assert.equal(nanNotional.verdict, 'unknown-equity') // ratio 为 null，落到 unknown-equity
})

s.test('riskBudgetShares：按 1% 权益风险计算整手股数', () => {
  const r = riskBudgetShares({ equity: 100_000, riskPct: 0.01, entry: 100, stopPct: 0.08, lot: 100 })
  assert.deepEqual(r, { budget: 1000, perShare: 8, shares: 100, actualRisk: 800 })
})

s.test('riskBudgetShares：lot 缺省为 1，且不会小于 1', () => {
  const one = riskBudgetShares({ equity: 100_000, riskPct: 0.01, entry: 100, stopPct: 0.08 })
  assert.deepEqual(one, { budget: 1000, perShare: 8, shares: 125, actualRisk: 1000 })
  for (const lot of [0, -100, NaN, 'abc']) {
    const r = riskBudgetShares({ equity: 100_000, riskPct: 0.01, entry: 100, stopPct: 0.08, lot })
    assert.equal(r.shares, 125, `lot=${String(lot)}`)
  }
})

s.test('riskBudgetShares：预算不足一手时为 0 股', () => {
  const r = riskBudgetShares({ equity: 1000, riskPct: 0.01, entry: 100, stopPct: 0.08, lot: 100 })
  assert.deepEqual(r, { budget: 10, perShare: 8, shares: 0, actualRisk: 0 })
  const floored = riskBudgetShares({ equity: 100_000, riskPct: 0.01, entry: 100, stopPct: 0.08, lot: 1000 })
  assert.equal(floored.shares, 0) // floor(1000/8/1000)=0
  assert.equal(floored.actualRisk, 0)
})

s.test('riskBudgetShares：非整手取整按 lot 向下取整', () => {
  const r = riskBudgetShares({ equity: 123_456, riskPct: 0.01, entry: 10, stopPct: 0.05, lot: 100 })
  near(r.budget, 1234.56)
  near(r.perShare, 0.5)
  assert.equal(r.shares, 2400) // floor(1234.56/0.5/100)*100 = 24*100
  near(r.actualRisk, 1200)
})

s.test('riskBudgetShares：非法入参返回 null', () => {
  assert.equal(riskBudgetShares(), null)
  assert.equal(riskBudgetShares({}), null)
  assert.equal(riskBudgetShares({ equity: 0, entry: 100 }), null)
  assert.equal(riskBudgetShares({ equity: -1, entry: 100 }), null)
  assert.equal(riskBudgetShares({ equity: 100_000, entry: 0 }), null)
  assert.equal(riskBudgetShares({ equity: 100_000, entry: -5 }), null)
  assert.equal(riskBudgetShares({ equity: 100_000, entry: 100, riskPct: 0 }), null)
  assert.equal(riskBudgetShares({ equity: 100_000, entry: 100, riskPct: -0.01 }), null)
  assert.equal(riskBudgetShares({ equity: 100_000, entry: 100, stopPct: 0 }), null)
  assert.equal(riskBudgetShares({ equity: 'abc', entry: 100 }), null)
})

await s.run()
