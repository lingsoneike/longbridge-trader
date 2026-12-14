/**
 * The broker submit path of `lb_execute_ticket` (live and broker-paper).
 *
 * The daily slot is reserved before the round-trip so two concurrent executes
 * cannot both pass the limit; a definitive rejection gives it back, while an
 * unknown outcome (timeout / socket reset) keeps the ticket burnt and marks it
 * unconfirmed — retrying is the one action that must not happen.
 */

import { paperJournalRef } from './paper-journal-scope.js'

export function createExecLive(deps = {}) {
  const required = [
    'bumpDaily',
    'bumpPipelineDaily',
    'unbumpDaily',
    'unbumpPipelineDaily',
    'placeLive',
    'isUnknownSubmitOutcome',
    'markTicketUnconfirmed',
    'releaseTicket',
    'persistState',
    'burnJournal',
    'audit',
    'auditFile',
    'rememberOrder',
    'rememberLiveOrder',
    'isPendingOrderStatus',
    'describeOrder',
    'price',
  ]
  for (const name of required) {
    if (deps[name] === undefined) throw new TypeError(`createExecLive 需要 ${name}。`)
  }
  const {
    bumpDaily,
    bumpPipelineDaily,
    unbumpDaily,
    unbumpPipelineDaily,
    placeLive,
    onUnknown,
    isUnknownSubmitOutcome,
    markTicketUnconfirmed,
    releaseTicket,
    persistState,
    burnJournal,
    audit,
    auditFile,
    rememberOrder,
    rememberLiveOrder,
    isPendingOrderStatus,
    describeOrder,
    price,
  } = deps

  return async function runLiveExecution({ creds, order, remark, meta, ticketId, pending, mode, brokerVenue, shadowBroker }) {
    // Reserve the daily slot before the broker round-trip: two concurrent live
    // executes would otherwise both pass the check and both bump afterwards.
    // A definitive rejection gives the slot back below. Broker paper is
    // unlimited and must not consume the live daily quota.
    meta.preCounted = true
    meta.expectedMode = meta.expectedMode || mode
    if (!brokerVenue) {
      bumpDaily(order.notional, order.currency)
      if (meta.pipeline) bumpPipelineDaily(meta.pipeline, order.notional, order.currency)
    } else {
      meta.counters = false
    }

    let result
    try {
      result = await placeLive(creds, order, remark, meta)
    } catch (error) {
      const message = String(error?.message || '')
      // A timeout may have reached the broker: the order could exist, so the
      // ticket must stay burnt. A clean rejection or a pre-submit failure means
      // nothing was placed — give the ticket and the daily slot back.
      // Structured, not text-matched: placeLive marks a broker refusal as
      // definitive; a timeout or a socket error leaves the outcome unknown and
      // the ticket burnt, because the order may well exist.
      const unknownOutcome = isUnknownSubmitOutcome(error)
      if (!unknownOutcome) {
        if (!brokerVenue) {
          unbumpDaily(order.notional, order.currency)
          if (meta.pipeline) unbumpPipelineDaily(meta.pipeline, order.notional, order.currency)
        }
        persistState()
        const released = releaseTicket(ticketId, { reason: message.slice(0, 160) })
        if (released.ok && persistState()) {
          burnJournal.unburn(ticketId)
          audit(auditFile, { event: 'ticket.released', ticketId, reason: message.slice(0, 160) })
        }
      } else {
        // The order may exist at the broker. Keep the ticket burnt but say so
        // in its state: retrying is the one action that must not happen.
        const unconfirmed = markTicketUnconfirmed(ticketId, { reason: message.slice(0, 160) })
        persistState()
        audit(auditFile, {
          event: 'ticket.unconfirmed',
          ticketId,
          reason: message.slice(0, 160),
          state: unconfirmed.ok ? 'unconfirmed' : 'unchanged',
        })
        try {
          onUnknown?.(ticketId)
        } catch {
          // A failed follow-up reconcile must not change the order outcome.
        }
        error.message =
          `[BROKER_UNCONFIRMED] ${message}` +
          `｜这笔单可能已经到券商：票据 ${ticketId} 已标为 unconfirmed，不要重复提交；` +
          `用 lb_orders scope=today 核对 remark lbt:${ticketId}，查到后按回报处理。`
      }
      throw error
    }

    // A terminal partial fill should not consume the whole planned notional:
    // with a 10% fill the old code still counted 100% against today's cap.
    // Unknown/pending outcomes keep the conservative planned amount.
    const filledQty = Number(result.filled)
    const filledAvg = Number(result.avgPrice)
    const terminalStatus = Number.isFinite(Number(result.statusCode)) && !isPendingOrderStatus(result.statusCode)
    if (!brokerVenue && terminalStatus && filledQty > 0 && filledQty < order.quantity && filledAvg > 0) {
      const actualNotional = filledQty * filledAvg
      unbumpDaily(order.notional, order.currency)
      bumpDaily(actualNotional, order.currency)
      if (meta.pipeline) {
        unbumpPipelineDaily(meta.pipeline, order.notional, order.currency)
        bumpPipelineDaily(meta.pipeline, actualNotional, order.currency)
      }
      audit(auditFile, {
        event: 'daily.adjusted',
        ticketId,
        orderId: result.orderId,
        planned: order.notional,
        filled: actualNotional,
        filledQuantity: filledQty,
      })
    }

    rememberOrder({ ...order, ticketId })
    // The broker accepted it: record the id so only this plugin can cancel it
    // without an explicit override.
    rememberLiveOrder({
      ...(brokerVenue ? { paperRef: paperJournalRef(creds) } : {}),
      orderId: result.orderId,
      symbol: order.symbol,
      pipeline: pending.pipeline || null,
      clientRequestId: result.clientRequestId,
      ticketId,
      venue: meta.venue,
    })
    const liveStateSaved = persistState()
    if (!liveStateSaved) {
      audit(auditFile, { event: 'state.persist_failed', after: 'live order', orderId: result.orderId })
    }
    audit(auditFile, {
      event: 'ticket.executed',
      ticketId,
      pipeline: pending?.pipeline ?? null,
      symbol: order?.symbol ?? null,
      notional: order?.notional ?? null,
      venue: meta.venue,
      mode,
      request: order,
      orderId: result.orderId,
      status: result.status,
      filled: result.filled,
    })

    if (brokerVenue) {
      return [
        `[broker-paper${shadowBroker ? ' 影子单' : ''}] 已按票据 ${ticketId} 提交到长桥模拟账户：${describeOrder(order)}`,
        `订单号：${result.orderId}，券商回报状态 ${result.status}${result.filled ? `，已成交 ${result.filled}` : ''}` +
          (result.avgPrice ? `，成交均价 ${price(result.avgPrice)}` : ''),
        result.filled
          ? '这笔单进的是长桥模拟账户，不是插件本地 paper.json；用 lb_positions / lb_orders 复核。'
          : '订单已提交但尚未回报成交；用 lb_orders scope=detail 跟踪，别重复下单。',
        shadowBroker
          ? '（实盘低置信度影子单：只提交到长桥模拟账户，未产生任何真实订单，也不占实盘额度。）'
          : null,
        liveStateSaved
          ? null
          : '⚠️ 订单已被券商接受，但 state.json 写盘失败：重启后本插件可能忘记这个订单号，撤单前先用 lb_orders/券商客户端核对。',
      ]
        .filter((line) => line !== null)
        .join('\n')
    }
    return [
      `[live] 已按票据 ${ticketId} 提交真实订单：${describeOrder(order)}`,
      `订单号：${result.orderId}，券商回报状态 ${result.status}${result.filled ? `，已成交 ${result.filled}` : ''}` +
        (result.avgPrice ? `，成交均价 ${price(result.avgPrice)}` : ''),
      result.filled
        ? '这件事已经进了实盘账：记得用 lb_positions / lb_orders 复核，别在模拟盘上重复记账。'
        : '订单已提交但尚未回报成交；用 lb_orders scope=detail 跟踪，别重复下单。',
      liveStateSaved
        ? null
        : '⚠️ 订单已被券商接受，但 state.json 写盘失败：重启后本插件可能忘记这个订单号，撤单前先用 lb_orders/券商客户端核对。',
    ]
      .filter((line) => line !== null)
      .join('\n')
  }
}
