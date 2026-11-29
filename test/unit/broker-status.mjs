// White-box tests for lib/broker-status.js: a missing SDK degrades to the raw
// value instead of breaking an order list.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { brokerStatusName } from '../../lib/broker-status.js'

const s = suite('broker-status')

s.test('always returns a string', () => {
  assert.equal(typeof brokerStatusName(3), 'string')
})

s.test('null and undefined become an empty string', () => {
  assert.equal(brokerStatusName(null), '')
  assert.equal(brokerStatusName(undefined), '')
})

s.test('an unloaded SDK does not throw', () => {
  assert.doesNotThrow(() => brokerStatusName('New'))
  assert.ok(brokerStatusName('New').length > 0)
})

s.test('a failing SDK loader falls back to the raw value', () => {
  const boom = () => { throw new Error('sdk missing') }
  assert.equal(brokerStatusName(5, boom), '5')
  assert.equal(brokerStatusName(null, boom), '')
  assert.equal(brokerStatusName(undefined, boom), '')
})

await s.run()
