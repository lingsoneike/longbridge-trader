// learning — 置信度模型的账本与校准状态。
// 用户要判断的是「现在这个置信度还能不能信」，所以先给结论，再给样本数。
define('views/overview/learning', ['core/format', 'components/primitives', 'components/table'], (format, primitives, table) => {
  const { num, pct, pnlTone } = format
  const { Card } = primitives
  const { Table } = table

  function LearningCard({ p }) {
    const { data, perf, perfMixed } = p
    const learning = data.learning || {}
    const books = (perf.books || data.performance?.books) || {}
    const strong = learning.strong ?? learning.samples ?? 0

    return h(Card, {
      title: '置信度模型',
      hint: `${learning.label || '—'} · 第 ${learning.generation ?? '?'} 代`,
    },
    h(Table, {
      dense: true,
      head: [{ label: '账本' }, { label: '成交', num: true }, { label: '已平仓', num: true }, { label: '已实现', num: true }],
      rows: [
        { key: 'paper', label: '模拟盘', book: books.paper },
        { key: 'shadow', label: '影子单（实盘低置信度）', book: books.shadow },
      ].map((row) =>
        h('tr', { key: row.key },
          h('td', null, row.label),
          h('td', { className: 'lbt-num' }, num(row.book?.fills ?? 0, 0)),
          h('td', { className: 'lbt-num' }, num(row.book?.closes ?? 0, 0)),
          h('td', { className: `lbt-num ${perfMixed ? '' : pnlTone(row.book?.realized)}` },
            perfMixed ? '—' : num(row.book?.realized ?? 0, 2)))),
    }),
    h('dl', { className: 'lbt-kv' },
      h('dt', null, '校准样本'), h('dd', null,
        `${strong} 条可用` +
        (learning.weak ? `（另有 ${learning.weak} 条弱样本不计）` : '') +
        `（拟合门槛 ${learning.minSamples ?? '?'}）`),
      h('dt', null, '留出集门槛'), h('dd', null, `${learning.minHoldout ?? '?'} 条`),
      h('dt', null, '判对比例'), h('dd', null, strong === 0 ? '—' : pct(learning.wins / strong)),
      h('dt', null, '上次调整'), h('dd', null, learning.last
        ? `${learning.last.action === 'apply' ? '生效' : learning.last.action} · 第 ${learning.last.generation ?? '?'} 代`
        : '还没有调整过'),
      h('dt', null, '能否重拟合'), h('dd', null, learning.ready
        ? '可用样本够了，跑 lb_learn action=evaluate 做走查'
        : `还差 ${Math.max(0, (learning.minSamples || 0) - strong)} 条可用样本`)),
    h('p', { className: 'lbt-muted' },
      '实盘模式下生效置信度低于下限的提案不拒单，会转成影子单进模拟账本（签名锁定，不可手工改）。'))
  }

  return { LearningCard }
})
