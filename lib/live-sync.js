import { uniqueMatch } from './reconcile-match.js'
import { intentStateFor } from './reconcile.js'
import { journalScope } from './paper-journal-scope.js'
const isUnresolved = (row) =>
  Boolean(row) && !row.orderId && row.state !== 'rejected' && Boolean(row.ticketId)

/** Join intents whose submit result was unknown to today's broker orders.
 *  OrderDetail does not expose clientRequestId, so the remark marker
 *  (`lbt:<ticketId>`, written by live-journal at submit time) is the only
 *  durable key both sides share. Returns a new liveOrders array plus the
 *  accepted matches; nothing is persisted here. */
export function matchUnresolvedIntents(liveOrders, orders = [], { upsertLiveIntent, venue, paperRef, statusName }) {
  let next = liveOrders || []
  let changed = 0
  const matches = []
  const { rows: scoped } = journalScope(next, venue, paperRef)
  for (const row of scoped.filter(isUnresolved)) {
    if (!row.clientRequestId || next.some(other => other !== row && other?.clientRequestId === row.clientRequestId)) continue
    const marker = `lbt:${row.ticketId}`
    const match = uniqueMatch(row, orders, { marker, peers: scoped })
    if (!match?.orderId || intentStateFor(match, statusName) === 'unknown') continue
    next = upsertLiveIntent(next, {
      clientRequestId: row.clientRequestId,
      orderId: match.orderId,
      ...(venue ? { venue } : {}),
      ...(venue === 'broker-paper' ? { paperRef } : {}),
      state: 'accepted',
    })
    matches.push({ clientRequestId: row.clientRequestId, orderId: match.orderId, ticketId: row.ticketId })
    changed += 1
  }
  return { liveOrders: next, changed, matches }
}

export { isUnresolved as isUnresolvedIntent }
