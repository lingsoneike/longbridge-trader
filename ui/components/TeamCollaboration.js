// Live roster and separate read-only imports for the selected team.
define('components/TeamCollaboration', ['core/format', 'components/primitives'], (format, primitives) => {
  const { timeText } = format
  const { Badge } = primitives
  const roleLabels = { lead: '领队', researcher: '研究员', trader: '交易员', risk: '风控', inspector: '巡检' }
  const states = {
    idle: ['未启动', 'neutral'], queued: ['排队中', 'neutral'], running: ['运行中', 'warn'],
    done: ['已完成', 'ok'], failed: ['失败', 'danger'], cancelled: ['已取消', 'neutral'], skipped: ['未执行', 'neutral'],
  }
  const title = '只读团队协作'
  const pollMs = 4000
  const labelForRole = role => Object.hasOwn(roleLabels, role) ? roleLabels[role] : role
  const status = state => {
    const [label, tone] = Object.hasOwn(states, state) ? states[state] : ['状态未知', 'neutral']
    return h(Badge, { tone }, label)
  }
  function timestamp(at) {
    if (!Number.isFinite(at)) return null
    const date = new Date(at)
    if (Number.isNaN(date.getTime())) return null
    const iso = date.toISOString()
    return h('time', { dateTime: iso, title: iso }, timeText(date))
  }

  function ImportedReports({ reports }) {
    if (!reports.length) return null
    return h('section', { className: 'lbt-collab-events', 'aria-label': '会话演示记录' },
      h('h5', null, '会话演示记录'),
      h('p', { className: 'lbt-muted' }, '以下记录由会话手动导入，不属于工作区正式轮次。'),
      ...reports.map(report => h('details', { key: report.id, className: 'lbt-collab-role' },
        h('summary', null, h(Badge, { tone: 'neutral' }, '会话演示 · 手动导入'), ' ', report.scope, ' · ', timestamp(report.observedAt)),
        h('p', null, report.result),
        h('ol', null, ...report.handoffs.map(row => h('li', { key: row.role },
          h('strong', null, labelForRole(row.role)), ' · 会话 Agent：', h('code', null, row.sessionAgent),
          h('p', { className: 'lbt-collab-output' }, row.output)))))))
  }

  function TeamCollaboration({ pipeline, collaboration, autoRefresh, disabled, onStart, onRefresh }) {
    const [busy, setBusy] = React.useState(null)
    const [error, setError] = React.useState(null)
    const [needsRefresh, setNeedsRefresh] = React.useState(false)
    const actionPending = React.useRef(false)
    const refreshPending = React.useRef(null)
    const refresh = React.useCallback(() => {
      if (!refreshPending.current) {
        refreshPending.current = onRefresh().finally(() => { refreshPending.current = null })
      }
      return refreshPending.current
    }, [onRefresh])
    const run = collaboration?.run
    const running = run?.state === 'running'
    const available = collaboration?.available === true
    const roles = new Map((run?.roles || []).map(row => [row.role, row]))
    const tasks = new Map((collaboration?.plan || []).map(row => [row.role, row.task]))
    const events = run?.events || []

    React.useEffect(() => {
      if (!running || !autoRefresh || disabled) return undefined
      let stopped = false
      let timer
      async function poll() {
        if (!actionPending.current && globalThis.document?.visibilityState !== 'hidden') {
          try { await refresh() } catch { /* Keep the latest roster; manual refresh reports errors. */ }
        }
        if (!stopped) timer = setTimeout(poll, pollMs)
      }
      timer = setTimeout(poll, pollMs)
      return () => { stopped = true; clearTimeout(timer) }
    }, [running, run?.id, autoRefresh, disabled, refresh])

    async function act(action) {
      if (disabled || actionPending.current) return
      if (action === 'start' && (!available || running || busy || needsRefresh || !window.confirm(
        `启动管线 ${pipeline} 的一次只读团队协作？不会创建调度，也不会下单、撤单或修改交易账户。`,
      ))) return
      actionPending.current = true
      setBusy(action)
      setError(null)
      try {
        if (action === 'start') {
          const { refreshError } = await onStart(pipeline)
          if (refreshError) {
            setNeedsRefresh(true)
            setError(`启动请求已受理，但未能刷新协作状态：${refreshError}。请先刷新，再决定下一步。`)
          }
        } else {
          await refresh()
          setNeedsRefresh(false)
        }
      } catch (err) {
        if (action === 'start' && (!err.status || err.status >= 500)) setNeedsRefresh(true)
        setError(`${action === 'start' ? '未能确认启动结果' : '刷新协作状态失败'}：${err.message}`)
      } finally {
        actionPending.current = false
        setBusy(null)
      }
    }

    return h('section', { className: 'lbt-collab', 'aria-label': title },
      h('header', { className: 'lbt-pilot-head' },
        h('div', null, h('h4', null, title), h('p', null, '仅手动启动单次协作；不创建调度，不下单或撤单。')),
        h('div', { className: 'lbt-pilot-actions' },
          h('button', { type: 'button', className: 'lbt-btn', disabled: disabled || !!busy, onClick: () => act('refresh') }, busy === 'refresh' ? '正在刷新…' : '刷新协作状态'),
          available ? h('button', {
            type: 'button', className: 'lbt-btn lbt-btn-primary', disabled: disabled || !!busy || running || needsRefresh,
            onClick: () => act('start'),
          }, busy === 'start' ? '正在启动…' : '启动只读协作') : null)),
      !available ? h('p', { className: 'lbt-banner lbt-warn lbt-pilot-error' },
        `只读协作不可用：${collaboration?.reason || '当前未提供只读协作能力。'}`) : null,
      error ? h('p', { className: 'lbt-banner lbt-error lbt-pilot-error', role: 'alert' }, error) : null,
      h(ImportedReports, { reports: collaboration?.reports || [] }),
      h('div', { className: 'lbt-pilot-actions', role: 'status' }, status(run?.state || 'idle'),
        run ? h('span', null, '轮次 ', h('code', null, run.id), ' · 开始 ', timestamp(run.startedAt),
          Number.isFinite(run.finishedAt) ? [' · 结束 ', timestamp(run.finishedAt)] : null) : '暂无正式协作轮次。'),
      h('ul', { className: 'lbt-collab-roles', 'aria-label': '协作角色' }, ...Object.entries(roleLabels).map(([role, label]) => {
        const row = roles.get(role)
        return h('li', { key: role, className: 'lbt-collab-role', 'aria-label': label },
          h('div', { className: 'lbt-pilot-actions' }, h('strong', null, label), status(row?.state || 'idle')),
          row?.agentId ? h('p', null, 'Agent ID：', h('code', null, row.agentId)) : null,
          row?.task || tasks.get(role) ? h('p', null, row ? '任务：' : '计划职责：', row?.task || tasks.get(role)) : null,
          Number.isFinite(row?.startedAt) ? h('p', null, '开始 ', timestamp(row.startedAt),
            Number.isFinite(row.finishedAt) ? [' · 结束 ', timestamp(row.finishedAt)] : null) : null,
          row?.output ? h('p', { className: 'lbt-collab-output' }, '输出：', row.output) : null)
      })),
      h('section', { className: 'lbt-collab-events', 'aria-label': '交接记录' },
        h('h5', null, '交接记录'),
        events.length ? h('ol', null, ...events.map((event, index) => h('li', { key: index },
          timestamp(event.at), ' · ', labelForRole(event.role), ' · ', event.label))) : h('p', { className: 'lbt-muted' }, '暂无交接记录。')))
  }

  return { TeamCollaboration }
})
