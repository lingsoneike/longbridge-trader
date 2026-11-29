// Local paper account shaping for the panel snapshot. The values come from
// `paper.state` and the priced book; this module only decides which fields the
// client sees and when the empty-quote note applies, so the combination can be
// unit-tested without booting the plugin.

export function localAccountView({ cash, rows = [], shorts = [], byCurrency = {}, quotesKnown = true }) {
  return {
    cash: Object.entries(cash || {})
      .filter(([, amount]) => amount !== 0)
      .map(([currency, amount]) => ({ currency, amount })),
    positions: [...rows, ...shorts].map((row) => ({
      symbol: row.symbol,
      pool: row.pool,
      side: row.side === 'short' ? 'short' : 'long',
      quantity: row.quantity,
      avgCost: row.avgCost,
      lastPrice: row.lastPrice,
      currency: row.currency,
      marketValue: row.marketValue,
      unrealizedPnl: row.unrealizedPnl,
      unrealizedPct: row.unrealizedPct,
    })),
    totals: Object.entries(byCurrency).map(([currency, totals]) => ({
      currency,
      marketValue: totals.marketValue,
      unrealizedPnl: totals.unrealizedPnl,
    })),
    note: quotesKnown ? null : '没有行情来源：现价按成本价显示。',
  }
}
