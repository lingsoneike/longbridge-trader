// index — 总览负责快速读数与风控；账户明细与操作集中在工作区。
define('views/overview', [
  'core/locale',
  'components/primitives',
  'views/overview/summary',
  'views/overview/pools',
  'views/overview/pipelines',
  'views/overview/limits',
  'views/overview/performance',
  'views/overview/learning',
  'views/overview/guard',
  'views/overview/rebalance',
  'components/ActionList',
], (locale, primitives, summary, pools, pipelines, limits, performance, learning, guard, rebalance, { Expander }) => {
  const { t } = locale
  const { Card } = primitives
  const { SummaryStats, AttentionStrip } = summary
  const { PoolsCard } = pools
  const { PipelinesCard } = pipelines
  const { LimitsCard } = limits
  const { PerformanceCard } = performance
  const { LearningCard } = learning
  const { GuardCard } = guard
  const { RebalanceCard } = rebalance

  function OverviewView({ p, topic, onManagePipelines, onWorkspace }) {
    const { reconcile, exposure, pools: budget } = p.data
    if (topic === 'diagnostics') return h('div', { className: 'lbt-overview' },
      exposure?.gate?.any ? h('section',null,h('div',{className:'lbt-banner lbt-warn'},exposure.label || t('panel.advanced.over','已超过预算，请先核对持仓与订单。')),h(PoolsCard,{p}),h(PipelinesCard,{p,onManage:onManagePipelines})) : null,
      h(GuardCard, { p }), h(LimitsCard, { p }))
    return h('div', { className: 'lbt-overview' },
      h('div', { className: 'lbx-item lba-snapshot' },
        h(SummaryStats, { p }),
        h('div', { className: 'lba-line' }, h(AttentionStrip, { p }),
          h('button', { type: 'button', className: 'lbh-button lbh-primary', onClick: onWorkspace }, t('panel.workspace.open', '进入工作区'))),
        reconcile?.unknown ? h('div', { className: 'lbt-banner lbt-warn', role: 'status' }, reconcile.label || t('panel.advanced.unknown', '有订单结果尚未确认，请先核对，不要重复提交。'))
          : reconcile?.label ? h('div', { className: 'lbt-muted' }, reconcile.label) : null,
        exposure?.gate?.any ? h('div', { className: 'lbt-banner lbt-warn', role: 'status' }, exposure.label || t('panel.advanced.over', '已超过预算，请先核对持仓与订单。')) : null,
        budget?.base?.some(row => row.missing?.length) ? h('div', { className: 'lbt-banner lbt-warn', role: 'status' }, t('panel.advanced.fx', '部分汇率缺失，请展开预算查看详情。')) : null),
      h(GuardCard, { p }),
      h('div', { className: 'lba-group' },
        h('h2', null, t('panel.advanced.reports', '账户明细')),
        h(Expander, { symbol: 'split', title: t('panel.advanced.budget', '预算与交易计划'), description: t('panel.advanced.budgetHint', '查看资金分配、计划用量和持仓偏差') },
          h(PoolsCard, { p }), h(PipelinesCard, { p, onManage: onManagePipelines }), h(RebalanceCard, { p })),
        h(Expander, { symbol: 'pairing', title: t('panel.advanced.safety', '交易限制'), description: t('panel.advanced.safetyHint', '查看当前账户适用的限制和交易时段') }, h(LimitsCard, { p })),
        h(Expander, { symbol: 'limits', title: t('panel.advanced.results', '历史表现'), description: t('panel.advanced.resultsHint', '查看成交、盈亏和 Agent 学习记录') },
          h(PerformanceCard, { p }), h(LearningCard, { p }))))
  }

  return { OverviewView }
})
