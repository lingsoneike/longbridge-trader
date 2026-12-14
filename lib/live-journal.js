// Durable live-order intents.
//
// A broker submit can time out after the order was actually accepted. The old
// code only remembered orders after a successful response, so an unknown order
// had no id to cancel and no trace after a restart. This journal records the
// intent *before* the submit and keeps it until the broker id is known.
//
// Rows are intentionally small and plain objects so state.json stays readable:
//   { clientRequestId, ticketId, orderId, symbol, side, quantity, currency,
//     notional, pipeline, state, at, updatedAt }
//
// state: 'submitting' -> 'accepted' | 'unknown' | 'rejected'
//
// `orderId` is null for 'submitting'/'unknown'; that is the whole point. The
// panel/agent can list those rows and reconcile them against today's broker
// orders by the remark marker written by placeLive.

export const MAX_LIVE_INTENTS = 500
const MAX_AGE_MS = 30 * 86_400_000

// Longbridge OrderStatus (vendor/longbridge/index.d.ts:9088).
// Pending means "keep looking"; everything else is a terminal report.
const PENDING = new Set([
  6, // WaitToNew
  7, // New
  8, // WaitToReplace
  9, // PendingReplace
  11, // PartialFilled (remaining quantity may still fill)
  12, // WaitToCancel
  13, // PendingCancel
  18, // DelayedNotReported (time-conditional order)
])

/** Map a numeric SDK enum value to its name, falling back to the raw value. */
export function orderStatusName(enumObject, value) {
  if (value === null || value === undefined || value === '') return ''
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return String(value)
  for (const [key, member] of Object.entries(enumObject || {})) {
    if (Number(member) === numeric) return key
  }
  return String(value)
}

export function isPendingOrderStatus(value) {
  const numeric = Number(value)
  return Number.isFinite(numeric) && PENDING.has(numeric)
}

export function newLiveIntent(input = {}, now = Date.now()) {
  const at = new Date(now).toISOString()
  return {
    clientRequestId: String(input.clientRequestId || '').trim(),
    ticketId: input.ticketId ? String(input.ticketId) : null,
    orderId: input.orderId ? String(input.orderId) : null,
    symbol: input.symbol ? String(input.symbol).toUpperCase() : null,
    side: input.side === 'Sell' ? 'Sell' : input.side === 'Buy' ? 'Buy' : null,
    quantity: Number(input.quantity) || 0,
    currency: input.currency ? String(input.currency) : null,
    notional: Number(input.notional) || 0,
    pipeline: input.pipeline ? String(input.pipeline) : null,
    venue: input.venue === 'broker-paper' ? 'broker-paper' : 'live',
    ...(input.venue === 'broker-paper' && input.paperRef ? { paperRef: input.paperRef } : {}),
    state: ['submitting', 'accepted', 'unknown', 'rejected'].includes(input.state)
      ? input.state
      : 'submitting',
    at,
    updatedAt: at,
  }
}

/** Insert or merge one intent, keeping the newest rows. */
export function upsertLiveIntent(rows, intent, now = Date.now()) {
  const list = Array.isArray(rows) ? rows.slice() : []
  const cid = String(intent?.clientRequestId || '')
  const oid = String(intent?.orderId || '')
  const paper = intent.venue === 'broker-paper'
  const index = list.findIndex(row => {
    if ((row.venue === 'broker-paper') !== paper) return false
    if (paper && (!intent.paperRef || row.paperRef !== intent.paperRef)) return false
    if (cid && row.clientRequestId === cid) return true
    return oid && row.orderId === oid && !(paper && cid && row.clientRequestId)
  })
  const updatedAt = new Date(now).toISOString()
  if (index >= 0) {
    list[index] = { ...list[index], ...intent, at: list[index].at || intent.at || updatedAt, updatedAt }
  } else {
    list.push({ ...intent, updatedAt })
  }
  return retainLiveIntents(list, now)
}

export function findLiveIntent(rows, query = {}) {
  const cid = String(query.clientRequestId || '')
  const oid = String(query.orderId || '')
  const tid = String(query.ticketId || '')
  return (
    (Array.isArray(rows) ? rows : []).find(
      (row) =>
        (cid && row.clientRequestId === cid) ||
        (oid && row.orderId === oid) ||
        (tid && row.ticketId === tid),
    ) || null
  )
}

function terminalIntent(row) {
  return row?.state === 'rejected' || row?.state === 'filled' || row?.state === 'settled'
}

function intentTime(row) {
  for (const raw of [row?.updatedAt, row?.at]) {
    const parsed = typeof raw === 'number' ? raw : Date.parse(raw)
    if (Number.isFinite(parsed)) return parsed
  }
  return NaN
}

/**
 * Drop rows that can no longer be useful: rejected/filled intents and old
 * settled history. A submitting/unknown intent is never dropped for age: it is
 * the only local trace of an order that may exist at the broker, and the book
 * has to keep showing it until it is matched.
 */
export function retainLiveIntents(rows, now = Date.now(), { dropRejected = false } = {}) {
  const cutoff = now - MAX_AGE_MS
  const list = (Array.isArray(rows) ? rows : [])
    .filter((row) => row && typeof row === 'object')
    // A recorded rejection is settled: it carries no live risk and goes at once.
    .filter((row) => !dropRejected || row.state !== 'rejected')
    .filter((row) => {
      if (!terminalIntent(row)) return true
      const at = intentTime(row)
      return !Number.isFinite(at) || at >= cutoff
    })
  if (list.length <= MAX_LIVE_INTENTS) return list
  // Capacity pressure may only evict settled rows, oldest first.
  const settled = list
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => terminalIntent(row))
    .sort((a, b) => (intentTime(a.row) || 0) - (intentTime(b.row) || 0))
  const drop = new Set(settled.slice(0, list.length - MAX_LIVE_INTENTS).map(({ index }) => index))
  return list.filter((_, index) => !drop.has(index))
}

export function pruneLiveIntents(rows, now = Date.now()) {
  return retainLiveIntents(rows, now, { dropRejected: true })
}
