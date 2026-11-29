// CrewDetailModal — components/CrewDetailModal
define('components/CrewDetailModal', ['core/locale', 'core/format', 'core/constants', 'components/primitives', 'components/table', 'components/modal'], (locale, format, constants, primitives, table, modal) => {
const { t, EN_PANEL } = locale
const { money, num, percent, pct, parseSymbols, timeText, pnlTone } = format
const { POOL_LABEL, CAP_FIELDS, KIND_LABEL, RISK_LABEL, CURRENCIES, DEFAULT_CAPS, CREW_ROLE_LABEL } = constants
const { Card, Field, Badge, Empty, Stat, Meter } = primitives
const { Table } = table
const { Modal } = modal
  function CrewDetailModal({ detail, busy, onClose }) {
    const data = detail?.data || null
    const crew = data?.crew || null
    if (!crew) {
      return h(Modal, { title: '团队详情', wide: true, onClose, busy },
        h(Empty, null, detail?.error ? `读取失败：${detail.error}` : '正在读取…'))
    }

    const pipeline = data.pipeline || null
    const ledger = data.ledger || null
    const strengths = data.strengths || { lines: [] }
    const timeline = data.timeline || []
    const currency = pipeline ? pipeline.currency : ''

    return h(Modal, {
      wide: true,
      label: `团队 ${crew.id}`,
      busy,
      onClose,
      heading: h('div', { className: 'lbt-detail-heading' },
        h('h3', null, `${crew.name}（${crew.id}）`),
        h('div', { className: 'lbt-badges' },
          h(Badge, { tone: crew.enabled ? 'ok' : 'neutral' }, crew.enabled ? '启用中' : '已关闭'),
          h(Badge, { tone: 'neutral' },
            pipeline ? `${pipeline.id} ${pipeline.name}` : `${crew.pipeline}（管线已删除）`),
          h(Badge, { tone: 'neutral' }, (crew.roles || []).map((id) => CREW_ROLE_LABEL[id] || id).join(' / ') || '—'))),
    },

        pipeline
          ? h('dl', { className: 'lbt-kv' },
              h('dt', null, '方向'), h('dd', null, pipeline.direction),
              h('dt', null, '资金'), h('dd', null, pipeline.capitalText || '—'),
              h('dt', null, '币种 / 市场'), h('dd', null, `${pipeline.currency} · ${(pipeline.markets || []).join(' / ')}`),
              h('dt', null, '白名单'), h('dd', null, `${(pipeline.symbols || []).length} 个`),
              h('dt', null, '今日笔数'), h('dd', null, `${pipeline.daily?.count ?? 0} / ${pipeline.caps?.maxDailyOrders ?? '?'}`),
              h('dt', null, '在途票据'), h('dd', null, `${data.pending?.count ?? 0} 张`))
          : h('p', { className: 'lbt-muted' }, '这条管线已经被删除了：团队记录还在，历史成交的归属也还在，但不能再下单。'),

        h('hr', { className: 'lbt-hr' }),
        h('h4', { className: 'lbt-subhead' }, '擅长什么（只按这条线自己的成交算）'),
        h('ul', { className: 'lbt-lines' }, (strengths.lines || []).map((line, i) => h('li', { key: i }, line))),
        strengths.thin ? h('p', { className: 'lbt-muted' }, '样本还很少（不到 5 笔平仓），这里只能当参考，别当成结论。') : null,
        ledger
          ? h('dl', { className: 'lbt-kv' },
              h('dt', null, '成交 / 已平仓'), h('dd', null, `${ledger.fills} / ${ledger.closes}`),
              h('dt', null, '胜率'), h('dd', null, ledger.winRate === null ? '—' : pct(ledger.winRate)),
              h('dt', null, '已实现'), h('dd', { className: pnlTone(ledger.realized) }, `${num(ledger.realized, 2)} ${currency}`),
              h('dt', null, '平均持有'), h('dd', null, ledger.avgHoldDays === null ? '—' : `${ledger.avgHoldDays.toFixed(1)} 天`))
          : null,

        h('hr', { className: 'lbt-hr' }),
        h('h4', { className: 'lbt-subhead' }, '策略迭代 / 方向调整'),
        timeline.length
          ? h(Table, {
              head: [{ label: '时间' }, { label: '动作' }, { label: '改了什么' }, { label: '来源' }],
              rows: timeline.map((row, i) =>
                h('tr', { key: i },
                  h('td', null, timeText(row.at)),
                  h('td', null, row.kind === 'crew' ? `团队·${row.label}` : row.label),
                  h('td', null, (row.changes || []).length
                    ? row.changes.map((change) => `${change.label} ${change.from} → ${change.to}`).join('；')
                    : (row.note || '—')),
                  h('td', { className: 'lbt-muted' }, row.by || '—'))),
            })
          : h(Empty, null, '还没有调整记录：等这条线改过方向/白名单/上限，或者动过团队，这里就会有时间线。'),

        data.brief
          ? h('div', null,
              h('h4', { className: 'lbt-subhead' }, '团队提示词'),
              h('p', { className: 'lbt-muted' }, '把下面这段原样交给一个 subagent（它只拿到这条线的范围）：'),
              h('textarea', {
                className: 'lbt-textarea lbt-brief',
                readOnly: true,
                rows: 10,
                value: data.brief,
                'aria-label': '团队提示词',
              }))
          : null,
        busy ? h('p', { className: 'lbt-muted' }, '处理中…') : null)
  }

  // ---- page ------------------------------------------------------------


  return { CrewDetailModal }
})
