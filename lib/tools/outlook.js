/**
 * lb_outlook: audit view of the two pools — realised performance, forecast
 * calibration per role, overconfidence, focus evidence strength and the
 * confidence floor/ceiling table. Read-only.
 */
import { withReviewQuotes } from '../review-sources.js'

export const OUTLOOK_DESCRIPTION =
  '仅本地模拟模式只读复盘：按币种看模拟损益和费用，按角色对比预判命中率、申报与采用概率的 Brier 误差及高把握误判，列出未计分原因和当前证据强度。不是团队业绩或交易授权。'

export const OUTLOOK_PARAMETERS = {
  days: { type: 'number', description: '成交和预判结算窗口天数，默认 30，最多 365。未结预判看全部。' },
}

export function createOutlookTool(deps) {
  const { scope, performanceOf, paper, outlookReport, forecastsState, evidenceState, pools, settings, now = Date.now } = deps
  return async function executeOutlook(args = {}) {
    const start = scope()
    if (start.mode !== 'paper') return '业绩与预判复盘仅在本地模拟模式提供，不代表长桥模拟或实盘账户。'
    const days = Number.isFinite(Number(args.days)) ? Math.max(1, Math.min(365, Math.round(Number(args.days)))) : 30
    return withReviewQuotes(start, deps, quotes => {
      const at = now()
      const perf = performanceOf(paper.state, { days, priceMap: quotes, now: at })
      return outlookReport({ perf, forecastsState, evidenceState, pools, settings, days, now: at })
    })
  }
}
