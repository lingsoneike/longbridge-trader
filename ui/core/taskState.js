// Only the host snapshot describes work. A chat draft, an enabled plan and a running task are different things.
define('core/taskState', [], () => {
  function outdated(watch, now = Date.now()) {
    return !Number.isFinite(watch?.at) || watch.stale || watch.unavailable || now < watch.at || now - watch.at > 60000
  }
  function uncertain(data) {
    const r = data.reconcile
    return !!((data.mode === 'broker-paper' && data.simulationWatch?.mode === data.mode && data.simulationWatch.unknown > 0) || r?.unknown || r?.stale || r?.unresolved?.length || data.orders?.rows?.some(x => x.unknown) ||
      data.tickets?.some(x => x.status === 'unconfirmed') || (data.mode === 'paper' && data.teamPilots?.some(x => x.unresolved > 0)))
  }
  function cost(row) {
    if (!row || row.orderType !== 'LO' || !/^[A-Z]{3}$/.test(row.currency || '') || !Number.isFinite(row.price) || row.price <= 0 || !Number.isSafeInteger(row.quantity) || row.quantity <= 0) return null
    const value = row.price * row.quantity
    return Number.isFinite(value) ? { value, currency: row.currency } : null
  }
  function teamRows(data, stale, now) {
    const view = data.teamActivity
    const at = Date.parse(data.generatedAt)
    if (stale || !['paper','broker-paper'].includes(data.mode) || view?.mode !== data.mode ||
        !Array.isArray(view.rows) || !Number.isFinite(at) || now < at || now - at > 60000) return null
    const ids = new Set()
    const rows = []
    for (const row of view.rows) {
      const id = row?.pipeline
      if (typeof id !== 'string' || !/^PL\d{6,32}$/.test(id) || ids.has(id) || !data.pipelines?.some(p=>p.id===id && p.enabled===true)) return null
      ids.add(id)
      const { state, slotMs } = row.schedule || {}
      const valid = Number.isSafeInteger(slotMs) && slotMs >= 0 && slotMs <= 8640000000000000
      const scheduled = valid && ['armed','claiming','dispatching','draft-recorded','duplicate','stale','denied','stopped','credential','unavailable'].includes(state)
      const status = scheduled || ['absent','invalid'].includes(state) ? state : 'unknown'
      rows.push({pipeline:id, status, slot:scheduled ? slotMs : null, missing:row.hasSymbols===false,
        stopUnknown:status==='denied' && row.schedule.reason==='stop-unconfirmed',
        pilot:data.mode==='paper' && ['absent','running','registered','blocked'].includes(row.pilot) ? row.pilot : null})
    }
    return rows
  }
  function project(data, { stale, quotaFull, request, now = Date.now() } = {}) {
    const local = data.mode === 'paper'
    const teams = teamRows(data,stale,now)
    const timed = teams?.find(row=>row.status==='dispatching')
    const pilots = local ? data.teamPilots || [] : []
    const cycles = pilots.filter(p => p.status === 'active' && p.cycle && (p.cycleWindow ? p.cycleWindow.state === 'running' : p.cycle.state === 'running') && (!p.cycle.leaseUntil || p.cycle.leaseUntil > now))
    const runs = Object.entries(data.teamCollaboration || {}).flatMap(([pipeline, entry]) => {
      const run = entry?.run
      if (!['running', 'done', 'failed', 'cancelled'].includes(run?.state)) return []
      const roles = run.roles || []
      return [{ pipeline, state: run.state, finished: roles.filter(r => r.state === 'done').length,
        total: roles.length, time: run.finishedAt ?? run.startedAt }]
    }).sort((a,b) => b.time - a.time)
    const running = runs.filter(r => r.state === 'running')
    const actionable = local ? data.localPaperOperatorTickets : data.mode === 'broker-paper' && !data.brokerPaperReadOnly ? data.brokerPaperOperatorTickets : []
    const tickets = (data.tickets || []).filter(row => ['proposed','approved'].includes(row.status) && (row.expiresAt == null || row.expiresAt > now)).map(row => {
      const team = cycles.find(p => p.operatorTickets?.some(x => x.id === row.id && x.status === row.status))
      const match = actionable?.find(x => x.id === row.id && x.status === row.status)
      return { id: row.id, symbol: row.symbol, side: row.side, quantity: row.quantity, status: row.status,
        price: match?.price, cost: cost(match), shadow: row.shadow, pipeline: team?.pipeline || match?.pipeline, topic: team ? 'pilots' : 'proposals' }
    })
    const tasks = []
    const add = (kind, topic, detail = {}) => tasks.push({ kind, topic, ...detail })
    if (stale) add('stale', 'refresh')
    if (uncertain(data)) add('unknown', 'orders')
    else if (data.orders?.note) add('orders', 'orders')
    for (const row of teams || []) if (row.stopUnknown) add('stopUnknown','research',{pipeline:row.pipeline})
    const watch = data.simulationWatch
    if (!stale && watch && watch.mode === data.mode && data.mode !== 'live') {
      if (outdated(watch, now)) add('watchStale','refresh')
      else if (watch.invalid > 0) add('watchIssue','diagnostics')
      else if (local && watch.overdue > 0) add('overdue','orders')
    }
    if (!local && (data.account?.note || data.account?.managed === false)) add('partial', 'account')
    if (data.exposure?.gate?.any) add('budget', 'diagnostics')
    if (data.watchdog?.protections?.active?.length || data.watchdog?.scheduler || data.guard?.length || (data.limitsEnforced && quotaFull)) add('risk', 'diagnostics')
    if (!stale) {
      if (request) add('request', request.topic, { requestId: request.id })
      tickets.forEach(ticket => add(ticket.status, ticket.topic, { pipeline: ticket.pipeline, ticket }))
      if (local && data.teamPortfolio?.status === 'pending' && data.teamPortfolio.policy) add('portfolio', 'pilots')
      for (const pilot of pilots) if (pilot.cycleWindow?.state === 'resumable') add('resume', 'pilots', { pipeline: pilot.pipeline })
      for (const run of runs) if (run.state === 'failed') add('failed', 'research', run)
    }
    const established = !!(timed || pilots.length || runs.length || data.account?.positions?.length || data.orders?.rows?.length || data.tickets?.length || data.pipelines?.some(p => p.enabled && p.stats?.fills))
    const daily = running.length ? { ...running[0], kind: 'running', topic: 'research' }
      : timed ? {kind:'timed',topic:'research',pipeline:timed.pipeline}
      : cycles.length ? { kind: 'cycle', topic: 'pilots', pipeline: cycles[0].pipeline }
      : runs[0]?.state === 'done' ? { kind: 'done', topic: 'research', pipeline: runs[0].pipeline }
      : data.orders?.counts?.open > 0 ? { kind: 'open', topic: 'orders' } : null
    return { tasks, runs, teams, cycles: cycles.map(({ pipeline }) => ({ pipeline })), tickets,
      count: cycles.length + running.length + (timed ? 1 : 0), first: tasks[0] || daily, established }
  }
  return { project, uncertain, cost, outdated }
})
