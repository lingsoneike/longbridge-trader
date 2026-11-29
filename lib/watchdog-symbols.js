// Symbols one watchdog pass must quote: the book it can act on, the broker's
// holdings, and every pool's focus list. Pure data in, deduped list out.
export function watchdogSymbols({
  mode,
  positions = [],
  openOrders = [],
  focusLists = [],
  extraPositions = [],
  max = 40,
} = {}) {
  const out = new Set()
  if (mode === 'paper') {
    for (const position of positions) out.add(position.symbol)
    for (const order of openOrders) out.add(order.symbol)
  }
  for (const position of extraPositions) {
    const symbol = String(position?.symbol || '').trim().toUpperCase()
    if (symbol) out.add(symbol)
  }
  for (const focus of focusLists) {
    if (Array.isArray(focus)) for (const symbol of focus) out.add(String(symbol).toUpperCase())
  }
  return Array.from(out).slice(0, max)
}
