// summary — 首屏四个数字 + 一行「现在该看什么」。
// 这是整个面板唯一需要一眼看懂的地方：现金、持仓、浮盈亏、今日额度。
define('views/overview/summary', ['core/locale', 'core/format', 'core/constants', 'components/primitives'], (locale, format, constants, primitives) => {
  const { t } = locale
  const { num } = format
  const { Stat, Meter } = primitives

  function SummaryStats({ p }) {
    const { data, live, brokerPaper, brokerLike, cashText, marketText, positionsCount, marketTotals, totalUnrealized, quota, quotaFull } = p

    return h('div', { className: 'lbt-summary' },
      h(Stat, {
        label: live ? '实盘账户' : brokerPaper ? '长桥模拟账户' : '模拟盘现金',
        value: cashText,
        hint: live
          ? (data.account.note || '长桥 CLI 只读')
          : brokerPaper
            ? (data.account.note || '券商模拟账户，不是本地账本')
            : '本地账本，不是真钱',
      }),
      h(Stat, {
        label: '持仓市值',
        value: marketText,
        hint: `${positionsCount} 只持仓${brokerLike ? '' : ' · 按最新行情'}`,
      }),
      h(Stat, {
        label: '浮动盈亏',
        value: marketTotals.length
          ? marketTotals.map((row) => `${row.currency} ${num(row.unrealizedPnl, 2)}`).join(' · ')
          : '—',
        hint: marketTotals.length ? '按最新行情重估' : '暂无持仓',
        tone: totalUnrealized > 0 ? 'up' : totalUnrealized < 0 ? 'down' : null,
      }),
      h(Stat, {
        label: '今日额度',
        value: brokerPaper
          ? '不限额'
          : quota.rows.length > 1
            ? '按币种分开算'
            : `${quota.count}/${quota.limit} 笔`,
        hint: brokerPaper
          ? '长桥模拟盘不检查单笔/每日/池/管线额度'
          : quotaFull
            ? '今天用完了'
            : `${t('panel.quota.remaining', '按最严币种还剩')} ${Math.max(0, (quota.strict?.limit || 0) - (quota.strict?.count || 0))} 笔`,
      },
      brokerPaper ? null : h(Meter, { value: quota.count, max: quota.limit, label: '今日下单笔数' })))
  }

  /** 关注条：把「需要你处理」的计数摊在首屏，不用滚到页面底部找。 */
  function AttentionStrip({ p }) {
    const { pendingTickets, restingCount, guardCount, data, quota, quotaFull } = p
    const remaining = quotaFull ? 0 : Math.max(0, (quota.strict?.limit || 0) - (quota.strict?.count || 0))
    // 券商模式看券商今日委托，本地模式看本地挂单：两者不是同一个数。
    const orderSource = data.orders?.source || 'local'
    const orderOpen = data.orders?.counts?.open ?? restingCount
    const items = [
      { key: 'tickets', label: '待处理票据', value: pendingTickets.length, tone: pendingTickets.length ? 'warn' : 'ok' },
      {
        key: 'resting',
        label: orderSource === 'broker' ? '未成交委托' : '未成交挂单',
        value: orderOpen,
        tone: orderOpen ? 'neutral' : 'ok',
      },
      { key: 'guard', label: '巡检触发', value: guardCount, tone: guardCount ? 'warn' : 'ok' },
      {
        key: 'quota',
        label: '今日剩余笔数',
        value: quota.strict?.limit ? `${remaining} 笔` : '∞',
        tone: quotaFull ? 'danger' : remaining <= 1 ? 'warn' : 'ok',
      },
      {
        key: 'pipelines',
        label: '启用管线',
        value: `${(data.pipelines || []).filter((row) => row.enabled).length}/${(data.pipelines || []).length}`,
        tone: 'neutral',
      },
    ]
    return h('ul', { className: 'lbt-attention', 'aria-label': '需要关注的计数' },
      items.map((item) =>
        h('li', { key: item.key, className: `lbt-attention-item lbt-tone-${item.tone}` },
          h('span', { className: 'lbt-attention-label' }, item.label),
          h('strong', { className: 'lbt-attention-value' }, item.value))))
  }

  return { SummaryStats, AttentionStrip }
})
