/**
 * Normalise the proposal arguments before any risk check sees them.
 *
 * `side` deliberately keeps an unknown raw value (e.g. "hold") instead of
 * coercing it to Buy/Sell: the order validator must report it, not a guess.
 */

export function normalizeProposalInput(args = {}) {
  const role = String(args.role || '').trim().toLowerCase()
  if (role !== 'short' && role !== 'long') throw new Error('role 只能是 short 或 long。')

  const rawSide = String(args.side || '').trim()
  const lower = rawSide.toLowerCase()
  return {
    role,
    fields: {
      symbol: String(args.symbol || '').trim().toUpperCase(),
      side: lower === 'sell' ? 'Sell' : lower === 'buy' ? 'Buy' : rawSide,
      quantity: Number(args.quantity),
      orderType: String(args.orderType || 'LO').trim().toUpperCase(),
      price: args.price === undefined || args.price === null ? null : Number(args.price),
    },
  }
}
