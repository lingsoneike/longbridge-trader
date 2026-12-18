// Operator review of bounded research data, separate from the trading lifecycle.
define('components/ResearchDrafts', ['core/locale','core/researchFeedback'], ({ t }, { researchFeedbackView }) => {
  // Render only a scoped, manually fetched snapshot. Never echo worker errors.
  function scheduleMessage({ state, code }) {
    if (state === 'denied') {
      switch (code) {
        case 'RESEARCH_CREDENTIAL_UNAVAILABLE':
          return t('panel.research.credential', '研究模型凭证不可用。请检查该管线的专用密钥，不要填写券商凭证。')
        case 'RESEARCH_DEADLINE': case 'RESEARCH_EXPIRY_INVALID':
          return t('panel.research.timeout', '研究已超时。请核对草稿记录。')
        case 'RESEARCH_STOPPED':
          return t('panel.research.stopped', '任务已停止。请核对账户模式、研究服务和凭证是否变更。')
        case 'RESEARCH_GRANT_UNAVAILABLE': case 'RESEARCH_SCOPE_CHANGED': case 'RESEARCH_SCOPE_UNAVAILABLE':
        case 'RESEARCH_SOURCE_UNAVAILABLE': case 'RESEARCH_SYMBOL_UNAVAILABLE':
          return t('panel.research.scope', '研究范围或授权不可用。请核对团队、标的和共享知识。')
        case 'RESEARCH_RUN_EXISTS':
          return t('panel.research.duplicate', '本轮已被领取，不会重复运行。')
        default: return t('panel.research.denied', '研究未通过校验。请核对任务配置和草稿记录。')
      }
    }
    switch (state) {
      case 'operator-stopped': return t('panel.research.halted','本人已停止本次研究。重启后也不会补跑。')
      case 'stop-unconfirmed': return t('panel.research.stopFault','停止记录未确认。重启前请核对原任务配置，不要直接重试。')
      case 'armed': return t('panel.research.armed', '等待定时触发。')
      case 'claiming': return t('panel.research.claiming','正在领取，请稍后重新读取任务状态。')
      case 'dispatching': return t('panel.research.running', '正在处理本轮研究。')
      case 'draft-recorded': return t('panel.research.recorded', '草稿已写入，不代表已批准交易。')
      case 'stale': return t('panel.research.stale', '触发时间已过，不会补跑。请核对已有草稿。')
      case 'duplicate': return t('panel.research.duplicate', '本轮已被领取，不会重复运行。')
      case 'worker-unavailable': case 'setup-failed': case 'runtime-invalid':
        return t('panel.research.unavailable', '研究服务未就绪。请检查运行配置和服务状态。')
      case 'credential-changed': case 'credential-unavailable':
        return t('panel.research.credential', '研究模型凭证不可用。请检查该管线的专用密钥，不要填写券商凭证。')
      case 'cancelled': case 'mode-mismatch':
        return t('panel.research.stopped', '任务已停止。请核对账户模式、研究服务和凭证是否变更。')
      default: return t('panel.research.unknown', '任务结果未确认。请重新读取核对，不要重复触发。')
    }
  }

  function ScheduleStatus({ schedule }) {
    const ms = schedule?.slotMs
    const valid = Number.isSafeInteger(ms) && ms >= 0 && ms <= 8640000000000000
    const date = valid ? new Date(ms) : null
    return h('p', { className: 'lbt-muted', role: 'status' },
      h('strong', null, t('panel.research.schedule', '一次性研究 · 上次读取')), ' · ',
      date ? h('time', { dateTime: date.toISOString() }, t('panel.research.slot', '计划触发时间：'), date.toLocaleString()) : null, ' ',
      schedule === undefined ? t('panel.research.absent', '当前模式和管线没有可显示的计划。') : scheduleMessage(valid ? schedule : {}))
  }

  function ResearchFeedback({ data, weeks }) {
    if (data === undefined || data === null) return h('p', { className: 'lbt-muted', role: 'status' },
      data === null ? t('panel.research.historyEmpty', '当前模拟模式、计划和规则版本下暂无获授权的研究记录。') : t('panel.research.historyMissing', '本次未返回研究复盘，请检查插件版本。'))
    const view = researchFeedbackView(data, weeks)
    if (view.state === 'invalid' || !view.summary) return h('p', { className: 'lbt-muted' }, t('panel.research.historyInvalid', '研究复盘数据不完整，请重新读取。'))
    const summary = view.summary
    const label = {
      noTrade: t('panel.research.noTrade','建议不交易'),
      insufficientData: t('panel.research.insufficientData','资料不足'),
      unclassified: t('panel.research.unclassified','草稿未记录判断'),
      failed: t('panel.research.failed','研究失败'),
      timeout: t('panel.research.timeoutCount','已超时'),
      stopped: t('panel.research.stoppedCount','已停止'),
      unknown: t('panel.research.unresolved','结果未确认'),
      awaiting: t('panel.research.awaiting','等待结果'),
    }
    const votes = [
      ['noTrade', label.noTrade],
      ['insufficientData', label.insufficientData],
      ['unclassified', label.unclassified],
    ]
    const runs = [
      ['failed', label.failed],
      ['timeout', label.timeout],
      ['stopped', label.stopped],
      ['unknown', label.unknown],
      ['awaiting', label.awaiting],
    ]
    const counts = group => group.filter(([key]) => summary[key] > 0).map(([key, title]) => title + ' ' + summary[key]).join(' · ')
    const decisions = counts(votes), statuses = counts(runs)
    const itemText = items => items.map(item => label[item.key] + ' ' + item.count).join(' · ')
    const weekDetails = view.state === 'ready' ? h('details', { className: 'lbt-pilot-details' },
      h('summary', null, t('panel.research.weeksTitle','按周查看研究结果（北京时间）')),
      h('p', null, t('panel.research.weeksScope','按记录时的北京时间归周（周一 00:00 至下周一 00:00）。仅统计当前模式、计划和规则版本下已获授权的轮次；空白不代表没有研究，也不衡量收益或判断对错。')),
      view.weeks.allEmpty
        ? h('p', null, t('panel.research.weeksPendingOnly','本批暂无可归入各周的反馈：目前只有等待结果或结果未确认的轮次。'))
        : h('div', null,
          h('ul', { className: 'lbt-collab-roles lbt-research-drafts' }, ...view.weeks.rows.map(row =>
            h('li', { key: row.monday },
              h('time', { dateTime: row.monday }, row.monday), ' · ',
              row.current ? h('strong', null, t('panel.research.weekCurrent','本周（尚未结束）')) : t('panel.research.weekPast','往期（周一至周日）'), ' · ',
              row.items.length ? itemText(row.items) : t('panel.research.weekEmpty','本批暂无可归入这周的反馈。')))),
          view.weeks.prior.total > 0 ? h('p', null, t('panel.research.weekEarlier','较早记录（八周之前）'), ' · ', itemText(view.weeks.prior.items)) : null,
          view.weeks.undated.total > 0 ? h('p', null, t('panel.research.weekUndated','记录时间待核实（未计入各周）'), ' · ', itemText(view.weeks.undated.items)) : null)) : null
    return h('div', { 'aria-live': 'polite' },
      h('p', null, h('strong', null, t('panel.research.history', '研究复盘')), ' · ', summary.total, t('panel.research.historyUnit', ' 轮')),
      decisions ? h('p', null, t('panel.research.historyVotes', 'Agent 判断'), ' · ', decisions) : null,
      statuses ? h('p', null, t('panel.research.historyRuns', '任务状态'), ' · ', statuses) : null,
      summary.failed ? h('p', { className: 'lbt-muted' }, t('panel.research.historyNote', '任务失败不代表建议不交易。')) : null,
      summary.unknown ? h('p', { className: 'lbt-banner' }, t('panel.research.checkHistory', '请重新读取核对未确认结果，不要重复触发任务。')) : null,
      view.state === 'weeksInvalid' ? h('p', { className: 'lbt-banner lbt-warn' }, t('panel.research.weeksInvalid','周明细数据异常，已隐藏周数字，请重新读取核对。')) : null,
      view.state === 'ready' && summary.more ? h('p', { className: 'lbt-muted' }, t('panel.research.weekPartial','本批只统计截止时间最近的 100 轮，不代表覆盖全部八周。')) : null,
      weekDetails,
      h('p', { className: 'lbt-muted' }, summary.more && view.state !== 'ready' ? t('panel.research.last100', '仅列出截止时间最近的 100 轮。') + ' ' : '', t('panel.research.historyScope', '仅统计当前模拟模式、计划和规则版本下已获研究授权的轮次。已阅或忽略不会改变判断；不计入胜率、收益或模型训练。')))
  }

  function ResearchDrafts({ pipeline, planName, mode, disabled, onAction, receipt }) {
    const [listing, setListing] = React.useState(null)
    const [busy, setBusy] = React.useState(null)
    const [readError, setReadError] = React.useState(null)
    const notice = readError || receipt
    const pending = React.useRef(false)
    const mounted = React.useRef(true)
    React.useEffect(() => {
      mounted.current = true
      return () => { mounted.current = false }
    }, [])
    const account = mode === 'paper' ? t('panel.research.local','插件模拟盘') : t('panel.research.broker','长桥模拟盘')
    const slot = listing?.schedule
    const canStop = ['armed','dispatching'].includes(slot?.state) && Number.isSafeInteger(slot.slotMs) &&
      slot.slotMs > 0 && slot.slotMs <= 8640000000000000 && typeof slot.stopRef === 'string' && !!slot.stopRef
    const stopLabel = t('panel.research.stopOne','停止本次定时研究')
    const boundary = t('panel.research.stopScope','只停止这一次，迟到的结果不会写入草稿。已发送的请求无法收回。不暂停试点，不撤单。')

    async function stopSlot() {
      if (!canStop || disabled || pending.current) return
      const time = new Date(slot.slotMs).toLocaleString(undefined,{timeZoneName:'short'})
      if (!window.confirm([stopLabel + '?', [account, planName, pipeline].filter(Boolean).join(' · '), time, boundary].join('\n'))) return
      pending.current = true
      setBusy(t('panel.research.stopping','正在停止…'))
      setReadError(null)
      setListing(null)
      try { await onAction('research-slot-stop',mode,pipeline,slot) }
      catch {
        if (mounted.current) setReadError({error:true,text:t('panel.research.stopUnknown','停止结果未确认。请重新读取定时计划，重启前核对原任务，不要直接重试。')})
      }
      finally {
        pending.current = false
        if (mounted.current) setBusy(null)
      }
    }

    async function act(row, review) {
      if (disabled || pending.current) return
      const verb = review === 'acknowledge' ? '标为已阅' : '忽略'
      if (row && (!listing?.drafts.some(item => item.runId === row.runId) || !window.confirm(
        `将${account} ${pipeline} 的 ${row.symbol} 研究草稿（轮次 ${row.runId}）${verb}？仅更新草稿状态，不授权、不创建交易提案、不下单。`,
      ))) return
      pending.current = true
      setBusy(row ? '正在更新…' : '正在读取…')
      setReadError(null)
      try {
        const body = await onAction(row ? 'research-draft-review' : 'research-draft-list', mode, pipeline, row, review)
        if (!mounted.current) return
        if (row) {
          setListing({ ...listing, drafts: listing.drafts.filter(item => item.runId !== row.runId) })
        } else {
          if (body?.mode !== mode || body.pipeline !== pipeline || !Array.isArray(body.drafts)) throw new Error('返回范围不匹配。')
          setListing(body)
        }
      } catch (error) {
        if (!mounted.current) return
        setListing(null)
        if (!row) setReadError({ error: true, text: error?.code === 'BROWSER_OPERATOR_REQUIRED'
          ? t('panel.research.restricted', '当前会话不能查看私人草稿。请在 Agent 页查看团队运行状态，无需更改交易权限。')
          : t('panel.research.readFailed', '无法读取待审草稿和计划。请刷新后核对账户模式和管线权限。') })
      } finally {
        pending.current = false
        if (mounted.current) setBusy(null)
      }
    }

    return h('section', { className: 'lbt-collab', 'aria-label': '研究草稿', 'aria-busy': Boolean(busy) },
      h('header', { className: 'lbt-pilot-head' },
        h('div', null, h('h4', null, '研究草稿'),
          h('p', null, [account,planName,pipeline].filter(Boolean).join(' · '))),
        h('button', { type: 'button', className: 'lbt-btn', disabled: disabled || busy, onClick: () => act() }, busy || (listing ? t('panel.research.historyReload', '重新读取草稿与复盘') : t('panel.research.loadSlot','查看定时计划与草稿')))),
      listing ? h(ScheduleStatus, { schedule: listing.schedule })
        : !notice && !busy ? h('p', { className: 'lbt-muted' }, t('panel.research.hintHistory', '查看一次性计划、研究结果和待审草稿。只读取记录，不会启动任务。')) : null,
      canStop ? h('div',{className:'lbt-pilot-actions'},h('p',{className:'lbt-muted'},boundary),
        h('button',{type:'button',className:'lbt-btn lbt-btn-danger-ghost',disabled:disabled || !!busy,onClick:stopSlot},stopLabel)) : null,
      listing ? h(ResearchFeedback, { data: listing.feedback, weeks: listing.feedbackWeeks }) : null,
      notice ? h('p', { className: notice.error ? 'lbt-banner lbt-error' : 'lbt-operator-receipt', role: notice.error ? 'alert' : 'status' }, notice.text) : null,
      listing && !listing.drafts.length && !listing.more ? h('p', { className: 'lbt-muted', role: 'status' }, '当前没有待审研究草稿。') : null,
      listing?.more ? h('p', { className: 'lbt-muted', role: 'status' }, '本次最多显示 50 条。处理后可重新读取剩余草稿。') : null,
      listing?.drafts.length ? h('ul', { className: 'lbt-collab-roles lbt-research-drafts' }, ...listing.drafts.map(row =>
        h('li', { className: 'lbt-collab-role', key: row.runId },
          h('strong', null, row.symbol), ' · 草稿置信度 ', `${Math.round(row.confidence * 100)}%`,
          h('p', { className: 'lbt-collab-output' }, row.thesis),
          h('p', { className: 'lbt-muted' }, '轮次 ', h('code', null, row.runId)),
          h('div', { className: 'lbt-pilot-actions' }, ...[['acknowledge', '标为已阅'], ['dismiss', '忽略']].map(([value, label]) =>
            h('button', { key: value, type: 'button', className: 'lbt-btn', disabled: disabled || busy,
              'aria-label': `${label} ${row.symbol} 研究草稿 ${row.runId}`, onClick: () => act(row, value) }, label)))))) : null)
  }
  return { ResearchDrafts }
})
