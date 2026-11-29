// Confidence explanation: claimed vs evidence cap vs calibration. Pure over the
// info object `confidenceFor` returns.
export function confidenceLines(info, symbol) {
  const { agg, resolved, stats } = info
  const pctText = (v) => `${(Number(v) * 100).toFixed(0)}%`
  const lines = []
  if (resolved.ok) {
    const head = resolved.clamped
      ? `置信度：申报 ${pctText(info.claimed)}，证据只能支撑 ${pctText(resolved.cap)}，已下调生效为 ${pctText(resolved.effective)}`
      : `置信度：${pctText(resolved.effective)}（证据上限 ${pctText(resolved.cap)}）`
    lines.push(head)
  }
  if (symbol) {
    lines.push(
      `证据强度：${(agg.strength * 100).toFixed(0)}%，独立来源 ${agg.independent} 个` +
        (agg.conflict ? '（方向互相矛盾，已扣分）' : '') +
        (agg.independent === 0 ? '（没有登记证据，只能给到最低线）' : ''),
    )
  }
  if (stats?.total) {
    lines.push(
      `历史校准：${stats.settled} 条已结算，命中率 ${stats.hitRate === null ? '—' : `${(stats.hitRate * 100).toFixed(0)}%`}` +
        `，预判系数 ${stats.delta >= 0 ? '+' : ''}${(stats.delta * 100).toFixed(0)} 个百分点` +
        (stats.overdue.length ? `；${stats.overdue.length} 条预判已到期未结算` : ''),
    )
  }
  if (info.tradeDelta) {
    lines.push(
      `成交校准：这个角色的已平仓交易把置信度${info.tradeDelta > 0 ? '上调' : '下调'} ${Math.abs(info.tradeDelta * 100).toFixed(0)} 个百分点（≥5 笔已平仓才生效）`,
    )
  }
  return lines
}
