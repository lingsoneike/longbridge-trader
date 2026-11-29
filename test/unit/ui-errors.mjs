// White-box tests for lib/ui-errors.js: the HTTP error shape and human-only gate.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { humanOnly, uiError } from '../../lib/ui-errors.js'

const s = suite('ui-errors')

s.test('uiError carries status, code and message as an Error', () => {
  const error = uiError(400, 'BAD_MODE', 'mode 不对')
  assert.ok(error instanceof Error)
  assert.equal(error.message, 'mode 不对')
  assert.equal(error.status, 400)
  assert.equal(error.code, 'BAD_MODE')
})

s.test('uiError does not mutate or share prototypes across calls', () => {
  const first = uiError(404, 'A', 'a')
  const second = uiError(500, 'B', 'b')
  assert.equal(first.status, 404)
  assert.equal(second.status, 500)
  assert.notEqual(first, second)
})

s.test('humanOnly throws a 403 HUMAN_ONLY error and never returns', () => {
  assert.throws(() => humanOnly(), (error) => {
    assert.equal(error.status, 403)
    assert.equal(error.code, 'HUMAN_ONLY')
    assert.match(error.message, /只能由人在面板中完成/)
    return true
  })
})

await s.run()
