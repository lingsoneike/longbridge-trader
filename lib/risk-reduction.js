// Is this order reducing risk (an exit) rather than opening one?
//
// The rules differ by venue because the paper book is only authoritative in
// paper mode: a broker-mode Sell without a readable broker holding must count as
// an entry (fail closed), otherwise it bypasses every daily cap.
export function isRiskReducing(order, { mode, liveHeld = null, paperHeld = 0, allowShort = false } = {}) {
  if (String(order?.side || '') !== 'Sell') return false
  const size = Number(order?.quantity) || 0
  if (!(size > 0)) return false
  if (mode === 'live' || mode === 'broker-paper') {
    const held = Number(liveHeld)
    return Number.isFinite(held) && held >= size
  }
  const held = Number(paperHeld) || 0
  if (held >= size) return true
  // Paper, shorting disabled: a sell can only be an exit, and the ledger
  // rejects an oversell anyway.
  return allowShort !== true
}
