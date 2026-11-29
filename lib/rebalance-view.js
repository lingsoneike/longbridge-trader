// Rendering for the `lb_rebalance` plan table. The numbers come from
// `rebalancePlan`; this module only decides labels and column text so the
// handler keeps the execution path (TRIM via placePaper) and the audit trail.

const ACTION_LABEL = {
  OK: '—',
  TRIM: '减仓',
  ADD: '加仓（仅建议）',
}

export function rebalanceTitle(weights, minDriftPct) {
  return (
    `目标权重：短线 ${(weights.short * 100).toFixed(0)}% / 长线 ${(weights.long * 100).toFixed(0)}%` +
    `（偏离阈值 ${(minDriftPct * 100).toFixed(0)}pp）`
  )
}

export function rebalanceRows(planRows, { poolLabel, money }) {
  const rows = [['资金池', '币种', '持仓市值', '占比', '目标', '偏离', '动作', '应调整']]
  for (const row of planRows || []) {
    const label = ACTION_LABEL[row.action] || ACTION_LABEL.OK
    rows.push([
      poolLabel[row.pool],
      row.currency,
      money(row.value, row.currency),
      `${(row.share * 100).toFixed(2)}%`,
      `${(row.target * 100).toFixed(2)}%`,
      `${row.drift >= 0 ? '+' : ''}${(row.drift * 100).toFixed(1)}pp`,
      label,
      row.action === 'OK' ? '—' : money(row.amount, row.currency),
    ])
  }
  return rows
}
