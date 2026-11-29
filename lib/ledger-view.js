// Pipeline ledger presentation: a compact summary and the "what is this team
// good at" arithmetic. No store access, so both are testable with plain stats.
export function ledgerSummary(stats) {
  return {
    fills: stats.fills,
    closes: stats.closes,
    wins: stats.wins,
    losses: stats.losses,
    winRate: stats.winRate,
    realized: stats.realized,
    commission: stats.commission,
    avgHoldDays: stats.avgHoldDays,
    lastFillAt: stats.lastFillAt,
    best: stats.best,
    worst: stats.worst,
  }
}

/** "What is this pipeline good at", derived only from the fills it owned. */
export function ledgerStrengths(stats, { currency = '' } = {}) {
  const closed = Object.values(stats.bySymbol || {}).filter((row) => row.closes > 0)
  const sorted = [...closed].sort((a, b) => b.realized - a.realized)
  const bestSymbols = sorted.filter((row) => row.realized > 0).slice(0, 3)
  const worstSymbols = sorted
    .filter((row) => row.realized < 0)
    .sort((a, b) => a.realized - b.realized)
    .slice(0, 3)
  const lines = []
  if (stats.closes > 0) {
    const rate = stats.winRate === null ? '—' : `${Math.round(stats.winRate * 100)}%`
    lines.push(`已平仓 ${stats.closes} 笔，胜 ${stats.wins} / 负 ${stats.losses}（胜率 ${rate}）`)
    lines.push(`已实现 ${stats.realized.toFixed(2)} ${currency}，佣金 ${stats.commission.toFixed(2)} ${currency}`)
    if (stats.avgHoldDays !== null) lines.push(`平均持有 ${stats.avgHoldDays.toFixed(1)} 天`)
    if (bestSymbols.length) {
      const top = bestSymbols[0]
      lines.push(`最擅长 ${top.symbol}：${top.realized.toFixed(2)} ${currency}（${top.wins} 胜 / ${top.losses} 负）`)
    }
    if (worstSymbols.length) {
      const bottom = worstSymbols[0]
      lines.push(`最吃亏 ${bottom.symbol}：${bottom.realized.toFixed(2)} ${currency}（${bottom.wins} 胜 / ${bottom.losses} 负）`)
    }
    if (stats.best) lines.push(`单笔最好 ${stats.best.symbol} +${Number(stats.best.realized).toFixed(2)} ${currency}`)
    if (stats.worst) lines.push(`单笔最差 ${stats.worst.symbol} ${Number(stats.worst.realized).toFixed(2)} ${currency}`)
  } else if (stats.fills > 0) {
    lines.push(`有 ${stats.fills} 笔成交，还没有平仓——暂时看不出擅长什么。`)
  } else {
    lines.push('还没有成交记录：等这个团队真正下过单、平过仓之后这里才有数据。')
  }
  return {
    lines,
    bestSymbols: bestSymbols.map((row) => ({ symbol: row.symbol, realized: row.realized, wins: row.wins, losses: row.losses })),
    worstSymbols: worstSymbols.map((row) => ({ symbol: row.symbol, realized: row.realized, wins: row.wins, losses: row.losses })),
    sample: stats.closes,
    thin: stats.closes < 5,
  }
}
