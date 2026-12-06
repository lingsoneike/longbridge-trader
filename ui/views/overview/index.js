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
], (locale, primitives, summary, pools, pipelines, limits, performance, learning, guard, rebalance) => {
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

  function OverviewView({ p, onManagePipelines, onWorkspace }) {
    const { reconcile } = p.data
    return h('div', { className: 'lbt-overview' },
      h(SummaryStats, { p }),
      h(AttentionStrip, { p }),
      h(Card, {
        title: t('panel.view.workspace', '工作区'),
        actions: h('button', { type: 'button', className: 'lbt-btn', onClick: onWorkspace }, t('panel.workspace.open', '进入工作区')),
      },
        h('p', { className: 'lbt-muted' }, '在工作区查看当前账户的持仓、委托与票据，并处理可执行的操作。'),
        reconcile?.label ? h('p', { className: reconcile.unknown ? 'lbt-warn' : 'lbt-muted' }, reconcile.label) : null),
      h('div', { className: 'lbt-columns' },
        h('div', { className: 'lbt-col lbt-col-main' },
          h(PoolsCard, { p }),
          h(PipelinesCard, { p, onManage: onManagePipelines })),
        h('div', { className: 'lbt-col lbt-col-side' },
          h(LimitsCard, { p }),
          h(PerformanceCard, { p }),
          h(LearningCard, { p }))),
      h('div', { className: 'lbt-columns lbt-columns-even' },
        h(GuardCard, { p }),
        h(RebalanceCard, { p })))
  }

  return { OverviewView }
})
