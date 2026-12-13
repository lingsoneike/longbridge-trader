// Keep the account and its permissions visible, but put switching behind a disclosure.
define('layout/topbar', ['core/locale'], ({ t }) => {
  function TopBar({ titleRef, mode, live, source, actions, modeSwitch, environment }) {
    return h('header', { className: 'lba-header' },
      h('div', { className: 'lba-line' },
        h('h1', { className: 'lbh-heading', ref: titleRef, tabIndex: -1 }, t('panel.home.advanced', '高级面板'),
          h('span', { className: 'lbh-mode', 'data-live': live }, mode)),
        actions ? h('div', { className: 'lbt-topbar-actions' }, actions) : null),
      modeSwitch ? h('div', { className: 'lba-context' }, environment,
        h('details', { className: 'lba-switch' },
          h('summary', null, t('panel.advanced.switch', '切换账户')),
          modeSwitch,
          source ? h('p', { className: 'lbt-topbar-source' }, `${t('panel.quote.source', '行情来源')} · ${source}`) : null)) : null)
  }
  return { TopBar }
})
