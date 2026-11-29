// T5.9: one decision, every reason. A rejected proposal must not hide gate 2
// behind gate 1; an approval must still carry the checks that passed.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { describePreTrade, preTradeCheck, preTradeMessage } from '../../lib/pre-trade.js'

const s = suite('pre-trade')

s.test('collects every failing check instead of the first one', () => {
  const decision = preTradeCheck([
    { name: 'directive', ok: false, code: 'MAX_POSITIONS', reason: '仓位已满' },
    { name: 'exposure', ok: false, code: 'EXPOSURE_OVER_BUDGET', reason: '预算不够' },
    { name: 'protection', ok: false, code: 'PROTECTION_ACTIVE', reason: '止损锁开启' },
    { name: 'quote-freshness', ok: true },
  ])
  assert.equal(decision.allow, false)
  assert.equal(decision.code, 'MAX_POSITIONS')
  assert.equal(decision.reasons.length, 3)
  const message = preTradeMessage(decision)
  assert.match(message, /^\[MAX_POSITIONS\] 仓位已满/)
  assert.match(message, /其它同时不满足：/)
  assert.match(message, /\[EXPOSURE_OVER_BUDGET\] 预算不够/)
  assert.match(message, /\[PROTECTION_ACTIVE\] 止损锁开启/)
})

s.test('an allowed decision keeps the passing checks for the audit trail', () => {
  const decision = preTradeCheck(
    [
      { name: 'directive', ok: true },
      { name: 'quote-freshness', ok: true },
    ],
    { warnings: ['快照来自公开行情'] },
  )
  assert.equal(decision.allow, true)
  assert.equal(decision.reasons.length, 0)
  assert.equal(decision.checks.length, 2)
  assert.equal(decision.warnings.length, 1)
  assert.equal(describePreTrade(decision), '全部 2 项通过')
})

s.test('a malformed check is treated as a refusal, never a pass', () => {
  const decision = preTradeCheck([null, {}, { name: 'x', ok: 'yes' }])
  assert.equal(decision.allow, false)
  assert.equal(decision.reasons.length, 2)
  assert.match(decision.reasons[0], /\[PRETRADE_REJECTED\]/)
})

await s.run()
