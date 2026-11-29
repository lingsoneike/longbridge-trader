// Live submission has two decisions that are easy to get wrong and hard to see
// in a review: whether the account can fund the buy at all, and the exact shape
// of the SDK payload (side/type enums, decimal strings, the reconcile remark).

export function buyingPowerRefusal({ side, power, need, currency, venueLabel }) {
  if (side !== 'Buy') return null
  if (power === null) {
    return {
      code: 'LIVE_POWER_UNKNOWN',
      definitive: true,
      message:
        `[LIVE_POWER_UNKNOWN] 读不到 ${currency || ''} 的${venueLabel}购买力（超时/权限/接口异常），` +
        `${venueLabel}买入不在未知余额上提交；稍后重试或先在长桥确认账户状态。`,
    }
  }
  if (need > 0 && need > power) {
    return {
      code: 'BUYING_POWER',
      definitive: true,
      message:
        `[BUYING_POWER] 这笔要 ${need.toFixed(2)} ${currency || ''}，账户可用购买力只有 ${power.toFixed(2)}。` +
        '先把仓位/挂单腾出来，或把数量调小。',
    }
  }
  return null
}

export function submitPayload({ order, clientRequestId, remark, decimal }) {
  const submit = {
    symbol: order.symbol,
    orderType: order.orderType === 'MO' ? 3 : 1,
    side: order.side === 'Buy' ? 1 : 2,
    timeInForce: 1,
    submittedQuantity: decimal(String(order.quantity)),
    clientRequestId,
    // The marker lets lb_orders reconcile an unknown submit with today's
    // broker orders even though OrderDetail does not expose clientRequestId.
    remark: remark || 'dsh',
  }
  if (order.orderType !== 'MO') submit.submittedPrice = decimal(String(order.price))
  return submit
}
