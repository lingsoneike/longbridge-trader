/** Price broker positions against the quote map for the panel.
 *
 * Quote objects carry `lastDone`, not `price`; a missing quote leaves the price
 * and any value derived from it as NaN so the UI can render "—" instead of a
 * fabricated number. Costs come from `avgCost` or the OpenAPI `costPrice`.
 * Totals are bucketed by position currency, which defaults to HKD because the
 * account snapshot is HK-centric. */
export function priceLivePositions(positions, priceMap) {
  const byCurrency = {}
  const rows = (positions || []).map((position) => {
    const quote = priceMap?.[position.symbol]
    const last = Number(quote?.lastDone)
    const lastPrice = Number.isFinite(last) && last > 0 ? last : Number.NaN
    const cost = Number.isFinite(position.avgCost)
      ? position.avgCost
      : Number.isFinite(position.costPrice)
        ? position.costPrice
        : Number.NaN
    const marketValue = Number.isFinite(lastPrice) ? lastPrice * position.quantity : Number.NaN
    const unrealizedPnl =
      Number.isFinite(marketValue) && Number.isFinite(cost)
        ? marketValue - cost * position.quantity
        : Number.NaN
    const unrealizedPct =
      Number.isFinite(unrealizedPnl) && cost > 0
        ? unrealizedPnl / (cost * position.quantity)
        : Number.NaN
    const currency = position.currency || 'HKD'
    const bucket = (byCurrency[currency] = byCurrency[currency] || {
      currency,
      marketValue: 0,
      unrealizedPnl: 0,
    })
    if (Number.isFinite(marketValue)) bucket.marketValue += marketValue
    if (Number.isFinite(unrealizedPnl)) bucket.unrealizedPnl += unrealizedPnl
    return {
      symbol: position.symbol,
      symbolName: position.name,
      quantity: position.quantity,
      available: position.available,
      avgCost: cost,
      lastPrice,
      currency,
      marketValue,
      unrealizedPnl,
      unrealizedPct,
      book: 'broker',
    }
  })
  return { positions: rows, totals: Object.values(byCurrency) }
}
