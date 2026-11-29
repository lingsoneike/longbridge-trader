// performance — 最近 90 天的成交结果。
// 本地账本按自己的成交记录算；券商模式按券商历史委托的成交回报复算（FIFO）。
// 多币种时按币种分表（不同币种的已实现盈亏不能相加，旧版这里容易误读）。
define('views/overview/performance', ['core/locale', 'core/format', 'components/primitives', 'components/table'], (locale, format, primitives, table) => {
  const { t } = locale
  const { money, num, pct, pnlTone } = format
  const { Card, Empty } = primitives
  const { Table } = table

  function PerformanceCard({ p }) {
    const { data, perf, perfByCurrency, perfMixed, accountByCurrency } = p
    const forecast = data.forecast || {}
    const source = perf.source || 'local'
    const broker = source === 'broker'
    // A failed broker read must not render as "0 trades": that would be a claim,
    // not a gap. Say what could not be read instead.
    const missing = broker && !perfByCurrency && !(perf.fills > 0)

    const body = missing
      ? h(Empty, { key: 'perf-empty', hint: perf.note || '读不到券商成交历史' })
      : perfByCurrency
        ? h(Table, {
            key: 'perf-currency',
            head: [
              { label: t('panel.table.currency', '币种') },
              { label: t('panel.table.trades', '成交'), num: true },
              { label: broker ? '可配对成交盈亏' : t('panel.table.realized', '已实现'), num: true },
              { label: t('panel.table.fees', '佣金'), num: true },
              { label: t('panel.table.wins', '胜负'), num: true },
              { label: t('panel.table.unrealized', '浮动盈亏'), num: true },
            ],
            rows: Object.keys(perfByCurrency).sort().map((currency) => {
              const row = perfByCurrency[currency] || {}
              const unrealized = accountByCurrency[currency]?.unrealizedPnl
              return h('tr', { key: currency },
                h('td', null, currency),
                h('td', { className: 'lbt-num' }, `${row.trades ?? row.fills ?? 0} 笔`),
                h('td', { className: `lbt-num ${pnlTone(row.realized)}` }, money(currency, row.realized)),
                h('td', { className: 'lbt-num' }, money(currency, row.fees ?? row.commission)),
                h('td', { className: 'lbt-num' }, `${row.wins ?? 0}/${row.losses ?? 0}`),
                h('td', { className: `lbt-num ${pnlTone(unrealized)}` },
                  Number.isFinite(unrealized) ? money(currency, unrealized) : '—'))
            }),
            empty: '还没有已结算交易',
          })
        : h('dl', { key: 'perf-total', className: 'lbt-kv' },
            h('dt', null, '成交'), h('dd', null, `${perf.fills} 笔`),
            h('dt', null, '已实现'), h('dd', { className: pnlTone(perf.realized) }, perfMixed ? '—' : num(perf.realized, 2)),
            h('dt', null, '佣金'), h('dd', null, perfMixed ? '—' : num(perf.fees ?? perf.commission, 2)),
            h('dt', null, '浮动盈亏'), h('dd', { className: pnlTone(perf.unrealized) }, perfMixed ? '—' : num(perf.unrealized, 2)))

    return h(Card, {
      title: `业绩（${broker ? '券商成交，' : ''}最近 ${perf.days ?? 90} 天）`,
      hint: broker
        ? '按可获取的历史成交 FIFO 配对，佣金另列；期初持仓成本未经核实，不等同于账户已实现盈亏。'
        : (perf.note || null),
      actions: broker && perf.note && !missing ? h('span', { className: 'lbt-muted lbt-sm' }, perf.note) : null,
    },
    body,
    h('dl', { key: 'perf-forecast', className: 'lbt-kv' },
      h('dt', null, '本插件预判'), h('dd', null, forecast.hitRate === null || forecast.hitRate === undefined ? '—' : pct(forecast.hitRate)),
      h('dt', null, 'Brier'), h('dd', null, forecast.brier === null || forecast.brier === undefined ? '—' : num(forecast.brier, 3))))
  }

  return { PerformanceCard }
})
