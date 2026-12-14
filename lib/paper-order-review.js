// Shared by passive checks and calendar reports only. No guessing which
// version of an order is authoritative, and no changes to matching or expiry.
export function duplicatePaperIds(orders) {
  const seen = new Set(), duplicates = new Set()
  for (const order of orders) {
    if (order?.book !== 'paper') continue
    if (seen.has(order.id)) duplicates.add(order.id)
    seen.add(order.id)
  }
  return duplicates
}

export function paperOrderProblem(order, duplicates) {
  if (order?.book !== 'paper' || (order.mode != null && order.mode !== 'paper')) return 'book'
  if (typeof order.id !== 'string' || !order.id || order.id.trim() !== order.id || duplicates.has(order.id)) return 'id'
  const qty = order.filledQuantity
  if (!(qty > 0) && (order.partialAt != null || Object.hasOwn(order,'fillDays') || order.filledNotional > 0)) return 'execution'
  if (order.status === 'Rejected') return qty === undefined || qty === 0 ? null : 'execution'
  if (!Number.isFinite(qty) || qty < 0) return 'execution'
  if (order.status === 'Filled') return qty > 0 ? null : 'execution'
  // For partial fills quantity is the remainder, not the original order size.
  if (!['New','Cancelled','Expired'].includes(order.status)) return 'execution'
  return null
}
