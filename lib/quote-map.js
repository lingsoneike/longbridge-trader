// Index a quote array by symbol: the shape the panel and the tools look up.
export function quoteMap(quotes) {
  const map = {}
  for (const q of quotes || []) map[q.symbol] = q
  return map
}
