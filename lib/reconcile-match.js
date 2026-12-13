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
  const markers = String(remark || '').split(/\s+/).filter(token => token.startsWith('lbt:'))
  return markers.length === 1 && markers[0] === marker
}
export function uniqueMatch(intent, orders, { marker, id, peers = [] } = {}) {
  const candidates = (orders || []).filter(order => {
    const orderId = String(order?.orderId ?? order?.id ?? '').trim()
    // Count a mixed-marker row as conflicting evidence before excluding it.
    return id ? orderId === id : marker && String(order?.remark ?? order?.note ?? '').split(/\s+/).includes(marker)
  })
  // Distinct orders bearing one marker are ambiguous even if both fit.
  if (candidates.length !== 1) return null
  const candidate = candidates[0]
  if (!id && !exactRemarkMarker(candidate.remark ?? candidate.note, marker)) return null
  const key = String(candidate.orderId ?? candidate.id ?? '').trim()
  if (!key || !orderMatchesIntent(intent, candidate)) return null
  // The reverse join must also be unique. A pre-migration journal may have
  // reused a T-number on a cold boot or already bound this order to another row.
  if (peers.some(other => other && other !== intent && (
    (intent.clientRequestId && other.clientRequestId === intent.clientRequestId) ||
    String(other.orderId || '').trim() === key ||
    (!id && String(other.ticketId || '').trim() === String(intent.ticketId || '').trim())
  ))) return null
  if (orders.some(other => other !== candidate && String(other?.orderId ?? other?.id ?? '').trim() === key)) return null
  return candidate
}
