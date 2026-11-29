// Human-readable detail blocks for paper/shadow and live orders.
//
// Kept out of index.js so `lb_orders scope=detail` formatting can be tested
// without booting the whole plugin or touching a broker SDK.
import { money, price, qty, ts } from './format.js'
import { currencyOf } from './paper.js'

export function formatPaperOrderDetail(order) {
  return [
    `订单号：${order.id}（${order.book === 'shadow' ? '影子单：实盘模式下的模拟账本' : '模拟盘'}）`,
    `代码：${order.symbol}（${currencyOf(order.symbol)}）`,
    `方向：${order.side === 'Buy' ? '买入' : '卖出'}`,
    `数量：${qty(order.quantity)}，已成 ${qty(order.filledQuantity ?? 0)}`,
    `委托价：${order.limitPrice === null || order.limitPrice <= 0 ? '市价' : price(order.limitPrice)}，成交价：${order.avgFillPrice == null ? '未成交' : price(order.avgFillPrice)}`,
    `状态：${order.status}${order.reason ? `（${order.reason}）` : ''}`,
    `佣金（估算）：${money(order.commission ?? 0, order.currency)}`,
    `创建：${ts(order.createdAt)}${order.filledAt ? `，成交：${ts(order.filledAt)}` : ''}`,
  ].join('\n')
}

export function formatLiveOrderDetail(detail) {
  return [
    `订单号：${detail.orderId}`,
    `代码：${detail.symbol} ${detail.stockName || ''}`,
    `方向：${detail.side === 2 ? '卖出' : '买入'}　数量：${qty(detail.quantity)}，已成 ${qty(detail.executedQuantity)}`,
    `价格：${detail.price === null ? '市价' : price(detail.price)}，成交均价：${price(detail.executedPrice)}`,
    `状态：${detail.status}`,
    `提交：${ts(detail.submittedAt)}　备注：${detail.msg || '—'}`,
  ].join('\n')
}
