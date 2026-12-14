define('components/PeriodReport', ['core/locale', 'core/format'], ({ t }, { num }) => {
  function coverageView(value, period) {
    const names = {HK:t('panel.period.hk','港股'),US:t('panel.period.us','美股'),CN:t('panel.period.cn','A 股')}
    const markets = value.markets.map(x => ({ ...x, name:names[x.market] || x.market, missing:x.open-x.checked }))
    const gaps = markets.filter(x=>x.missing>0)
    const titles = gaps.map(x=>x.name + t('panel.period.tradingGap','盘中缺少检查记录：') + x.missing + t('panel.period.minutes',' 分钟'))
    if (value.flagged) titles.unshift(t('panel.period.checkIssue','曾发现订单状态需核对'))
    if (!titles.length) titles.push(value.failed || value.interruptions ? t('panel.period.checkBreak','检查曾中断或读取失败') :
      value.missing ? t('panel.period.offHours','非交易时段有检查记录缺口') : t('panel.period.checkInfo','查看订单检查记录'))
    const focus = (gaps.length ? gaps : markets).map(x=>x.market).filter(x=>['HK','US','CN'].includes(x))
    const start = /^\d{4}-\d{2}-\d{2}$/.test(value.start) ? value.start : ''
    const scope = [period==='week' ? t('panel.period.week','本周') : t('panel.period.today','今日'), start, ...focus].filter(Boolean).join(' · ')
    return {markets, heading:titles.join(' · '), options:{whenDraftExists:'keep',
      prompt:t('panel.period.prompt','请先用 lb_status 确认仍为本地模拟，否则停止。只读核对 lb_observe 的 report 和 watch，解释日周检查缺口、历史异常和当前待核对事项。不要切换模式、重试、授权或交易。') + '\n' +
        t('panel.period.focus','重点核对盘中缺口，休市时间单列。所选周期与市场：') + scope}}
  }
  function Coverage({ value, draft, period }) {
    const [status, setStatus] = React.useState('idle')
    if (value === undefined) return null
    if (!value) return h('p',null,t('panel.period.noChecks','暂时无法读取检查记录，不能判断是否有遗漏。'))
    const issue = value.flagged || value.failed || value.missing || value.interruptions
    const {heading,markets,options} = coverageView(value,period)
    const ask = async () => {
      setStatus('pending')
      try { await draft(options); setStatus('idle') } catch { setStatus('failed') }
    }
    const stamp = ms => new Date(ms).toLocaleString(undefined,{timeZone:'Asia/Shanghai', month:'2-digit', day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
    return h('details',{className:'lbw-tools lbw-checks'},
      h('summary',null,heading),
      ...markets.map(x => h('p',{key:x.market},h('strong',null,x.name),' · ',x.open ?
        [t('panel.period.checked','盘中已检查分钟：'),x.checked,' / ',x.open] : t('panel.period.noOpen','本期尚无已结束的盘中分钟。'),
        x.longestGap ? h('strong',null,h('br'),t('panel.period.tradingLongest','盘中最长缺口（北京时间）：'),stamp(x.longestGap.from),' – ',stamp(x.longestGap.until)) : null)),
      h('p',null,t('panel.period.checkNote','只统计已结束的分钟。启用前、休市时也可能没有检查记录，不代表漏单。检查记录不影响成交统计。')),
      h('p',null,t('panel.period.gaps','未核实分钟（含休市）：'),value.missing,
        ' · ',t('panel.period.failures','读取失败分钟：'),value.failed,' · ',t('panel.period.flags','发现异常分钟：'),value.flagged),
      value.longestGap ? h('p',null,t('panel.period.longest','含休市的最长缺口（北京时间）：'),stamp(value.longestGap.from),' – ',stamp(value.longestGap.until)) : null,
      value.interruptions ? h('p',null,t('panel.period.resumed','间隔超过一分钟后恢复检查的次数：'),value.interruptions) : null,
      issue && draft ? h('div',null,h('button',{type:'button',className:'lbw-btn',disabled:status==='pending',onClick:ask},t('panel.period.ask','请 Agent 核对检查记录（草稿）')),
        status==='failed' ? h('p',{role:'alert'},t('panel.home.failed','无法打开对话，请从侧边栏进入会话。')) : null,
        h('p',null,t('panel.home.draftHint','检查请求只生成草稿，由你发送。已有草稿会保留。'))) : null)
  }
  function PeriodReport({ data, stale, draft }) {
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
          h(Coverage,{key:'checks:'+period+row.start,value:row.coverage,draft,period}),
          row.details?.length ? h('details',{className:'lbw-tools',key:'orders:'+period},
            h('summary',null,t('panel.period.orders','核对本期成交明细')),
            h('p',null,t('panel.period.last','每单汇总已成交数量，按最后成交时间排序。')),
            row.omitted > 0 && h('p',null,t('panel.period.more','以下只列最近 50 单，合计还包括更早的订单数：'),row.omitted),
            h('ul',null,row.details.map(detail))) : null,
          h('details', { key:period, className:'lbw-tools' }, h('summary',null,t('panel.period.details','按计划查看与统计说明')),
            h('p',null,t('panel.period.owner','成交和费用计入下单计划，盈亏计入持仓所属计划。所以有的计划本期没下单，也会有盈亏。')),
            ...row.byPipeline.map(totals))))
  }
  return { PeriodReport, coverageView }
})
