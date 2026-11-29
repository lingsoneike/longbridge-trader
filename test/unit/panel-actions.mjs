import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { actionNames, pickPanelAction } from '../../lib/panel-actions.js'

const s = suite('panel-actions')

const actions = {
  'pipeline-detail': () => 'detail',
  'order-cancel': () => 'cancel',
}

s.test('empty and refresh resolve to a snapshot refresh', () => {
  assert.equal(pickPanelAction(actions, '').kind, 'refresh')
  assert.equal(pickPanelAction(actions, undefined).kind, 'refresh')
  assert.equal(pickPanelAction(actions, '  REFRESH ').kind, 'refresh')
})

s.test('a known action returns its handler', () => {
  const picked = pickPanelAction(actions, 'PIPELINE-DETAIL')
  assert.equal(picked.kind, 'run')
  assert.equal(picked.handler, actions['pipeline-detail'])
})

s.test('prototype keys are not actions', () => {
  for (const name of ['toString', 'constructor', '__proto__', 'hasOwnProperty']) {
    const picked = pickPanelAction(actions, name)
    assert.equal(picked.kind, 'error', name)
    assert.equal(picked.error.code, 'BAD_ACTION')
  }
})

s.test('the BAD_ACTION message lists refresh first and every action', () => {
  const { error } = pickPanelAction(actions, 'nope')
  assert.equal(error.status, 400)
  assert.equal(error.message, 'action 只能是 refresh / pipeline-detail / order-cancel。')
  assert.deepEqual(actionNames(actions), ['refresh', 'pipeline-detail', 'order-cancel'])
})

await s.run()
