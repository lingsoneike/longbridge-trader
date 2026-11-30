/**
 * lb_observe: one read-only door for "how is the plugin doing right now?".
 *
 * The panel answers that for a human looking at it; a collaborating agent has no
 * panel. Three views keep the answer small and boring: health (state that gates
 * trading), events (what this process has been doing), learning (whether the
 * confidence model is actually being calibrated). Nothing here mutates state.
 */
export const OBSERVE_DESCRIPTION =
  '运行观测（只读）。view=health（默认）看模式、对账、保护锁、未解决实盘意图、巡检与调用计数；' +
  'view=events 看本次启动最近几次工具调用与错误（limit、since）；' +
  'view=learning 看学习样本、弱样本、模型代与最近一次 apply。'

export const OBSERVE_PARAMETERS = {
  view: { type: 'string', description: 'health（默认）/ events / learning。' },
  limit: { type: 'number', description: 'events 最多返回几条，默认 10，最大 50。' },
  since: { type: 'number', description: 'events 只要这个毫秒时间戳之后的记录（可选）。' },
  format: { type: 'string', description: 'text（默认，人读）或 json（agent 读，带 schemaVersion 与 nextCursor）。' },
}

export function formatUptime(ms) {
  const total = Math.max(0, Math.round(Number(ms) || 0) / 1000)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = Math.floor(total % 60)
  if (hours) return `${hours}h ${minutes}m`
  if (minutes) return `${minutes}m ${seconds}s`
  return `${seconds}s`
}

function lockLine(lock) {
  const scope = lock.scope && lock.scope !== 'account' ? lock.scope : '全账户'
  const until = Number.isFinite(Number(lock.until)) ? `至 ${new Date(Number(lock.until)).toISOString().slice(5, 16).replace('T', ' ')}` : ''
  return `${scope} ${lock.reason || lock.code || '保护锁'}${until ? `（${until}）` : ''}`
}

