// pipelines — 总览里的管线速览。
// 旧版在这里塞了 10 列表格，卡片只占三分之一宽，横向滚动套纵向滚动；
// 现在每条线一行：编号 / 方向 / 额度条 / 今日笔数 / 状态，细节去「管线管理」。
define('views/overview/pipelines', ['core/locale', 'core/format', 'components/primitives'], (locale, format, primitives) => {
  const { t } = locale
  const { num, pct } = format
  const { Card, Badge, Meter, Empty } = primitives

  function PipelinesCard({ p, onManage }) {
    const { data, brokerPaper, onOpenPipeline, onCreatePipeline } = p
    const rows = data.pipelines || []
    const shown = rows.slice(0, 6)

    return h(Card, {
      title: '管线',
      hint: rows.length ? `${rows.length} 条 · 下单必须指定管线` : '还没有管线',
      actions: [
        h('button', {
          key: 'create',
          type: 'button',
          className: 'lbt-btn lbt-btn-sm',
          onClick: onCreatePipeline,
        }, t('panel.action.create', '+ 新建管线')),
        rows.length
          ? h('button', { key: 'manage', type: 'button', className: 'lbt-btn lbt-btn-sm lbt-btn-ghost', onClick: onManage },
              t('panel.pipeline.manage', '全部管线 →'))
          : null,
      ],
    },
    rows.length === 0
      ? h(Empty, { hint: '只要两件事：这笔钱多少、往哪个方向做。' },
          '还没有管线：点「+ 新建管线」，或让 Agent 用 lb_pipeline action=create 建。')
      : h('ul', { className: 'lbt-plist' },
          shown.map((row) =>
            h('li', { key: row.id, className: `lbt-plist-row${row.enabled ? '' : ' lbt-plist-off'}` },
              h('button', {
                type: 'button',
                className: 'lbt-plist-main',
                onClick: () => onOpenPipeline(row.id),
                title: '查看这条线的详情',
              },
              h('span', { className: 'lbt-plist-id lbt-mono' }, row.id),
              h('span', { className: 'lbt-plist-name' }, row.name || row.direction || '—'),
              h('span', { className: 'lbt-plist-dir' }, `${row.poolLabel || row.pool} · ${row.direction || '—'}`)),
              h('span', { className: 'lbt-plist-usage' },
                h('span', { className: 'lbt-plist-num' }, num(row.exposure?.marketValue, 0)),
                h(Meter, { value: row.exposure?.marketValue || 0, max: row.caps?.maxNotional || 0, label: `${row.id} 额度使用` })),
              h('span', { className: 'lbt-plist-daily' },
                `${row.daily?.count ?? 0}/${row.caps?.maxDailyOrders ?? '?'}`),
              h(Badge, { tone: row.enabled ? 'ok' : 'neutral' }, row.enabled ? '启用' : '停用'))),
          rows.length > shown.length
            ? h('li', { className: 'lbt-plist-more' },
                `还有 ${rows.length - shown.length} 条在「管线管理」里`)
            : null))
  }

  return { PipelinesCard }
})
