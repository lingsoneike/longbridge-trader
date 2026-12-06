import { createHash } from 'node:crypto'

export function stableDigest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export function indexUnique(rows, key) {
  const index = new Map()
  for (const row of rows) {
    const id = row[key]
    if (id != null) index.set(id, index.has(id) ? null : row)
  }
  return index
}

function orderMatches(intent, order, ids, recovery) {
  const keyMatches = typeof order?.ticketId === 'string' &&
    intent.ticketKey.startsWith(`${intent.pipeline}:${order.ticketId}:`) &&
    (order.teamIntentKey === intent.ticketKey || (!recovery && intent.symbol == null && !order.teamIntentKey))
  if (!order || !order.id || ids.get(order.id) !== order || order.pipeline !== intent.pipeline ||
      order.currency !== intent.currency || !keyMatches ||
      order.book !== 'paper' || order.mode !== 'paper' || order.orderType !== 'MO' || order.effect ||
      (intent.orderId && order.id !== intent.orderId)) return false

  const created = Date.parse(order.createdAt)
  if (!Number.isFinite(created) || created < intent.createdAt) return false
  if (intent.symbol != null) {
    if (order.symbol !== intent.symbol || order.side !== intent.side || order.quantity !== intent.quantity) return false
  } else if (recovery) return false

  // Fenced reservations may settle only in their authorized window. A failed cycle
  // can still contain a durable fill, so cycle state is not a prerequisite here.
  const end = Math.min(intent.endAt ?? Infinity, intent.leaseUntil ?? Infinity)
  const finished = intent.finishedAt ?? Infinity
  if (created >= end || created > finished) return false
  if (order.status === 'Rejected') return !order.filledAt && !Number(order.filledQuantity)
  const filledAt = Date.parse(order.filledAt)
  return order.status === 'Filled' && Number.isFinite(filledAt) && filledAt >= created && filledAt < end && filledAt <= finished &&
    Number.isSafeInteger(order.quantity) && order.quantity > 0 && order.filledQuantity === order.quantity &&
    Number.isFinite(order.avgFillPrice) && order.avgFillPrice > 0 &&
    Number.isFinite(order.fees?.total) && order.fees.total >= 0 &&
    Math.ceil(order.avgFillPrice * order.quantity * 100) === intent.cents &&
    Number.isFinite(order.notional) && Math.abs(order.notional - order.avgFillPrice * order.quantity) <= 0.01
}

export function inspectTeamLedger(pipeline, intents, ledger, problem = null) {
  const issues = []
  const candidates = []
  if (problem || !Array.isArray(ledger?.orders)) {
    issues.push({ code: problem || 'PAPER_LEDGER_INVALID' })
  } else {
    const ids = indexUnique(ledger.orders, 'id')
    const keys = indexUnique(ledger.orders, 'teamIntentKey')
    const byKey = new Map(intents.map(intent => [intent.ticketKey, intent]))
    for (const intent of intents) {
      const order = keys.has(intent.ticketKey) ? keys.get(intent.ticketKey) :
        intent.symbol == null ? ids.get(intent.orderId) : null
      if (intent.state === 'completed') {
        if (!intent.orderId || !orderMatches(intent, order, ids, false) || order.status !== 'Filled') {
          issues.push({ code: 'COMPLETED_FILL_MISMATCH', ticketKey: intent.ticketKey, orderId: intent.orderId })
        }
      } else if (intent.state === 'reserved' || intent.state === 'unknown') {
        if (orderMatches(intent, order, ids, true)) {
          candidates.push({
            ticketKey: intent.ticketKey, previousState: intent.state,
            state: order.status === 'Filled' ? 'completed' : 'rejected', orderId: order.id,
            evidence: stableDigest([
              order.id, order.teamIntentKey, order.ticketId, order.pipeline, order.symbol, order.side,
              order.quantity, order.currency, order.status, order.createdAt, order.filledAt,
              order.filledQuantity, order.avgFillPrice, order.notional, order.fees?.total,
            ]),
          })
        } else {
          issues.push({ code: 'UNPROVEN_INTENT', ticketKey: intent.ticketKey })
        }
      } else if (keys.has(intent.ticketKey) && (!order || order.status !== 'Rejected')) {
        issues.push({ code: 'REJECTED_INTENT_MISMATCH', ticketKey: intent.ticketKey })
      }
    }
    for (const order of ledger.orders) {
      if (!order.teamIntentKey ||
          (order.pipeline !== pipeline && !order.teamIntentKey.startsWith?.(`${pipeline}:`))) continue
      if (!byKey.has(order.teamIntentKey)) {
        issues.push({ code: 'ORPHAN_LEDGER_ORDER', orderId: order.id })
      }
    }
  }
  const plan = { pipeline, issues, candidates }
  return { ...plan, ready: issues.length === 0 && candidates.length === 0, digest: stableDigest(plan) }
}
