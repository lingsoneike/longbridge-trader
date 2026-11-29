/**
 * lb_outlook: audit view of the two pools — realised performance, forecast
 * calibration per role, overconfidence, focus evidence strength and the
 * confidence floor/ceiling table. Read-only.
 */
export const OUTLOOK_DESCRIPTION =
  '审计视图：长短线两池的实际业绩（胜率、已实现盈亏、佣金）+ 各角色预判的命中率与 Brier 分数 + ' +
  '「高置信度但判错」的条数 + 当前证据强度能支撑多高的置信度。策略调度 Agent 调整权重前应该先看这里。'

export const OUTLOOK_PARAMETERS = {
  days: { type: 'number', description: '统计窗口天数，默认 30，最多 365。' },
}

export function createOutlookTool({ optionalQuotes, performanceOf, paper, outlookReport, forecastsState, evidenceState, pools, settings, now = Date.now }) {
  return async function executeOutlook(args = {}) {
    const days = Number.isFinite(Number(args.days)) ? Math.max(1, Math.min(365, Math.round(Number(args.days)))) : 30
    const quotes = (await optionalQuotes()) || {}
    const perf = performanceOf(paper.state, { days, priceMap: quotes })
    return outlookReport({ perf, forecastsState, evidenceState, pools, settings, days, now: now() })
  }
}
