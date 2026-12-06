// A remark is a correlation hint, not broker-side idempotency or account proof.
export function orderMatchesIntent(intent, order) {
  const symbol = String(order?.symbol || '').toUpperCase()
  const side = order?.side === 1 || order?.side === 'Buy' ? 'Buy' : order?.side === 2 || order?.side === 'Sell' ? 'Sell' : null
  const qty = Number(order?.quantity)
  if (intent.symbol && symbol !== String(intent.symbol).toUpperCase()) return false
  if (intent.side && side !== intent.side) return false
  if (Number(intent.quantity) > 0 && (!Number.isFinite(qty) || qty !== Number(intent.quantity))) return false
  if (intent.currency && order?.currency && String(order.currency).toUpperCase() !== String(intent.currency).toUpperCase()) return false
  if (intent.venue && order?.venue && intent.venue !== order.venue) return false
  return true
}
export function exactRemarkMarker(remark, marker) {
  if (!marker) return false
  return String(remark || '').split(/\s+/).includes(marker)
}
export function uniqueMatch(intent, orders, { marker, id } = {}) {
  const candidates = (orders || []).filter(order => {
    const orderId = String(order?.orderId ?? order?.id ?? '').trim()
    if (!orderId || (id ? orderId !== id : !exactRemarkMarker(order?.remark ?? order?.note, marker))) return false
    return orderMatchesIntent(intent, order)
  })
  // Distinct orders bearing one marker are ambiguous even if both fit.
  return candidates.length === 1 ? candidates[0] : null
}
