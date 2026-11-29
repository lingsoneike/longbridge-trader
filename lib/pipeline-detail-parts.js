// Small projections for the pipeline detail card. Each one used to sit inline in
// `uiPipelineDetail`, which made pricing fallbacks and missing-field defaults testable
// only by booting the plugin. They stay separate from the handler so the HTTP shape
// can be pinned without a broker.

export function pipelinePositionRows(positions, priceMap) {
  return (positions || []).map((position) => {
    const last = Number(priceMap?.[position.symbol]?.lastDone)
    const price = Number.isFinite(last) && last > 0 ? last : Number(position.avgCost) || 0
    const marketValue = price * position.quantity
    const unrealized = (price - (Number(position.avgCost) || 0)) * position.quantity
    return {
      symbol: position.symbol,
      quantity: position.quantity,
      avgCost: position.avgCost,
      lastPrice: price,
      marketValue,
      unrealizedPnl: unrealized,
      unrealizedPct: position.avgCost ? unrealized / (position.avgCost * position.quantity) : null,
      pool: position.pool,
    }
  })
}

export function pipelineRestingRows(orders) {
  return (orders || []).map((order) => ({
    id: order.id,
    symbol: order.symbol,
    side: order.side,
    quantity: order.quantity,
    limitPrice: order.limitPrice,
    notional: order.notional,
  }))
}

export function pendingSummary(tickets) {
  const rows = tickets || []
  return {
    count: rows.length,
    notional: rows.reduce((sum, ticket) => sum + (Number(ticket.fields?.notional) || 0), 0),
    ids: rows.map((ticket) => ticket.id),
  }
}

export function pipelineDecisionRows(rows) {
  return (rows || []).map((row) => ({
    at: row.at,
    action: row.action || '',
    note: row.note || '',
  }))
}
