// White-box tests for lib/mode.js: the three-state trading machine. The state
// table decides which limits apply to a venue, so a wrong flag is a risk bug.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { MODE_STATES, STATE, canSwitch, isBrokerMode, limitsEnforced, modeState, transition } from '../../lib/mode.js'

const s = suite('mode')

s.test('STATE exposes the three exact modes and is frozen', () => {
  assert.deepEqual(STATE, { PAPER: 'paper', BROKER_PAPER: 'broker-paper', LIVE: 'live' })
  assert.equal(Object.isFrozen(STATE), true)
})

s.test('modeState resolves each known mode to its capability row', () => {
  assert.equal(modeState('paper').id, 'paper')
  assert.equal(modeState('paper').label, '插件模拟盘')
  assert.equal(modeState('broker-paper').label, '长桥模拟盘')
  assert.equal(modeState('live').label, '实盘')
  assert.equal(modeState('paper').live, false)
  assert.equal(modeState('broker-paper').live, false)
  assert.equal(modeState('live').live, true)
})

s.test('modeState fails closed onto the local paper ledger', () => {
  for (const invalid of ['LIVE', 'Live', 'debug', 'broker_paper', '', null, undefined, 42, {}]) {
    assert.equal(modeState(invalid).id, 'paper', `mode ${String(invalid)} must fall back to paper`)
  }
})

s.test('isBrokerMode is true only for broker-backed states', () => {
  assert.equal(isBrokerMode(modeState('paper')), false)
  assert.equal(isBrokerMode(modeState('broker-paper')), true)
  assert.equal(isBrokerMode(modeState('live')), true)
  assert.equal(isBrokerMode({}), false)
  assert.equal(isBrokerMode({ broker: 'yes' }), false)
})

s.test('limitsEnforced follows the limits flag, not the mode name', () => {
  assert.equal(limitsEnforced(modeState('paper')), true)
  assert.equal(limitsEnforced(modeState('broker-paper')), false)
  assert.equal(limitsEnforced(modeState('live')), true)
  assert.equal(limitsEnforced({}), false)
  assert.equal(limitsEnforced({ limits: 1 }), false)
})

s.test('canSwitch accepts the three modes and refuses every unknown target', () => {
  for (const next of ['paper', 'broker-paper', 'live']) {
    assert.deepEqual(canSwitch(modeState('paper'), next), { ok: true })
  }
  for (const next of ['LIVE', 'debug', 'real', '', null, undefined, 0]) {
    const refusal = canSwitch(modeState('paper'), next)
    assert.equal(refusal.ok, false)
    assert.equal(refusal.code, 'BAD_MODE')
    assert.equal(refusal.message, 'mode 只能是 paper、broker-paper 或 live。')
  }
})

s.test('transition reports changed:false for a no-op switch', () => {
  const current = modeState('broker-paper')
  const result = transition(current, 'broker-paper')
  assert.equal(result.ok, true)
  assert.equal(result.changed, false)
  assert.equal(result.state, current)
})

s.test('transition returns the next state for a real switch', () => {
  const fromPaper = transition(modeState('paper'), 'live')
  assert.equal(fromPaper.ok, true)
  assert.equal(fromPaper.changed, true)
  assert.equal(fromPaper.state.id, STATE.LIVE)
  const fromLive = transition(modeState('live'), 'paper')
  assert.equal(fromLive.changed, true)
  assert.equal(fromLive.state.id, STATE.PAPER)
})

s.test('transition propagates a refusal and does not mutate the current state', () => {
  const current = modeState('paper')
  const result = transition(current, 'sandbox')
  assert.equal(result.ok, false)
  assert.equal(result.code, 'BAD_MODE')
  assert.equal(result.state, undefined)
  assert.equal(current.id, 'paper')
})

s.test('MODE_STATES is the frozen table and its rows are frozen too', () => {
  assert.equal(MODE_STATES[STATE.LIVE], modeState('live'))
  assert.equal(MODE_STATES[STATE.PAPER].mode, 'paper')
  assert.equal(Object.isFrozen(MODE_STATES), true)
  assert.equal(Object.isFrozen(MODE_STATES[STATE.BROKER_PAPER]), true)
})

await s.run()
