// footer — 页脚：数据时间 + 只读声明。
define('layout/footer', ['core/locale', 'core/format', 'core/constants'], (locale, format, constants) => {
  const { t } = locale
  const { timeText } = format
  const { POLL_MS } = constants

  function Footer({ generatedAt, autoRefresh }) {
    return h('footer', { className: 'lbt-foot' },
      h('span', null,
        `更新于 ${timeText(generatedAt)} · ${autoRefresh ? `每 ${POLL_MS / 1000} 秒自动刷新` : '自动刷新已暂停'}`),
      h('span', { className: 'lbt-muted' },
        ' · 页面只读：下单要走 ',
        h('code', null, 'lb_propose → lb_review → lb_execute_ticket'),
        ` · ${t('panel.readonly', '这个面板不提供下单按钮')}`))
  }

  return { Footer }
})
