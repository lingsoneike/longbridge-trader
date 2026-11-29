import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { computeProposalSizing } from '../../lib/proposal-sizing.js'

const s = suite('proposal-sizing')

const base = {
  resolved: { ok: true, effective: 0.72, cap: 0.8 },
  agg: { cap: 0.9 },
  args: { confidence: 0.72 },
  order: { notional: 12000 },
  snapshot: { lastDone: 400 },
  settings: { takeProfitPct: 0.2, stopLossPct: -0.08 },
  allowance: { view: { equity: { HKD: 80000 } } },
  currency: 'HKD',
  mode: 'paper',
  num: (v) => Number(v),
  proposalTradePlan: () => ({ rewardRisk: 2.5, riskPct: 0.08 }),
  sizingCheck: (opts) => ({ ok: true, opts }),
}

s.test('paper sizing reads the pool equity and passes the plan through', () => {
  const got = computeProposalSizing(base)
  assert.equal(got.effectiveConfidence, 0.72)
  assert.equal(got.effectiveCap, 0.8)
  assert.equal(got.sizingEquity, 80000)
  assert.equal(got.sizing.opts.equity, 80000)
  assert.equal(got.sizing.opts.notional, 12000)
  assert.equal(got.sizing.opts.rewardRisk, 2.5)
})

s.test('live sizing never invents an account value', () => {
  const got = computeProposalSizing({ ...base, mode: 'live' })
  assert.equal(got.sizingEquity, null)
  assert.equal(got.sizing.opts.equity, null)
})

s.test('a rejected confidence falls back to what the caller claimed', () => {
  const got = computeProposalSizing({
    ...base,
    resolved: { ok: false, effective: null, code: 'CONFIDENCE_UNSUPPORTED' },
    args: { confidence: 0.55 },
  })
  assert.equal(got.effectiveConfidence, 0.55)
  assert.equal(got.effectiveCap, 0.9)
})

await s.run()
