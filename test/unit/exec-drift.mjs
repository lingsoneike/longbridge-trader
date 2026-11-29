import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createDriftGuard } from '../../lib/exec-drift.js'

const ok = (over = {}) => ({
  consumeTicket: () => ({ ok: true }),
  burnJournal: { burn: () => {} },
  persistState: () => {},
  priceDriftMessage: () => '[PRICE_DRIFT] 价格漂移。',
  price: (v) => Number(v).toFixed(2),
  pct: (v) => `${(v * 100).toFixed(1)}%`,
  ...over,
})

const s = suite('exec-drift')
s.test('createDriftGuard needs its side-effect collaborators', () => {
  assert.throws(() => createDriftGuard({}), /consumeTicket/)
})

s.test('no snapshot or no live price skips the guard', () => {
  const guard = createDriftGuard(ok())
  assert.equal(guard({ ticketId: 'T1', hasSnapshot: false, hasLive: true, snapshotPrice: 0, livePrice: 1, maxPriceDriftPct: 0.05, symbol: '700.HK' }), null)
  assert.equal(guard({ ticketId: 'T1', hasSnapshot: true, hasLive: false, snapshotPrice: 1, livePrice: 0, maxPriceDriftPct: 0.05, symbol: '700.HK' }), null)
})

s.test('drift inside the band passes without burning', () => {
  let burned = 0
  const guard = createDriftGuard(ok({ burnJournal: { burn: () => { burned += 1 } } }))
  assert.equal(guard({ ticketId: 'T1', hasSnapshot: true, hasLive: true, snapshotPrice: 100, livePrice: 104, maxPriceDriftPct: 0.05, symbol: '700.HK' }), null)
  assert.equal(burned, 0)
})

s.test('drift beyond the band burns, consumes and persists before throwing', () => {
  const calls = []
  const guard = createDriftGuard(
    ok({
      burnJournal: { burn: (id) => calls.push(['burn', id]) },
      consumeTicket: (id) => {
        calls.push(['consume', id])
        return { ok: true }
      },
      persistState: () => calls.push(['persist']),
    }),
  )
  assert.throws(
    () => guard({ ticketId: 'T7', hasSnapshot: true, hasLive: true, snapshotPrice: 100, livePrice: 110, maxPriceDriftPct: 0.05, symbol: '700.HK' }),
    /PRICE_DRIFT/,
  )
  assert.deepEqual(calls, [['burn', 'T7'], ['consume', 'T7'], ['persist']])
})

s.test('a failed consume still refuses, but does not persist a burn it could not make', () => {
  const calls = []
  const guard = createDriftGuard(
    ok({
      burnJournal: { burn: () => calls.push('burn') },
      consumeTicket: () => {
        calls.push('consume')
        return { ok: false }
      },
      persistState: () => calls.push('persist'),
    }),
  )
  assert.throws(
    () => guard({ ticketId: 'T7', hasSnapshot: true, hasLive: true, snapshotPrice: 100, livePrice: 90, maxPriceDriftPct: 0.05, symbol: '700.HK' }),
    /PRICE_DRIFT/,
  )
  assert.deepEqual(calls, ['burn', 'consume'])
})

await s.run()
