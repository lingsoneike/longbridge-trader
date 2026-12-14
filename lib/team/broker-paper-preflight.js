// Read-only projection for an operator's inspection. Never an execution capability.
import { intentStateFor, reconcileLiveIntents } from '../reconcile.js'
import { journalScope } from '../paper-journal-scope.js'

const terminal = new Set(['rejected', 'filled', 'settled'])
const awaiting = new Set(['submitting', 'unknown', 'pending', 'unconfirmed'])

export function inspectBrokerPaperOrders({ intents, orders, now, statusName, paperRef }) {
  if (!Array.isArray(intents) || !Array.isArray(orders) || typeof statusName !== 'function') {
    return { checked: false, clean: false }
  }
  const { rows: scoped, unverified } = journalScope(intents, 'broker-paper', paperRef)
  if (unverified) return { checked: false, clean: false }
  const open = scoped.filter(row => !terminal.has(row.state))
  const result = reconcileLiveIntents({ intents: open, orders, now, statusName })
  const orderIds = new Set(orders.map(row => String(row?.orderId ?? '').trim()))
  const clean = !result.unknown && result.unresolved.length === 0 &&
    !orderIds.has('') && orderIds.size === orders.length &&
    orders.every(row => intentStateFor(row, statusName) !== 'unknown') &&
    open.every(row => !awaiting.has(row.state) && orderIds.has(String(row.orderId ?? '').trim())) &&
    !result.patches.some(row => row.state === 'unknown')
  return { checked: true, clean, examined: open.length }
}
