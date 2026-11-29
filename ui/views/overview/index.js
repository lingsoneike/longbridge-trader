// index — 交易总览的排版。
// 左栏是「正在发生什么」（持仓/挂单/票据），右栏是「额度与管线」，
// 底部是小卡片（巡检、再平衡）。断点在 responsive.js 里，1100px 折成一列。
define('views/overview', [
  'views/overview/summary',
  'views/overview/pools',
  'views/overview/pipelines',
  'views/overview/limits',
  'views/overview/performance',
  'views/overview/learning',
  'views/overview/positions',
  'views/overview/orders',
  'views/overview/tickets',
  'views/overview/guard',
  'views/overview/rebalance',
], (summary, pools, pipelines, limits, performance, learning, positions, orders, tickets, guard, rebalance) => {
  const { SummaryStats, AttentionStrip } = summary
  const { PoolsCard } = pools
  const { PipelinesCard } = pipelines
  const { LimitsCard } = limits
  const { PerformanceCard } = performance
  const { LearningCard } = learning
  const { PositionsCard } = positions
  const { OrdersCard } = orders
  const { TicketsCard } = tickets
  const { GuardCard } = guard
  const { RebalanceCard } = rebalance

  function OverviewView({ p, onManagePipelines }) {
    return h('div', { className: 'lbt-overview' },
      h(SummaryStats, { p }),
      h(AttentionStrip, { p }),
      h('div', { className: 'lbt-columns' },
        h('div', { className: 'lbt-col lbt-col-main' },
          h(PositionsCard, { p }),
          h(OrdersCard, { p }),
          h(TicketsCard, { p })),
        h('div', { className: 'lbt-col lbt-col-side' },
          h(PoolsCard, { p }),
          h(PipelinesCard, { p, onManage: onManagePipelines }),
          h(LimitsCard, { p }),
          h(PerformanceCard, { p }),
          h(LearningCard, { p }))),
      h('div', { className: 'lbt-columns lbt-columns-even' },
        h(GuardCard, { p }),
        h(RebalanceCard, { p })))
  }

  return { OverviewView }
})
