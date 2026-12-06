// CrewsManage — pages/CrewsManage
define('pages/CrewsManage', ['core/locale', 'core/format', 'core/constants', 'components/primitives', 'components/table'], (locale, format, constants, primitives, table) => {
const { t } = locale
const { money, num, timeText, pnlTone } = format
const { CREW_ROLE_LABEL } = constants
const { Card, Badge } = primitives
const { Table } = table
  const blockerLabels = {
    SPEC_REMOVED: '未加载试点配置', CONFIG_DRIFT: '配置摘要已变化', PILOT_EXPIRED: '试点已到期',
    PIPELINE_DRIFT: '管线与试点配置不一致', MODE_NOT_LOCAL_PAPER: '当前不是插件模拟盘',
    CREW_NOT_READY: '团队未就绪', PENDING_ORDERS: '存在未完成订单',
    UNRESOLVED_INTENTS: '有未决执行记录', TEAM_PAPER_INTEGRITY: '本地账本待对账',
  }
  const cycleLabels = { running: '进行中', done: '已结束', interrupted: '已中断', expired: '已到期' }
  const cycleWindowLabels = { open: '可开启', running: '进行中', resumable: '租约已到期', consumed: '本时隙已用', closed: '已关闭' }
  const pilotLabels = { active: '已激活', paused: '已暂停', expired: '已到期', blocked: '待处理' }
  const ticketReceiptLabels = { proposed: '已建立提案', approved: '审核通过，可确认模拟执行', used: '票据已使用，可在今日订单查看结果' }
  const metric = (label, value) => h('div', null, h('dt', null, label), h('dd', null, value))
  const paperField = (label, control, { full, hint } = {}) => h('label', { className: `lbt-field${full ? ' lbt-field-full' : ''}` },
    h('span', { className: 'lbt-field-label' }, label), control, hint ? h('small', null, hint) : null)

  function PaperOperator({ row, busy, onAction, latest }) {
    const request = React.useRef(null)
    const binding = { digest: row.digest, fence: row.cycle.fence }
    const submit = async (event) => {
      event.preventDefault()
      const form = new FormData(event.currentTarget)
      if (!request.current) request.current = globalThis.crypto.randomUUID()
      const result = await onAction('team-paper-propose', row, {
        ...binding, confirm: 'PROPOSE_LOCAL_PAPER', clientRequestId: request.current,
        symbol: form.get('symbol'), side: form.get('side'), quantity: Number(form.get('quantity')),
        confidence: Number(form.get('confidence')), thesis: form.get('thesis'),
        evidenceIds: String(form.get('evidence')).toUpperCase().split(/[,，\s]+/).filter(Boolean),
      })
      if (result?.ticketId) request.current = null
    }
    const tickets = row.operatorTickets || []
    return h('section', { className: 'lbt-operator', 'aria-label': '人工票据' },
      h('header', { className: 'lbt-pilot-head' },
        h('div', null, h('h3', null, '人工票据 · 仅本地模拟盘'), h('p', null, '提交提案后，再单独审核和执行。不会向券商下单。')),
        h(Badge, { tone: 'ok' }, '无需输入凭证')),
      h('form', { className: 'lbt-operator-form', onSubmit: submit, onChange: () => { request.current = null } },
        paperField('白名单标的', h('select', { className: 'lbt-sel', name: 'symbol', disabled: busy, required: true }, ...row.spec.symbols.map(symbol => h('option', { key: symbol, value: symbol }, symbol)))),
        paperField('方向', h('select', { className: 'lbt-sel', name: 'side', disabled: busy }, h('option', { value: 'buy' }, '买入'), h('option', { value: 'sell' }, '卖出减仓'))),
        paperField('股数', h('input', { className: 'lbt-input', name: 'quantity', type: 'number', min: 1, step: 1, disabled: busy, required: true }), { hint: '按整手填写' }),
        paperField('置信度（0–1）', h('input', { className: 'lbt-input', name: 'confidence', type: 'number', min: '0.01', max: 1, step: '0.01', placeholder: '例如 0.70', disabled: busy, required: true })),
        paperField('证据编号', h('input', { className: 'lbt-input', name: 'evidence', type: 'text', placeholder: '例如 E000001', disabled: busy, required: row.spec.minEvidence > 0 }), { full: true, hint: '多个编号用逗号分隔' }),
        paperField('提案理由', h('textarea', { className: 'lbt-textarea', name: 'thesis', minLength: row.spec.minThesisChars, maxLength: 1200, rows: 3, disabled: busy, required: true }), { full: true, hint: `至少 ${row.spec.minThesisChars} 字` }),
        h('div', { className: 'lbt-operator-submit lbt-field-full' }, h('button', { type: 'submit', className: 'lbt-btn lbt-btn-primary', disabled: busy }, '建立本地模拟市价提案'))),
      latest?.result?.ticketId ? h('p', { className: 'lbt-operator-receipt', role: 'status' },
        `${latest.result.ticketId} · ${ticketReceiptLabels[latest.result.status] || '已收到操作回执'}`) : null,
      h('div', { className: 'lbt-operator-tickets' },
        h('h4', null, `本轮待处理票据 (${tickets.length})`),
        !tickets.length ? h('p', { className: 'lbt-muted' }, '暂无待审核或待执行票据。') : null,
        ...tickets.map(ticket => {
          const label = `${ticket.id} · ${ticket.side === 'Buy' ? '买入' : '卖出'} ${ticket.symbol} × ${ticket.quantity}`
          const execute = ticket.status === 'approved'
          return h('div', { key: ticket.id, className: 'lbt-operator-ticket' },
            h('div', { className: 'lbt-pilot-actions' }, h('strong', null, label), h(Badge, { tone: execute ? 'ok' : 'neutral' }, execute ? '待执行' : '待审核')),
            h('button', {
              type: 'button', className: `lbt-btn${execute ? ' lbt-btn-primary' : ''}`, disabled: busy,
              onClick: () => {
                if (!window.confirm(`${execute ? '执行' : '审核'} ${label}？仅限本地模拟账本。`)) return
                onAction(execute ? 'team-paper-execute' : 'team-paper-review', row, { ...binding,
                  ticketId: ticket.id, confirm: execute ? 'EXECUTE_LOCAL_PAPER' : 'REVIEW_LOCAL_PAPER' })
              },
            }, execute ? '确认本地模拟执行' : '审核票据'))
        })))
  }

  function workspaceTeams(data) {
    const eligible = new Map((data.pipelines || []).filter(pipeline => pipeline.enabled !== false && !pipeline.deletedAt).map(pipeline => [pipeline.id, pipeline]))
    return (data.crews || []).flatMap(crew => {
      const pipeline = eligible.get(crew.pipeline)
      return pipeline && !crew.pipelineMissing ? [{ crew, pipeline }] : []
    })
  }

  function CrewsManage({ data, busy, error, brief, onOpenTeam, onPrompt, onRotate, onClose, onRemove, onDetail, onWorkspace }) {
    const crews = data.crews || []
    const pipelines = data.pipelines || []
    const covered = new Set(crews.map((crew) => crew.pipeline))
    const openable = pipelines.filter((pipeline) => !covered.has(pipeline.id))
    const [pick, setPick] = React.useState('')
    const target = pick || (openable[0] ? openable[0].id : '')
    const workspaceCrewIds = new Set(workspaceTeams(data).map(({ crew }) => crew.id))
    return h('div', { className: 'lbt-manage' },
      error ? h('p', { className: 'lbt-banner lbt-error', role: 'alert' }, error) : null,
      h(Card, {
        title: '团队管理',
        hint: `${crews.length} 个团队 · 一条管线一个团队 · 上限 12（已关闭的也占位）`,
      },
        h('div', { className: 'lbt-inline-form' },
          h('span', { className: 'lbt-field-label' }, '给管线开团队：'),
          h('select', {
            className: 'lbt-sel',
            value: target,
            'aria-label': '给哪条管线开团队',
            disabled: busy || !openable.length,
            onChange: (event) => setPick(event.target.value),
          }, openable.length
            ? openable.map((pipeline) => h('option', { key: pipeline.id, value: pipeline.id }, `${pipeline.id} ${pipeline.name}`))
            : h('option', { value: '' }, '每条管线都有团队了')),
          h('button', {
            type: 'button',
            className: 'lbt-btn lbt-btn-primary lbt-btn-sm',
            disabled: busy || !target,
            onClick: () => onOpenTeam(target),
          }, busy ? t('panel.action.creating', '开通中…') : t('panel.crew.open', '开团队'))),
        h('p', { className: 'lbt-muted' },
          '团队凭证仅供管线使用。本地人工票据无需复制凭证，不要把团队提示词贴进聊天。'),
        h(Table, {
          head: [
            { label: '团队' }, { label: '名称' }, { label: '管线' }, { label: '角色' },
            { label: '战绩', num: true }, { label: '状态' }, { label: '更新' }, { label: '操作' },
          ],
          rows: crews.map((crew) =>
            h('tr', { key: crew.id, className: crew.enabled ? undefined : 'lbt-muted' },
              h('td', { className: 'lbt-mono' }, crew.id),
              h('td', null, crew.name),
              h('td', null, crew.pipelineMissing
                ? `${crew.pipeline}（管线已删除）`
                : `${crew.pipeline} ${crew.pipelineName || ''}`.trim()),
              h('td', null, (crew.roles || []).map((id) => CREW_ROLE_LABEL[id] || id).join(' / ') || '—'),
              h('td', { className: `lbt-num ${pnlTone(crew.stats?.realized)}` },
                crew.stats && crew.stats.fills
                  ? `${crew.stats.closes} 平 · ${num(crew.stats.realized, 0)}`
                  : h('span', { className: 'lbt-muted' }, '—')),
              h('td', null, h(Badge, { tone: crew.enabled ? 'ok' : 'neutral' }, crew.enabled ? '启用' : '已关闭')),
              h('td', null, timeText(crew.updatedAt)),
              h('td', null,
                h('div', { className: 'lbt-row-actions' },
                  workspaceCrewIds.has(crew.id) ? h('button', { type: 'button', className: 'lbt-btn lbt-btn-sm', onClick: () => onWorkspace(crew.pipeline) }, t('panel.view.workspace', '工作区')) : null,
                  h('button', { type: 'button', className: 'lbt-btn lbt-btn-sm', disabled: busy, onClick: () => onDetail(crew.id) }, '详情'),
                  h('button', { type: 'button', className: 'lbt-btn lbt-btn-sm', disabled: busy, onClick: () => onPrompt(crew.id) }, t('panel.crew.prompt', '看提示词')),
                  h('button', { type: 'button', className: 'lbt-btn lbt-btn-sm', disabled: busy || crew.pipelineMissing, onClick: () => onRotate(crew.id) }, t('panel.crew.rotate', '轮换凭证')),
                  crew.enabled
                    ? h('button', { type: 'button', className: 'lbt-btn lbt-btn-sm', disabled: busy, onClick: () => onClose(crew.id) }, t('panel.crew.close', '关闭'))
                    : h('button', { type: 'button', className: 'lbt-btn lbt-btn-sm', disabled: busy || crew.pipelineMissing, onClick: () => onOpenTeam(crew.pipeline) }, t('panel.crew.reopen', '重新打开')),
                  h('button', { type: 'button', className: 'lbt-btn lbt-btn-sm lbt-btn-danger', disabled: busy, onClick: () => onRemove(crew) }, t('panel.crew.delete', '删除')))))),
          empty: '还没有团队：选一条管线开一个。',
        }),
        brief ? h('textarea', { className: 'lbt-textarea lbt-brief', readOnly: true, rows: 12, value: brief, 'aria-label': '团队提示词（含凭证，请勿分享）' }) : null))
  }

  function LocalPilotWorkspace({ data, busy, error, selectedPipeline, onPilotActivate, onPilotPause, teamContext, onCycle, teamReport, onPortfolioApprove, onTeamReport }) {
    const allPilots = data.teamPilots || []
    const pilots = selectedPipeline ? allPilots.filter(row => row.pipeline === selectedPipeline) : allPilots
    if (data.mode !== 'paper' || !allPilots.length || (!pilots.length && !data.teamPortfolio?.policy)) return null
    const pipelines = data.pipelines || []
    const labelFor = (id) => pipelines.find(item => item.id === id)?.name
    return h('section', { className: 'lbt-pilots', 'aria-label': 'v2 本地模拟盘试点' },
          h('header', { className: 'lbt-pilot-head' },
            h('div', null, h('h3', null, 'v2 本地模拟盘试点'), h('p', null, '订单只写入本地账本，不发送给券商。由操作员开启轮次、审核和执行票据。')),
            h(Badge, { tone: 'neutral' }, '仅人工 · 无自动调度')),
          error ? h('p', { className: 'lbt-banner lbt-error lbt-pilot-error', role: 'alert' }, error) : null,
          data.teamPortfolio?.policy ? h('details', { className: 'lbt-pilot-details' },
            h('summary', null, `共享额度 · ${data.teamPortfolio.active} 个已激活 / ${data.teamPortfolio.running} 轮进行中`),
            h('pre', null, JSON.stringify(data.teamPortfolio.policy, null, 2)),
            data.teamPortfolio.status === 'pending' ? h('button', { type: 'button', className: 'lbt-btn', disabled: busy, onClick: () => onPortfolioApprove(data.teamPortfolio) }, '人工批准共享模拟额度') : null) : null,
          ...pilots.map(row => {
            const spec = row.spec
            const cycle = row.cycle
            const paperReport = teamReport?.pipeline === row.pipeline && ['team-paper-propose', 'team-paper-review', 'team-paper-execute'].includes(teamReport.action) ? teamReport : null
            const active = row.status === 'active'
            const requiresCycle = spec?.runtime?.requireCycle
            const cycleWindow = row.cycleWindow
            // Only an omitted field falls back to older snapshots' cycle controls.
            const legacy = cycleWindow === undefined
            const windowState = cycleWindow?.state
            const running = !!cycle && (legacy ? cycle.state === 'running' : windowState === 'running')
            const canStart = active && requiresCycle && (legacy ? !running : windowState === 'open')
            const canResume = data.teamPaperOperator === true && requiresCycle && windowState === 'resumable'
              && Number.isSafeInteger(cycle?.fence) && cycle.fence > 0
            const blockers = row.deployment?.blockers || []
            const ready = !!spec && blockers.length === 0 && (row.unresolved ?? 0) === 0
            const pipelineName = labelFor(row.pipeline)
            const next = !ready ? '请先处理阻断项。'
              : canResume ? '租约已到期，可在本时隙结束前人工恢复。'
              : requiresCycle && windowState === 'consumed' ? '本时隙已使用，请等待下一有效时隙。'
              : requiresCycle && windowState === 'closed' ? '当前时隙已关闭，不可开启轮次。'
              : requiresCycle && !legacy && !running && windowState !== 'open' ? '当前没有可开启或恢复的时隙。'
              : !active ? '先激活试点，再在有效交易时段开启轮次。'
              : !requiresCycle ? '当前配置未要求轮次。'
              : running ? (data.teamPaperOperator ? '可建立票据；完成操作后结束轮次。' : '操作结束后，请结束轮次。')
              : '在有效交易时段开启新一轮。'
            return h('article', { key: row.pipeline, className: 'lbt-pilot-card' },
              h('header', { className: 'lbt-pilot-head' },
                h('div', null, h('h3', null, pipelineName || row.pipeline), pipelineName ? h('p', { className: 'lbt-mono' }, row.pipeline) : null),
                h(Badge, { tone: !ready ? 'warn' : active ? 'ok' : 'neutral' }, pilotLabels[row.status] || row.status)),
              h('dl', { className: 'lbt-pilot-metrics' },
                requiresCycle && !legacy
                  ? metric('时隙状态', cycleWindowLabels[windowState] || '不可用')
                  : metric('轮次状态', cycleLabels[cycle?.state] || cycle?.state || '未开启'),
                metric('未决执行', row.unresolved ?? '—'),
                metric('单笔上限', spec?.maxOrderNotional == null ? '—' : money(spec.currency, spec.maxOrderNotional)),
                metric('试点到期', spec?.pilotUntil ? timeText(spec.pilotUntil) : '—')),
              h('div', { className: 'lbt-pilot-next' },
                h('div', null, h('strong', null, next),
                  running && cycle.leaseUntil ? h('p', null, `租约到期：${timeText(cycle.leaseUntil)}`) : null,
                  cycleWindow?.endsAt ? h('p', null, `时隙结束：${timeText(cycleWindow.endsAt)}`) : null),
                h('div', { className: 'lbt-pilot-actions' },
                  !active && !canResume ? h('button', { type: 'button', className: 'lbt-btn lbt-btn-primary', disabled: busy || !ready, onClick: () => onPilotActivate(row) }, '人工激活模拟试点') : null,
                  canResume ? h('button', { type: 'button', className: 'lbt-btn lbt-btn-primary', disabled: busy || !ready, onClick: () => onCycle('resume', row) }, '恢复本时隙') : null,
                  canStart || (active && running && requiresCycle) ? h('button', { type: 'button', className: 'lbt-btn lbt-btn-primary', disabled: busy || (!running && !ready), onClick: () => onCycle(running ? 'finish' : 'start', row) }, running ? '结束轮次' : '开启轮次') : null,
                  active && running && requiresCycle ? h('button', { type: 'button', className: 'lbt-btn', disabled: busy, onClick: () => onCycle('heartbeat', row) }, '续租') : null,
                  row.status !== 'paused' ? h('button', { type: 'button', className: 'lbt-btn lbt-btn-danger-ghost', disabled: busy, onClick: () => onPilotPause(row) }, '暂停试点') : null)),
              blockers.length ? h('div', { className: 'lbt-banner lbt-warn', role: 'status' }, blockers.map(code => blockerLabels[code] || code).join('；')) : null,
              data.teamPaperOperator && active && running && requiresCycle ?
                h(PaperOperator, { key: cycle.fence, row, busy, onAction: onTeamReport, latest: paperReport?.fence === cycle.fence ? paperReport : null }) : null,
              h('details', { className: 'lbt-pilot-details' },
                h('summary', null, '学习、实验与账本'),
                h('p', { className: 'lbt-muted' }, `配置摘要 ${String(row.digest || '').slice(0, 12) || '—'}${spec ? ` · 每轮 ${spec.maxOrdersPerCycle ?? '—'} 笔 · 每日 ${spec.maxOrdersPerDay ?? '—'} 笔` : ''}${cycle?.slot ? ` · 轮次 ${cycle.slot}` : ''}`),
                h('div', { className: 'lbt-pilot-actions' },
            h('button',{type:'button',className:'lbt-btn lbt-btn-sm',disabled:busy,onClick:()=>onTeamReport('team-learn-report',row)},'学习报告'),
            h('button',{type:'button',className:'lbt-btn lbt-btn-sm',disabled:busy,onClick:()=>onTeamReport('team-experiment-list',row)},'实验清单'),
            row.spec ? h('button', {
              type: 'button', className: 'lbt-btn lbt-btn-sm', disabled: busy,
              onClick: () => {
                const label = window.prompt('实验标签（不含凭证）')
                if (!label) return
                const cutoff = window.prompt('未来开始时间（ISO，含时区）')
                if (!cutoff) return
                const endAt = window.prompt('观察结束时间（ISO，含时区）')
                if (!endAt || !window.confirm('登记本地模拟观察实验？')) return
                const autoFreeze = window.confirm('到期后自动评估并冻结通过数据质量检查的结果？取消则由你手动评估。')
                onTeamReport('team-experiment-register', row, { label, cutoff, endAt, digest: row.digest, autoFreeze, confirm: 'REGISTER_OBSERVATION_ONLY' })
              },
            }, '登记观察实验') : null,
            h('button',{type:'button',className:'lbt-btn lbt-btn-sm',disabled:busy,onClick:()=>{const id=window.prompt('实验 ID');if(id)onTeamReport('team-experiment-evaluate',row,{id})}},'评估已结束实验'),
            row.deployment?.ledger && !blockers.includes('TEAM_PAPER_INTEGRITY') ? null :
              h('button', { type: 'button', className: 'lbt-btn lbt-btn-sm', disabled: busy, onClick: () => onTeamReport('team-recovery-plan', row) }, '预览账本对账'),
            teamReport?.pipeline === row.pipeline && teamReport.action === 'team-recovery-plan' &&
                teamReport.result?.candidates?.length > 0 && row.status === 'paused' ? h('button', {
              type: 'button', className: 'lbt-btn lbt-btn-sm', disabled: busy,
              onClick: () => {
                const { digest, candidates } = teamReport.result
                if (window.confirm(`确认结案 ${candidates.length} 条可核实的执行意图？`)) {
                  onTeamReport('team-recovery-apply', row, { digest, confirm: 'RECONCILE_DURABLE_PAPER' })
                }
              },
            }, '确认对账结案') : null,
            teamReport?.pipeline === row.pipeline && teamReport.action === 'team-experiment-evaluate' &&
                teamReport.result?.quality?.complete && !teamReport.result.frozen ? h('button', {
              type: 'button', className: 'lbt-btn lbt-btn-sm', disabled: busy,
              onClick: () => {
                if (window.confirm('将本次样本和统计固定为实验结果？')) {
                  onTeamReport('team-experiment-freeze', row, {
                    id: teamReport.result.experimentId, digest: teamReport.result.snapshotDigest, confirm: 'FREEZE_OBSERVATION_RESULT',
                  })
                }
              },
            }, '冻结实验结果') : null),
                teamReport?.pipeline === row.pipeline && !paperReport
                  ? h('textarea', { className: 'lbt-textarea lbt-pilot-report', readOnly: true, rows: 10, 'aria-label': '学习与实验报告', value: JSON.stringify(teamReport.result, null, 2) }) : null,
                teamContext?.pipeline === row.pipeline && running && teamContext.fence === cycle.fence && active
                  ? h('textarea', { className: 'lbt-textarea lbt-pilot-report', readOnly: true, rows: 8, 'aria-label': '轮次上下文（无凭证）', value: JSON.stringify(teamContext, null, 2) }) : null))
          }))
  }

  return { CrewsManage, LocalPilotWorkspace, workspaceTeams }
})
