/** Panel rows for the local paper book.
 *
 * Two shapes share the same identity fields: `paperOrderRow` is the orders card
 * (with a synthetic "resting" status so it renders like a broker order), while
 * `paperRestingRow` is the compact list the trade page uses. Keeping both here
 * means the fields cannot drift between the two views. */
export function paperOrderRow(order) {
  return {
    id: order.id,
    symbol: order.symbol,
    side: order.side,
    quantity: order.quantity,
    executed: null,
    price: order.limitPrice ?? null,
    status: 'New',
    statusLabel: '挂单',
    open: true,
    at: null,
    ours: true,
    cancelable: true,
    pool: order.pool || null,
    note: '',
  }
}

export function paperRestingRow(order) {
  return {
    id: order.id,
    symbol: order.symbol,
    side: order.side,
    quantity: order.quantity,
    limitPrice: order.limitPrice,
    pool: order.pool,
    currency: order.currency,
  }
}
