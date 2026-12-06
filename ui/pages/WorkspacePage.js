// Account details and their actions live here; local pilot controls never mount in a broker mode.
define('pages/WorkspacePage', [
  'core/locale',
  'core/constants',
  'components/primitives',
  'components/PilotDraftForm',
  'components/BrokerPaperOperator',
  'components/TeamCollaboration',
  'pages/CrewsManage',
  'views/overview/positions',
  'views/overview/orders',
  'views/overview/tickets',
  'components/KnowledgeWorkspace',
], (locale, constants, primitives, draftForm, brokerOperator, teamCollab, crews, positions, orders, tickets, knowledge) => {
  const { t } = locale
  const { TEAM_DRAFT_SAVE, canDraftPilot, canOperateBrokerPaper } = constants
  const { Badge } = primitives
  const { PilotDraftForm } = draftForm
  const { BrokerPaperOperator } = brokerOperator
  const { TeamCollaboration } = teamCollab
  const { LocalPilotWorkspace, workspaceTeams } = crews
  const { PositionsCard } = positions
  const { OrdersCard } = orders
  const { TicketsCard } = tickets

  const accounts = {
    paper: ['插件模拟盘', '持仓和挂单来自本地模拟账本，不发送券商订单。', 'ok'],
    'broker-paper': ['长桥模拟盘', '持仓和委托来自长桥模拟账户。', 'neutral'],
    live: ['实盘', '持仓和委托来自真实账户。', 'danger'],
  }

  function TeamWorkspace({ data, pilot, collaboration, teams, options, selectedPipeline }) {
    const { busy, onSelectPipeline, onTeamReport, teamDraftReport } = pilot
    if (!options.size) return null
    const canDraft = canDraftPilot(data)
    const visibleTeams = selectedPipeline ? teams.filter(({ pipeline }) => pipeline.id === selectedPipeline) : teams
    const team = selectedPipeline ? visibleTeams[0] : null
    const existingPilot = canDraft && selectedPipeline ? data.teamPilots?.find(row => row.pipeline === selectedPipeline) : null
    const draft = canDraft && team && team.crew.enabled !== false && !existingPilot
      ? data.teamPilotDrafts?.find(row => row.pipeline === selectedPipeline) : null
    const report = canDraft && teamDraftReport?.pipeline === selectedPipeline ? teamDraftReport : null
    const saved = report?.action === TEAM_DRAFT_SAVE && !report.error
    return h('section', { className: 'lbt-pilot-card lbt-pilots', 'aria-label': '团队工作区' },
      h('header', { className: 'lbt-pilot-head' },
        h('div', null, h('h3', null, '团队工作区'), h('p', null, data.mode === 'paper'
          ? '仅筛选团队与试点，账户持仓、委托和票据不受影响。'
          : '仅查看团队信息；团队在此模式下不交易。')),
        h('label', { className: 'lbt-inline-form' },
          h('span', { className: 'lbt-field-label' }, '当前管线'),
          h('select', { className: 'lbt-sel', value: selectedPipeline, disabled: busy, onChange: event => onSelectPipeline(event.target.value) },
            options.size > 1 ? h('option', { value: '' }, '全部团队管线') : null,
            ...[...options].map(([id, name]) => h('option', { key: id, value: id }, [id, name].filter(Boolean).join(' ')))))),
      visibleTeams.length ? h('ul', { className: 'lbt-attention' },
        ...visibleTeams.map(({ crew, pipeline }) => h('li', { className: 'lbt-attention-item', key: crew.id },
          h('strong', null, crew.name || pipeline.name || crew.id), `${pipeline.id} · 团队${crew.enabled === false ? '已关闭' : '已启用'}`))) : null,
      selectedPipeline ? h(TeamCollaboration, {
        ...collaboration, key: `${data.mode}:${selectedPipeline}`, pipeline: selectedPipeline,
        collaboration: Object.hasOwn(data.teamCollaboration || {}, selectedPipeline) ? data.teamCollaboration[selectedPipeline] : undefined,
      }) : h('p', { className: 'lbt-muted lbt-pilot-error' }, '选择一条团队管线，查看只读协作。'),
      report?.error ? h('p', { className: 'lbt-banner lbt-error lbt-pilot-error', role: 'alert' }, report.error) : null,
      saved && existingPilot?.status !== 'active' ? h('p', { className: 'lbt-operator-receipt', role: 'status' }, '已保存配置，未激活。请在本页单独人工激活试点。') : null,
      !saved && draft?.status === 'ready' && draft.draft ? h(PilotDraftForm, { key: draft.pipeline, row: draft, busy, report, onTeamReport }) : null,
      !saved && draft?.status === 'blocked' ? h('p', { className: 'lbt-banner lbt-warn lbt-pilot-error', role: 'status' },
        `暂不能配置本地模拟试点：${draft.message || draft.code || '团队或管线未满足条件。'}`) : null,
      canDraft && !selectedPipeline && data.teamPilotDrafts?.length ? h('p', { className: 'lbt-muted lbt-pilot-error' }, '选择一条团队管线，查看它的本地模拟试点配置。') : null)
  }

  function PairingCountdown({ id, expiresAt }) {
    const [clock, setClock] = React.useState(() => Date.now())
    React.useEffect(() => {
      let timer
      function tick() {
        const now = Date.now()
        setClock(now)
        if (now < expiresAt) timer = setTimeout(tick, Math.min(1000, expiresAt - now))
      }
      tick()
      return () => clearTimeout(timer)
    }, [expiresAt])
    return h('p', { className: 'lbt-muted', style: { fontVariantNumeric: 'tabular-nums' } },
      `申请 ${id.slice(0, 8)} · ${expiresAt > clock ? `剩余 ${Math.ceil((expiresAt - clock) / 1000)} 秒` : '已过期，请重新发起'}`)
  }

  function AgentPairing({ pipeline, onAction }) {
    const [rows, setRows] = React.useState([])
    const [requests, setRequests] = React.useState([])
    const [management, setManagement] = React.useState([])
    async function manage(row) {
      setBusy(true)
      setMessage('')
      try {
        if (row) {
          await onAction('agent-paper-management-apply', { pipeline, requestId: row.id, operation: row.action, confirm: 'APPLY_AGENT_PAPER_MANAGEMENT' })
          setManagement([])
          setRequests([])
          setMessage('已应用管理操作；原 Agent 授权已失效。')
        } else {
          const { pending } = await onAction('agent-paper-management-list', { pipeline })
          setManagement((pending || []).filter(item => item.pipelineId === pipeline && ['pause-pipeline', 'close-team'].includes(item.action)))
        }
      } catch { setMessage('管理申请未获确认，请重新读取。') }
      finally { setBusy(false) }
    }
    const approve = async row => {
      setBusy(true)
      setMessage('')
      try {
        const cancel = row.operation === 'cancel'
        const replace = row.operation === 'replace'
        await onAction(replace ? 'agent-paper-replace-approve' : cancel ? 'agent-paper-cancel-approve' : 'agent-paper-request-approve', { requestId: row.id, pipeline,
          confirm: replace ? 'AUTHORIZE_ONE_PAPER_REPLACE' : cancel ? 'AUTHORIZE_ONE_PAPER_CANCEL' : 'AUTHORIZE_ONE_PAPER_SUBMIT' })
        setRequests(current => current.filter(item => item.id !== row.id))
        setMessage(replace ? '已授权此 Agent 单笔改价；尚未向券商发出改价请求。' : cancel ? '已授权此 Agent 单笔撤单；尚未向券商发出撤单请求。' : '已授予该 Agent 单笔模拟提交权限；尚未发单。')
      } catch { setMessage('无法确认。请重新读取申请，不要重复操作。') }
      finally { setBusy(false) }
    }
    const [message, setMessage] = React.useState('')
    const [busy, setBusy] = React.useState(false)
    const run = async (row, permission = 'inspect') => {
      setBusy(true)
      setMessage('')
      try {
        if (row) {
          if (row.expiresAt <= Date.now()) {
            setMessage('配对申请已过期，请让 Agent 重新发起。')
            return
          }
          await onAction('agent-paper-pairing-bind', { requestId: row.id, pipeline, confirm: { inspect: 'BIND_AGENT_BROKER_PAPER', evidence: 'BIND_AGENT_PAPER_EVIDENCE', knowledge: 'BIND_AGENT_PAPER_KNOWLEDGE', manage: 'BIND_AGENT_PAPER_MANAGE', propose: 'BIND_AGENT_PAPER_PROPOSE', trade: 'BIND_AGENT_PAPER_TRADE_REQUEST', direct: 'BIND_AGENT_PAPER_DIRECT' }[permission] })
          setRows(current => current.filter(item => item.id !== row.id))
          setMessage({ inspect: '已授权查询。', evidence: '已授权查询和证据登记。', knowledge: '已授权知识查询、候选卡及只读试跑；不含发布。', propose: '已授权查询和创建待审核提案，不含审核或提交。', trade: '可申请逐笔代提交，尚未授予任何订单提交权限。', direct: '已授予当前管线模拟盘直授权；未执行任何委托。' }[permission])
        } else {
          const { pending } = await onAction('agent-paper-pairing-list')
          const current = (pending || []).filter(item => item.expiresAt > Date.now())
          setRows(current)
          setMessage(current.length ? `找到 ${current.length} 条待确认申请。` : '暂无有效配对申请。申请两分钟后过期；请让 Agent 重新发起，再点击读取。')
        }
      } catch {
        setMessage('无法读取或确认配对；请检查模拟盘模式及申请有效期。')
      } finally { setBusy(false) }
    }
    return h('section', { className: 'lbt-pilot-card' },
      h('h3', null, 'Agent 模拟盘配对'),
      h('p', null, `当前管线 ${pipeline}。核对 Agent ID 后选择权限；仅「模拟盘直授权」允许在此管线内免逐笔确认地操作模拟委托；不包含实盘权限。`),
      h('button', { type: 'button', disabled: busy, onClick: () => run() }, '读取待确认申请'),
      ...rows.map(row => h('article', { key: row.id, className: 'lbt-pilot-card' },
        h('p', null, h('strong', null, 'Agent '), h('code', null, row.agentId)),
        h(PairingCountdown, { id: row.id, expiresAt: row.expiresAt }),
        h('button', { type: 'button', disabled: busy, onClick: () => run(row) }, '仅授权查询'),
        h('button', { type: 'button', disabled: busy, onClick: () => run(row, 'evidence') }, '授权查询和证据登记'),
        h('button', { type: 'button', disabled: busy, onClick: () => run(row, 'knowledge') }, '授权知识库（不含发布和撤回）'),
        h('button', { type: 'button', disabled: busy, onClick: () => run(row, 'manage') }, '允许申请停用管线或关闭团队'),
        h('button', { type: 'button', disabled: busy, onClick: () => run(row, 'propose') }, '授权查询和创建待审核提案'),
        h('button', { type: 'button', disabled: busy, onClick: () => run(row, 'trade') }, '允许申请逐笔代提交'),
        h('button', { type: 'button', disabled: busy, onClick: () => run(row, 'direct') }, '授予此管线模拟盘直授权（免逐笔确认）'))),
      h('button', { type: 'button', disabled: busy, onClick: async () => {
        setBusy(true)
        setMessage('')
        try { setRequests((await onAction('agent-paper-request-list')).pending.filter(row => row.pipelineId === pipeline && ['submit', 'cancel', 'replace'].includes(row.operation))) }
        catch { setMessage('无法读取模拟委托申请。') }
        finally { setBusy(false) }
      } }, '读取逐笔操作申请'),
      h('button', { type: 'button', disabled: busy, onClick: () => manage() }, '读取管线管理申请'),
      ...management.map(row => h('div', { key: row.id }, h('code', null, row.agentId), ' ',
        h('button', { type: 'button', disabled: busy, onClick: () => manage(row) },
          row.action === 'pause-pipeline' ? `确认停用管线 ${pipeline}` : `确认关闭 ${pipeline} 的团队`))),
      ...requests.map(row => h('div', { key: row.id },
        h('p', null, `${row.agentId} · ${row.ticketId} · ${row.symbol} · ${row.side === 'buy' ? '买入' : '卖出'} ${row.quantity} 股 · ${row.operation === 'replace' ? `原限价 HKD ${row.oldPrice} → 新限价` : '限价'} HKD ${row.price} · 名义金额 HKD ${(row.quantity * row.price).toFixed(2)}`),
        h('button', { type: 'button', disabled: busy, onClick: () => approve(row) }, row.operation === 'replace' ? '确认仅授权按上述价格修改这笔模拟单' : row.operation === 'cancel' ? '确认仅授权撤销这笔模拟单' : '确认仅授权提交这笔模拟单'))),
      h('button', { type: 'button', disabled: busy, onClick: async () => {
        setBusy(true)
        setMessage('')
        try {
          await onAction('agent-paper-pairing-revoke', { pipeline, confirm: 'REVOKE_AGENT_PAPER_PIPELINE' })
          setRequests([])
          setMessage('已撤销此管线的 Agent 绑定和未执行授权；已发出的委托不受影响。')
        } catch { setMessage('撤权未获确认，请重新核对管线。') }
        finally { setBusy(false) }
      } }, '撤销此管线的全部 Agent 授权'),
      message ? h('p', { role: 'status' }, message) : null)
  }

  function PaperReadonlyProbe({ pipeline, onProbe }) {
    const pending = React.useRef(false)
    const [status,setStatus] = React.useState('')
    return h('div', { className: 'lbt-pilot-head' },
      h('button', { type:'button', disabled: status === '检查中…', onClick:async () => {
        if (pending.current || !window.confirm(`仅检查 ${pipeline} 的长桥模拟账户连接？不切换模式、不下单。`)) return
        pending.current = true
        setStatus('检查中…')
        try {
          const result = await onProbe(pipeline)
          setStatus(result?.status === 'verified' ? '长桥模拟账户只读连接已验证。' : '未验证：请核对管线和模拟盘专用凭证。')
        } catch { setStatus('只读检查失败，未发送订单。') }
        finally { pending.current = false }
      } }, '检查长桥模拟账户（只读）'),
      status ? h('span', { role:'status' },status) : null)
  }

  function WorkspacePage({ p, pilot, collaboration, orderError }) {
    const { data } = p
    const [label, hint, tone] = Object.hasOwn(accounts, data.mode) ? accounts[data.mode] : ['模式未知', '请刷新后确认账户模式。', 'warn']
    const accountHint = data.mode === 'live'
      ? `${hint}${data.channels.credentials ? '撤销券商委托会影响真实订单。' : '凭证未就绪，当前仅供查看。'}`
      : data.brokerPaperReadOnly ? `${hint}当前只读，不能下单或撤单。` : hint
    const teams = workspaceTeams(data)
    const options = new Map(teams.map(({ crew, pipeline }) => [pipeline.id, pipeline.name || crew.pipelineName]))
    // Account diagnostics do not require a team or an existing ticket.
    for (const id of [...(data.paperReadonlyProbePipelines || []), ...(data.localPaperOperatorPipelines || []).map(row => row.id)]) {
      if (!options.has(id)) options.set(id, data.pipelines?.find(item => item.id === id)?.name)
    }
    // Keep existing local pilot diagnostics accessible even if their crew or pipeline is gone.
    if (data.mode === 'paper') {
      for (const row of data.teamPilots || []) {
        if (!options.has(row.pipeline)) options.set(row.pipeline, data.pipelines?.find(item => item.id === row.pipeline)?.name)
      }
    }
    const selectedPipeline = options.has(pilot.selectedPipeline) ? pilot.selectedPipeline
      : options.size === 1 ? options.keys().next().value : ''
    return h('div', { className: 'lbt-workspace' },
      h('header', { className: 'lbt-pilot-head lbt-pilot-hero' },
        h('div', null, h('h2', null, t('panel.view.workspace', '工作区')), h('p', null, accountHint)),
        h(Badge, { tone }, label)),
      data.mode !== 'live' ? h('nav', { className:'lbt-pilot-head', 'aria-label':'模拟操作入口' },
        ...[['pipelines','管线管理'],['crews','团队管理'],['knowledge','共享知识'],['settings','连接与设置']].map(([view,title]) =>
          h('button', { key:view, type:'button', onClick:() => p.onOpenOperationsView(view) },title))) : null,
      data.mode === 'paper' && data.localPaperOperator === true ? h(BrokerPaperOperator, {
        key:'local-paper', local:true, pipelines:data.localPaperOperatorPipelines, tickets:data.localPaperOperatorTickets,
        busy:p.brokerPaperBusy, onAction:p.onBrokerPaperAction,
      }) : null,
      canOperateBrokerPaper(data) ? h(BrokerPaperOperator, {
        pipelines: data.brokerPaperPipelines, tickets: data.brokerPaperOperatorTickets,
        busy: p.brokerPaperBusy, onAction: p.onBrokerPaperAction,
      }) : null,
      h(TeamWorkspace, { data, pilot, collaboration, teams, options, selectedPipeline }),
      data.paperReadonlyProbePipelines?.includes(selectedPipeline)
        ? h(PaperReadonlyProbe, { key: `${data.mode}:${selectedPipeline}`, pipeline:selectedPipeline, onProbe:p.onPaperReadonlyProbe }) : null,
      data.mode === 'broker-paper' && data.agentPaperPairingAvailable === true &&
        data.brokerPaperPipelines?.some(row => row.id === selectedPipeline)
        ? h(AgentPairing, { key: selectedPipeline, pipeline: selectedPipeline, onAction: p.onAgentPaperPairing }) : null,
      orderError ? h('p', { className: 'lbt-banner lbt-error lbt-pilot-error', role: 'alert' }, orderError) : null,
      h('div', { className: 'lbt-columns lbt-columns-even' }, h(OrdersCard, { p }), h(PositionsCard, { p })),
      data.mode === 'paper' ? h(LocalPilotWorkspace, { ...pilot, data, selectedPipeline }) : null,
      h(TicketsCard, { p }))
  }

  return { WorkspacePage }
})
