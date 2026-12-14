// Account details and their actions live here; local pilot controls never mount in a broker mode.
define('pages/WorkspacePage', [
  'core/locale',
  'core/constants',
  'components/primitives',
  'components/PilotDraftForm',
  'components/BrokerPaperOperator',
  'components/TeamCollaboration',
  'components/ResearchDrafts',
  'pages/CrewsManage',
  'views/overview/positions',
  'views/overview/orders',
  'views/overview/tickets',
  'components/KnowledgeWorkspace',
], (locale, constants, primitives, draftForm, brokerOperator, teamCollab, research, crews, positions, orders, tickets, knowledge) => {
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

  function TeamWorkspace({ topic, data, pilot, collaboration, teams, options, selectedPipeline, researchDrafts }) {
    const { busy, onSelectPipeline, onTeamReport, teamDraftReport } = pilot
    if (!options.size) return null
    if (topic === 'pairing') return h('section', { className: 'lbt-pilot-card' },
      h('label', { className: 'lbt-field' }, t('panel.operator.plan', '选择要管理授权的计划'),
        h('select', { className: 'lbt-sel', value: selectedPipeline, disabled: busy, onChange: event => onSelectPipeline(event.target.value) },
          !selectedPipeline ? h('option', { value: '', disabled: true }, t('panel.operator.choose', '请选择计划')) : null,
          ...[...options].map(([id, name]) => h('option', { key:id, value:id }, [name, id].filter(Boolean).join(' · '))))),
      h('p', { className: 'lbt-muted' }, t('panel.operator.scope', '每次只管理一个计划。选好后读取申请；切换计划可分别授权或撤销。')))
    const canDraft = (!topic || topic === 'pilots') && canDraftPilot(data)
    const researchPipelines = ['paper', 'broker-paper'].includes(data.mode) ? data.researchDraftPipelines || [] : []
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
          : researchPipelines.length ? '可查看团队信息和处理研究草稿；团队在此模式下不交易。' : '仅查看团队信息；团队在此模式下不交易。')),
        h('label', { className: 'lbt-inline-form' },
          h('span', { className: 'lbt-field-label' }, '当前管线'),
          h('select', { className: 'lbt-sel', value: selectedPipeline, disabled: busy || pilot.reviewingResearch || !!pilot.focusedId, onChange: event => onSelectPipeline(event.target.value) },
            !selectedPipeline && options.size === 1 ? h('option',{value:'',disabled:true},t('panel.operator.choose','请选择计划')) :
              options.size > 1 ? h('option', { value: '' }, '全部团队管线') : null,
            ...[...options].map(([id, name]) => h('option', { key: id, value: id }, [id, name].filter(Boolean).join(' ')))))),
      visibleTeams.length ? h('ul', { className: 'lbt-attention' },
        ...visibleTeams.map(({ crew, pipeline }) => h('li', { className: 'lbt-attention-item', key: crew.id },
          h('strong', null, crew.name || pipeline.name || crew.id), `${pipeline.id} · 团队${crew.enabled === false ? '已关闭' : '已启用'}`))) : null,
      (!topic || topic === 'research') && researchDrafts && researchPipelines.includes(selectedPipeline) ? h(research.ResearchDrafts, {
        ...researchDrafts, key: `research:${data.mode}:${selectedPipeline}`, pipeline: selectedPipeline, mode: data.mode, planName:options.get(selectedPipeline),
      }) : null,
      topic && topic !== 'research' ? null : selectedPipeline ? h(TeamCollaboration, {
        ...collaboration, key: `${data.mode}:${selectedPipeline}`, pipeline: selectedPipeline,
        collaboration: Object.hasOwn(data.teamCollaboration || {}, selectedPipeline) ? data.teamCollaboration[selectedPipeline] : undefined,
      }) : h('p', { className: 'lbt-muted lbt-pilot-error' }, researchPipelines.length
        ? t('panel.research.historySelect', '选择一项计划查看团队协作。即使没有待审草稿，也可查看该计划下的研究复盘。') : '选择一条团队管线，查看只读协作。'),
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

  function AgentPairing({ pipeline, onAction, blocked }) {
    const [grants, setGrants] = React.useState(null)
    const rights = { inspect: '查询', evidence: '登记证据', manage: '申请管理', propose: '创建建议', trade: '申请逐笔授权', knowledge: '知识库', 'paper-direct': '免逐笔确认：模拟提交、改价、撤单和停用管理' }
    const [rows, setRows] = React.useState([])
    const [requests, setRequests] = React.useState([])
    const [management, setManagement] = React.useState([])
    const [direct, setDirect] = React.useState(null)
    const action = (onClick, text, kind = '') => h('button', { type: 'button', className: 'lbh-button ' + kind, disabled: busy, onClick }, text)
    async function manage(row) {
      setBusy(true)
      setMessage('')
      try {
        if (row) {
          setGrants(null)
          await onAction('agent-paper-management-apply', { pipeline, requestId: row.id, operation: row.action, confirm: 'APPLY_AGENT_PAPER_MANAGEMENT' })
          setManagement([])
          setRequests([])
          setMessage('已应用管理操作；原 Agent 授权已失效。')
        } else {
          const { pending } = await onAction('agent-paper-management-list', { pipeline })
          const list = (pending || []).filter(item => item.pipelineId === pipeline && ['pause-pipeline', 'close-team'].includes(item.action))
          setManagement(list)
          if (!list.length) setMessage('暂无待确认的管理申请。')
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
      if (blocked && permission === 'direct') return
      setGrants(null)
      setDirect(null)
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
          setMessage({ inspect: '已授权查询。', evidence: '已授权查询和证据登记。', knowledge: '已授权知识查询、候选卡及只读试跑；不含发布。', manage: '已允许申请停用管线或关闭团队，执行前仍需你确认。', propose: '已授权查询和创建待审核提案，不含审核或提交。', trade: '可申请逐笔代提交，尚未授予任何订单提交权限。', direct: '已授予当前管线模拟盘直授权；未执行任何委托。' }[permission])
        } else {
          const result = await onAction('agent-paper-pairing-list', { pipeline })
          const { pending } = result
          if (result.pipeline === pipeline && Array.isArray(result.grants)) setGrants(result.grants)
          const current = (pending || []).filter(item => item.expiresAt > Date.now())
          setRows(current)
          setMessage(current.length ? `找到 ${current.length} 条待确认申请。` : '暂无有效配对申请。申请两分钟后过期；请让 Agent 重新发起，再点击读取。')
        }
      } catch {
        setMessage('无法读取或确认配对；请检查模拟盘模式及申请有效期。')
      } finally { setBusy(false) }
    }
    return h('section', { className: 'lbt-pilot-card lbh-pair' },
      h('h3', null, 'Agent 模拟盘配对'),
      h('p', null, `当前计划 ${pipeline}。请核对 Agent 身份。只想了解账户时，选「仅授权查询」即可。`),
      h('button', { type: 'button', className: 'lbh-button', disabled: busy, onClick: () => run() }, '读取待确认申请'),
      h('p',null,grants === null ? t('panel.desk.grantsHint','读取申请时也会核对当前计划的授权。') : grants.length ? t('panel.desk.grants','上次读取的 Agent 授权') : t('panel.desk.noGrants','读取时没有有效绑定。')),
      ...(grants || []).map((g,i)=>h('p',{key:i,className:g.permissions.includes('paper-direct')?'lbt-banner lbt-warn':''},h('strong',null,g.agentId),' · ',g.permissions.map(k=>rights[k]||k).join(' / '),g.expiresAt ? ' · '+new Date(g.expiresAt).toLocaleString() : ' · 未设到期时间')),
      ...rows.map(row => h('article', { key: row.id, className: 'lbt-pilot-card' },
        h('p', null, h('strong', null, 'Agent '), h('code', null, row.agentId)),
        h(PairingCountdown, { id: row.id, expiresAt: row.expiresAt }),
        action(() => run(row), '仅授权查询', 'lbh-primary'),
        h('details', { onToggle: event => { if (!event.currentTarget.open && direct === row.id) setDirect(null) } },
          h('summary', null, '其他模拟权限'),
          action(() => run(row, 'evidence'), '授权查询和证据登记'),
          action(() => run(row, 'knowledge'), '授权知识库（不含发布和撤回）'),
          action(() => run(row, 'manage'), '允许申请停用管线或关闭团队'),
          action(() => run(row, 'propose'), '授权查询和创建待审核提案'),
          action(() => run(row, 'trade'), '允许申请逐笔代提交'),
          blocked ? null : direct === row.id ? h('div', { className: 'lbh-important lbh-notice' },
            h('span', null, `允许 Agent ${row.agentId} 在 ${pipeline} 查询、登记证据、创建提案，直接提交、改价和撤销模拟订单，还能停用计划或关闭团队？授权期间不再逐笔询问你。不含实盘权限。`),
            action(() => setDirect(null), '取消'), action(() => run(row, 'direct'), '确认免逐笔授权', 'lbh-danger'))
            : action(() => setDirect(row.id), '设置免逐笔确认…', 'lbh-danger')))),
      h('button', { type: 'button', className: 'lbh-button', disabled: busy, onClick: async () => {
        setBusy(true)
        setMessage('')
        try {
          const list = (await onAction('agent-paper-request-list')).pending.filter(row => row.pipelineId === pipeline && ['submit', 'cancel', 'replace'].includes(row.operation))
          setRequests(list)
          if (!list.length) setMessage('暂无待确认的逐笔操作申请。')
        }
        catch { setMessage('无法读取模拟委托申请。') }
        finally { setBusy(false) }
      } }, '读取逐笔操作申请'),
      h('button', { type: 'button', className: 'lbh-button', disabled: busy, onClick: () => manage() }, '读取管线管理申请'),
      ...management.map(row => h('div', { key: row.id }, h('code', null, row.agentId), ' ',
        h('button', { type: 'button', className: 'lbh-button', disabled: busy, onClick: () => manage(row) },
          row.action === 'pause-pipeline' ? `确认停用管线 ${pipeline}` : `确认关闭 ${pipeline} 的团队`))),
      ...requests.map(row => h('div', { key: row.id },
        h('p', null, `${row.agentId} · ${row.ticketId} · ${row.symbol} · ${row.side === 'buy' ? '买入' : '卖出'} ${row.quantity} 股 · ${row.operation === 'replace' ? `原限价 HKD ${row.oldPrice} → 新限价` : '限价'} HKD ${row.price} · 名义金额 HKD ${(row.quantity * row.price).toFixed(2)}`),
        h('button', { type: 'button', className: 'lbh-button', disabled: busy || blocked, onClick: () => approve(row) }, row.operation === 'replace' ? '确认仅授权按上述价格修改这笔模拟单' : row.operation === 'cancel' ? '确认仅授权撤销这笔模拟单' : '确认仅授权提交这笔模拟单'))),
      h('button', { type: 'button', className: 'lbh-button lbh-danger', disabled: busy, onClick: async () => {
        if (!window.confirm(`${pipeline} · ${t('panel.operator.revoke', '撤销此计划全部 Agent 的绑定和未执行授权？已发出的委托不会撤单。')}`)) return
        setBusy(true)
        setMessage('')
        try {
          setGrants(null)
          await onAction('agent-paper-pairing-revoke', { pipeline, confirm: 'REVOKE_AGENT_PAPER_PIPELINE' })
          setRequests([])
          setDirect(null)
          setRows([])
          setManagement([])
          setMessage('已撤销此管线的 Agent 绑定和未执行授权；已发出的委托不受影响。')
        } catch { setMessage('撤权未获确认，请重新核对管线。') }
        finally { setBusy(false) }
      } }, '撤销此管线的全部 Agent 授权'),
      h('div', { role: 'status', className: 'lbt-muted' }, busy ? t('panel.operator.busy', '处理中，请勿重复操作…') : message))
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

  function Decision({ p }) {
    const row = p.focusedTicket
    const amount = row?.cost
    const direction = row?.side === 'Buy' ? t('panel.desk.buy','买入') : row?.side === 'Sell' ? t('panel.desk.sell','卖出') : '—'
    return h('section', {className:'lbw-box lbw-decision'},
      h('small', null, t('panel.desk.located','当前仅处理指定建议：'), p.focusedId),
      row ? h('h2',null,direction,' · ',row.symbol,' × ',row.quantity) : null,
      amount ? h('strong',null,t('panel.desk.cost','按限价估算金额（不含费用）'), ' · ',amount.value.toLocaleString(undefined,{maximumFractionDigits:3}),' ',amount.currency) : null,
      h('p',{role:'status'},!row ? t('panel.desk.gone','该建议已处理、已过期或不可用。请核对订单。') : row.status === 'approved' ? t('panel.desk.approvedHint','审核记录不代表已经成交。请先核对订单和授权。') : t('panel.desk.reviewHint','先核对方向、数量和风险。审核通过不等于提交订单。')),
      row ? h('p',null,amount ? t('panel.desk.priceRisk','限价单可能只成交一部分或无法成交。若不清楚风险，请先讨论，不要执行。') : t('panel.desk.noPrice','当前没有可核对的金额估算。请先确认价格和风险。')) : null,
      h('div',{className:'lbw-actions'},
        row && p.onAdjust ? h('button',{type:'button',className:'lbw-btn',onClick:p.onAdjust},t('panel.operator.adjust','请 Agent 调整（草稿）')) : null,
        h('button',{type:'button',className:'lbw-btn',onClick:p.onOrders},t('panel.desk.check','核对订单')),
        row ? h('button',{type:'button',className:'lbw-btn',onClick:p.onLater},t('panel.desk.later','稍后处理')) : null))
  }

  function WorkspacePage({ p, pilot, collaboration, orderError }) {
    const { data, topic } = p
    const show = (...names) => !topic || names.includes(topic)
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
    for (const id of data.researchDraftPipelines || []) if (!options.has(id)) options.set(id, null)
    for (const row of data.brokerPaperPipelines || []) if (!options.has(row.id)) options.set(row.id, row.name)
    if (topic === 'pairing' || topic === 'research') {
      const allowed = topic === 'pairing' ? (data.brokerPaperPipelines || []).map(row => row.id) : [...(data.researchDraftPipelines || []), ...Object.keys(data.teamCollaboration || {})]
      for (const id of options.keys()) if (!allowed.includes(id)) options.delete(id)
      for (const id of allowed) if (!options.has(id)) options.set(id,null)
    }
    // Keep existing local pilot diagnostics accessible even if their crew or pipeline is gone.
    if (data.mode === 'paper' && show('pilots')) {
      for (const row of data.teamPilots || []) {
        if (!options.has(row.pipeline)) options.set(row.pipeline, data.pipelines?.find(item => item.id === row.pipeline)?.name)
      }
    }
    const selectedPipeline = options.has(pilot.selectedPipeline) ? pilot.selectedPipeline
      : options.size === 1 && !pilot.selectedPipeline ? options.keys().next().value : ''
    const operator = { focusedId: p.focusedId, blocked: !!p.blocked, selectedPipeline: pilot.selectedPipeline || selectedPipeline, onAdjust: p.focusedId ? null : p.onAdjust }
    return h('div', { className: 'lbt-workspace' },
      topic === 'research' && pilot.selectedPipeline && !selectedPipeline ? h('p',{className:'lbt-banner lbt-warn',role:'status'},
        t('panel.research.reselect','原计划已不可用，请重新选择，不会自动切换到其他计划。')) : null,
      p.focusedId ? h(Decision,{p}) : null,
      show('pairing', 'proposals') && p.blocked && (!p.focusedId || p.focusedTicket) ? h('p', { className:'lbt-banner lbt-warn', role:'status' },
        t('panel.operator.block', '数据已过期或委托结果待核对。请刷新并检查委托，暂不能新下单或授予直接下单权限。')) : null,
      topic === 'proposals' && !canOperateBrokerPaper(data) && !(data.mode === 'paper' && data.localPaperOperator === true)
        ? h('p', { className:'lbt-muted', role:'status' }, t('panel.operator.read', '当前只能查看票据。人工提案和执行仅对已开放操作的模拟账户可用。')) : null,
      topic && ['pairing', 'research', 'pilots'].includes(topic) && (!options.size || (topic === 'pairing' && !data.agentPaperPairingAvailable) || (topic === 'pilots' && data.mode !== 'paper'))
        ? h('p', { role: 'status' }, t('panel.home.unavailable', '当前账户未开放此功能。')) : null,
      !topic ? h('header', { className: 'lbt-pilot-head lbt-pilot-hero' },
        h('div', null, h('h2', null, t('panel.advanced.activity', '账户动态')), h('p', null, accountHint)),
        h(Badge, { tone }, label)) : null,
      orderError ? h('p', { className: 'lbt-banner lbt-error lbt-pilot-error', role: 'alert' }, orderError) : null,
      !topic && data.reconcile?.unknown ? h('p', { className: 'lbt-banner lbt-warn', role: 'status' }, data.reconcile.label || t('panel.advanced.unknown', '有订单结果尚未确认，请先核对，不要重复提交。')) : null,
      show('proposals') && data.mode === 'paper' && data.localPaperOperator === true ? h(BrokerPaperOperator, { ...operator,
        key:'local-paper', local:true, pipelines:data.localPaperOperatorPipelines, tickets:data.localPaperOperatorTickets,
        busy:p.brokerPaperBusy, onAction:p.onBrokerPaperAction,
      }) : null,
      show('proposals') && canOperateBrokerPaper(data) ? h(BrokerPaperOperator, { ...operator,
        pipelines: data.brokerPaperPipelines, tickets: data.brokerPaperOperatorTickets,
        busy: p.brokerPaperBusy, onAction: p.onBrokerPaperAction,
      }) : null,
      !p.focusedId && topic === 'pilots' && data.mode === 'paper' && data.teamPilots?.some(row => row.status === 'active')
        ? h('p', { className:'lbt-muted' }, t('panel.operator.pause', '需要人工接管？选择对应计划，在下方试点卡片中暂停试点，再核对已有委托。')) : null,
      (!p.focusedId && show('research', 'pilots')) || (topic === 'pairing' && data.agentPaperPairingAvailable) ? h(TeamWorkspace, { topic, data, pilot, collaboration, teams, options, selectedPipeline,
        researchDrafts: { disabled: p.researchDraftsDisabled, onAction: p.onResearchDraftAction,
          receipt: p.researchReceipt?.pipeline === selectedPipeline ? p.researchReceipt : null },
      }) : null,
      show('account') && data.paperReadonlyProbePipelines?.includes(selectedPipeline)
        ? h(PaperReadonlyProbe, { key: `${data.mode}:${selectedPipeline}`, pipeline:selectedPipeline, onProbe:p.onPaperReadonlyProbe }) : null,
      show('pairing') && data.mode === 'broker-paper' && data.agentPaperPairingAvailable === true &&
        data.brokerPaperPipelines?.some(row => row.id === selectedPipeline)
        ? h(AgentPairing, { blocked: !!p.blocked, key: selectedPipeline, pipeline: selectedPipeline, onAction: p.onAgentPaperPairing }) : null,
      topic === 'orders' ? h(OrdersCard, { p }) : topic === 'account' ? h(PositionsCard, { p }) : !topic
        ? h('div', { className: 'lba-group' }, h(OrdersCard, { p }), h(PositionsCard, { p })) : null,
      show('pilots') && data.mode === 'paper' ? h(LocalPilotWorkspace, { ...pilot, data, selectedPipeline, focusedId:p.focusedId }) : null,
      show('proposals') ? (p.focusedId && data.mode !== 'live' ? h('details',{className:'lbw-tools'},h('summary',null,t('panel.desk.details','查看原始记录')),h(TicketsCard,{p})) : h(TicketsCard, { p })) : null)
  }

  return { WorkspacePage }
})
