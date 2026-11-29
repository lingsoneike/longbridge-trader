/**
 * Formatting and filtering for the watchdog protection locks.
 *
 * The evaluator lives in `lib/protections.js`; this module only turns its
 * results into the strings and snapshot blocks the tools and panel show. It is
 * pure so the exact wording can be tested without booting the plugin.
 */

/** Filled paper orders that carry a realised P&L, as protection samples. */
export function closedTradesFromOrders(orders = []) {
  const rows = []
  for (const order of Array.isArray(orders) ? orders : []) {
    if (order?.status !== 'Filled') continue
    const realized = Number(order.realizedPnl)
    if (!Number.isFinite(realized)) continue
    const at = Date.parse(order.filledAt || order.updatedAt || order.createdAt || '')
    if (!Number.isFinite(at)) continue
    rows.push({ symbol: order.symbol, closedAt: at, pnl: realized, pnlPct: Number(order.realizedPct) })
  }
  return rows
}

/** Locks that apply to a symbol: the global scope plus its own scope. */
export function entryLocks(active = [], symbol = '') {
  const wanted = String(symbol || '').toUpperCase()
  return (Array.isArray(active) ? active : []).filter(
    (lock) => lock?.scope === 'global' || lock?.scope === wanted,
  )
}

/** One-line explanation joined the way the proposal refusal prints it. */
export function lockReason(locks = []) {
  return (Array.isArray(locks) ? locks : [])
    .map((lock) => `${lock.code}（${lock.status || 'OPEN'}：${lock.reason}，解除 ${new Date(lock.until).toISOString()}）`)
    .join('；')
}

/** Human labels of the enabled rules, in their fixed display order. */
export function protectionRules(config = null) {
  return [
    config?.stoplossGuard?.enabled ? '止损保护' : null,
    config?.maxDrawdown?.enabled ? '回撤保护' : null,
    config?.cooldown?.enabled ? '平仓冷却' : null,
  ].filter(Boolean)
}

/** The clause after 「保护策略：…；」 in lb_status. */
export function protectionStatus(active = []) {
  const locks = Array.isArray(active) ? active : []
  if (!locks.length) return '当前没有解锁中的保护'
  return (
    `当前锁定 ${locks.length} 条：` +
    locks.map((lock) => `${lock.scope}:${lock.code}→${new Date(lock.until).toISOString()}`).join('，')
  )
}

/** The `watchdog.protections` block of the panel snapshot. */
export function protectionBlock(config = null, active = []) {
  return {
    config,
    active: (Array.isArray(active) ? active : []).map((lock) => ({
      scope: lock.scope,
      code: lock.code,
      reason: lock.reason,
      status: lock.status,
      until: new Date(lock.until).toISOString(),
    })),
  }
}
