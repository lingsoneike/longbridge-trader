// lb_execute_ticket 的三道前置闸：票据状态、burn journal、模式归属。
// 都是纯判断，把「为什么拒绝」收在这里，handler 只负责取数与副作用。
export function ticketBlockMessage({ ticketId, pending, priorOrderId = null, burnedAt = null }) {
  if (!pending) return `[NOT_FOUND] 没有提案 ${ticketId}。`
  if (pending.status === 'used') {
    return (
      `[ALREADY_USED] 提案 ${ticketId} 已经执行过了` +
      (priorOrderId
        ? `，券商订单号 ${priorOrderId}`
        : '，券商订单号没有记下来（可能是模拟盘成交或回报未回写）') +
      '。不要重复下单；用 lb_orders scope=detail 复核。'
    )
  }
  if (pending.status === 'unconfirmed') {
    return (
      `[BROKER_UNCONFIRMED] 提案 ${ticketId} 上次提交超时，不能再次执行。` +
      `用 lb_orders scope=today 找 remark lbt:${ticketId}：找到了按回报记账，没找到先用 lb_status 看对账结果。`
    )
  }
  if (pending.status !== 'approved') {
    return `[NOT_APPROVED] 提案 ${ticketId} 当前是 ${pending.status}，先通过 lb_review。`
  }
  // A journal entry only burns the ticket that existed when it was written:
  // after state.json loss, ids restart at T000001 and must not inherit the burn.
  if (burnedAt && Number(pending.createdAt) <= burnedAt) {
    return `[TICKET_BURNED] 提案 ${ticketId} 已经作废（执行或价格漂移后状态未能落盘），不能再执行。`
  }
  return null
}

export function ticketVenues({ pending, mode }) {
  const shadow = pending.book === 'paper' && mode === 'live'
  const shadowBroker = pending.book === 'broker-paper' && mode === 'live'
  const brokerVenue = mode === 'broker-paper' || shadowBroker
  const liveLike = (mode === 'live' || mode === 'broker-paper') && !shadow
  return { shadow, shadowBroker, brokerVenue, liveLike }
}

export function tokenAudienceMessage({ mode, shadow, shadowBroker, brokerVenue, kind }) {
  // A paper-trading token must never reach the live submit path. The broker
  // would accept it and fill the paper account while the plugin reports live.
  if (mode === 'live' && !shadow && !shadowBroker && kind === 'paper') {
    return (
      '[PAPER_TOKEN] 当前 OpenAPI 凭证是模拟盘 token（lb_papertrading），不能执行实盘订单。' +
      '请换回实盘 accessToken，或切回模拟盘。'
    )
  }
  // And the reverse: a live token must never silently trade the paper account.
  if (brokerVenue && kind !== 'paper') {
    return (
      '[PAPER_TOKEN_REQUIRED] 当前 OpenAPI 凭证不是模拟盘 token（lb_papertrading），' +
      '长桥模拟盘模式拒绝执行；请换回模拟盘 token，或切回实盘。'
    )
  }
  return null
}
