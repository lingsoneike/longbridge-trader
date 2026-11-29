import {
  POOL_LABEL,
  availableInCurrency,
  budgetRows,
  equityByCurrency,
  poolBaseRows,
  usageByPool,
} from './pools.js'
import { equityInBase } from './fx.js'
import { pendingCommitments } from './pending-commitments.js'

/**
 * The two views of pool budget the panel shows: per-currency rows (legacy) and
 * portfolio-level base rows (weights applied after conversion). Data in, data
 * out — the caller supplies state and settings so this is testable without a
 * booted plugin.
 */
export function poolView({ mode, priceMap = {}, paperState, poolsState, fx = null, enforced = false }) {
  const equity = mode === 'paper' ? equityByCurrency(paperState, priceMap) : {}
  const usage = usageByPool(paperState, priceMap)
  const base = mode === 'paper' ? poolBaseRows(poolsState, equity, usage, fx) : []
  return {
    equity,
    usage,
    rows: budgetRows(poolsState, equity, usage, fx),
    base,
    fx,
    fxTotal: mode === 'paper' ? equityInBase(equity, fx) : null,
    enforced,
  }
}

/**
 * How much one pool may still commit for a symbol, after approved-but-unexecuted
 * tickets. Fails closed when the base budget cannot be expressed in the symbol's
 * currency: letting an order through would size it on a number we do not have.
 */
export function poolAllowance({
  poolId,
  symbol,
  mode,
  priceMap = {},
  excludeTicketId = null,
  paperState,
  poolsState,
  fx = null,
  enforced = false,
  tickets = [],
  poolIds = [],
  currencyOf,
  now = Date.now(),
}) {
  const currency = currencyOf(symbol)
  if (!enforced) return { available: null, currency, enforced: false, pending: 0, view: null }
  const view = poolView({ mode, priceMap, paperState, poolsState, fx, enforced })
  const pending = pendingCommitments(tickets, { excludeTicketId, poolIds, currencyOf, now })[poolId]?.[currency] || 0
  const baseRow = (view.base || []).find((row) => row.pool === poolId) || null
  const converted = availableInCurrency(baseRow, currency, view.fx)
  if (!converted.ok) {
    return {
      available: 0,
      currency,
      enforced: true,
      pending,
      view,
      blocked: converted.code,
      message:
        converted.code === 'NO_FX_RATE'
          ? `资金池预算要把 ${currency} 折成 ${converted.base || '基准币种'} 才能算，但缺少汇率（${(converted.missing || []).join('、')}）。` +
            '在插件配置里补 fx.rates，例如 { "base": "HKD", "rates": { "USD": 7.8 } }。'
          : `找不到资金池 ${POOL_LABEL[poolId] || poolId} 的预算行。`,
    }
  }
  return {
    available: Math.max(0, converted.value - pending),
    currency,
    enforced: true,
    pending,
    view,
    rate: converted.rate,
  }
}
