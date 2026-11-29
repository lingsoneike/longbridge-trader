// Pricing choices for forecasts.
//
// A forecast's base price decides whether the call made money, and the settle
// price decides the model's calibration, so both prefer a market feed. A
// caller-supplied price is a marked fallback, never silently mixed with a feed
// quote: the returned sourceKind is what the forecast record stores.

export const CALLER_SOURCE = '调用方提供'

function positive(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : null
}

/** Base price for a new forecast: market feed first, caller price as fallback. */
export function basePriceChoice(marketBase, callerPrice) {
  const caller = positive(callerPrice)
  if (marketBase && positive(marketBase.price) !== null) {
    return { price: positive(marketBase.price), source: marketBase.source, sourceKind: 'market' }
  }
  if (caller !== null) return { price: caller, source: CALLER_SOURCE, sourceKind: 'caller' }
  return { price: null, source: null, sourceKind: null }
}

/** Settle price: market feed wins; the caller price only when no feed exists. */
export function settlePriceChoice(market, callerPrice) {
  const caller = positive(callerPrice)
  const quote = market && positive(market.price) !== null ? market : null
  const settlePrice = quote ? positive(quote.price) : caller
  const priceSource = quote ? quote.source : CALLER_SOURCE
  const skewRatio = quote && caller !== null ? (caller - positive(quote.price)) / positive(quote.price) : null
  return { settlePrice, priceSource, skewRatio }
}

/** One line describing the base, or why a target-price-only settle is the fallback. */
export function forecastBaseLine({ price, source, targetPrice }, { price: fmtPrice } = {}) {
  if (!price) return '基准价缺失：结算只能按目标价判定。'
  const target = targetPrice ? `，目标价 ${fmtPrice(targetPrice)}` : '（未设目标价，按方向判定）'
  return `基准价 ${fmtPrice(price)}（来源：${source}）${target}`
}

/** The >5% caller-vs-market note; null when the caller did not differ materially. */
export function settleSkewNote({ callerPrice, marketPrice, price, pct } = {}) {
  if (callerPrice === null || callerPrice === undefined || !marketPrice) return null
  const ratio = (Number(callerPrice) - Number(marketPrice)) / Number(marketPrice)
  if (!Number.isFinite(ratio) || Math.abs(ratio) <= 0.05) return null
  return `注意：你给的 price ${price(callerPrice)} 与行情价 ${price(marketPrice)} 差 ${pct(ratio)}，按行情价结算。`
}
