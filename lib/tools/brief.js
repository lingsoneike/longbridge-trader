/**
 * lb_brief: a compressed portfolio brief for the model. Paper mode reads the
 * local ledger (cash, spendable, marks, today's order counts); broker modes
 * read the broker account because the local ledger knows nothing about it.
 */
export const BRIEF_DESCRIPTION =
  '生成组合简报：模式、凭证状态、现金、持仓盈亏、今日成交/挂单，以及（可选）关注标的行情。' +
  '这是给模型看的压缩快照，用于回答“我账户怎么样/今天赚了没”。只读。'

export const BRIEF_PARAMETERS = {
  focus: {
    type: 'array',
    items: { type: 'string' },
    description: '想额外关注的标的，例如 ["700.HK"]，可省略。',
  },
  detail: {
    type: 'string',
    description: 'brief（默认，只给汇总，省 token）或 full（附逐仓明细，等同 lb_positions 简表）。',
  },
}

export function createBriefHandler({
  settings,
  credentials,
  optionalQuotes,
  paper,
  money,
  signed,
  symbolNames,
  positionsTable,
  currencyOfSymbol,
  tradingDayKey,
  num,
  price,
  pct,
  table,
  brokerPaperAccount,
  requireCredentials,
  contexts,
  withTimeout,
  modeOf,
  now = Date.now,
}) {
  return async function executeBrief(args = {}) {
    const mode = modeOf()
    const focus = (args.focus || []).map((s) => String(s).trim().toUpperCase()).filter(Boolean).slice(0, 10)
    const detail = args.detail === 'full' ? 'full' : 'brief'
    const resolved = await credentials()
    const lines = []
    lines.push(`模式：${mode === 'live' ? '实盘' : mode === 'broker-paper' ? '长桥模拟盘' : '插件模拟盘'}`)
    lines.push(`凭证：${resolved.creds ? `已配置（${resolved.source}）` : '未配置'}`)

    if (mode === 'paper') {
      const quotes = await optionalQuotes(focus)
      const snapshot = paper.snapshot(quotes)
      const cash = Object.entries(paper.state.cash)
        .filter(([, v]) => v !== 0)
        .map(([c, v]) => `${c} ${money(v)}`)
        .join('，')
      // Show what can actually be spent: resting buy orders and short margin are
      // already committed even though they still sit in the cash balance.
      const spendable = Object.keys(paper.state.cash)
        .filter((currency) => Number(paper.state.cash[currency]) !== 0)
        .map((currency) => `${currency} ${money(paper.availableCash(currency))}`)
        .join('，')
      lines.push(`现金：${cash || '—'}${spendable ? `（可用 ${spendable}）` : ''}`)
      for (const [currency, totals] of Object.entries(snapshot.byCurrency)) {
        lines.push(`${currency} 持仓市值 ${money(totals.marketValue)}，浮盈 ${signed(totals.unrealizedPnl, currency)}`)
      }
      if (snapshot.rows.length) {
        const names = await symbolNames(snapshot.rows.map((row) => row.symbol))
        for (const row of snapshot.rows) row.symbolName = names.get(String(row.symbol).toUpperCase()) || null
      }
      if (detail === 'full') lines.push(snapshot.rows.length ? positionsTable(snapshot.rows) : '（空仓）')
      else if (snapshot.rows.length) lines.push(`持仓 ${snapshot.rows.length} 只；逐仓明细用 lb_positions 或 detail="full"。`)
      const todayOrders = paper.state.orders.filter((o) => {
        const currency = o.currency || currencyOfSymbol(o.symbol)
        const at = Date.parse(o.createdAt)
        if (!Number.isFinite(at)) return false
        return tradingDayKey(currency, at) === tradingDayKey(currency, now())
      })
      lines.push(
        `今日委托 ${todayOrders.length} 笔：成交 ${todayOrders.filter((o) => o.status === 'Filled').length}，` +
          `挂单 ${todayOrders.filter((o) => o.status === 'New').length}，` +
          `拒绝 ${todayOrders.filter((o) => o.status === 'Rejected').length}`,
      )
      if (focus.length) {
        const rows = [['代码', '最新', '涨跌幅']]
        for (const symbol of focus) {
          const q = quotes?.[symbol]
          const last = num(q?.lastDone)
          const prev = num(q?.prevClose)
          rows.push([symbol, price(last), prev > 0 ? pct((last - prev) / prev) : '—'])
        }
        lines.push('', '关注：', table(rows))
      }
    } else {
      const creds = mode === 'broker-paper' ? (await brokerPaperAccount()).creds : await requireCredentials()
      const { trade } = contexts(creds)
      const [balances, positions] = await Promise.all([
        withTimeout(trade.accountBalance(), settings.quoteTimeoutMs, '拉取余额'),
        withTimeout(trade.stockPositions(), settings.quoteTimeoutMs, '拉取持仓'),
      ])
      for (const b of balances || []) {
        lines.push(`${b.currency}：总现金 ${money(b.totalCash)}，购买力 ${money(b.buyPower)}`)
      }
      const count = (positions.channels || []).reduce((sum, c) => sum + (c.positions || []).length, 0)
      lines.push(`持仓 ${count} 只（详情用 lb_positions）。`)
    }
    return lines.join('\n')
  }
}
