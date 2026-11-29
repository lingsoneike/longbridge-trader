import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { buildBrokerRemark, liveIntentMarker } from '../../lib/broker-remark.js'

const s = suite('broker-remark')

s.test('marker comes from the ticket id, else the request id prefix', () => {
  assert.equal(liveIntentMarker('T1', 'abcdef123456'), 'lbt:T1')
  assert.equal(liveIntentMarker(null, 'abcdef123456'), 'lbt:abcdef12')
})

s.test('a short remark is kept before the marker', () => {
  assert.equal(buildBrokerRemark('algo', 'lbt:T1'), 'algo lbt:T1')
})

s.test('a long remark is truncated but the marker stays', () => {
  const text = buildBrokerRemark('x'.repeat(200), 'lbt:T1')
  assert.equal(text.length, 64)
  assert.ok(text.endsWith(' lbt:T1'))
})

s.test('no remark still yields the marker, and nothing yields dsh', () => {
  assert.equal(buildBrokerRemark('', 'lbt:T1'), 'lbt:T1')
  assert.equal(buildBrokerRemark(null, ''), 'dsh')
})

s.test('a marker longer than max is clipped instead of overflowing', () => {
  const text = buildBrokerRemark('algo', 'lbt:' + 'Z'.repeat(80), 20)
  assert.equal(text.length, 20)
  assert.ok(text.startsWith('lbt:'))
})

await s.run()
