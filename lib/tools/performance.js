/**
 * lb_performance: local paper-ledger performance, by pool. Read-only and
 * deliberately honest about where the numbers come from — broker-paper and
 * live accounts are reported by the broker, not by this ledger.
 */
export const PERFORMANCE_DESCRIPTION =
  '按资金池统计交易结果：成交笔数、买卖次数、胜率、已实现盈亏、佣金、持仓浮盈、以及最近每天的实现盈亏。' +
  '数据来自模拟盘账本（实盘只看得到本插件提交的单，不代表全账户）。策略调度 Agent 用它判断该给哪个池加钱。只读。'

export const PERFORMANCE_PARAMETERS = {
  days: { type: 'number', description: '统计最近多少天，默认 30，最大 365。' },
}

export function createPerformanceHandler({ effectiveMode, optionalQuotes, performanceOf, performanceReport, paper, pipelines }) {
  return async function executePerformance(args = {}) {
    if (effectiveMode() === 'broker-paper') {
      throw new Error(
        '[MODE_BROKER_PAPER] 长桥模拟盘的成交与持仓在券商账户里，插件本地 paper.json 不记录这些单；' +
          '请用 lb_orders / lb_positions 查看券商回报，或切回插件模拟盘看本地绩效。',
      )
    }
    const days = Math.min(365, Math.max(1, Math.round(Number(args.days) || 30)))
    const quotes = (await optionalQuotes()) || {}
    const perf = performanceOf(paper.state, { days, priceMap: quotes })
    return performanceReport(perf, { positions: paper.state, pipelines, days })
  }
}