export function createObserveTool({
  effectiveMode,
  startedAt,
  now = Date.now,
  reconcile = () => ({}),
  unresolvedIntents = () => 0,
  locks = () => [],
  watchdog = () => ({}),
  audit = () => ({}),
  learning = {},
  currentModel = () => ({}),
  fitSamples = () => ({ usable: [], weak: 0, settled: 0 }),
  settings = {},
  bootId = () => null,
  schemaVersion = 1,
}) {
  function healthText() {
    const mode = effectiveMode()
    const gate = reconcile() || {}
    const summary = audit() || {}
    const boot = summary.sinceBoot || summary
    const lockList = (locks() || []).filter(Boolean)
    const wd = watchdog() || {}
    const lines = [
      `交易观测：mode=${mode}，已运行 ${formatUptime(now() - startedAt)}`,
      `对账：${gate.checked ? '已完成' : '尚未完成'}；未解决实盘意图 ${unresolvedIntents()} 笔` +
        (Number.isFinite(Number(gate.unknown)) ? `，上次对账未知 ${gate.unknown} 笔` : ''),
      `保护锁：${lockList.length ? lockList.slice(0, 5).map(lockLine).join('；') : '无'}`,
      `工具调用（本次启动）：${boot.calls ?? 0} 次，错误 ${boot.errors ?? 0} 次，慢调用 ${boot.slow ?? 0} 次`,
      `巡检：${settings.watchdog?.enabled === false ? '已停用' : wd.circuit ? `熔断中（${wd.circuit}）` : '启用'}` +
        (wd.lastError ? `；上次错误 ${wd.lastError}` : '') +
        (wd.lastRunAt ? `；上次运行 ${new Date(wd.lastRunAt).toISOString().slice(11, 19)}` : ''),
    ]
    return lines.join('\n')
  }

  function eventsText(args) {
    const limit = Math.max(1, Math.min(Number(args.limit) || 10, 50))
    const since = Number.isFinite(Number(args.since)) ? Number(args.since) : 0
    const rows = (audit().recent ? audit().recent(500) : [])
      .filter((row) => {
        const at = Date.parse(row.at)
        return !since || (Number.isFinite(at) && at >= since)
      })
      .slice(-limit)
    if (!rows.length) return '观测事件：没有记录（本次启动还没有工具调用）。'
    const lines = [`观测事件：最近 ${rows.length} 条工具调用`]
    for (const row of rows) {
      const stamp = String(row.at || '').slice(11, 19)
      lines.push(`${stamp} ${row.tool}${row.ok ? '' : `[${row.code ?? 'ERROR'}]`} ${row.ms ?? '?'}ms${row.slow ? ' slow' : ''}`)
    }
    return lines.join('\n')
  }

  function learningText() {
    const samples = Array.isArray(learning.samples) ? learning.samples : []
    const graded = fitSamples(samples)
    const model = currentModel() || {}
    const latest = learning.history?.[learning.history.length - 1] || null
    const line =
      `学习：样本 ${samples.length} 条（可用 ${graded.usable.length}，弱 ${graded.weak}），` +
      `模型 ${model.label || 'unknown'} 第 ${learning.generation ?? 0} 代，capSpan ${model.capSpan ?? '?'}`
    return latest
      ? `${line}；最近一次调整 gen ${latest.generation ?? '?'}${latest.metrics?.brier !== undefined ? `，Brier ${latest.metrics.brier}` : ''}`
      : `${line}；还没有调整记录`
  }

  function jsonData(view, args) {
    const mode = effectiveMode()
    if (view === 'health') {
      const gate = reconcile() || {}
      const summary = audit() || {}
      const boot = summary.sinceBoot || summary
      const wd = watchdog() || {}
      return {
        mode,
        uptimeMs: Math.max(0, Number(now()) - Number(startedAt)),
        reconcile: {
          checked: Boolean(gate.checked),
          revision: Number(gate.revision) || 0,
          unknown: Number(gate.unknown) || 0,
          lastError: gate.lastError || null,
        },
        unresolvedIntents: Number(unresolvedIntents()) || 0,
        locks: (locks() || []).filter(Boolean).map((lock) => ({
          venue: lock.venue || 'local',
          scope: lock.scope || 'account',
          code: lock.code || 'LOCK',
          until: Number(lock.until) || null,
        })),
        audit: {
          calls: Number(boot.calls) || 0,
          errors: Number(boot.errors) || 0,
          slow: Number(boot.slow) || 0,
        },
        watchdog: {
          enabled: settings.watchdog?.enabled !== false,
          circuit: wd.circuit || null,
          lastError: wd.lastError || null,
          lastRunAt: wd.lastRunAt || null,
        },
      }
    }
    if (view === 'events') {
      const limit = Math.max(1, Math.min(Number(args.limit) || 10, 50))
      const since = Number.isFinite(Number(args.since)) ? Number(args.since) : 0
      // A cursor is small (a sequence number); a millisecond timestamp is large.
      // Reading them as one field would silently return everything after any seq.
      const cursorMode = since > 0 && since < 1e12
      const rows = (audit().recent ? audit().recent(500) : []).filter((row) => {
        const at = Date.parse(row.at)
        if (cursorMode) return Number(row.seq) > since
        return !since || (Number.isFinite(at) && at >= since)
      })
      const sliced = rows.slice(-limit)
      return {
        events: sliced.map((row) => ({
          seq: Number(row.seq) || null,
          at: row.at || null,
          tool: row.tool,
          ok: row.ok !== false,
          code: row.code || null,
          ms: row.ms ?? null,
        })),
        nextCursor: sliced.length ? Number(sliced[sliced.length - 1].seq) || null : null,
      }
    }
    const samples = Array.isArray(learning.samples) ? learning.samples : []
    const graded = fitSamples(samples)
    const model = currentModel() || {}
    return {
      samples: samples.length,
      usable: graded.usable.length,
      weak: graded.weak,
      generation: Number(learning.generation) || 0,
      model: model.label || null,
      capSpan: model.capSpan ?? null,
      lastApply: learning.history?.length ? learning.history[learning.history.length - 1] : null,
    }
  }

  return async function executeObserve(args = {}) {
    const view = String(args.view || 'health').trim().toLowerCase()
    if (!['health', 'events', 'learning'].includes(view)) throw new Error('view 只能是 health / events / learning。')
    const asJson = String(args.format || '').trim().toLowerCase() === 'json'
    if (asJson) {
      const envelope = {
        ok: true,
        view,
        generatedAt: new Date(Number(now())).toISOString(),
        bootId: bootId() || null,
        schemaVersion,
        data: jsonData(view, args),
      }
      return JSON.stringify(envelope)
    }
    if (view === 'health') return healthText()
    if (view === 'events') return eventsText(args)
    return learningText()
  }
}
