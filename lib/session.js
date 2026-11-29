// Market session for one symbol, with holidays injected by the caller.
import { sessionState } from './market.js'
import { marketOf } from './risk.js'

export function sessionFor(symbol, { holidays = null, now = Date.now() } = {}) {
  return sessionState(marketOf(symbol), now, { holidays })
}
