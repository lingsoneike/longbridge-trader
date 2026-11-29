// Threshold parsing for `lb_guard`. The handler used to inline this, which made
// the "0 means use the configured value" rule impossible to unit-test without
// booting the whole plugin. Validation stays here so a positive stop loss or a
// negative take profit keeps failing loudly instead of silently never firing.

function pick(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback
  if (Number(value) === 0) return fallback
  return Number.isFinite(Number(value)) ? Number(value) : fallback
}

export function guardThresholds(args, settings) {
  const stopLossPct = pick(args?.stopLossPct, settings.stopLossPct)
  const takeProfitPct = pick(args?.takeProfitPct, settings.takeProfitPct)
  if (!(stopLossPct < 0) || stopLossPct <= -1) {
    throw new Error('stopLossPct 必须是 -1 到 0 之间的负数，例如 -0.08；0 或不填表示用配置值。')
  }
  if (!(takeProfitPct > 0)) {
    throw new Error('takeProfitPct 必须是正数，例如 0.2；0 或不填表示用配置值。')
  }
  return { stopLossPct, takeProfitPct }
}

// 0 is meaningful for maxHoldDays (turn the time rule off), unlike the
// percentage thresholds where 0 means "use the configured value".
export function maxHoldDaysOf(args, settings) {
  const maxHoldDays =
    args?.maxHoldDays === undefined || args?.maxHoldDays === null || args?.maxHoldDays === ''
      ? settings.maxHoldDays
      : Number(args.maxHoldDays)
  if (!Number.isFinite(maxHoldDays) || maxHoldDays < 0) {
    throw new Error('maxHoldDays 必须是 0 或正数；0 表示不按时间平仓。')
  }
  return maxHoldDays
}

export function guardSkippedLines(skipped) {
  return (skipped || []).map(
    (row) =>
      `未评估：${row.symbol}（${row.side === 'short' ? '空头' : '多头'}）` +
      `${row.reason === 'NO_QUOTE' ? '没有可用行情' : '没有有效成本价'}，止损/止盈判断不了。`,
  )
}

export function guardEmptyMessage({ stopLossPct, takeProfitPct, maxHoldDays }) {
  return (
    `没有触发止损/止盈/持有到期的仓位（止损 ${(stopLossPct * 100).toFixed(0)}%、` +
    `止盈 ${(takeProfitPct * 100).toFixed(0)}%、最长持有 ${maxHoldDays || '不限'} 天）。`
  )
}
