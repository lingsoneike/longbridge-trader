define('pages/PipelinesManage', ['core/locale', 'core/format', 'components/ManagedItem'], ({ t }, { money, num, pnlTone }, { ManagedItem }) => {
  function PipelinesManage({ data, busy, error, onOpen, onCreate, onToggle, onRemove }) {
    const rows = data.pipelines || []
    return h('div', { className: 'lbt-manage' },
      h('header', { className: 'lba-line' },
        h('div', null, h('h2', null, t('panel.advanced.plans', '交易计划管理'), ` · ${rows.length}`),
          h('p', null, t('panel.advanced.plansHint', '一条管线就是一个交易计划，有自己的预算、方向和团队。'))),
        h('button', { type: 'button', className: 'lbh-button lbh-primary', disabled: busy, onClick: onCreate }, t('panel.action.create', '+ 新建管线'))),
      error ? h('p', { className: 'lbt-banner lbt-error', role: 'alert' }, error) : null,
      !rows.length ? h('p', { className: 'lba-empty' }, t('panel.advanced.emptyPlans', '还没有计划。新建时只需填写方向、金额和币种。')) : null,
      rows.map(row => {
        const capital = row.capitalText || (row.capital ? `${num(row.capital.amount, 0)} ${row.capital.currency}` : null)
        const stats = row.stats
        return h(ManagedItem, {
          key: row.id, id: row.id, symbol: 'pipelines', title: row.name || row.id, enabled: row.enabled,
          description: [capital, row.poolLabel || row.pool, row.direction].filter(Boolean).join(' · '),
          primary: h('button', { type: 'button', className: 'lbt-btn', disabled: busy, onClick: () => onOpen(row.id) }, t('panel.pipeline.view', '查看')),
          facts: [
            [t('panel.home.crews', '团队'), row.crew ? `${row.crew.id} · ${row.crew.enabled ? t('panel.advanced.on', '已启用') : t('panel.advanced.off', '已停用')}` : t('panel.advanced.noTeam', '未创建团队')],
            [t('panel.advanced.used', '已用金额 / 上限'), `${num(row.exposure?.marketValue, 0)} / ${num(row.caps?.maxNotional, 0)} ${row.currency || ''}`],
            [t('panel.advanced.today', '今日订单 / 上限'), `${row.daily?.count ?? 0} / ${row.caps?.maxDailyOrders ?? '—'}`],
            [t('panel.advanced.allowed', '允许交易的标的数'), row.symbols?.length || t('panel.advanced.pending', '待团队填写')],
            [t('panel.advanced.pnl', '已实现盈亏'), stats?.fills ? h('span', { className: pnlTone(stats.realized) }, money(row.currency, stats.realized)) : '—'],
            [t('panel.advanced.records', '成交 / 平仓次数'), `${stats?.fills ?? 0} / ${stats?.closes ?? 0}`],
          ],
        },
        h('button', { type: 'button', className: 'lbt-btn', disabled: busy, onClick: () => onToggle(row.id, !row.enabled) }, row.enabled ? t('panel.advanced.disable', '停用') : t('panel.advanced.enable', '启用')),
        h('button', { type: 'button', className: 'lbt-btn lbt-btn-danger-ghost', disabled: busy, onClick: () => onRemove(row) }, t('panel.action.delete', '删除')),
        h('span', { className: 'lbt-muted' }, t('panel.advanced.removePlan', '删除前需清空持仓并删除团队。')))
      }))
  }
  return { PipelinesManage }
})
