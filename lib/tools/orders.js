/**
 * lb_orders: today / history / detail across four books.
 *
 *   paper        local ledger orders
 *   shadow       live without OpenAPI creds: only the simulated shadow fills
 *   broker-paper Longbridge paper account
 *   live         broker orders, plus local intents the broker has not reported
 *
 * "Today" always follows the exchange day of the order's own currency.
 */
import { journalScope, paperJournalRef } from '../paper-journal-scope.js'

export const ORDERS_DESCRIPTION =
  '查看订单：今日委托、历史委托或单笔明细。插件模拟盘读本地账本，长桥模拟盘和实盘读券商订单；' +
  '实盘模式没有 OpenAPI 凭证时只读展示模拟账本里的影子单（book=shadow），不会假装看得到券商委托。只读。'

export const ORDERS_PARAMETERS = {
  scope: { type: 'string', enum: ['today', 'history', 'detail'], description: 'today（默认）/ history / detail' },
  orderId: { type: 'string', description: 'scope=detail 时必填。' },
  symbol: { type: 'string', description: '只看某个标的。' },
  limit: { type: 'number', description: '最多返回条数，默认 20，最大 100。' },
  fields: {
    type: 'array',
    items: { type: 'string' },
    description:
      '只返回这些列，例如 ["id","symbol","status"]；可用：id、symbol、side、quantity、price、book、status、time、remark（不同账本支持的列略有差异）。',
  },
}

