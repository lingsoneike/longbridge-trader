// PipelinesManage — pages/PipelinesManage
define('pages/PipelinesManage', ['core/locale', 'core/format', 'core/constants', 'components/primitives', 'components/table'], (locale, format, constants, primitives, table) => {
const { t, EN_PANEL } = locale
const { money, num, percent, pct, parseSymbols, timeText, pnlTone } = format
const { POOL_LABEL, CAP_FIELDS, KIND_LABEL, RISK_LABEL, CURRENCIES, DEFAULT_CAPS } = constants
const { Card, Field, Badge, Empty, Stat, Meter } = primitives
const { Table } = table
  function PipelinesManage({ data, busy, error, onOpen, onCreate, onToggle, onRemove }) {
    const rows = data.pipelines || []
    return h('div', { className: 'lbt-manage', role: 'tabpanel', id: 'lbt-panel-pipelines', 'aria-labelledby': 'lbt-tab-pipelines' },
      h(Card, {
        title: '管线管理',
        hint: `${rows.length} 条 · 一条管线 = 一笔钱 + 一个方向 + 它自己的团队`,
        actions: h('button', {
          type: 'button',
          className: 'lbt-btn lbt-btn-primary lbt-btn-sm',
          disabled: busy,
          onClick: onCreate,
        }, t('panel.action.create', '+ 新建管线')),
      },
        h('p', { className: 'lbt-muted' },
          '新建只要方向（一句话）+ 金额 + 币种；资产类别、风险等级、白名单、上限由这条线自己的团队填。删除前先清仓、删团队。'),
        h(Table, {
          head: [
            { label: '编号' }, { label: '名称' }, { label: '池' }, { label: '方向' }, { label: '资金' },
            { label: '额度使用', num: true }, { label: '已实现', num: true }, { label: '白名单' },
            { label: '今日', num: true }, { label: '团队' }, { label: '状态' }, { label: '操作' },
          ],
          rows: rows.map((row) =>
            h('tr', { key: row.id, className: row.enabled ? undefined : 'lbt-muted' },
              h('td', { className: 'lbt-mono' }, row.id),
              h('td', null, row.name),
              h('td', null, row.poolLabel || row.pool),
              h('td', null, row.direction || '—'),
              h('td', { className: 'lbt-num' },
                row.capitalText || (row.capital ? `${num(row.capital.amount, 0)} ${row.capital.currency}` : '—')),
              h('td', { className: 'lbt-num' },
                h('div', { className: 'lbt-cell-meter' },
                  h('span', null, num(row.exposure?.marketValue, 0)),
                  h(Meter, { value: row.exposure?.marketValue || 0, max: row.caps?.maxNotional || 0, label: `${row.id} 额度使用` })),
                h('div', { className: 'lbt-muted' }, `上限 ${num(row.caps?.maxNotional, 0)}`)),
              h('td', { className: `lbt-num ${pnlTone(row.stats?.realized)}` },
                row.stats && row.stats.fills
                  ? h('div', null,
                      h('div', null, money(row.currency, row.stats.realized)),
                      h('div', { className: 'lbt-muted' }, `${row.stats.fills} 笔 · ${row.stats.closes} 平`))
                  : h('span', { className: 'lbt-muted' }, '—')),
              h('td', null, (row.symbols || []).length
                ? `${(row.symbols || []).length} 个`
                : h('span', { className: 'lbt-muted' }, '待团队填写')),
              h('td', { className: 'lbt-num' }, `${row.daily?.count ?? 0}/${row.caps?.maxDailyOrders ?? '?'}`),
              h('td', null, row.crew
                ? `${row.crew.id} ${row.crew.enabled ? '启用' : '停用'}`
                : h('span', { className: 'lbt-muted' }, '未开团队')),
              h('td', null, row.enabled ? '启用' : '停用'),
              h('td', null,
                h('div', { className: 'lbt-row-actions' },
                  h('button', { type: 'button', className: 'lbt-btn lbt-btn-sm', disabled: busy, onClick: () => onOpen(row.id) }, t('panel.pipeline.view', '查看')),
                  h('button', { type: 'button', className: 'lbt-btn lbt-btn-sm', disabled: busy, onClick: () => onToggle(row.id, !row.enabled) }, row.enabled ? '停用' : '启用'),
                  h('button', { type: 'button', className: 'lbt-btn lbt-btn-sm lbt-btn-danger', disabled: busy, onClick: () => onRemove(row) }, t('panel.action.delete', '删除')))))),
          empty: '还没有管线：点右上角「+ 新建管线」（只要方向 + 金额）。',
        })),
      error ? h('p', { className: 'lbt-error', role: 'alert' }, error) : null)
  }


  return { PipelinesManage }
})
