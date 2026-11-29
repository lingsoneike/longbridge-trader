import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createIdempotency } from '../../lib/idempotency.js'

const s = suite('idempotency')
let clock = 1_000_000
const idem = createIdempotency({ ttlMs: 5 * 60_000, now: () => clock })

s.test('first claim is allowed and a repeat returns the original ticket', () => {
  const first = idem.claim('k1', 'fp-a')
  assert.equal(first.ok, true)
  assert.equal(first.existing, undefined)
  idem.remember('k1', { ticketId: 'T000001', fingerprint: 'fp-a' })
  const again = idem.claim('k1', 'fp-a')
  assert.equal(again.ok, true)
  assert.equal(again.existing, 'T000001')
})

s.test('same key with different parameters is an explicit mismatch', () => {
  idem.remember('k2', { ticketId: 'T000002', fingerprint: 'fp-a' })
  const out = idem.claim('k2', 'fp-b')
  assert.equal(out.ok, false)
  assert.equal(out.code, 'IDEMPOTENCY_MISMATCH')
  assert.match(out.message, /T000002/)
})

s.test('an entry expires after the window, so a later request is fresh again', () => {
  idem.remember('k3', { ticketId: 'T000003', fingerprint: 'fp-a' })
  clock += 5 * 60_000 + 1
  const out = idem.claim('k3', 'fp-a')
  assert.equal(out.ok, true)
  assert.equal(out.existing, undefined)
})

s.test('blank keys are not tracked', () => {
  const before = idem.size()
  assert.deepEqual(idem.claim('', 'fp-a'), { ok: true })
  assert.equal(idem.remember('', { ticketId: 'T1', fingerprint: 'fp-a' }), null)
  assert.equal(idem.size(), before)
})


s.test('a mismatched fingerprint is refused with the existing ticket id', () => {
  const idem = createIdempotency({ now: () => 1000 })
  idem.remember('req-1', { ticketId: 'T000001', fingerprint: 'a' })
  const out = idem.claim('req-1', 'b')
  if (out.ok !== false) throw new Error('mismatch should be refused')
  if (out.code !== 'IDEMPOTENCY_MISMATCH') throw new Error(`code ${out.code}`)
  if (!out.message.includes('T000001')) throw new Error('existing ticket id missing')
})

s.test('a same-fingerprint retry returns the original ticket', () => {
  const idem = createIdempotency({ now: () => 1000 })
  idem.remember('req-1', { ticketId: 'T000001', fingerprint: 'a' })
  const out = idem.claim('req-1', 'a')
  if (!out.ok || out.existing !== 'T000001') throw new Error('retry should reuse the ticket')
})

s.test('entries expire after the ttl and a new claim starts fresh', () => {
  let clock = 1000
  const idem = createIdempotency({ ttlMs: 500, now: () => clock })
  idem.remember('req-1', { ticketId: 'T000001', fingerprint: 'a' })
  clock = 1600
  const out = idem.claim('req-1', 'b')
  if (!out.ok) throw new Error('expired key should be claimable')
  if (idem.size() !== 0) throw new Error('expired entry should be pruned')
})

s.test('empty keys and empty remember inputs are ignored', () => {
  const idem = createIdempotency({ now: () => 1000 })
  if (!idem.claim('', 'a').ok) throw new Error('empty key should pass')
  if (idem.remember('', { ticketId: 'T1', fingerprint: 'a' }) !== null) throw new Error('empty remember should be null')
  if (idem.size() !== 0) throw new Error('nothing should be stored')
})

s.test('an invalid ttl falls back to the default window', () => {
  let clock = 1000
  const idem = createIdempotency({ ttlMs: -5, now: () => clock })
  idem.remember('req-1', { ticketId: 'T1', fingerprint: 'a' })
  clock = 1000 + 4 * 60_000
  if (idem.claim('req-1', 'a').existing !== 'T1') throw new Error('default ttl should still hold at 4m')
  clock = 1000 + 6 * 60_000
  if (idem.claim('req-1', 'a').existing) throw new Error('default ttl should expire after 5m')
})

await s.run()
