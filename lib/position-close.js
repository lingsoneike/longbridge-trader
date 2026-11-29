// Planning for the panel's "close this paper position" action.
//
// The panel may only flatten the local paper book: a live or broker-paper
// position is closed at the venue, never by one authenticated POST. The rules
// are pure so the error precedence (mode → position → confirm → session) is
// pinned by tests instead of by whichever check happens to run first.

function refusal(status, code, message) {
  return { refusal: { status, code, message } }
}

/** Resolve the paper position/short a close would act on, or the first refusal. */
export function positionCloseTarget({ mode, symbol, positions, shorts, confirm } = {}) {
  if (mode === 'live') {
    return refusal(409, 'MODE_LIVE', '实盘平仓请走券商侧或 lb_propose 卖出提案；面板只平模拟盘。')
  }
  if (mode === 'broker-paper') {
    return refusal(
      409,
      'MODE_BROKER_PAPER',
      '长桥模拟盘的持仓在券商账户里，面板不替你平仓；请在长桥客户端操作，或走 lb_propose 卖出提案。',
    )
  }
  const sym = String(symbol || '').trim().toUpperCase()
  const position = (positions || {})[sym]
  const short = (shorts || {})[sym]
  const closingShort = !position && short && Number(short.quantity) > 0
  if ((!position || !(Number(position.quantity) > 0)) && !closingShort) {
    return refusal(404, 'NO_POSITION', `模拟盘没有 ${sym || '（未指定）'} 的持仓或空头。`)
  }
  const expected = `CLOSE ${sym}`
  if (String(confirm || '').trim().toUpperCase() !== expected) {
    return refusal(400, 'CONFIRM_REQUIRED', `平仓要把 confirm 设成 "${expected}"。`)
  }
  const source = closingShort ? short : position
  return {
    target: {
      symbol: sym,
      expected,
      closingShort: Boolean(closingShort),
      quantity: Number(source.quantity),
      side: closingShort ? 'Buy' : 'Sell',
      pool: source.pool,
      pipeline: source.pipeline,
      book: source.book === 'shadow' ? 'shadow' : 'paper',
      currency: source.currency || null,
    },
  }
}

/** A market close outside the session would invent a fill, so it is refused. */
export function positionCloseSessionRefusal(symbol, session) {
  if (session?.open) return null
  return {
    status: 409,
    code: 'MARKET_CLOSED',
    message: `${symbol} 所属市场当前${session?.reason || '休市'}，平仓要等开盘。`,
  }
}
