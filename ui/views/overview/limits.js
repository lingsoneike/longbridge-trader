// limits — 当日限额、闸门参数、市场时段。
// 纯展示：这里不允许改配置，改配置是人的事（设置页 / lb_pool_set）。
// 券商模式的数字只代表本插件提交的单：券商 App 里的手工单不在这个计数里。
define('views/overview/limits', ['core/format', 'components/primitives'], (format, primitives) => {
  const { num, pct, percent } = format
  const { Card } = primitives

  function LimitsCard({ p }) {
    const { data, settings, drift, quota } = p
    const cap = data.capabilities || {}
    const broker = cap.ledger === 'broker'
    const enforced = cap.limits !== false
    const sessions = Object.entries(data.sessions || {})
      .map(([market, session]) => `${market} ${session.open ? '开市' : session.reason || '休市'}`)
      .join('；')

    const perCurrency = enforced
      ? quota.rows.map((row) => `${row.currency} ${row.count}/${row.limit} 笔 · ${num(row.notional, 0)}/${num(row.notionalLimit, 0)}`).join('；')
      : '不限额（长桥模拟盘）'

    const maxOrder = enforced
      ? typeof settings.maxOrderNotional === 'object'
        ? Object.entries(settings.maxOrderNotional).map(([code, value]) => `${code} ${num(value, 0)}`).join(' / ')
        : num(settings.maxOrderNotional, 0)
      : '不限额（长桥模拟盘）'

    return h(Card, {
      title: '当日限额与闸门',
      hint: enforced
        ? (broker
          ? '只统计本插件提交的实盘单，不含券商 App 手工单'
          : '本地模拟额度，与券商账户分开统计；刷新只影响本地模拟')
        : '长桥模拟盘不检查插件限额，券商侧仍按模拟账户规则撮合',
    },
    h('dl', { className: 'lbt-kv' },
      h('dt', null, '下单笔数（按币种）'), h('dd', null, perCurrency),
      h('dt', null, '市场时段'), h('dd', null, sessions || '—'),
      h('dt', null, '单笔上限'), h('dd', null, maxOrder),
      h('dt', null, '价格漂移容忍'), h('dd', null, percent(drift, false)),
      h('dt', null, '置信度区间'), h('dd', null, `${pct(settings.minConfidence)} ~ ${pct(settings.targetConfidence)}`),
      h('dt', null, '止损 / 止盈'), h('dd', null, `${pct(settings.stopLossPct)} / ${pct(settings.takeProfitPct)}`),
      h('dt', null, '持有上限'), h('dd', null, settings.maxHoldDays > 0 ? `${settings.maxHoldDays} 天` : '不限'),
      h('dt', null, '证据 / 预判'), h('dd', null, `${data.evidence.count} 条 / ${data.forecast.settled} 条已结算`),
      h('dt', null, '模拟盘成交'), h('dd', null, data.fillModel || '—')))
  }

  return { LimitsCard }
})
