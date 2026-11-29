import { createProposalGate, staleQuoteMessage } from '../../lib/proposal-gate.js'
import { splitRefusal } from '../../lib/refusal.js'
import { lockReason } from '../../lib/protection-view.js'
import { suite } from './_harness.mjs'

const s = suite('proposal-gate')

const NOW = Date.parse('2026-11-29T12:00:00Z')

function makeGate(overrides = {}) {
  return createProposalGate({
    reconcileGateRefusal: ({ checked, unknown, threshold, mode }) => {
      if (!checked) return `[RECONCILE_PENDING] ${mode} 尚未对账`
      return unknown > threshold ? `[RECONCILE_PENDING] ${mode} 有 ${unknown} 笔未解决` : null
    },
    entryProtections: (symbol) =>
      symbol === '700.HK' ? [{ code: 'STOPLOSS_GUARD', status: 'OPEN', reason: '3 笔止损', until: NOW + 60000 }] : [],
    lockReason,
    splitRefusal,
    now: () => NOW,
    maxQuoteAgeMs: 60_000,
    ...overrides,
  })
}

const base = {
  fields: { symbol: '9988.HK', side: 'buy', quantity: 100 },
  riskReducing: false,
  directive: { ok: true },
  reconcileGate: { checked: true, unknown: 0 },
  gateMode: 'paper',
  snapshot: { at: NOW - 5_000, lastDone: 88.15 },
  reconcileThreshold: 0,
}

s.test('allows a clean proposal and reports a fresh quote', () => {
  const out = makeGate()(base)
  if (!out.decision.allow) throw new Error('should allow')
  if (out.locks.length !== 0) throw new Error('no locks expected')
  if (out.quoteAge !== 5_000) throw new Error(`quoteAge ${out.quoteAge}`)
})

s.test('collects directive, reconcile, protection and freshness together', () => {
  const out = makeGate()({
    ...base,
    fields: { symbol: '700.HK', side: 'buy', quantity: 100 },
    directive: { ok: false, code: 'FOCUS_MISMATCH', message: '不在重点列表' },
    reconcileGate: { checked: true, unknown: 2 },
    gateMode: 'live',
    snapshot: { at: NOW - 120_000 },
  })
  const failed = out.decision.checks.filter((check) => !check.ok).map((check) => check.code)
  for (const code of ['FOCUS_MISMATCH', 'RECONCILE_PENDING', 'PROTECTION_ACTIVE', 'QUOTE_STALE']) {
    if (!failed.includes(code)) throw new Error(`missing ${code} in ${failed}`)
  }
  if (out.decision.allow) throw new Error('multi-failure decision must not allow')
})

s.test('a closing order bypasses locks and the reconcile gate', () => {
  const out = makeGate()({
    ...base,
    riskReducing: true,
    fields: { symbol: '700.HK', side: 'sell', quantity: 100 },
    reconcileGate: { checked: true, unknown: 9 },
    gateMode: 'live',
    snapshot: { at: NOW - 5_000 },
  })
  if (out.gateRefusal !== null) throw new Error('close must ignore the reconcile gate')
  if (out.locks.length !== 0) throw new Error('close must ignore protection locks')
  if (!out.decision.allow) throw new Error('close should pass')
})

s.test('reconcileRefusal only applies to live venues for new risk', () => {
  const live = makeGate()({ ...base, gateMode: 'broker-paper', reconcileGate: { checked: true, unknown: 3 } })
  if (!live.gateRefusal?.startsWith('[RECONCILE_PENDING]')) throw new Error('broker-paper should gate')
  const paper = makeGate()({ ...base, gateMode: 'paper', reconcileGate: { checked: true, unknown: 3 } })
  if (paper.gateRefusal !== null) throw new Error('paper should not gate')
  const unchecked = makeGate()({ ...base, gateMode: 'live', reconcileGate: { checked: false, unknown: 0 } })
  if (!unchecked.gateRefusal) throw new Error('unchecked reconcile should gate')
})

s.test('an unparsable snapshot time is not stale, a numeric one is measured', () => {
  const missing = makeGate()({ ...base, snapshot: { lastDone: 88.15 } })
  if (missing.quoteAge !== null) throw new Error('missing at should be null')
  const numeric = makeGate()({ ...base, snapshot: { at: String(NOW - 1_000) } })
  if (numeric.quoteAge !== 1_000) throw new Error(`numeric at: ${numeric.quoteAge}`)
})

s.test('staleQuoteMessage formats seconds and passes null through', () => {
  if (staleQuoteMessage(null, 60_000) !== null) throw new Error('null age should be null')
  const text = staleQuoteMessage(125_000, 60_000)
  if (!text.includes('已经 125 秒') || !text.includes('maxQuoteAgeMs=60 秒')) throw new Error(`bad text: ${text}`)
})

await s.run()
