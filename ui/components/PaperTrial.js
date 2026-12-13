define('components/PaperTrial', ['core/locale'], ({ t }) => {
  function reason(code) {
    switch (code) {
      case 'READY': return t('panel.trial.ready','新评分在单独留出的样本上误差更低，可以试用。')
      case 'LEDGER': return t('panel.trial.ledger','账本暂时无法核对，不建议更改评分。')
      case 'SAMPLE_IDENTITY': return t('panel.trial.invalid','样本编号或时间异常，暂不调整。')
      case 'NOT_ENOUGH_SAMPLES': case 'HOLDOUT_TOO_SMALL': return t('panel.trial.wait','先积累至少 29 个有效回合。目前无需操作。')
      case 'OVERLAP': case 'HOLDOUT_EXHAUSTED': return t('panel.trial.later','需要更多独立的新结果，暂不调整。')
      default: return t('panel.trial.hold','没有达到试用条件，保留当前评分。')
    }
  }
  function metrics(title, row) {
    if (!row || !row.n) return null
    return h('p',null,title,' · ',row.n,t('panel.trial.count',' 个回合，误差 '),row.before,' → ',row.after)
  }
  function changes(a,b) {
    if (!a || !b) return null
    return h('ul',null,...[['span',t('panel.trial.span','证据对评分的影响范围')],['second',t('panel.trial.second','第二条证据的权重')],['third',t('panel.trial.third','第三条证据的权重')]]
      .filter(([key])=>a[key]!==b[key]).map(([key,label])=>h('li',{key},label,' · ',a[key],' → ',b[key])))
  }
  function PaperTrial({ request, busy, receipt, onDraft }) {
    const [view,setView] = React.useState(null)
    const [pending,setPending] = React.useState(null)
    const [notice,setNotice] = React.useState(null)
    const [expired,setExpired] = React.useState(false)
    const flight = React.useRef(false)
    React.useEffect(()=>{
      if (!view?.token) return
      const timer = setTimeout(()=>{ setPending(null); setExpired(true) }, Math.max(0,view.expiresAt-Date.now()))
      return ()=>clearTimeout(timer)
    },[view])
    const button = (label,click) => h('button',{ type:'button',className:'lbw-btn',disabled:busy,onClick:click },label)
    async function run(change, preview=false) {
      if (busy || flight.current || (change && (!view?.token || expired || pending!==change))) return
      if (change && Date.now() >= view.expiresAt) { setPending(null); setExpired(true); return }
      flight.current = true
      setPending(null); setView(null); setNotice(null); setExpired(false)
      try {
        const row = await request(change ? {action:'paper-trial-confirm', change, token:view.token, confirm:change==='apply'?'APPLY_PAPER_TRIAL':'REVERT_PAPER_TRIAL'} : {action:preview?'paper-trial-preview':'paper-trial-read'},view?.generation)
        if (!change) setView(row)
      } catch {
        if (!change) setNotice(t('panel.trial.failed','暂时无法读取，请检查本地模拟模式和插件版本。'))
      } finally { flight.current=false }
    }
    async function explain() {
      try { await onDraft({whenDraftExists:'keep',prompt:t('panel.trial.prompt','请只读核对 lb_status，再用 lb_observe 的 trial 和 evaluation 解释本地模拟评分、样本局限与费用。不要批准、回滚、授权或下单。')}) }
      catch { setNotice(t('panel.home.failed','无法打开对话，请从侧边栏进入会话。')) }
    }
    const result = !receipt ? null : receipt.failed ? (receipt.invalid ? t('panel.trial.invalidated','本次确认已失效，请重新查看版本。') : t('panel.trial.uncertain','未确认变更结果。请重新查看版本，不要重复提交。')) :
      (receipt.change==='apply' ? t('panel.trial.applied','已开始试用。重新查看结果后可选择回滚。') : t('panel.trial.reverted','已恢复上一套评分。')) + t('panel.trial.version','复盘版本：') + receipt.generation
    const undo = pending==='revert'
    return h('details',{className:'lbw-tools lbw-trial',onToggle:e=>{ if(!e.currentTarget.open) setPending(null) }},
      h('summary',null,t('panel.trial.title','复盘评分试用 · 本地模拟')),
      h('p',null,t('panel.trial.hint','比较哪种评分更接近实际结果。只用于复盘，不改变交易规则或权限，不预测收益。')),
      !pending && h('div',{className:'lbw-actions'},button(view || notice || receipt ? t('panel.trial.reload','重新查看版本和结果') : t('panel.trial.read','查看评分结果'),()=>run()),
        onDraft && button(t('panel.trial.explain','请 Agent 解释（草稿）'),explain)),
      h('p',{role:'status'},busy ? t('panel.trial.busy','处理中…') : [result,notice].filter(Boolean).join(' ')),
      view && h('div',null,
        h('strong',null,t('panel.trial.version','复盘版本：'),view.generation,view.last==='revert' ? t('panel.trial.restored','（已回滚）') : ''),
        view.readOnly && h('p',null,t('panel.trial.readOnly','当前会话只能查看评分，不能确认试用或回滚。')),
        h('p',null,view.readOnly && view.code==='READY' ? t('panel.trial.better','新评分在留出的历史样本上误差更低。') : reason(view.code)),
        view.samples!=null && h('p',null,t('panel.trial.used','有效回合：'),view.samples,t('panel.trial.excluded',' · 排除：'),view.excluded,t('panel.trial.older',' · 超出窗口：'),view.older),
        h('p',{className:'lbt-muted'},t('panel.trial.filter','仅取最近 500 个有证据、一次买入再一次卖清的本地模拟回合，扣除费用后判断盈亏。误差越低越好。')),
        metrics(t('panel.trial.new','上次调整后新开始的回合 · 调整前 → 调整后'),view.followUp),
        view.followUp?.n===0 && h('p',null,t('panel.trial.none','调整后暂无新的完整回合。')),
        metrics(t('panel.trial.validation','历史验证 · 当前 → 候选'),view.validation),
        view.readOnly===false && (view.canApply || view.canRevert) && button(t('panel.trial.preview','预览可用变更'),()=>run(null,true)),
        expired ? h('p',{role:'status'},t('panel.trial.expired','本次预览已过期，请重新查看。')) : view.token && (pending ?
          h('section',{className:'lbw-box'},h('strong',null,undo ? t('panel.trial.undoAsk','恢复上一次调整前的评分？') : t('panel.trial.ask','仅在本地复盘中试用新评分？')),
            changes(view.parameters,undo?view.previous:view.candidate),
            h('p',null,t('panel.trial.consent','确认后会保存新版本。回滚不会清除已用过的验证记录。')),
            h('div',{className:'lbw-actions'},button(t('panel.trial.cancel','取消'),()=>setPending(null)),button(undo?t('panel.trial.undoYes','确认回滚'):t('panel.trial.yes','确认试用'),()=>run(pending)))) :
          h('div',{className:'lbw-actions'},view.canApply && button(t('panel.trial.compare','查看试用变更'),()=>setPending('apply')),view.canRevert && button(t('panel.trial.undo','查看回滚变更'),()=>setPending('revert'))))))
  }
  return { PaperTrial }
})
