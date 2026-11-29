// topbar — 页头：标题、环境徽章、模式切换与刷新。
define('layout/topbar', ['core/locale'], (locale) => {
  const { t } = locale

  function TopBar({ badges, actions }) {
    return h('header', { className: 'lbt-topbar' },
      h('div', { className: 'lbt-title-block' },
        h('h1', { className: 'lbt-title' }, t('panel.title', '长桥交易')),
        h('div', { className: 'lbt-badges' }, badges)),
      h('div', { className: 'lbt-topbar-actions' }, actions))
  }

  return { TopBar }
})
