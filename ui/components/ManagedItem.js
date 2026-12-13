// Main actions are separate from the disclosure: no buttons inside summary.
define('components/ManagedItem', ['core/locale', 'components/ActionList', 'components/primitives'], ({ t }, { Line }, { Badge }) => {
  function ManagedItem({ symbol, title, id, description, enabled, primary, facts, children }) {
    return h('article', { className: 'lbx-item lba-managed', 'aria-label': `${title} · ${id}` },
      h('div', { className: 'lbx-row lbx-plain' },
        h(Line, { symbol, title, description, end: h(Badge, { tone: enabled ? 'ok' : 'neutral' },
          enabled ? t('panel.advanced.on', '已启用') : t('panel.advanced.off', '已停用')) }),
        h('div', { className: 'lbt-row-actions' }, primary)),
      h('details', { className: 'lbx-manual' },
        h('summary', null, t('panel.advanced.manage', '详细信息与管理'), h('span', { className: 'lbt-mono' }, id)),
        h('dl', { className: 'lbx-values' }, facts.map(([key, value]) => h('div', { key }, h('dt', null, key), h('dd', null, value)))),
        h('div', { className: 'lbt-row-actions' }, children)))
  }
  return { ManagedItem }
})
