// Internal adapter contract; no SDK import or production registration.
import { execDynamicRefusal } from '../exec-dynamic.js'
import { intentStateFor } from '../reconcile.js'

const paperVenue = 'broker-paper'
const isPaper = (source, request) => source?.venue === paperVenue && source.accountRef === request.accountRef
const validOrderId = id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id)
const markerFor = id => `lbt:dp:${id}`
const proof = (req, state, orderId = null) => ({ authoritative: true, accountRef: req.accountRef,
  dispatchId: req.dispatchId, state, orderId })

// Read only raw broker facts, not a panel projection containing journal-only rows.
// A unique marker is necessary but by itself does not prove account or order identity.
function outcome(request, envelope, statusName) {
  if (!isPaper(envelope, request) || envelope.source !== 'broker' || envelope.fresh !== true || !Array.isArray(envelope.orders)) return null
  const candidates = envelope.orders.filter(row => row?.remark === markerFor(request.dispatchId))
  if (candidates.length !== 1) return null
  const row = candidates[0]
  if (!validOrderId(row.orderId) || row.symbol !== request.symbol || row.side !== request.side ||
      row.currency !== request.currency || row.quantity !== request.quantity || row.priceMills !== request.priceMills ||
      row.orderType !== request.orderType || row.timeInForce !== request.timeInForce) return null
  if (statusName(row.status) === 'Rejected') return proof(request, 'rejected')
  return intentStateFor(row, statusName) === 'unknown' ? null : proof(request, 'accepted', row.orderId)
}

/**
 * Host dependencies are trusted. preparePaper must use the existing signed/risk
 * checks for this exact order and return fresh reconciliation from the paper account.
 * assertPaperScope and commitPaper must enter synchronously: commitPaper must not
 * await before dispatch or it must re-run its fence immediately before sending.
 */
export function createBrokerPaperTransport({ preparePaper, assertPaperScope, commitPaper, readPaperOrders, statusName = value => value } = {}) {
  if (![preparePaper, assertPaperScope, commitPaper, readPaperOrders, statusName].every(fn => typeof fn === 'function')) {
    throw new TypeError('Broker-paper transport needs explicit trusted host adapters')
  }
  return {
    async dispatchPaper(request, { signal, assertCurrent } = {}) {
      if (request?.venue !== paperVenue || request.currency !== 'HKD' || !signal || typeof assertCurrent !== 'function') return null
      const refuse = () => proof(request, 'rejected') // Never called after invoking commitPaper.
      let prepared
      try {
        assertCurrent()
        prepared = await preparePaper(request, { signal })
        if (!isPaper(prepared, request) || prepared.dispatchId !== request.dispatchId ||
            prepared.signedRiskChecksPassed !== true || prepared.fresh !== true ||
            prepared.reconcile?.unresolved !== 0 || !Array.isArray(prepared.locks) || execDynamicRefusal({ mode: paperVenue,
              locks: prepared.locks, reconcileChecked: prepared.reconcile.checked === true,
              reconcileUnknown: prepared.reconcile.unknown, reconcileThreshold: 0,
            }) || prepared.reconcile.unknown !== 0) return refuse()
        if (assertPaperScope(request, prepared) !== true) return refuse()
        assertCurrent()
      } catch { return refuse() }
      // Missing/ambiguous acknowledgement never becomes a definitive refusal.
      const receipt = await commitPaper(request, { prepared, marker: markerFor(request.dispatchId), assertCurrent, signal })
      return isPaper(receipt, request) && receipt.dispatchId === request.dispatchId && validOrderId(receipt.orderId)
        ? proof(request, 'accepted', receipt.orderId) : null
    },
    async lookupOutcome(request, { signal } = {}) {
      if (request?.venue !== paperVenue || !signal || signal.aborted) return null
      const envelope = await readPaperOrders({ accountRef: request.accountRef, venue: paperVenue }, { signal })
      return signal.aborted ? null : outcome(request, envelope, statusName)
    },
  }
}
