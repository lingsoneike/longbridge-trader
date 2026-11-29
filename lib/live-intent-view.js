// Read-only views over the live-intent journal.
//
// The journal is an append-only record of orders this plugin submitted with a
// client request id. These helpers answer the questions the panel and reconcile
// path ask of it; taking the rows as an argument keeps them free of plugin state.
import { findLiveIntent } from './live-journal.js'

/** True when this orderId belongs to an intent this plugin wrote. */
export function isOurLiveOrder(liveOrders, orderId) {
  const id = String(orderId || '').trim()
  if (!id) return false
  return Boolean(findLiveIntent(liveOrders || [], { orderId: id })?.orderId === id)
}

export function liveIntentFor(liveOrders, orderId) {
  return findLiveIntent(liveOrders || [], { orderId: String(orderId || '').trim() })
}

/**
 * Journal rows whose ticket is gone (journal outlived the ticket file, or the
 * ticket was dropped): the broker still shows an order this plugin cannot
 * re-identify. Report only — never auto-cancel a possible live order.
 */
export function orphanLiveIntents(liveOrders, knownTicketIds) {
  const known = knownTicketIds instanceof Set ? knownTicketIds : new Set(knownTicketIds || [])
  return (liveOrders || []).filter(
    (row) => row && row.ticketId && row.state !== 'rejected' && !known.has(row.ticketId),
  )
}
