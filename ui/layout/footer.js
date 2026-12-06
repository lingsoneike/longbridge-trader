// footer — 总览的数据时间与账户操作入口说明。
define('layout/footer', ['core/format', 'core/constants'], (format, constants) => {
  const { timeText } = format
  const { POLL_MS } = constants

  function Footer({ generatedAt, autoRefresh }) {
    return h('footer', { className: 'lbt-foot' },
      h('span', null,
        `更新于 ${timeText(generatedAt)} · ${autoRefresh ? `每 ${POLL_MS / 1000} 秒自动刷新` : '自动刷新已暂停'}`),
      h('span', { className: 'lbt-muted' },
        ' · 账户操作见工作区；常规下单仍走 ',
        h('code', null, 'lb_propose → lb_review → lb_execute_ticket')))
  }

  return { Footer }
})
