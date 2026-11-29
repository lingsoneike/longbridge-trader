// White-box tests for lib/persistence.js: the save-or-throw / snapshot-rollback
// helpers every panel mutation relies on. A write that reports success while the
// bytes never hit the disk is the failure this module exists to prevent.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { commitPanelState, restoreSnapshot, saveOrThrow, stateSnapshot } from '../../lib/persistence.js'

const s = suite('persistence')

s.test('saveOrThrow returns true for a truthy result', () => {
  assert.equal(saveOrThrow('state', true), true)
  assert.equal(saveOrThrow('state', 1), true)
  assert.equal(saveOrThrow('state', {}), true)
  assert.equal(saveOrThrow('state', 'ok'), true)
})

s.test('saveOrThrow throws PERSIST_FAILED for every falsy result', () => {
  for (const value of [false, 0, null, undefined, '']) {
    assert.throws(
      () => saveOrThrow('团队', value),
      (error) => {
        assert.ok(error instanceof Error)
        assert.match(error.message, /^\[PERSIST_FAILED\] 团队写不进磁盘/)
        assert.match(error.message, /内存里的改动重启后会丢失/)
        return true
      },
    )
  }
})

s.test('stateSnapshot deep-clones each object and keeps object identity', () => {
  const a = { x: 1, nested: { y: 2 }, list: [1, 2, 3] }
  const b = { ok: true }
  const snap = stateSnapshot(a, b)
  assert.equal(snap.length, 2)
  assert.equal(snap[0].object, a)
  assert.notEqual(snap[0].snapshot, a)
  assert.notEqual(snap[0].snapshot.nested, a.nested)
  assert.deepEqual(snap[0].snapshot, { x: 1, nested: { y: 2 }, list: [1, 2, 3] })
  assert.deepEqual(snap[1].snapshot, { ok: true })
})

s.test('restoreSnapshot rewinds mutations and drops keys added after the snapshot', () => {
  const target = { a: 1, nested: { b: 2 } }
  const snapshot = stateSnapshot(target)
  target.a = 99
  target.extra = 'added'
  target.nested.b = 7
  restoreSnapshot(snapshot)
  assert.deepEqual(target, { a: 1, nested: { b: 2 } })
  assert.equal(Object.hasOwn(target, 'extra'), false)
})

s.test('restoreSnapshot handles an empty list and several objects', () => {
  assert.doesNotThrow(() => restoreSnapshot([]))
  const one = { v: 1 }
  const two = { v: 2 }
  const snap = stateSnapshot(one, two)
  one.v = 10
  two.v = 20
  restoreSnapshot(snap)
  assert.equal(one.v, 1)
  assert.equal(two.v, 2)
})

s.test('commitPanelState leaves the object untouched when save succeeds', () => {
  const state = { count: 1 }
  const before = stateSnapshot(state)
  state.count = 2
  let called = 0
  assert.doesNotThrow(() =>
    commitPanelState('state', before, () => {
      called += 1
      return true
    }),
  )
  assert.equal(called, 1)
  assert.equal(state.count, 2)
})

s.test('commitPanelState rolls back when save() returns false', () => {
  const state = { count: 1, name: 'x' }
  const before = stateSnapshot(state)
  state.count = 2
  assert.throws(
    () => commitPanelState('pools', before, () => false),
    (error) => {
      assert.equal(
        error.message,
        '[PERSIST_FAILED] pools写不进磁盘：磁盘满/权限/文件被占用。内存里的改动重启后会丢失。',
      )
      return true
    },
  )
  assert.equal(state.count, 1)
  assert.equal(state.name, 'x')
})

s.test('commitPanelState rolls back and rethrows when save() throws', () => {
  const state = { count: 1 }
  const before = stateSnapshot(state)
  state.count = 42
  const boom = new Error('disk exploded')
  assert.throws(
    () => commitPanelState('crews', before, () => { throw boom }),
    (error) => error === boom,
  )
  assert.equal(state.count, 1)
})

await s.run()
