import assert from 'node:assert/strict'
import { join } from 'node:path'
import { suite } from './_harness.mjs'
import { openBrokerPaperDelegation } from '../../lib/team/broker-paper-delegation.js'

const s = suite('paper-operator-delegation')
const NOW = Date.parse('2026-12-02T14:00:00+08:00')
const accepted = (req, orderId = 'SIM-1') => ({
  authoritative: true, state: 'accepted', dispatchId: req.dispatchId, accountRef: req.accountRef, orderId,
})
function setup({ send = req => accepted(req), lookup = () => null, overrides, timeoutMs } = {}) {
  let time = NOW
  const file = join(s.dir(), 'broker-paper-sandbox.sqlite')
  const actor = {}, scopeMap = new WeakMap(), calls = []
  const policy = { pipeline: 'PL000005', team: 'CR000004', accountRef: 'sandbox-account', runId: 'test-round',
    traderId: 'sandbox-agent', scopeRevision: 'policy-revision-1', symbols: ['2801.HK'], sides: ['buy'],
    maxOrderCents: 3000, maxTotalCents: 4500, maxOrders: 2, expiresAt: NOW + 60_000, ...overrides }
  const open = () => openBrokerPaperDelegation(file, { now: () => time, resolveActor: obj => scopeMap.get(obj),
    dispatchPaper: req => { calls.push(req); return send(req) }, lookupOutcome: lookup, timeoutMs })
  const api = open()
  const activate = (db = api) => {
    const scope = { ...policy, role: 'trader', venue: 'broker-paper', currency: 'HKD', paperOnly: true, active: true, grantId: db.approve(policy).id }
    scopeMap.set(actor, scope)
    return scope
  }
  return { api, calls, actor, policy, activate, open, advance: ms => { time += ms } }
}
const order = (patch = {}) => ({ requestId: 'fixture-order-01', symbol: '2801.HK', side: 'buy', orderType: 'LO', quantity: 1, priceMills: 20_005, ...patch })

s.test('fails closed without a trusted host or active grant; cloned identities and scope drift are denied', async () => {
  assert.throws(() => openBrokerPaperDelegation(':memory:'), { code: 'DELEGATION_UNAVAILABLE' })
  const f = setup()
  try {
    await assert.rejects(f.api.submit(f.actor, order()), { code: 'DELEGATION_INACTIVE' })
    const scope = f.activate()
    await assert.rejects(f.api.submit({ ...scope }, order()), { code: 'DELEGATION_IDENTITY' })
    for (const [key, value] of Object.entries({ role: 'researcher', venue: 'live', active: false, paperOnly: false, pipeline: 'PL000006',
      team: 'CR000005', accountRef: 'wrong-account', traderId: 'other-trader', runId: 'another-run', grantId: 'wrong-grant', scopeRevision: 'updated-policy' })) {
      const original = scope[key]; scope[key] = value
      await assert.rejects(f.api.submit(f.actor, order()), { code: 'DELEGATION_IDENTITY' })
      scope[key] = original
    }
    scope.symbols = []
    await assert.rejects(f.api.submit(f.actor, order()), { code: 'DELEGATION_ORDER_SCOPE' })
    assert.deepEqual(f.calls, [])
  } finally { f.api.close() }
})

s.test('only scoped day limit orders, with strict amount, side, expiry and quota checks', async () => {
  const f = setup()
  try {
    assert.throws(() => f.api.approve({ ...f.policy, expiresAt: NOW + 9 * 3_600_000 }), { code: 'DELEGATION_POLICY' })
    f.activate()
    for (const patch of [{ orderType: 'MO' }, { symbol: '700.HK' }, { side: 'sell' }, { venue: 'live' }, { timeInForce: 'GTC' }, { quantity: 1.5 }]) {
      await assert.rejects(f.api.submit(f.actor, order(patch)), { code: 'DELEGATION_ORDER_SCOPE' })
    }
    await assert.rejects(f.api.submit(f.actor, order({ priceMills: 30001 })), { code: 'DELEGATION_LIMIT' })
    const first = await f.api.submit(f.actor, order())
    assert.deepEqual(Object.keys(first).sort(), ['dispatchId','orderId','state'])
    assert.equal(first.state, 'accepted')
    assert.deepEqual(await f.api.submit(f.actor, order()), first)
    await assert.rejects(f.api.submit(f.actor, order({ priceMills: 20_006 })), { code: 'DELEGATION_CONFLICT' })
    // A rounded-up 2001c order leaves 2499c; a 2500c order must not pass.
    await assert.rejects(f.api.submit(f.actor, order({ requestId: 'fixture-order-02', priceMills: 25_000 })), { code: 'DELEGATION_LIMIT' })
    await f.api.submit(f.actor, order({ requestId: 'fixture-order-02', priceMills: 24_990 }))
    await assert.rejects(f.api.submit(f.actor, order({ requestId: 'fixture-order-03', priceMills: 10 })), { code: 'DELEGATION_LIMIT' })
    f.advance(60_000)
    await assert.rejects(f.api.submit(f.actor, order({ requestId: 'fixture-order-04' })), { code: 'DELEGATION_EXPIRED' })
    assert.deepEqual(f.calls.map(row => [row.venue, row.timeInForce, row.symbol]), [['broker-paper','day','2801.HK'], ['broker-paper','day','2801.HK']])
  } finally { f.api.close() }
})

