// guard — 止损/止盈/到期巡检结果。
// 本地账本按池里的成本价算，可以 apply（在模拟盘平掉）；券商持仓只能报告，
// 而且券商不报开仓时间，所以“持有到期”这一条不参与判定。
define('views/overview/guard', ['core/format', 'core/constants', 'components/primitives', 'components/table'], (format, constants, primitives, table) => {
  const { num, percent, pnlTone } = format
  const { POOL_LABEL, GUARD_LABEL } = constants
  const { Card } = primitives
  const { Table } = table

  function GuardCard({ p }) {
    const rows = p.data.guard || []
    const source = p.data.guardSource || 'local'
    const watchdog = p.data.watchdog || null
    // 本地账本上的止损会由常驻巡检真的执行；券商模式只报警（券商侧的条件单
    // 才动得了仓）。把这条差别写在标题旁边，比埋在文档里有用。
    const auto = Boolean(watchdog && watchdog.enabled && watchdog.autoClose && source !== 'broker')
    return h(Card, {
      title: source === 'broker' ? '券商持仓巡检' : '巡检',
      hint: source === 'broker'
        ? `${rows.length} 个触发 · 只报警，不自动平仓`
        : `${rows.length} 个触发 · ${auto ? '由常驻巡检自动平仓' : '只在打开面板时检查'}`,
      actions: h('span', { className: 'lbt-sm' },
        p.data.guardNote || '',
        p.data.guardNote ? ' · ' : '',
        watchdog?.label || '常驻巡检：未启用',
        // 退避/熔断要可见：巡检停了却什么都不说，比巡检没开更危险。
        watchdog?.scheduler
          ? h('span', { className: 'lbt-warn' }, ` · ${watchdog.scheduler}`)
          : null,
        // 保护锁与调用错误也要在面板上能看到，否则要读 lb_status 才知道被锁了。
        watchdog?.protections?.active?.length
          ? h('span', { className: 'lbt-warn' }, ` · 保护锁定 ${watchdog.protections.active.length} 条`)
          : null,
        watchdog?.audit?.errors
          ? h('span', { className: 'lbt-warn' }, ` · 调用错误 ${watchdog.audit.errors} 次`)
          : null),
    },
    h(Table, {
      dense: true,
      head: [
        { label: '标的' }, { label: '池' }, { label: '数量', num: true },
        { label: '盈亏', num: true }, { label: '持有', num: true }, { label: '触发原因' },
      ],
      rows: rows.map((row, i) =>
        h('tr', { key: i },
          h('td', null, row.symbol),
          h('td', null, POOL_LABEL[row.pool] || row.pool || '—'),
          h('td', { className: 'lbt-num' }, num(row.quantity, 0)),
          h('td', { className: `lbt-num ${pnlTone(row.pnlPct)}` }, percent(row.pnlPct)),
          h('td', { className: 'lbt-num' }, row.holdDays === null ? '—' : `${row.holdDays} 天`),
          h('td', null, (row.triggers || []).map((trigger) => GUARD_LABEL[trigger] || trigger).join('、')))),
      empty: source === 'broker'
        ? '券商持仓没有触发止损/止盈'
        : '没有触发止损/止盈/到期的仓位',
    }))
  }

  return { GuardCard }
})
