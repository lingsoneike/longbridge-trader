/**
 * lb_observe: one read-only door for "how is the plugin doing right now?".
 *
 * The panel answers that for a human looking at it; a collaborating agent has no
 * panel. Narrow views keep the answer small and boring: health (state that gates
 * trading), events (what this process has been doing), learning (whether the
 * confidence model is actually being calibrated). Nothing here mutates state.
 */
import { describePaperEvaluation } from '../paper-evaluation.js'
import { describeSimulationWatch } from '../simulation-watch.js'
import { describeTeamActivity } from '../team/activity.js'
export const OBSERVE_DESCRIPTION =
  '运行观测（只读）。view=health（默认）看模式、对账、保护锁、未解决实盘意图、巡检与调用计数；' +
  'view=events 看本次启动最近几次工具调用与错误（limit、since）；' +
  'view=teams 区分已启用团队、一次性定时研究和本地试点；' +
  'view=trial 查看本地模拟评分试用（仅复盘，不能批准、回滚或改变交易模型）；view=evaluation 看本地模拟相对现金、空仓回撤、费用侵蚀和团队试点当前配置的已核实回合；view=watch 看模拟时段与订单记录检查（非实时行情）；view=report 看本地模拟今日/本周按币种与计划汇总的成交、费用与已实现盈亏；view=learning 看学习样本、弱样本、模型代与最近一次 apply。'

export const OBSERVE_PARAMETERS = {
  view: { type: 'string', description: 'health（默认）/ events / learning / teams / watch（teams 和 watch 仅锁定实盘的模拟环境） / report / evaluation / trial（后三项仅本地模拟）。' },
  limit: { type: 'number', description: 'events 最多返回几条，默认 10，最大 50。' },
  since: { type: 'number', description: 'events：毫秒时间戳（含）或同一 bootId 的 nextCursor（不含）。省略时查看最近记录。' },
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
  recentEvents,
  learning = {},
  currentModel = () => ({}),
  fitSamples = () => ({ usable: [], weak: 0, settled: 0 }),
  settings = {},
  bootId = () => null,
  watch,
  teams,
  report,
  evaluation,
  trial,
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

  function eventPage(args) {
    const limit = Math.max(1, Math.min(Math.trunc(Number(args.limit) || 10), 50))
    const since = Number.isFinite(Number(args.since)) ? Number(args.since) : 0
    const cursor = since > 0 && since < 1e12
    // summary().recent is only a five-row preview, not the ledger reader.
    const recent = recentEvents || audit()?.recent
    const all = typeof recent === 'function' ? recent(500) : recent || []
    const matches = all.filter(row => cursor ? Number(row.seq) > since : !since || Date.parse(row.at) >= since)
    // Continue in sequence order, not from the tail: otherwise a burst skips rows.
    const rows = since ? matches.slice(0, limit) : matches.slice(-limit)
    const gap = Boolean(cursor && all.length && Number(all[0].seq) > since + 1)
    return { rows, gap, more: Boolean(since && matches.length > limit) }
  }

  function eventsText(args) {
    const { rows, gap, more } = eventPage(args)
    if (!rows.length) return '观测事件：所选范围内没有记录。'
    const lines = ['观测事件：' + rows.length + ' 条工具调用']
    if (gap) lines.push('更早的事件已超出本次启动的缓存范围。')
    if (more) lines.push('还有记录，下一页 since=' + rows.at(-1).seq)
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
    if (view === 'teams') {
      if (!['paper','broker-paper'].includes(mode) || settings.paperOnly !== true || typeof teams !== 'function') throw new Error('团队观测仅支持锁定实盘的模拟环境。')
      const data = teams(mode)
      if (!data || data.mode !== mode) throw new Error('团队状态尚未核实。')
      return data
    }
    if (view === 'trial') {
      if (mode !== 'paper' || settings.paperOnly !== true || typeof trial !== 'function') throw new Error('仅支持锁定实盘的本地模拟评分试用。')
      return trial()
    }
    if (view === 'evaluation') {
      if (mode !== 'paper' || settings.paperOnly !== true || typeof evaluation !== 'function') throw new Error('仅支持本地模拟评价，且必须锁定实盘。')
      return evaluation()
    }
    if (view === 'report') {
      if (mode !== 'paper' || typeof report !== 'function') throw new Error('仅支持本地模拟复盘，不读取或混用其他账户。')
      return report()
    }
    if (view === 'watch') {
      if (!['paper','broker-paper'].includes(mode) || typeof watch !== 'function') throw new Error('只读检查仅用于已锁定实盘的模拟环境。')
      const result = watch()
      if (!result || result.mode !== mode) throw new Error('当前模拟账户暂无检查记录。')
      return result
    }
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
      const { rows: sliced, gap, more } = eventPage(args)
      return {
        gap, more,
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
    if (!['health', 'events', 'learning', 'teams', 'report', 'watch', 'evaluation', 'trial'].includes(view)) throw new Error('view 只能是 health / events / learning / teams / report / watch / evaluation / trial。')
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
    if (view === 'report') {
      const data = jsonData(view, args)
      if (!data.available) return data.notes.join('\n')
      const lines = ['本地模拟复盘 · 截至 ' + data.asOf]
      const value = n => Number.isFinite(n) ? n.toFixed(2) : '未知'
      for (const [title, part] of [['今日', data.day], ['本周', data.week]]) {
        lines.push(title + ' ' + part.start + ' — ' + part.end, ...part.warnings)
        if (!part.byCurrency.length) lines.push('没有可计入的成交记录。')
        for (const row of [...part.byCurrency, ...part.byPipeline]) {
          const group = row.pipeline === undefined ? '合计' : row.pipeline || '未归属'
          lines.push(group + ' ' + row.currency + ' 成交订单 ' + row.fills + '，已实现 ' + value(row.realized) + '，费用 ' + value(row.fees))
        }
      }
      return [...lines, ...data.notes].join('\n')
    }
    if (view === 'trial') {
      const data = jsonData(view,args)
      const result = data.validation
      return '本地模拟评分试用 · 第 ' + data.generation + ' 版。可用样本 ' + (data.samples ?? '未知') + '，状态 ' + data.code +
        (result ? '。留出 ' + result.n + ' 条，预测误差 ' + result.before + ' → ' + result.after : '') +
        '。仅用于复盘，不修改交易评分，不代表盈利。批准与回滚须本人在面板确认。'
    }
    if (view === 'teams') return describeTeamActivity(jsonData(view, args))
    if (view === 'evaluation') return describePaperEvaluation(jsonData(view, args))
    if (view === 'watch') return describeSimulationWatch(jsonData(view, args))
    if (view === 'health') return healthText()
    if (view === 'events') return eventsText(args)
    return learningText()
  }
}