s.test('one concurrent dispatch, immediate revocation, and no automatic resubmission', async () => {
  let release
  const wait = new Promise(resolve => { release = resolve })
  const f = setup({ send: async req => { await wait; return accepted(req) } })
  try {
    f.activate()
    const submitted = f.api.submit(f.actor, order())
    const duplicate = await f.api.submit(f.actor, order())
    assert.equal(duplicate.state, 'pending')
    assert.equal(f.calls.length, 1)
    assert.deepEqual(f.api.pending(), [duplicate])
    const restarted = f.open()
    try {
      assert.deepEqual(restarted.pending(), [duplicate])
      assert.throws(() => f.activate(restarted), { code: 'DELEGATION_RECONCILE' })
    } finally { restarted.close() }
    assert.equal(f.api.revoke(), true)
    await assert.rejects(f.api.submit(f.actor, order({ requestId: 'fixture-order-02' })), { code: 'DELEGATION_INACTIVE' })
    assert.throws(() => f.activate(), { code: 'DELEGATION_RECONCILE' })
    release()
    assert.equal((await submitted).dispatchId, duplicate.dispatchId)
    assert.deepEqual(f.api.pending(), [])
    f.activate()
    await assert.rejects(f.api.submit(f.actor, order()), { code: 'DELEGATION_CONFLICT' })
    assert.equal(f.calls.length, 1)
  } finally { release(); f.api.close() }
})

s.test('unknown results survive reopen, block new grants and require matching authoritative proof', async () => {
  let proof = req => ({ ...accepted(req), accountRef: 'wrong-account' })
  const f = setup({ send: () => { throw new Error('network lost after dispatch: never surfaced') }, lookup: req => proof(req) })
  let first
  try {
    f.activate()
    first = await f.api.submit(f.actor, order())
    assert.equal(first.state, 'unknown')
    assert.deepEqual(await f.api.submit(f.actor, order()), first)
    await assert.rejects(f.api.submit(f.actor, order({ requestId: 'fixture-order-02' })), { code: 'DELEGATION_RECONCILE' })
  } finally { f.api.close() }
  const next = f.open()
  try {
    assert.deepEqual(next.pending(), [first])
    await assert.rejects(next.submit(f.actor, order()), { code: 'DELEGATION_INACTIVE' })
    assert.throws(() => f.activate(next), { code: 'DELEGATION_RECONCILE' })
    assert.deepEqual(await next.reconcile(first.dispatchId), first)
    proof = () => ({ state: 'not-found' })
    assert.deepEqual(await next.reconcile(first.dispatchId), first)
    proof = req => accepted(req, 'SIM-RECOVERED')
    assert.deepEqual(await next.reconcile(first.dispatchId), { ...first, orderId: 'SIM-RECOVERED', state: 'accepted' })
    assert.deepEqual(next.pending(), [])
    f.activate(next)
    await assert.rejects(next.submit(f.actor, order()), { code: 'DELEGATION_CONFLICT' })
    assert.equal(f.calls.length, 1)
  } finally { next.close() }
})

s.test('late transport success after timeout does not unlock orders until independently reconciled', async () => {
  let release
  const wait = new Promise(resolve => { release = resolve })
  let observed = false
  const f = setup({ timeoutMs: 10, send: async req => { await wait; observed = true; return accepted(req) },
    lookup: req => observed ? accepted(req) : { state: 'not-found' } })
  try {
    f.activate()
    const receipt = await f.api.submit(f.actor, order())
    assert.equal(receipt.state, 'unknown')
    assert.deepEqual(await f.api.reconcile(receipt.dispatchId), receipt)
    release()
    await wait
    assert.deepEqual(f.api.pending(), [receipt])
    await assert.rejects(f.api.submit(f.actor, order({ requestId: 'fixture-order-02' })), { code: 'DELEGATION_RECONCILE' })
    assert.equal((await f.api.reconcile(receipt.dispatchId)).state, 'accepted')
    assert.equal(f.calls.length, 1)
  } finally { release(); f.api.close() }
})

await s.run()
