import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { execDynamicRefusal } from '../../lib/exec-dynamic.js'

const s = suite('exec-dynamic')

s.test('a protection lock refuses a new entry but not an exit', () => {
  const locks = [{ code: 'STOPLOSS_GUARD', reason: '连续 3 笔止损' }]
  const refused = execDynamicRefusal({ locks, lockReason: (lock) => lock.reason })
  assert.equal(refused.code, 'PROTECTION_ACTIVE')
  assert.match(refused.message, /连续 3 笔止损/)
  assert.equal(execDynamicRefusal({ locks, riskReducing: true }), null)
})

s.test('an unfinished reconcile refuses a new entry', () => {
  const unchecked = execDynamicRefusal({ reconcileChecked: false })
  assert.equal(unchecked.code, 'RECONCILE_PENDING')
  assert.match(unchecked.message, /还没有完成一次对账/)
  // Closing does not depend on knowing the rest of the book.
  assert.equal(execDynamicRefusal({ reconcileChecked: false, riskReducing: true }), null)
})

s.test('unknown intents above the threshold refuse, at the threshold pass', () => {
  assert.equal(execDynamicRefusal({ reconcileUnknown: 2, reconcileThreshold: 2 }), null)
  const refused = execDynamicRefusal({ reconcileUnknown: 3, reconcileThreshold: 2 })
  assert.equal(refused.code, 'RECONCILE_PENDING')
  assert.match(refused.message, /3 笔意图/)
})

s.test('a clear book passes with no message', () => {
  assert.equal(execDynamicRefusal({ locks: [], reconcileUnknown: 0, reconcileThreshold: 0 }), null)
  assert.equal(execDynamicRefusal(), null)
})

await s.run()
