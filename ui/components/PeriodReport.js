define('components/PeriodReport', ['core/locale', 'core/format'], ({ t }, { num }) => {
  function PeriodReport({ data, stale }) {
    const [period, select] = React.useState('day')
    if (data.mode !== 'paper') return null
    const report = data.paperReport
    const row = report?.[period]
    const title = t('panel.period.title', '本地模拟复盘')
    const unavailable = stale || !report?.available || !row
    const label = id => data.pipelines?.find(x => x.id === id)?.name || id || t('panel.period.none', '未归属')
    const amount = n => Number.isFinite(n) ? num(n, 2) : '—'
    const metric = (name, value) => h('span', null, name, ' ', h('strong', null, value))
    const realized = t('panel.period.realized', '已实现盈亏')
    const fees = t('panel.period.fees', '交易费用')
    const totals = (x, i) => h('div', { key: i },
      h('h3', null, x.pipeline !== undefined ? label(x.pipeline) + ' · ' : '', x.currency),
      h('div', { className: 'lbw-actions' },
        h('span', {className:x.pipeline === undefined ? 'lbw-realized' : undefined}, realized, ' ', h('strong',null,amount(x.realized))),
        metric(fees, amount(x.fees)),metric(t('panel.period.count', '有成交的订单'), x.fills)))
    const button = (key, text) => h('button', { type:'button', className:'lbw-btn', 'aria-pressed': period === key, onClick: () => select(key) }, period === key ? '✓ ' + text : text)
    const detail = (x, i) => h('li',{key:x.id || i},
      h('strong',null,x.symbol || '—', ' · ', x.side === 'Buy' ? t('panel.period.buy','买入') : t('panel.period.sell','卖出'), ' ', x.quantity,
        x.partial ? t('panel.period.part','（部分成交）') : ''),
      h('div', {className:'lbw-actions'}, x.currency, metric(realized,amount(x.realized)), metric(fees,amount(x.fees))),
      h('small',null,x.id || '—', ' · ', new Date(x.last).toLocaleString(undefined,{timeZone:'Asia/Shanghai'})))
    return h('section', { className:'lbw-box lbw-period' },
      h('div', { className:'lbw-line' }, h('h2', null, title), !unavailable && h('div', { className:'lbw-actions' },
        button('day', t('panel.period.today','今日')), button('week', t('panel.period.week','本周')))),
      unavailable ? h('p', { role:'status' }, stale ? t('panel.period.stale','账户更新失败，刷新后再查看报告。') : t('panel.period.unavailable','本地模拟账本暂不可用，请检查账本状态。')) :
        h(React.Fragment, null,
          h('p', null, h('span', {role:'status'}, row.start === row.end ? row.end : row.start + ' — ' + row.end), ' · ', t('panel.period.zone','北京时间'), ' ', new Date(report.asOf).toLocaleTimeString(undefined,{ timeZone:'Asia/Shanghai' })),
          row.warnings.length ? h('div', { className:'lbw-task lbw-warning' },h('div', { className:'lbw-copy' },h('strong',null,t('panel.period.partial','记录可能不完整')), ...row.warnings.map((line,i) => h('p',{ key:i },line)))) : null,
          row.byCurrency.length ? row.byCurrency.map(totals) : h('p', null, t('panel.period.empty','这段时间没有可计入的成交记录，不代表收益为零。')),
          h('p', null, t('panel.period.explain','成交数和费用统计有成交的订单。已实现盈亏只算已平仓的部分，不含持仓浮动和分红。仅买入时可能显示 0，费用无需再扣。')),
          row.details?.length ? h('details',{className:'lbw-tools',key:'orders:'+period},
            h('summary',null,t('panel.period.orders','核对本期成交明细')),
            h('p',null,t('panel.period.last','每单汇总已成交数量，按最后成交时间排序。')),
            row.omitted > 0 && h('p',null,t('panel.period.more','以下只列最近 50 单，合计还包括更早的订单数：'),row.omitted),
            h('ul',null,row.details.map(detail))) : null,
          h('details', { key:period, className:'lbw-tools' }, h('summary',null,t('panel.period.details','按计划查看与统计说明')),
            h('p',null,t('panel.period.owner','成交和费用计入下单计划，盈亏计入持仓所属计划。所以有的计划本期没下单，也会有盈亏。')),
            ...row.byPipeline.map(totals))))
  }
  return { PeriodReport }
})
