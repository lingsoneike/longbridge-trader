import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { classifySubmitError, isUnknownSubmitOutcome } from '../../lib/live-outcome.js'

const s = suite('live-outcome')
const boom = (patch = {}) => Object.assign(new Error('boom'), patch)

s.test('timeout is unknown even when the error says nothing else', () => {
  assert.equal(isUnknownSubmitOutcome(boom({ code: 'TIMEOUT' })), true)
})

s.test('explicit definitive:false is unknown, definitive:true is not', () => {
  assert.equal(isUnknownSubmitOutcome(boom({ definitive: false })), true)
  assert.equal(isUnknownSubmitOutcome(boom({ definitive: true })), false)
})

s.test('a bare network error becomes unknown and journals as unknown', () => {
  const error = boom({ code: 'ECONNRESET' })
  const outcome = classifySubmitError(error, { isNetworkError: () => true })
  assert.equal(error.definitive, false)
  assert.deepEqual(outcome, { unknown: true, state: 'unknown' })
})

s.test('a bare error after submit was sent is unknown, whatever its type', () => {
  const error = boom({ code: 'BAD_REQUEST' })
  const outcome = classifySubmitError(error, { isNetworkError: () => false })
  assert.equal(error.definitive, false)
  assert.deepEqual(outcome, { unknown: true, state: 'unknown' })
})

s.test('a bare error before the request was sent stays definitive', () => {
  const error = boom({ code: 'BAD_REQUEST' })
  const outcome = classifySubmitError(error, { isNetworkError: () => false, sent: false })
  assert.equal(error.definitive, true)
  assert.deepEqual(outcome, { unknown: false, state: 'rejected' })
})

s.test('an explicit definitive flag is never overwritten', () => {
  const error = boom({ definitive: true, code: 'ECONNRESET' })
  const outcome = classifySubmitError(error, { isNetworkError: () => true })
  assert.equal(error.definitive, true)
  assert.deepEqual(outcome, { unknown: false, state: 'rejected' })
})

await s.run()
