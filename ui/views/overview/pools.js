// pools — 长短线资金池：权重 + 各币种预算/已用/可用。
define('views/overview/pools', ['core/format', 'core/constants', 'components/primitives', 'components/table'], (format, constants, primitives, table) => {
  const { num, pct } = format
  const { POOL_LABEL } = constants
  const { Card } = primitives
  const { Table } = table

  function PoolsCard({ p }) {
    const { data, brokerPaper } = p
    // 券商持仓无法归因到池：预算只能当建议看，已用/可用不画出来以免被当成真额度。
    const advisory = (data.capabilities?.pools || (data.pools.enforced ? 'enforced' : 'advisory')) !== 'enforced'
    return h(Card, {
      title: '资金池',
      hint: advisory
        ? (brokerPaper ? '长桥模拟不限额，权重仅参考' : '券商持仓不按池扣预算，权重仅建议')
        : '模拟盘硬约束',
    },
    h('div', { className: 'lbt-weights' },
      ['short', 'long'].map((id) =>
        h('div', { key: id, className: 'lbt-weight' },
          h('span', null, POOL_LABEL[id]),
          h('strong', null, pct(data.pools.weights?.[id] ?? null))))),
    // 组合口径：先把各币种现金折成基准币种，再按权重切预算。各币种明细
    // 放下面当脚注——上面这张表回答的是「我这条线一共有多少钱」。
    h(Table, {
      head: [
        { label: '池' }, { label: '基准' }, { label: '预算', num: true },
        { label: '已用', num: true }, { label: '可用', num: true }, { label: '使用率', num: true },
      ],
      rows: advisory ? [] : (data.pools.base || []).map((row, i) =>
        h('tr', { key: i },
          h('td', null, POOL_LABEL[row.pool] || row.pool),
          h('td', null, row.base),
          h('td', { className: 'lbt-num' }, num(row.budgetBase, 0)),
          h('td', { className: 'lbt-num' }, num(row.usedBase, 0)),
          h('td', { className: 'lbt-num' }, num(row.availableBase, 0)),
          h('td', { className: 'lbt-num' }, pct(row.utilization)))),
      empty: advisory
        ? '券商模式不按本地资金池扣减预算'
        : '还没有额度（模拟盘现金为 0 时不设池预算）',
    }),
    // 券商账户的敞口：持仓按成本价计，加上未成交买入，与池预算比。它是「软闸」——
    // 池在券商模式只是建议，但超出预算这件事必须被看见，不能只显示本地账本的数字。
    h('div', { className: 'lbt-card-hint' },
      data.exposure
        ? h('span', { className: data.exposure.gate?.any ? 'lbt-warn' : null }, data.exposure.label)
        : '券商账户敞口：只在券商模式下计算。'),
    advisory ? null : h('div', { className: 'lbt-card-hint' },
      data.fx?.label || '汇率：未配置，按内置表折算。',
      (data.pools.base || []).some((row) => row.missing?.length)
        ? h('span', { className: 'lbt-warn' },
          ' 缺汇率：',
          (data.pools.base || []).flatMap((row) => row.missing || []).join('、'),
          '（这些币种的预算没算进去）')
        : null),
    advisory ? null : h('details', { className: 'lbt-details' },
      h('summary', null, '各币种明细'),
      h(Table, {
        head: [
          { label: '池' }, { label: '币种' }, { label: '预算', num: true },
          { label: '已用', num: true }, { label: '可用', num: true }, { label: '使用率', num: true },
        ],
        rows: (data.pools.rows || []).map((row, i) =>
          h('tr', { key: i },
            h('td', null, POOL_LABEL[row.pool] || row.pool),
            h('td', null, row.currency),
            h('td', { className: 'lbt-num' }, num(row.budget, 0)),
            h('td', { className: 'lbt-num' }, num(row.used, 0)),
            h('td', { className: 'lbt-num' }, num(row.available, 0)),
            h('td', { className: 'lbt-num' }, pct(row.utilization)))),
        empty: '没有持仓币种',
      })))
  }

  return { PoolsCard }
})
