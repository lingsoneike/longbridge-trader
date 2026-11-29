// Decide what the panel's "cancel this order" action may cancel.
//
// The local paper ledger is ours. In the broker modes only orders this plugin
// placed may be cancelled: a broker-side manual order belongs to a human, and
// the error text must say so instead of pretending the id is unknown. The
// resolution is pure; the network calls and audits stay in the plugin.
import { isOurLiveOrder, liveIntentFor } from './live-intent-view.js'

function refusal(status, code, message) {
  return { refusal: { status, code, message } }
}

export function cancelTarget({ mode, orderId, liveOrders = [], paperOrders = [] } = {}) {
  const id = String(orderId || '').trim()
  if (!id) return refusal(400, 'BAD_INPUT', 'orderId 不能为空。')

  if (mode === 'broker-paper') {
    const row = liveIntentFor(liveOrders, id)
    if (!row || row.venue !== 'broker-paper' || String(row.orderId || '') !== id) {
      return refusal(409, 'ORDER_NOT_OURS', `订单 ${id} 不在本插件的长桥模拟盘记录里；模拟盘只撤自己提交的单。`)
    }
    return { target: { kind: 'broker-paper', orderId: id } }
  }

  if (mode === 'live') {
    if (!isOurLiveOrder(liveOrders, id)) {
      return refusal(
        409,
        'ORDER_NOT_OURS',
        `订单 ${id} 不在本插件的实盘订单记录里（可能是券商端人工单）。人工单请在券商 App 撤。`,
      )
    }
    return { target: { kind: 'live', orderId: id } }
  }

  const order = (paperOrders || []).find((row) => row?.id === id)
  if (!order) return refusal(404, 'ORDER_UNKNOWN', `模拟账本里没有 ${id}。`)
  return { target: { kind: 'paper', orderId: id, order } }
}

/** Success text for the broker paths; the paper path returns paper.cancel().message. */
export function brokerCancelMessage(kind, orderId) {
  if (kind === 'broker-paper') return `已向长桥模拟账户提交撤单：${orderId}。以券商回报为准。`
  if (kind === 'live') return `已向长桥提交撤单：${orderId}。以券商回报为准。`
  return null
}
