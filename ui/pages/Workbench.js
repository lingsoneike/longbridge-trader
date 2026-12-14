define('pages/Workbench', ['core/locale', 'core/format', 'core/taskState', 'components/ActionList', 'components/GoalPlanner', 'components/ReviewInbox', 'components/PeriodReport', 'components/PaperTrial'], ({ t }, { num }, state, { mark }, { GoalPlanner }, { ReviewInbox }, { PeriodReport }, { PaperTrial }) => {
  const b = (title, onClick, primary = false, props = {}) => h('button', { type: 'button', className: 'lbw-btn' + (primary ? ' lbw-primary' : ''), onClick, ...props }, title)
  const group = (...items) => h('div', { className: 'lbw-actions' }, ...items)
  const name = (data, id) => data.pipelines?.find(x => x.id === id)?.name || id
  function sections() {
    return { desk: t('panel.desk.desk', '工作台'), assets: t('panel.desk.assets', '我的投资'), agent: 'Agent', inbox: t('panel.desk.inbox', '消息中心'), settings: t('panel.home.settings', '设置') }
  }
  const symbols = { desk: 'more', assets: 'split', agent: 'crews', inbox: 'orders', settings: 'settings' }
  function Frame({ page, select, count, disabled, children }) {
    const title = t('panel.home.title', '长桥助手')
    return h('div', { className: 'lbw-frame' },
      h('nav', { className: 'lbw-nav', 'aria-label': title },
        h('div', { className: 'lbw-brand' }, h('svg', { width: 33, height: 24, viewBox: '0 0 36 24', 'aria-hidden': true }, h('path', { d: 'M1 20Q10 17 15 4V20M35 20Q26 17 21 4V20M1 20H35', stroke: 'currentColor', fill: 'none', strokeWidth: 1.7 })), title),
        ...Object.entries(sections()).map(([key, text]) => h('button', { type: 'button', key, disabled, onClick: () => select(key), 'aria-current': page === key ? 'page' : undefined }, mark(symbols[key]), text,
          key === 'inbox' && count ? h('span', { className: 'lbw-badge' }, count) : null))),
      h('div', { className: 'lbw-body' }, children))
  }
  function describe(kind) {
    return ({
      stale: [t('panel.desk.stale', '暂时无法更新账户'), t('panel.home.stale', '刷新失败，下方是上次的数据。请刷新后再决定。'), t('panel.action.refresh', '刷新')],
      unknown: [t('panel.desk.unknown', '请先核对订单结果'), t('panel.home.uncertain', '有订单还没确认结果，可能已经成交。请先核对，不要重复提交。'), t('panel.desk.check', '核对订单')],
      watchStale: [t('panel.watch.old','检查记录已过期或不可用'), t('panel.watch.refresh','刷新后再核对订单。'), t('panel.action.refresh','刷新')],
      watchIssue: [t('panel.watch.issue','订单检查不完整'), t('panel.watch.issueHint','检查已中断，或有记录无法识别。请查看诊断并核对订单。')],
      overdue: [t('panel.watch.overdue','有挂单已过期但状态未更新'), t('panel.watch.overdueHint','请先核对未成交数量。只读检查不会撤单，也不会重复下单。')],
      orders: [t('panel.desk.incomplete', '订单记录可能不完整'), t('panel.desk.compare', '请与账户中的实际订单核对，不要重复提交。')],
      partial: [t('panel.desk.partial', '账户信息不完整'), t('panel.desk.partialHint', '暂时无法确认全部余额和持仓，请检查账户连接。')],
      budget: [t('panel.desk.budget','已超过预算'), t('panel.advanced.over','已超过预算，请先核对持仓与订单。'),t('panel.desk.distribution','查看资金分配')],
      risk: [t('panel.desk.risk', '请检查账户风险提醒'), t('panel.desk.riskHint', '先查看持仓、预算或监控提醒，再决定是否继续。')],
      request: [t('panel.home.request', 'Agent 请你查看：'), t('panel.home.linkNote', '仅打开页面，不会执行操作或授权。')],
      proposed: [t('panel.desk.proposed', '有一份交易建议待审核'), t('panel.desk.reviewHint', '先核对方向、数量和风险。审核通过不等于提交订单。'), t('panel.desk.view', '查看建议')],
      approved: [t('panel.desk.approved', '建议已审核，请核对下一步'), t('panel.desk.approvedHint', '审核记录不代表已经成交。请先核对订单和授权。')],
      portfolio: [t('panel.desk.portfolio', '共享模拟额度待审核'), t('panel.desk.portfolioHint', '检查各计划共用的限额。审核额度不会提交订单。')],
      resume: [t('panel.desk.resume', '模拟任务已中断'), t('panel.desk.resumeHint', '先核对订单和剩余时间，再决定是否恢复。')],
      failed: [t('panel.desk.failed', '上次团队研究未完成'), t('panel.desk.failedHint', '这是只读研究，不会下单。请检查中断原因。')],
      stopUnknown: [t('panel.research.verifyStop','请核对研究停止结果'),t('panel.research.stopFault','停止记录未确认。重启前请核对原任务配置，不要直接重试。')],
      running: [t('panel.desk.running', '团队正在研究'), t('panel.desk.runningHint', '只读分析，不会提交交易。进度来自团队最近一次回报。')],
      timed: [t('panel.team.active','正在处理定时研究'), t('panel.team.scope','定时研究只运行一次，不会下单。模拟试点另行管理。')],
      cycle: [t('panel.desk.cycle', '本地模拟轮次已开启'), t('panel.desk.cycleHint', '开启轮次不代表 Agent 正在下单。可查看待办、结束轮次或暂停。')],
      done: [t('panel.desk.done', '团队研究已完成'), t('panel.desk.doneHint', '查看各成员的判断和风险说明。研究结果不是交易指令。')],
      cancelled: [t('panel.desk.cancelled', '研究已停止')],
      open: [t('panel.desk.open', '有订单尚未完全成交'), t('panel.desk.openHint', '请查看成交数量和剩余委托，无需重复下单。')],
    })[kind]
  }
  function Task({ task, p, primary }) {
    const { data, label, onOpen, onRefresh, onIgnore } = p
    const { kind, topic, ticket, pipeline, requestId } = task
    const [title, hint, action] = describe(kind)
    const open = () => topic === 'refresh' ? onRefresh() : onOpen(topic, requestId, false, pipeline, ticket?.id)
    const buy = ['buy','Buy'].includes(ticket?.side)
    const side = buy ? t('panel.desk.buy', '买入') : ['sell','Sell'].includes(ticket?.side) ? t('panel.desk.sell', '卖出') : '—'
    const warning = ['unknown','stale','watchStale','watchIssue','overdue','orders','partial','budget','risk','failed','resume','stopUnknown'].includes(kind)
    return h('article', { className: 'lbw-task' + (warning ? ' lbw-warning' : '') },
      h('div', { className: 'lbw-copy' },
        pipeline ? h('small', null, name(data,pipeline), ' · ', pipeline) : null,
        h('h2', null, title, requestId ? label(topic) : null),
        ticket ? h('strong', null, [ticket.shadow ? t('panel.desk.shadow','影子记录') : '', ticket.id, ticket.symbol, side, ticket.quantity, Number.isFinite(ticket.price) ? '@ ' + num(ticket.price,3) : ''].filter(Boolean).join(' · ')) : null,
        h('p', null, topic === 'pairing' ? t('panel.home.pairNote', '查看不会授权。配对申请仅限 2 分钟，过期请让 Agent 重新申请。') : hint),
        task.total ? h('div', { className: 'lbw-progress' }, h('progress', { max: task.total, value: task.finished, 'aria-label': title }), `${task.finished} / ${task.total}`) : null),
      group(requestId ? b(t('panel.home.ignore','忽略'), () => onIgnore(requestId)) : null,
        b(action || label(topic), open, primary && (!p.goal || warning), { disabled: topic === 'refresh' && p.loading })))
  }
  function Stats({ p, model }) {
    const { data, accountSummary, select, onOpen } = p
    const { money } = accountSummary(data)
    const cell = (label, value, click) => h('button', { type: 'button', onClick: click }, h('span', null, label, mark('next')), h('strong', null, value))
    return h('section', { className: 'lbw-stats' },
      cell(t('panel.home.cash', '现金余额'), money.length ? money.map((x, i) => h('span', { key: i }, num(x.amount), ' ', h('small', null, x.currency))) : '—', () => onOpen('account')),
      cell(t('panel.desk.active', '进行中的任务'), p.stale ? '—' : model.count, () => select('agent')),
      cell(t('panel.desk.attention', '工作台提醒'), h(React.Fragment,null,model.tasks.length, data.mode !== 'live' ? h('small',null,' · ',t('panel.desk.privateCount','不含本人申请')) : null), () => select('inbox')))
  }
  function Activity({ p, model }) {
    const { data, onOpen } = p
    return h('section', { className: 'lbw-box' }, h('h2', null, t('panel.desk.activity', '任务与订单动态')),
      !model.runs.length && !model.cycles.length && !model.teams?.some(x=>x.status==='dispatching') && !data.orders?.rows?.length ? h('p', null, data.mode === 'paper' ? t('panel.watch.quiet','暂无团队动态或未成交挂单。成交记录请在“我的投资”查看。') : t('panel.desk.empty', '当前快照没有团队任务或订单记录。对话进度请在会话中查看。')) : null,
      ...(model.teams || []).filter(x=>x.status==='dispatching').map(row=>h('button',{type:'button',className:'lbw-row',key:'timed'+row.pipeline,onClick:()=>onOpen('research',null,false,row.pipeline)},mark('crews'),h('span',null,name(data,row.pipeline)),describe('timed')[0],mark('next'))),
      ...model.runs.map(row => h('button', { type: 'button', className: 'lbw-row', key: row.pipeline, onClick: () => onOpen('research',null,false,row.pipeline) },
        mark('crews'), h('span', null, name(data,row.pipeline), h('small', null, Number.isFinite(row.time) ? new Date(row.time).toLocaleString() : null)), describe(row.state)[0], mark('next'))),
      ...model.cycles.map(row => h('button', { type:'button', className:'lbw-row', key:'cycle'+row.pipeline, onClick: () => onOpen('pilots',null,false,row.pipeline) }, mark('pipelines'), h('span',null,name(data,row.pipeline)),describe('cycle')[0],mark('next'))),
      ...(data.orders?.rows || []).slice(0,4).map((row,i) => h('button', { type:'button', className:'lbw-row', key:'order'+i, onClick: () => onOpen('orders') }, mark('orders'), h('span',null,row.symbol || '—',' · ',row.id), row.unknown ? describe('unknown')[0] : row.statusLabel || row.status || '—',mark('next'))))
  }
  function Teams({p, ask}) {
    const { data, model, onOpen, onDraft } = p
    if (!['paper','broker-paper'].includes(data.mode)) return null
    const title = h('h2',null,t('panel.team.title','团队在做什么'))
    if (!model.teams) return h('section',{className:'lbw-box'},title,group(t('panel.team.retry','团队状态尚未核实，请刷新。'),b(t('panel.action.refresh','刷新'),p.onRefresh,false,{disabled:p.loading})))
    if (!model.teams.length) return h('section',{className:'lbw-box'},title,h('p',null,t('panel.team.empty','当前没有已启用且关联计划的团队。')))
    const labels = { absent:t('panel.team.absent','本模式未安排'), armed:t('panel.team.armed','等待触发'), claiming:t('panel.team.claim','正在领取'),
      dispatching:t('panel.team.busy','处理中'), 'draft-recorded':t('panel.team.done','已记录草稿'), stale:t('panel.team.past','已错过，不补跑'),
      duplicate:t('panel.team.once','已领取，不重复运行'), denied:t('panel.team.denied','未通过校验'), stopped:t('panel.team.stop','已停止'),
      invalid:t('panel.team.invalid','计划配置无效'), unavailable:t('panel.team.off','研究服务未就绪'), credential:t('panel.team.credential','研究凭证不可用') }
    const pilots = { absent:t('panel.team.noPilot','未登记'), running:t('panel.team.cycle','轮次已开启'), registered:t('panel.team.idle','已登记，未开启轮次'), blocked:t('panel.team.block','需核对') }
    const unknown = t('panel.team.unknown','未核实')
    return h('section',{className:'lbw-box'},title,h('p',null,t('panel.team.scope','定时研究只运行一次，不会下单。模拟试点另行管理。')),
      data.teamActivity.manualHost===false && h('p',{className:'lbt-muted'},t('panel.team.manual','当前不能手动启动团队协作。可以请对话中的 Agent 只读检查。')),
      ...model.teams.map(row=>h('button',{key:row.pipeline,type:'button',className:'lbw-row',onClick:()=>onOpen('research',null,false,row.pipeline)},
        mark('crews'),h('span',null,h('strong',null,name(data,row.pipeline)),
          h('small',null,t('panel.team.timer','定时研究：'),labels[row.status] || unknown,row.slot!==null ? ' · '+new Date(row.slot).toLocaleString() : ''),
          row.missing && h('small',null,t('panel.team.missing','尚未设置研究标的')),
          data.mode==='paper' && h('small',null,t('panel.team.pilot','本地试点：'),pilots[row.pilot] || unknown)),
          ['armed','dispatching'].includes(row.status) ? t('panel.research.manageSlot','查看或停止本次研究') : t('panel.team.details','查看研究'),mark('next'))),
      onDraft && group(b(t('panel.team.ask','请 Agent 检查团队（草稿）'),()=>ask(()=>onDraft({whenDraftExists:'keep',prompt:t('panel.team.prompt','请只读核对 lb_status、lb_observe 的 teams 和 watch，逐队说明研究是否在运行、模拟试点是否开启、还缺什么。不要切换模式、设置定时任务、重跑、授权或交易。')})))))
  }
  function Watch({ data, stale, onOpen, onRefresh }) {
    const watch = data.simulationWatch
    if (!watch || watch.mode !== data.mode || data.mode === 'live') return null
    const old = stale || state.outdated(watch)
    const issue = watch.invalid || watch.overdue || watch.unknown
    const labels = {pre:t('panel.watch.pre','盘前'),open:t('panel.watch.open','盘中'),break:t('panel.watch.break','午休'),post:t('panel.watch.post','盘后'),closed:t('panel.watch.closed','休市')}
    return h('details',{className:'lbw-tools'},
      h('summary',null,t('panel.watch.title','查看只读检查记录'),old || issue ? t('panel.watch.attention',' · 需核对') : ''),
      old ? group(t('panel.watch.old','检查记录已过期或不可用'),b(t('panel.action.refresh','刷新'),onRefresh)) :
        h(React.Fragment,null,
          h('p',null,t('panel.watch.at','最近检查：'),new Date(watch.at).toLocaleString()),
          h('p',null,data.mode === 'paper' ? t('panel.watch.local','本地模拟挂单：') : t('panel.watch.broker','插件记录中待跟踪的订单（不代表长桥模拟账户全部订单）：'),watch.pending),
          issue ? group(watch.unknown ? t('panel.watch.unknown','结果待核对：')+watch.unknown : null,
            watch.overdue ? t('panel.watch.late','超时未更新：')+watch.overdue : null,
            watch.invalid ? t('panel.watch.invalid','记录异常：')+watch.invalid : null,
            b(t('panel.desk.check','核对订单'),()=>onOpen('orders'))) : null,
          h('p',null,t('panel.watch.scope','按配置日历和市场当地时间，列出本次运行首次检查或时段变化。不是实时行情，不会自动交易。')),
          watch.gapAt != null && h('p',null,t('panel.watch.gap','检查曾中断，记录可能不完整。')),
          ...watch.transitions.slice(-8).reverse().map((x,i)=>h('div',{key:i},x.market,' · ',x.date,' ',x.time,' · ',labels[x.phase] || '—'))))
  }
  function Workbench(p) {
    const { data, model, page, label, onOpen, onChat, onDraft, onBrief, select, stale } = p
    const planning = !!p.goal
    const plan = open => p.saveGoal(open ? (p.goal || {mode:data.mode}) : null)
    const [error, fail] = React.useState(false)
    const heading = React.useRef(null)
    const desk = page === 'desk', inbox = page === 'inbox'
    const hasWork = model.first || model.established
    const ask = async action => { fail(false); try { await action() } catch { fail(true) } }
    const start = () => { plan(true); select('desk') }
    const link = (topic, text) => b(text || label(topic), () => onOpen(topic))
    const chat = b(t('panel.home.chat','和 Agent 对话'), () => ask(onChat))
    const task = (row,i) => h(Task, { key: [row.kind,row.ticket?.id,row.pipeline,row.requestId].join(':'), task: row, p, primary: i === 0 })
    const guard = model.tasks.filter(x => x.kind === 'stale' || x.kind === 'unknown')
    const trial = data.mode === 'paper' && data.paperTrialAvailable && !guard.length && !stale
      ? h(PaperTrial,{request:p.operator.onPaperTrial,busy:p.operator.trialBusy,receipt:p.operator.trialReceipt,onDraft}) : null
    const visible = inbox ? model.tasks : desk ? model.tasks.slice(0,Math.max(1,guard.length)) : guard
    const locked = data.modeOptions?.some(x => x.mode === 'live' && !x.allowed && x.code === 'PAPER_ONLY') || data.teamPaperOperator
    React.useEffect(() => { heading.current?.focus() }, [page])
    return h('div', { className:'lbw-work' },
      h('header', { className:'lbw-bar', 'data-live': data.mode === 'live' },
        mark('account'), h('strong', null, p.modeName(data)), locked ? h('span',null, t('panel.desk.lock','实盘已锁定')) : null,
        h('span',{ className:'lbw-spacer' }), !p.autoRefresh ? b(t('panel.home.resume','恢复自动刷新'),p.onResume) : null,
        Number.isFinite(Date.parse(data.generatedAt)) ? h('time',{ dateTime:data.generatedAt }, t('panel.home.updated','上次更新 '), new Date(data.generatedAt).toLocaleTimeString()) : null,
        b(mark('refresh'),p.onRefresh,false,{ 'aria-label': t('panel.action.refresh','刷新'),disabled:p.loading })),
      h('div', { className:'lbw-content' },
        h('div',{ className:'lbw-line' }, h('h1',{ ref:heading,tabIndex:-1 },sections()[page]),group(chat, desk && hasWork && !planning && !guard.length ? b(t('panel.desk.new','新建需求'),start) : null)),
        error ? h('p',{role:'alert'},t('panel.home.failed','无法打开对话，请从侧边栏进入会话。')) : null,
        guard.length || inbox ? visible.map(task) : null,
        desk || page === 'assets' ? h(Stats,{p,model}) : null,
        desk ? h(React.Fragment,null,
          !guard.length ? visible.map(task) : null,
          model.tasks.length > visible.length ? b(t('panel.desk.all','查看全部提醒') + ` (${model.tasks.length})`, () => select('inbox')) : null,
          !model.tasks.length && model.first && !planning ? task(model.first,0) : null,
          !guard.length && (planning || !hasWork) && h('div',null,h(GoalPlanner,{mode:data.mode,readOnly:data.brokerPaperReadOnly,onDraft,onChat:()=>ask(onChat),onCancel:hasWork ? ()=>plan(false):null,draft:p.goal,save:p.saveGoal})),
          hasWork && !model.first && !planning ? h('section',{className:'lbw-task'},h('div',null,h('h2',null,t('panel.desk.daily','查看投资近况')),h('p',null,t('panel.desk.dailyHint','先核对持仓和订单。需要新的分析时，可随时新建需求。'))), b(t('panel.desk.assets','我的投资'),()=>select('assets'),true)) : null,
          data.mode === 'paper' && !planning && !guard.length ? b(t('panel.period.open','查看今日与本周复盘'), () => select('assets')) : null,
          hasWork ? h(Activity,{p,model}) : null) : null,
        page === 'assets' ? h(React.Fragment,null,h(PeriodReport,{data,stale,draft:onDraft}),trial,h('section',{className:'lbw-box'},h('h2',null,t('panel.desk.account','资金与持仓')),group(link('account',t('panel.desk.positions','查看持仓和盈亏')),link('orders'),link('proposals'),link('pipelines'))),h(Activity,{p,model})) : null,
        page === 'agent' ? h(React.Fragment,null,
          h(Teams,{p,ask}),
          h('section',{className:'lbw-box'},h('h2',null,t('panel.desk.control','权限与人工接管')),
            h('p',null,data.mode === 'paper' ? t('panel.desk.local','本地模拟只写本地账本。暂停任务不会撤销已有订单。') : data.mode === 'broker-paper' && data.brokerPaperReadOnly ? t('panel.home.readhint','可以帮你查账户和订单，不能下单或撤单。') : t('panel.desk.scope','仅在已有权限内操作。撤销授权不会取消已提交的订单。')),
            group(data.mode === 'paper' ? link('pilots',t('panel.research.pausePilot','查看或暂停本地试点')) : null,
              ...(model.teams || []).filter(x=>['armed','dispatching'].includes(x.status)).map(x=>b(t('panel.research.manageSlot','查看或停止本次研究'),()=>onOpen('research',null,false,x.pipeline),false,{key:x.pipeline})),
              data.agentPaperPairingAvailable ? link('pairing',t('panel.desk.revoke','查看或撤销授权')) : null,link('orders'),link('diagnostics'))),
          trial,
          h(Watch,{data,stale,onOpen,onRefresh:p.onRefresh}),h(Activity,{p,model}),h('section',{className:'lbw-box'},h('h2',null,t('panel.desk.assist','分析与研究')),
            h('p',null,t('panel.home.draftHint','检查请求只生成草稿，由你发送。已有草稿会保留。')),
            group(!guard.length && b(t('panel.desk.new','新建需求'),start),onBrief ? b(t('panel.home.brief','请 Agent 检查账户'),()=>ask(onBrief)) : null,link('research'),link('crews'),link('knowledge')))) : null,
        inbox ? h(React.Fragment,null,!model.tasks.length ? h('p',null,data.mode==='live' ? t('panel.desk.none','当前快照没有提醒。') : t('panel.desk.clear','当前快照没有提醒。授权申请和研究草稿请在下方单独读取。')) : null,
          h(ReviewInbox,{p}),group(link('proposals'),link('orders'),link('research'),link('knowledge'),data.agentPaperPairingAvailable ? link('pairing') : null)) : null,
        h('details',{className:'lbw-tools'},h('summary',null,t('panel.desk.tools','高级工具')),group(link('pipelines'),link('crews'),link('knowledge'),link('diagnostics'),link('more',t('panel.home.advanced','高级面板'))))))
  }
  return { Frame, Workbench, ...state }
})
