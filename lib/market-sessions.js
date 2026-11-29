/** Session state for each market the account is allowed to trade.
 *
 * The panel needs a per-market open/closed reason; `sessionOf` is injectable so
 * the mapping (not the exchange calendar) can be tested without a clock. */
export function marketSessions(markets, {
  now = Date.now(),
  holidays = null,
  sessionOf,
} = {}) {
  const out = {}
  for (const market of markets || []) {
    if (!market) continue
    const state = sessionOf(market, now, { holidays })
    out[market] = {
      session: state.session,
      open: state.open,
      reason: state.reason,
      date: state.date,
      time: state.time,
    }
  }
  return out
}
