// orders — 未成交委托。
// 插件模拟盘读本地账本；长桥模拟/实盘读券商今日委托（服务端已经合并"提交后未回报"的意图）。
// 只有本插件提交的券商单能在这里撤，券商端人工单必须由人去券商 App 撤。
define('views/overview/orders', ['core/format', 'core/constants', 'components/primitives', 'components/table'], (format, constants, primitives, table) => {
  const { num } = format
  const { POOL_LABEL } = constants
  const { Card } = primitives
  const { Table } = table

  const SOURCE_HINT = {
    local: '插件模拟账本里的未成交单',
    broker: '券商今日委托（含本插件提交、尚未回报的单）',
  }

  function OrdersCard({ p }) {
    const { data, cancelling, cancelDisabled, onCancelOrder, onReplaceOrder } = p
    const block = data.orders || { source: data.capabilities?.orders || 'local', rows: [] }
    const source = block.source || 'local'
    const rows = block.rows || []
    const counts = block.counts

    return h(Card, {
      title: source === 'broker' ? '券商委托' : '挂单',
      hint: counts
        ? `${counts.open} 张未成交${counts.total && counts.total !== counts.open ? ` · 今日共 ${counts.total} 张` : ''}`
        : SOURCE_HINT[source] || '',
      actions: h('span', { className: 'lbt-sm' },
        // 对账结论必须露出来：结果未知的单和「被拒的单」在界面上长得一样，
        // 但前者意味着"可能已经成交"，不能让人当成没发生。
        data.reconcile
          ? h('span', { className: data.reconcile.unknown ? 'lbt-warn' : 'lbt-muted' }, data.reconcile.label)
          : null,
        block.note ? h('span', { className: 'lbt-muted' }, ` ${block.note}`) : null),
      flush: true,
    },
    h(Table, {
      head: [
        { label: '标的' }, { label: '方向' }, { label: '数量', num: true },
        { label: '成交', num: true }, { label: '价格', num: true },
        { label: '状态' }, { label: '池' }, { label: '操作' },
      ],
      rows: rows.map((row, index) =>
        h('tr', { key: row.id || `row-${index}` },
          h('td', null, row.symbol || '—'),
          h('td', null, row.side === 'Sell' ? '卖出' : '买入'),
          h('td', { className: 'lbt-num' }, num(row.quantity, 0)),
          h('td', { className: 'lbt-num' }, row.executed ? num(row.executed, 0) : '—'),
          h('td', { className: 'lbt-num' }, row.price === null || row.price === undefined ? '市价' : num(row.price, 3)),
          h('td', null,
            row.unknown
              ? h('span', { className: 'lbt-muted' }, row.statusLabel || '未知')
              : (row.statusLabel || row.status || '—')),
          h('td', null, POOL_LABEL[row.pool] || row.pool || '—'),
          h('td', null,
            row.replaceable === true && data.mode === 'broker-paper' && !data.brokerPaperReadOnly && onReplaceOrder
              ? h('button', {
                  type: 'button', className: 'lbt-btn lbt-btn-sm',
                  disabled: cancelDisabled || cancelling !== null,
                  onClick: () => onReplaceOrder(row),
                }, '改价')
              : null,
            row.cancelable && !data.brokerPaperReadOnly
              ? h('button', {
                  type: 'button',
                  className: 'lbt-btn lbt-btn-sm',
                  disabled: cancelDisabled || cancelling !== null,
                  onClick: () => onCancelOrder(row.id),
                }, cancelling === row.id ? '撤单中…' : '撤单')
              : h('span', { className: 'lbt-muted lbt-sm' }, data.brokerPaperReadOnly ? '只读' : row.ours ? '不可撤' : '券商人工单')))),
      empty: source === 'broker'
        ? '券商今天没有未成交委托'
        : '没有未成交的挂单',
    }))
  }

  return { OrdersCard }
})
