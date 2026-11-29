/**
 * lb_rebalance: compare pool market values with the target weights. plan only
 * prints; apply trims overweight pools on the paper ledger. Adding is always a
 * suggestion — what to buy is a proposal, not a rebalance side effect.
 */
export const REBALANCE_DESCRIPTION =
  '按资金池目标权重检查持仓市值偏离。action=plan 只出表；action=apply 在模拟盘执行减仓（TRIM）把超配的池卖掉，' +
  '加仓（ADD）只给建议不自动买——买什么由交易 Agent 提案。'

export const REBALANCE_PARAMETERS = {
  action: { type: 'string', description: 'plan（默认）或 apply（模拟盘执行减仓）。' },
  confirm: { type: 'string', description: 'action=apply 时必须严格等于 REBALANCE。' },
  minDriftPct: { type: 'number', description: '偏离多少才算需要调整，默认 0.05。' },
}

export function createRebalanceTool({
  settings,
  NL,
  effectiveMode,
  modeOf,
  optionalQuotes,
  confirmPhraseMatches,
  rebalancePlan,
  paper,
  rebalanceRows,
  rebalanceTitle,
  table,
  POOL_LABEL,
  POOL_IDS,
  money,
  sessionFor,
  audit,
  auditFile,
  placePaper,
  qty,
}) {
  return async function executeRebalance(args = {}) {
    if (effectiveMode() === 'broker-paper') {
      throw new Error(
        '[MODE_BROKER_PAPER] 长桥模拟盘的持仓在券商账户里，插件本地再平衡计划看不到；' +
          '请用 lb_positions 查看模拟账户，或切回插件模拟盘使用再平衡。',
      )
    }
    const action = String(args.action || 'plan').toLowerCase()
    if (action !== 'plan' && action !== 'apply') throw new Error('action 只能是 plan 或 apply。')
    if (action === 'apply' && !confirmPhraseMatches(args, 'REBALANCE')) {
      throw new Error('要执行再平衡，必须把 confirm 设成 REBALANCE。')
    }
    const minDriftPct = Number.isFinite(Number(args.minDriftPct)) ? Number(args.minDriftPct) : settings.minDriftPct
    const quotes = (await optionalQuotes()) || {}
    const plan = rebalancePlan(paper.state, { weights: settings.poolWeights, priceMap: quotes, minDriftPct })
    if (!plan.rows.length) return '模拟盘还没有持仓，谈不上再平衡。先按目标权重建仓。'
    const rows = rebalanceRows(plan.rows, { poolLabel: POOL_LABEL, money })
    const lines = [rebalanceTitle(settings.poolWeights, minDriftPct), table(rows), plan.note]
    if (action === 'plan') {
      lines.push('', '要按表减仓：lb_rebalance action=apply confirm=REBALANCE（仅模拟盘）。加仓请走 lb_propose。')
      return lines.join(NL)
    }
    if (modeOf() === 'live') throw new Error('[REBALANCE_LIVE] 实盘不自动再平衡，请走票据流程。')
    const trims = plan.rows.filter((row) => row.action === 'TRIM')
    if (!trims.length) {
      lines.push('', '没有超配到需要减仓的池。')
      return lines.join(NL)
    }
    lines.push('')
    for (const row of trims) {
      const holdings = paper
        .positions()
        .filter((p) => (POOL_IDS.includes(p.pool) ? p.pool : 'unassigned') === row.pool && (p.currency || 'HKD') === row.currency)
      let remaining = row.amount
      for (const position of holdings) {
        if (remaining <= 0) break
        const session = sessionFor(position.symbol, { holidays: settings.marketHolidays })
        if (!session.open) {
          lines.push(`未减仓：${position.symbol} ${session.reason}。`)
          audit(auditFile, { event: 'rebalance.skipped', symbol: position.symbol, reason: session.reason })
          continue
        }
        const last = Number(quotes[position.symbol]?.lastDone) || position.avgCost
        const shares = Math.min(position.quantity, Math.floor(remaining / last))
        if (shares <= 0) continue
        const order = {
          symbol: position.symbol,
          side: 'Sell',
          quantity: shares,
          orderType: 'MO',
          price: null,
          currency: position.currency || row.currency,
        }
        const result = await placePaper(order, quotes[position.symbol], row.pool, { role: row.pool, reason: 'rebalance:trim' })
        audit(auditFile, {
          event: 'rebalance.applied',
          pool: row.pool,
          currency: row.currency,
          symbol: position.symbol,
          shares,
          ok: result.ok,
          orderId: result.order?.id ?? null,
        })
        if (result.ok) remaining -= shares * last
        lines.push(
          result.ok
            ? `减仓：${POOL_LABEL[row.pool]} ${position.symbol} ${qty(shares)} 股（约 ${money(shares * last, row.currency)}）`
            : `减仓失败：${position.symbol} [${result.code}] ${result.message}`,
        )
      }
    }
    return lines.join(NL)
  }
}
