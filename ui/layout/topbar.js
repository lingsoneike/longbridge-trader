// topbar — 标题与刷新工具在上，交易账户与说明在下。
define('layout/topbar', ['core/locale'], (locale) => {
  const { t } = locale

  function TopBar({ source, actions, modeSwitch, environment }) {
    return h('header', { className: 'lbt-topbar' },
      h('div', { className: 'lbt-topbar-main' },
        h('div', { className: 'lbt-title-block' },
          h('h1', { className: 'lbt-title' }, t('panel.title', '长桥交易')),
          source ? h('p', { className: 'lbt-topbar-source' }, `${t('panel.quote.source', '行情来源')} · ${source}`) : null),
        h('div', { className: 'lbt-topbar-actions' }, actions)),
      h('div', { className: 'lbt-topbar-mode' }, modeSwitch, environment))
  }

  return { TopBar }
})
