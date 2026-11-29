/** First positive price wins across ordered sources, each carrying its own
 *  provenance label. Sources are injected so the CLI/OpenAPI/public-feed
 *  preference is visible in one place and testable without a broker. */
export function createMarketPriceOf({ sources = [] } = {}) {
  return async function marketPriceOf(symbol) {
    const sym = String(symbol || '').trim().toUpperCase()
    if (!sym) return null
    for (const source of sources) {
      let hit = null
      try {
        hit = await source(sym)
      } catch {
        continue
      }
      const price = Number(hit?.price)
      if (Number.isFinite(price) && price > 0) {
        return { price, source: hit.source || null }
      }
    }
    return null
  }
}
