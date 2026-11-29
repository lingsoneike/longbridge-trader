/** The broker remark is the only join key reconciliation has (OrderDetail does
 *  not expose clientRequestId), so the `lbt:` marker must survive any user
 *  remark. User text is truncated from the front, marker kept at the end. */
export function buildBrokerRemark(remark, marker, max = 64) {
  const tail = String(marker || '').slice(0, max)
  const user = remark ? String(remark).slice(0, Math.max(0, max - tail.length - 1)) : ''
  return [user, tail].filter(Boolean).join(' ').slice(0, max) || 'dsh'
}

export function liveIntentMarker(ticketId, clientRequestId) {
  return ticketId ? `lbt:${ticketId}` : `lbt:${String(clientRequestId || '').slice(0, 8)}`
}
