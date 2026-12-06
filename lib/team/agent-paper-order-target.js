import { createHash } from 'node:crypto'
import { roundToTick } from '../market.js'

// First release: only change price, conserve quantity, and do not make the
// order more aggressive. Any fill after approval changes the target digest.
export function agentPaperReplaceTerms(target, price) {
  if (!target || target.status !== 'New' || target.executed !== 0 || !Number.isFinite(price) || price <= 0 ||
      Math.abs(roundToTick('HK', price) - price) > 1e-9 ||
      !(target.side === 'buy' ? price < target.price : target.side === 'sell' && price > target.price)) return null
  return { price, quantity: target.quantity,
    digest: createHash('sha256').update(JSON.stringify([target.digest, price])).digest('hex') }
}

// Accept only one fresh row for an order owned by the bound account/pipeline.
// Request-time and dispatch-time digests must match, including partial fills.
export function agentPaperOrderTarget({ rows, orderId, owned, account, pipeline, epoch, statusName }) {
  if (!Array.isArray(rows) || !owned || owned.account !== account || owned.pipeline !== pipeline || owned.epoch !== epoch) return null
  const matches = rows.filter(row => String(row?.orderId ?? '') === orderId)
  if (matches.length !== 1) return null
  const row = matches[0]
  const symbol = String(row.symbol || '')
  const status = statusName(row.status)
  const side = row.side === 'Buy' || row.side === 1 ? 'buy' : row.side === 'Sell' || row.side === 2 ? 'sell' : null
  const quantity = Number(row.quantity?.toString())
  const executed = Number(row.executedQuantity?.toString())
  const price = Number(row.price?.toString())
  if (symbol !== owned.symbol || !/^\d{1,5}\.HK$/.test(symbol) || side !== owned.side || !['New', 'PartialFilled'].includes(status) ||
      !Number.isSafeInteger(quantity) || !Number.isSafeInteger(executed) || executed < 0 || quantity <= executed ||
      !Number.isFinite(price) || price <= 0 || (status === 'New' ? executed !== 0 : executed === 0)) return null
  const shape = { orderId, pipeline, symbol, side, quantity, executed, price, status }
  return { ...shape, digest: createHash('sha256').update(JSON.stringify(shape)).digest('hex') }
}
