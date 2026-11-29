// rebalance — 资金池权重偏离。只给建议：加仓要人来提，减仓也走提案流程。
// 券商持仓没有池归属，漂移算不出来——这时说明原因，而不是画一张"无需调整"。
define('views/overview/rebalance', ['core/format', 'core/constants', 'components/primitives', 'components/table'], (format, constants, primitives, table) => {
  const { num, pct } = format
  const { POOL_LABEL } = constants
  const { Card, Empty } = primitives
  const { Table } = table

  function RebalanceCard({ p }) {
    const config = p.data.rebalance || {}
    if (config.unsupported) {
      return h(Card, { title: '再平衡', hint: '券商模式不适用' },
        h(Empty, { hint: config.unsupported }))
    }
    const rows = (config.rows || []).filter((row) => row.action !== 'OK')
    return h(Card, {
      title: '再平衡（只建议）',
      hint: `偏离阈值 ${pct(config.minDriftPct)}`,
    },
    h(Table, {
      dense: true,
      head: [
        { label: '池' }, { label: '币种' }, { label: '目标' },
        { label: '实际' }, { label: '偏离' }, { label: '建议' },
      ],
      rows: rows.map((row, i) =>
        h('tr', { key: i },
          h('td', null, POOL_LABEL[row.pool] || row.pool),
          h('td', null, row.currency),
          h('td', { className: 'lbt-num' }, pct(row.target)),
          h('td', { className: 'lbt-num' }, pct(row.share ?? row.actual)),
          h('td', { className: 'lbt-num' }, `${row.drift >= 0 ? '+' : ''}${(row.drift * 100).toFixed(1)}pp`),
          h('td', null, row.action === 'TRIM'
            ? `减仓 ${num(Math.abs(row.amount || 0), 0)}`
            : row.action === 'ADD' ? `加仓 ${num(Math.abs(row.amount || 0), 0)}` : row.action))),
      empty: '权重与持仓一致，无需调整',
    }))
  }

  return { RebalanceCard }
})
