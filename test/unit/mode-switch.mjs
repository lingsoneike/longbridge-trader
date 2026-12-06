import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { modeOptionsFor, modeSwitchRefusal } from '../../lib/mode-switch.js'

const s = suite('mode-switch')

s.test('paper and broker-paper with a paper token pass', () => {
  assert.equal(modeSwitchRefusal({ next: 'paper' }), null)
  assert.equal(modeSwitchRefusal({ next: 'broker-paper', paperTokenKind: 'paper' }), null)
})

s.test('broker-paper requires a paper token', () => {
  assert.equal(modeSwitchRefusal({ next: 'broker-paper' }).code, 'PAPER_TOKEN_REQUIRED')
  assert.equal(
    modeSwitchRefusal({ next: 'broker-paper', paperTokenKind: 'live' }).code,
    'PAPER_TOKEN_REQUIRED',
  )
})

s.test('live demands the typed confirmation before anything else', () => {
  const noConfirm = modeSwitchRefusal({ next: 'live', liveReady: false })
  assert.equal(noConfirm.status, 400)
  assert.equal(noConfirm.code, 'CONFIRM_REQUIRED')
  assert.equal(modeSwitchRefusal({ next: 'live', confirm: 'live' }).code, 'CONFIRM_REQUIRED')
})

s.test('live refuses when no channel is configured', () => {
  const refusal = modeSwitchRefusal({ next: 'live', confirm: 'LIVE', liveReady: false })
  assert.equal(refusal.status, 409)
  assert.equal(refusal.code, 'LIVE_NOT_READY')
})

s.test('a paper token cannot open the live channel', () => {
  const refusal = modeSwitchRefusal({
    next: 'live',
    confirm: 'LIVE',
    liveReady: true,
    audienceKind: 'paper',
  })
  assert.equal(refusal.code, 'PAPER_TOKEN')
  assert.match(refusal.message, /lb_papertrading/)
})

s.test('an aborted request wins over token checks', () => {
  const refusal = modeSwitchRefusal({ next: 'live', aborted: true })
  assert.equal(refusal.status, 499)
  assert.equal(refusal.code, 'CANCELLED')
})

s.test('paperOnly prevents either broker mode even with otherwise valid credentials', () => {
  const paperOnly = { paperOnly: true, liveReady: true, paperTokenKind: 'paper', audienceKind: 'live' }
  assert.deepEqual(modeOptionsFor(paperOnly).map(r => [r.mode, r.allowed, r.code]), [
    ['paper', true, undefined], ['broker-paper', false, 'PAPER_ONLY'], ['live', false, 'PAPER_ONLY'],
  ])
  assert.equal(modeSwitchRefusal({ ...paperOnly, next: 'broker-paper' }).code, 'PAPER_ONLY')
  assert.equal(modeSwitchRefusal({ ...paperOnly, next: 'live', confirm: 'LIVE' }).code, 'PAPER_ONLY')
})

s.test('availability reports the same prerequisite as a confirmed transition', () => {
  const options = modeOptionsFor({ liveReady: false })
  for (const option of options.filter(r => !r.allowed)) {
    const refusal = modeSwitchRefusal({ liveReady: false, next: option.mode, confirm: 'LIVE' })
    assert.equal(option.code, refusal.code)
    assert.equal(option.reason, refusal.message)
  }
})

await s.run()
