import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { commitMode } from '../../lib/mode-commit.js'

const s = suite('mode-commit')

s.test('a successful write makes the new mode durable', () => {
  const persisted = { mode: 'paper' }
  const result = commitMode({ persisted, next: 'live', from: 'paper', persistState: () => true })
  assert.equal(result.ok, true)
  assert.equal(persisted.mode, 'live')
})

s.test('a failed write restores the previous mode and explains why', () => {
  const persisted = { mode: 'paper' }
  const result = commitMode({ persisted, next: 'live', from: 'paper', persistState: () => false })
  assert.equal(result.ok, false)
  assert.equal(persisted.mode, 'paper')
  assert.equal(result.error.status, 500)
  assert.equal(result.error.code, 'PERSIST_FAILED')
  assert.match(result.error.message, /已保持原模式/)
})

s.test('the returned error is plain data, not an Error instance', () => {
  const persisted = { mode: 'paper' }
  const result = commitMode({ persisted, next: 'live', from: 'paper', persistState: () => false })
  assert.equal(result.error instanceof Error, false)
  assert.deepEqual(Object.keys(result.error).sort(), ['code', 'message', 'status'])
})

await s.run()