export function createOrdersTool({
  modeOf,
  brokerPaperAccount,
  paper,
  persisted,
  clampLimit,
  formatPaperOrderDetail,
  formatLiveOrderDetail,
  filterOrderRows,
  currencyOfSymbol,
  tradingDayKey,
  sessionNow,
  qty,
  price,
  ts,
  table,
  credentials,
  contexts,
  withTimeout,
  settings,
  epochOf = () => 0,
  currentPaperRef,
  syncLiveIntents,
  loadSdk,
  enumName,
}) {
  return async function executeOrders(args = {}) {
    const epoch = epochOf()
    const mode = modeOf()
    const checkScope = () => {
      if (epoch !== epochOf() || mode !== modeOf()) throw new Error('账户模式已变更，请刷新订单。')
    }
    const scope = String(args.scope || 'today').toLowerCase()
    const limit = clampLimit(args.limit)
    // Broker-paper must read the paper account, not whichever credentials the
    // live path would resolve: otherwise its "today" view shows real orders.
    const brokerAccount = mode === 'broker-paper' ? await brokerPaperAccount() : null
    const paperRef = paperJournalRef(brokerAccount?.creds)
    const verifyPaper = async () => {
      if (brokerAccount && currentPaperRef && (!paperRef || await currentPaperRef() !== paperRef)) {
        throw new Error('模拟凭证已变更，请刷新订单。')
      }
    }

    if (mode === 'paper') {
      if (scope === 'detail') {
        const order = paper.state.orders.find((o) => o.id === String(args.orderId || ''))
        if (!order) throw new Error(`模拟盘没有订单 ${args.orderId || ''}。`)
        return formatPaperOrderDetail(order)
      }
      let orders = [...paper.state.orders].reverse()
      if (args.symbol) orders = orders.filter((o) => o.symbol === String(args.symbol).toUpperCase())
      if (scope === 'today') {
        // "Today" is the exchange day of the order's own currency: a US order
        // placed at 22:00 HKT belongs to the US session, not to tomorrow.
        orders = orders.filter((o) => {
          const currency = o.currency || currencyOfSymbol(o.symbol)
          const at = Date.parse(o.createdAt)
          if (!Number.isFinite(at)) return false
          return tradingDayKey(currency, at) === tradingDayKey(currency, sessionNow())
        })
      }
      const totalOrders = orders.length
      orders = orders.slice(0, limit)
      if (!orders.length) return '（没有订单）'
      const rows = [['订单号', '代码', '方向', '数量', '价格', '账本', '状态', '时间']]
      for (const o of orders) {
        rows.push([
          o.id,
          o.symbol,
          o.side === 'Buy' ? '买入' : '卖出',
          qty(o.quantity),
          o.avgFillPrice ? price(o.avgFillPrice) : o.limitPrice ? price(o.limitPrice) : '市价',
          o.book === 'shadow' ? '影子单' : '模拟盘',
          o.status,
          ts(o.createdAt).slice(5),
        ])
      }
      const truncated =
        totalOrders > orders.length
          ? `\n（已截断：返回 ${orders.length}/${totalOrders} 条，用 limit 收窄或翻页。）`
          : ''
      return `【模拟盘 ${scope === 'today' ? '今日' : '历史'}订单】\n${table(filterOrderRows(rows, args.fields, 'paper'))}${truncated}`
    }

    checkScope()
    if (mode === 'broker-paper' && !brokerAccount?.trade) throw new Error('长桥模拟账户不可用。')
    const resolvedNow = brokerAccount ? null : await credentials()
    checkScope()
    if (!brokerAccount && !resolvedNow.creds) {
      // Live mode without broker credentials: the only orders this plugin owns are
      // the shadow fills in the simulated ledger, so show those instead of failing.
      const shadowOrders = paper.state.orders.filter((o) => o.book === 'shadow')
      const lines = ['（没有长桥 OpenAPI 凭证：券商侧委托读不到。下面是模拟账本里实盘模式下的影子单。）']
      if (!shadowOrders.length) {
        lines.push('（还没有影子单）')
      } else {
        const rows = [['订单号', '代码', '方向', '数量', '价格', '状态', '时间']]
        const shown = shadowOrders.slice(-limit).reverse()
        for (const o of shown) {
          rows.push([
            o.id,
            o.symbol,
            o.side === 'Buy' ? '买入' : '卖出',
            qty(o.quantity),
            o.avgFillPrice ? price(o.avgFillPrice) : price(o.limitPrice),
            o.status,
            ts(o.createdAt).slice(5),
          ])
        }
        lines.push(table(filterOrderRows(rows, args.fields, 'shadow')))
        if (shadowOrders.length > shown.length) {
          lines.push(`（已截断：返回 ${shown.length}/${shadowOrders.length} 条，用 limit 收窄或翻页。）`)
        }
      }
      return lines.join('\n')
    }
    const creds = brokerAccount ? brokerAccount.creds : resolvedNow.creds
    const { trade } = brokerAccount || contexts(creds)
    if (scope === 'detail') {
      if (!args.orderId) throw new Error('scope=detail 时必须给 orderId。')
      const detail = await withTimeout(trade.orderDetail(String(args.orderId)), settings.quoteTimeoutMs, '拉取订单明细')
      await verifyPaper()
      checkScope()
      return formatLiveOrderDetail(detail)
    }
    const options = { symbol: args.symbol ? String(args.symbol).toUpperCase() : undefined }
    const orders =
      scope === 'history'
        ? await withTimeout(trade.historyOrders(options), settings.quoteTimeoutMs, '拉取历史订单')
        : await withTimeout(trade.todayOrders(options), settings.quoteTimeoutMs, '拉取今日订单')
    await verifyPaper()
    checkScope()
    if (scope === 'today' && !args.symbol) await syncLiveIntents(trade, orders, mode, paperRef)
    checkScope()
    const rows = [['订单号', '代码', '方向', '数量/成交', '价格', '状态', '时间', '备注']]
    for (const o of (orders || []).slice(0, limit)) {
      rows.push([
        o.orderId,
        o.symbol,
        o.side === 2 || o.side === 'Sell' ? '卖出' : '买入',
        `${qty(o.quantity)}/${qty(o.executedQuantity)}`,
        o.price === null ? '市价' : price(o.price),
        enumName(loadSdk().OrderStatus, o.status),
        ts(o.submittedAt),
        o.remark || o.msg || '',
      ])
    }
    const journal = journalScope(persisted.liveOrders, mode, paperRef)
    if (scope === 'today') {
      const unknown = journal.rows.filter(row => !row.orderId && row.state !== 'rejected')
      for (const row of unknown.slice(-limit)) {
        rows.push([
          '（券商未回报）',
          row.symbol || '—',
          row.side === 'Sell' ? '卖出' : '买入',
          qty(row.quantity),
          '—',
          row.state === 'submitting' ? '提交中/未知' : '结果未知',
          ts(row.at),
          row.clientRequestId ? `crid ${String(row.clientRequestId).slice(0, 8)}` : '',
        ])
      }
    }
    const brokerTotal = (orders || []).length
    const brokerTruncated = brokerTotal > Math.min(brokerTotal, limit)
    const text = rows.length > 1
      ? `【${mode === 'broker-paper' ? '长桥模拟盘' : '实盘'}订单】\n${table(filterOrderRows(rows, args.fields, 'broker'))}` +
          (brokerTruncated ? `\n（已截断：返回 ${limit}/${brokerTotal} 条，用 limit 收窄或翻页。）` : '')
      : '（没有订单）'
    return journal.unverified ? `${text}\n另有 ${journal.unverified} 笔旧委托无法确认属于当前模拟凭证，请核对原账户流水，不要重复提交。` : text
  }
}
