// A navigation row opens a destination. An expander only reveals its own controls.
define('components/ActionList', ['core/locale'], ({ t }) => {
  const paths = {
    crews: 'M15 20v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2M12 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0ZM16 4a3.5 3.5 0 0 1 0 7m1 3q5 0 5 6',
    knowledge: 'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
    pipelines: 'M4 3h16v18H4ZM8 8h8m-8 4h8m-8 4h4',
    account: 'M3 8V6a2 2 0 0 1 2-2h13v4M3 6a2 2 0 0 0 2 2h16v12H5a2 2 0 0 1-2-2Zm18 6h-5v2h5',
    orders: 'M6 3h12a1 1 0 0 1 1 1v17l-3.5-2-3.5 2-3.5-2L5 21V4a1 1 0 0 1 1-1ZM9 8h6m-6 4h6',
    pairing: 'M12 3 4 6v6q0 6 8 9 8-3 8-9V6ZM8.5 12l2.5 2.5 5-5',
    settings: 'M3 7h5m4 0h9M3 17h10m4 0h4M8 5h4v4H8zM13 15h4v4h-4z',
    diagnostics: 'M2 12h5l3-8 4 16 3-8h5',
    more: 'M3 4h7v7H3zM14 4h7v4h-7zM3 15h7v5H3zM14 12h7v8h-7z',
    split: 'M10 3a9 9 0 1 0 11 11H10ZM14 2v8h8a9 9 0 0 0-8-8Z',
    limits: 'M4 5h16M5 20v-7m7 7V9m7 11v-5',
    refresh: 'M20 11a8 8 0 1 0-2 6M20 4v7h-7',
    next: 'M9 5l7 7-7 7',
  }
  const mark = name => h('svg', { width: 22, height: 22, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true }, h('path', { d: paths[name] }))
  function Line({ symbol, title, description, end }) {
    return h(React.Fragment, null,
      h('span', { className: 'lbx-symbol' }, mark(symbol)),
      h(end ? 'div' : 'span', { className: 'lbx-text' }, h('strong', null, title),
        typeof description === 'string' ? h('span', null, description) : description),
      end || h('span', { className: 'lbx-arrow' }, mark('next')))
  }
  function Expander({ symbol, title, description, children }) {
    return h('details', { className: 'lbx-item' },
      h('summary', { className: 'lbx-row' }, h(Line, { symbol, title, description })),
      h('div', { className: 'lbx-content' }, children))
  }
  function MoreActions({ pairing, onOpen, label, selected, returnTo }) {
    const row = (id, description) => h('button', { type: 'button', className: 'lbx-row', ref: id === returnTo ? selected : null, onClick: () => onOpen(id, null, true) },
      h(Line, { symbol: id, title: id === 'more' ? t('panel.home.advanced', '高级面板') : label(id), description }))
    return h('nav', { className: 'lbx-menu', 'aria-label': t('panel.home.more', '更多操作') },
      h('section', null, h('h2', null, t('panel.options.common', '常用操作')),
        h('div', { className: 'lbx-stack' },
          row('account', t('panel.options.account', '查看余额和持仓')),
          row('orders', t('panel.options.orders', '核对订单和成交进度')),
          pairing ? row('pairing', t('panel.options.pairing', '查看配对申请，决定允许 Agent 做什么')) : null)),
      h('section', null, h('h2', null, t('panel.options.manage', '管理')),
        h('div', { className: 'lbx-stack' },
          row('settings', t('panel.options.settings', '切换账户、设置刷新和交易限制')),
          row('diagnostics', t('panel.options.diagnostics', '查看风险提醒和运行状态')),
          row('more', t('panel.options.more', '管理交易计划、团队和知识库')))))
  }
  return { MoreActions, Line, Expander, mark }
})
