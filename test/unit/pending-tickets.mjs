import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { pendingTicketsFor } from '../../lib/pending-tickets.js'

const s = suite('pending-tickets')
const NOW = 1_800_000_000_000

const tickets = [
  { id: 'T1', status: 'approved', expiresAt: NOW + 60_000, role: 'short' },
  { id: 'T2', status: 'approved', expiresAt: NOW - 1, role: 'short' },
  { id: 'T3', status: 'used', expiresAt: NOW + 60_000, role: 'short' },
  { id: 'T4', status: 'approved', expiresAt: NOW + 60_000, role: 'long' },
  { id: 'T5', status: 'approved', expiresAt: NOW, role: 'short' },
]

s.test('approved, unexpired tickets of the asked pool only', () => {
  assert.deepEqual(
    pendingTicketsFor(tickets, 'short', NOW).map((ticket) => ticket.id),
    ['T1', 'T5'],
  )
  assert.deepEqual(
    pendingTicketsFor(tickets, 'long', NOW).map((ticket) => ticket.id),
    ['T4'],
  )
})

s.test('an expiry exactly at now still counts; one millisecond later does not', () => {
  assert.deepEqual(
    pendingTicketsFor(tickets, 'short', NOW + 1).map((ticket) => ticket.id),
    ['T1'],
  )
})

s.test('junk input is an empty list, not a crash', () => {
  assert.deepEqual(pendingTicketsFor(null, 'short', NOW), [])
  assert.deepEqual(pendingTicketsFor({}, 'short', NOW), [])
})

await s.run()
