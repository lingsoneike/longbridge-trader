// tickets — 最近的票据（提案 → 审核 → 执行）。
// 排序把「等你处理」的放最前，超过 12 张只显示前 12 张，避免无限长表。
define('views/overview/tickets', ['core/locale', 'core/format', 'core/constants', 'components/primitives', 'components/table'], (locale, format, constants, primitives, table) => {
  const { t } = locale
  const { num, pct, timeText } = format
  const { POOL_LABEL, TICKET_ORDER, STATUS_LABEL, STATUS_TONE } = constants
  const { Card, Badge } = primitives
  const { Table } = table

  // 账本列写清楚这张票落到哪里：长桥模拟单是真的模拟委托，只有实盘里被
  // park 到本地账本的才是影子单。两者混成一个词会让人以为实盘已经下单了。
  function bookLabel(ticket) {
    if (ticket.shadow) return '影子单'
    if (ticket.book === 'broker-paper') return '券商模拟'
    if (ticket.book === 'paper') return '模拟账本'
    return '正常'
  }

  function TicketsCard({ p }) {
    const { data, pendingTickets } = p
    const sorted = (data.tickets || []).filter(x=>!p.focusedId || x.id === p.focusedId)
      .sort((a, b) => (TICKET_ORDER[a.status] ?? 9) - (TICKET_ORDER[b.status] ?? 9))
    const shown = sorted.slice(0, 12)

    return h(Card, {
      title: '最近票据',
      hint: `${p.focusedId ? Number(!!p.focusedTicket) : pendingTickets.length} · ${t('panel.operator.pending', '待处理票据优先显示，本表仅供查看。')}`,
      actions: sorted.length > shown.length
        ? h('span', { className: 'lbt-muted lbt-sm' }, `共 ${sorted.length} 张，显示最近 ${shown.length} 张`)
        : null,
      flush: true,
    },
    h(Table, {
      head: [
        { label: '票据' }, { label: '角色' }, { label: '标的' }, { label: '方向' },
        { label: '数量', num: true }, { label: '置信度', num: true }, { label: '账本' },
        { label: '状态' }, { label: '确认码' }, { label: '有效期' },
      ],
      rows: shown.map((ticket) =>
        h('tr', { key: ticket.id },
          h('td', { className: 'lbt-mono' }, ticket.id),
          h('td', null, POOL_LABEL[ticket.role] || ticket.role || '—'),
          h('td', null, ticket.symbol || '—'),
          h('td', null, ticket.side === 'Sell' ? '卖出' : '买入'),
          h('td', { className: 'lbt-num' }, num(ticket.quantity, 0)),
          h('td', { className: 'lbt-num' }, ticket.confidence === null ? '—' : pct(ticket.confidence)),
          h('td', null, bookLabel(ticket)),
          h('td', null, h(Badge, { tone: STATUS_TONE[ticket.status] || 'neutral' },
            STATUS_LABEL[ticket.status] || ticket.status)),
          h('td', { className: 'lbt-mono' }, ticket.confirmCode || '—'),
          h('td', null, timeText(ticket.expiresAt)))),
      empty: t('panel.operator.empty', '暂无票据。创建提案后可在这里查看进度。'),
      maxHeight: 360,
    }))
  }

  return { TicketsCard }
})
