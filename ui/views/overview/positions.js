// positions — 持仓。
// 券商账户（实盘/长桥模拟）只读；插件模拟盘多一列「平仓」走二次确认。
define('views/overview/positions', ['core/locale', 'core/format', 'core/constants', 'components/primitives', 'components/table'], (locale, format, constants, primitives, table) => {
  const { t } = locale
  const { money, num, percent, pnlTone } = format
  const { POOL_LABEL } = constants
  const { Card } = primitives
  const { Table } = table

  function PnlCell({ row }) {
    return h('td', { className: `lbt-num ${pnlTone(row.unrealizedPnl)}` },
      `${num(row.unrealizedPnl, 2)} ${row.currency || ''}${Number.isFinite(row.unrealizedPct) ? ` (${percent(row.unrealizedPct)})` : ''}`)
  }

  function PositionsCard({ p }) {
    const { data, live, brokerPaper, brokerLike, setCloseTarget, setCloseError } = p
    const rows = data.account.positions || []

    const brokerTable = h(Table, {
      head: [
        { label: '标的' }, { label: '数量', num: true }, { label: '成本', num: true },
        { label: '现价', num: true }, { label: '市值', num: true }, { label: '浮动盈亏', num: true }, { label: '来源' },
      ],
      rows: rows.map((row, i) =>
        h('tr', { key: i },
          h('td', null, row.symbol),
          h('td', { className: 'lbt-num' }, num(row.quantity, 0)),
          h('td', { className: 'lbt-num' }, num(row.avgCost, 3)),
          h('td', { className: 'lbt-num' }, num(row.lastPrice, 3)),
          h('td', { className: 'lbt-num' }, money(row.currency, row.marketValue)),
          h(PnlCell, { row }),
          h('td', { className: 'lbt-muted' }, brokerPaper ? '券商模拟' : '券商实盘'))),
      empty: data.account.note || (brokerPaper ? '长桥模拟账户没有持仓' : '实盘没有持仓'),
    })

    const localTable = h(Table, {
      head: [
        { label: '标的' }, { label: '池' }, { label: '数量', num: true }, { label: '成本', num: true },
        { label: '现价', num: true }, { label: '市值', num: true }, { label: '浮动盈亏', num: true }, { label: '操作' },
      ],
      rows: rows.map((row, i) =>
        h('tr', { key: i },
          h('td', null, row.symbol),
          h('td', null, POOL_LABEL[row.pool] || row.pool || '—'),
          h('td', { className: 'lbt-num' }, num(row.quantity, 0)),
          h('td', { className: 'lbt-num' }, num(row.avgCost, 3)),
          h('td', { className: 'lbt-num' }, num(row.lastPrice, 3)),
          h('td', { className: 'lbt-num' }, money(row.currency, row.marketValue)),
          h(PnlCell, { row }),
          h('td', null,
            h('button', {
              type: 'button',
              className: 'lbt-btn lbt-btn-sm',
              onClick: () => {
                setCloseError(null)
                setCloseTarget({ symbol: row.symbol, quantity: row.quantity })
              },
            }, t('panel.position.close', '平仓'))))),
      empty: data.account.note || '模拟盘没有持仓',
    })

    return h(Card, {
      title: '持仓',
      hint: live ? '真实账户（CLI）' : brokerPaper ? '长桥模拟账户（券商）' : '插件模拟账本',
      flush: true,
    }, brokerLike ? brokerTable : localTable)
  }

  return { PositionsCard }
})
