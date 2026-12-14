import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { initialReconcileGate, advanceReconcileGate } from '../../lib/reconcile-gate.js'

const s = suite('reconcile-gate')

s.test('a fresh gate is unchecked and revision 0', () => {
  const gate = initialReconcileGate('boot-a')
  assert.equal(gate.checked, false)
  assert.equal(gate.revision, 0)
  assert.equal(gate.bootId, 'boot-a')
  assert.equal(gate.lastError, null)
})

s.test('a successful run bumps the revision and records its source', () => {
  const one = advanceReconcileGate(initialReconcileGate('b'), {
    checked: true,
    unknown: 2,
    at: 1000,
    source: 'watchdog',
    reason: 'watchdog',
    attemptedAt: 1001,
  })
  assert.equal(one.checked, true)
  assert.equal(one.revision, 1)
  assert.equal(one.unknown, 2)
  assert.equal(one.source, 'watchdog')
  assert.equal(one.lastError, null)
  const two = advanceReconcileGate(one, { checked: true, unknown: 0, at: 2000, source: 'startup', attemptedAt: 2001 })
  assert.equal(two.revision, 2)
  assert.equal(two.unknown, 0)
})

s.test('a failed attempt records the error but keeps the last good result', () => {
  const good = advanceReconcileGate(initialReconcileGate('b'), { checked: true, unknown: 1, at: 1000, source: 'startup' })
  const bad = advanceReconcileGate(good, { error: '读不到券商委托：timeout', source: 'watchdog', attemptedAt: 2000 })
  assert.equal(bad.checked, true)
  assert.equal(bad.revision, good.revision)
  assert.equal(bad.unknown, 1)
  assert.equal(bad.at, 1000)
  assert.equal(bad.lastAttemptAt, 2000)
  assert.match(bad.lastError, /timeout/)
})

s.test('the same patch applied twice is still two distinct completed runs', () => {
  const base = advanceReconcileGate(initialReconcileGate('b'), { checked: true, unknown: 0, at: 1 })
  const again = advanceReconcileGate(base, { checked: true, unknown: 0, at: 2 })
  assert.equal(again.revision, base.revision + 1)
})

await s.run()
