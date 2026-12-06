import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { openBrokerPaperDelegation } from '../../lib/team/broker-paper-delegation.js'
import { createBrokerPaperTransport } from '../../lib/team/broker-paper-transport.js'

const s = suite('broker-paper-transport')
const now = 1796198400000
const scope = { pipeline: 'PL000005', team: 'CR000004', accountRef: 'test-paper-account', runId: 'test-run-001', traderId: 'test-trader', scopeRevision: 'test-revision' }
const ready = { accountRef: scope.accountRef, venue: 'broker-paper', fresh: true, signedRiskChecksPassed: true,
  locks: [], reconcile: { checked: true, unknown: 0, unresolved: 0 } }
const input = { requestId: 'test-req-001', symbol: '2801.HK', side: 'buy', quantity: 100, priceMills: 20_700, orderType: 'LO' }
function fixture({ prepare = () => ready, reads = () => null, scopeCheck = () => true, send, timeoutMs } = {}) {
  const calls = [], handle = {}
  let actor
  const adapter = createBrokerPaperTransport({ async preparePaper(req, control) {
    const snapshot = await prepare(req, control)
    return snapshot ? { dispatchId: req.dispatchId, ...snapshot } : null
  }, assertPaperScope: scopeCheck, readPaperOrders: reads,
    commitPaper(req, control) {
      calls.push({ req, marker: control.marker })
      return send ? send(req, control) : { venue: 'broker-paper', accountRef: scope.accountRef, dispatchId: req.dispatchId, orderId: 'SIM-42' }
    } })
  const api = openBrokerPaperDelegation(':memory:', { ...adapter, now: () => now, timeoutMs, resolveActor: key => key === handle ? actor : null })
  const grant = api.approve({ ...scope, symbols: [input.symbol], sides: ['buy'], maxOrders: 1, maxOrderCents: 208_000, maxTotalCents: 208_000, expiresAt: now + 120_000 })
  actor = { ...scope, grantId: grant.id, symbols: [input.symbol], role: 'trader', active: true, paperOnly: true, currency: 'HKD', venue: 'broker-paper' }
  return { api, calls, actor, submit: () => api.submit(handle, input) }
}

s.test('same broker-paper account passes only fresh signed checks, zero unknown and zero protection locks', async () => {
  const bad = [null, { ...ready, venue: 'live' }, { ...ready, accountRef: 'another-account' },
    { ...ready, dispatchId: 'different-dispatch' }, { ...ready, signedRiskChecksPassed: false }, { ...ready, fresh: false }, { ...ready, locks: [{ code: 'TEST_LOCK' }] },
    ...[{ checked: false, unknown: 0, unresolved: 0 }, { checked: true, unknown: 0, unresolved: 1 },
      { checked: true, unknown: 1, unresolved: 0 }, { checked: true, unresolved: 0 }].map(reconcile => ({ ...ready, reconcile }))]
  for (const snapshot of bad) {
    const f = fixture({ prepare: () => snapshot })
    try { assert.equal((await f.submit()).state, 'rejected'); assert.deepEqual(f.calls, []) }
    finally { f.api.close() }
  }
  for (const scopeCheck of [() => true, () => false, async () => true]) {
    const f = fixture({ scopeCheck })
    try {
      const expected = scopeCheck() === true
      const result = await f.submit()
      assert.equal(result.state, expected ? 'accepted' : 'rejected')
      assert.equal(f.calls.length, Number(expected))
      if (expected) assert.equal(f.calls[0].marker, `lbt:dp:${result.dispatchId}`)
      assert.deepEqual(await f.submit(), result)
    } finally { f.api.close() }
  }
})

s.test('after an awaited risk check, revocation, account drift and timeout prevent submission', async () => {
  for (const cause of ['revoke', 'drift', 'timeout']) {
    let release, done
    const blocked = new Promise(resolve => { release = resolve })
    const completed = new Promise(resolve => { done = resolve })
    const f = fixture({ timeoutMs: cause === 'timeout' ? 10 : 1000, prepare: async () => {
      await blocked
      queueMicrotask(done)
      return ready
    } })
    try {
      const pending = f.submit()
      if (cause === 'revoke') f.api.revoke()
      if (cause === 'drift') f.actor.accountRef = 'different-paper'
      if (cause === 'timeout') assert.equal((await pending).state, 'unknown')
      release()
      await completed
      assert.equal((await pending).state, cause === 'timeout' ? 'unknown' : 'rejected')
      assert.equal(f.calls.length, 0)
    } finally { release(); f.api.close() }
  }
})

s.test('missing receipt stays unknown; reconciliation requires one raw matching paper order with exact shape', async () => {
  let envelope
  const f = fixture({ send: () => ({ venue: 'live', orderId: 'OTHER' }), reads: () => envelope })
  try {
    const receipt = await f.submit()
    assert.equal(receipt.state, 'unknown')
    const { req, marker } = f.calls[0]
    const raw = { ...req, remark: marker, orderId: 'RECOVERED-42', status: 'New' }
    const exact = { venue: 'broker-paper', accountRef: scope.accountRef, source: 'broker', fresh: true, orders: [raw] }
    for (const bad of [null, { ...exact, venue: 'live' }, { ...exact, source: 'journal' }, { ...exact, fresh: false },
      { ...exact, accountRef: 'other-account' }, { ...exact, orders: [] }, { ...exact, orders: [raw, { ...raw, orderId: 'DUPLICATE' }] },
      ...[{ priceMills: raw.priceMills + 1 }, { quantity: 101 }, { side: 'sell' }, { status: 'Unknown' }, { remark: marker + ' extra' }]
        .map(patch => ({ ...exact, orders: [{ ...raw, ...patch }] }))]) {
      envelope = bad
      assert.deepEqual(await f.api.reconcile(receipt.dispatchId), receipt)
    }
    envelope = exact
    assert.deepEqual(await f.api.reconcile(receipt.dispatchId), { ...receipt, state: 'accepted', orderId: 'RECOVERED-42' })
    assert.equal(f.calls.length, 1)
    assert.deepEqual(f.api.pending(), [])
  } finally { f.api.close() }
})

await s.run()
