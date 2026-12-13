// tabs — 交易面板的视图切换条。键盘左右/Home/End 在 tablist 内移动。
define('layout/tabs', ['core/locale', 'core/constants', 'components/ActionList'], (locale, constants, { mark }) => {
  const { t } = locale
  const { VIEWS } = constants

  const icons = { trade: 'more', workspace: 'orders' }
  function ViewTabs({ view, onSelect, onKeyDown }) {
    return h('nav', {
      className: 'lbt-viewtabs',
      role: 'tablist',
      'aria-label': t('panel.views', '面板视图'),
      onKeyDown,
    },
    VIEWS.map(([id, key, fallback]) =>
      h('button', {
        key: id,
        type: 'button',
        role: 'tab',
        id: `lbt-tab-${id}`,
        'aria-selected': view === id,
        'aria-controls': `lbt-panel-${id}`,
        tabIndex: view === id ? 0 : -1,
        className: `lbt-viewtab${view === id ? ' lbt-viewtab-on' : ''}`,
        onClick: () => onSelect(id),
      }, mark(icons[id] || id), h('span', null, id === 'pipelines' ? t('panel.home.pipelines', '交易计划') : t(key, fallback)))))
  }

  /** 视图容器：把 role=tabpanel 和 aria 关系收在一处，视图内容由调用方给。 */
  function ViewPanel({ view, children }) {
    return h('div', {
      className: 'lbt-viewbody',
      id: `lbt-panel-${view}`,
      role: 'tabpanel',
      'aria-labelledby': `lbt-tab-${view}`,
    }, children)
  }

  return { ViewTabs, ViewPanel }
})
