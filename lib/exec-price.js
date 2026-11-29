// execute 前的两道价格闸：行情时效与提案快照漂移。
// 只负责判定与文案；作废票据/落盘留给 handler。
export function staleQuoteMessage({ symbol, age, maxQuoteAgeMs }) {
  if (age === null) {
    return (
      `[STALE_QUOTE] ${symbol} 的行情没有时间戳，无法确认它是不是旧价；` +
      '实盘宁可拒绝也不在无法判定时效的价格上成交，请换一个行情源或稍后重试。'
    )
  }
  if (age > maxQuoteAgeMs) {
    return (
      `[STALE_QUOTE] ${symbol} 的行情已经是 ${Math.round(age / 60000)} 分钟前的，` +
      `超过 maxQuoteAgeMs=${Math.round(maxQuoteAgeMs / 1000)} 秒；实盘不在旧价上成交，请重新取行情。`
    )
  }
  return null
}

export function priceDriftMessage({ symbol, snapshotPrice, livePrice, maxDriftPct, price, pct }) {
  if (!(snapshotPrice > 0) || !(livePrice > 0)) return null
  const drift = Math.abs(livePrice - snapshotPrice) / snapshotPrice
  if (!(drift > maxDriftPct)) return null
  return (
    `[PRICE_DRIFT] ${symbol} 已从提案时的 ${price(snapshotPrice)} 走到 ${price(livePrice)}` +
    `（${pct(drift)}，阈值 ${pct(maxDriftPct)}）。这张票作废，请重新提案。`
  )
}
