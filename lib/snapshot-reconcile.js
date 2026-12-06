// The snapshot's reconcile pass: look at what the broker reports, patch the
// intents we wrote before submitting, and describe the outcome. Persistence and
// the audit sink stay in the composition root; this decides only what changes.

import { reconcileLiveIntents, describeReconcile } from './reconcile.js'
import { upsertLiveIntent, pruneLiveIntents } from './live-journal.js'

export function reconcileStep({
  brokerLike,
  brokerTrade,
  venue,
  intents,
  orders,
  now,
  statusName,
  previousUnknown = 0,
}) {
  if (!brokerLike || !brokerTrade) return null
  const scoped = venue ? (intents || []).filter(row => (row?.venue || 'live') === venue) : intents
  const result = reconcileLiveIntents({ intents: scoped, orders, now, statusName })
  const changes = (result.patches || []).filter((patch) => patch.clientRequestId)

  let next = Array.isArray(intents) ? intents : []
  for (const patch of changes) {
    if (patch.drop) {
      next = next.filter((row) => row && row.clientRequestId !== patch.clientRequestId)
    } else {
      const { drop, ...rest } = patch
      next = upsertLiveIntent(next, { ...rest, ...(venue ? { venue } : {}) }, now)
    }
  }
  next = pruneLiveIntents(next, now)

  const unresolved = (result.unresolved || []).slice(0, 5)
  const block = {
    examined: result.examined,
    matched: result.matched,
    settled: result.settled,
    unknown: result.unknown,
    stale: result.stale,
    at: new Date(result.at).toISOString(),
    unresolved,
    label: describeReconcile(result),
  }
  const shouldAudit = changes.length > 0 || result.unknown > previousUnknown
  const audit = shouldAudit
    ? {
        examined: result.examined,
        matched: result.matched,
        unknown: result.unknown,
        changed: changes.length,
        unresolved,
      }
    : null

  return {
    result,
    changes,
    intents: next,
    block,
    audit,
    gate: { checked: true, unknown: result.unknown, at: result.at },
  }
}
