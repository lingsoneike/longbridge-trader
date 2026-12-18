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
import { describeCoverage } from '../watch-history.js'
import { describeTeamActivity, inspectTeamActivity } from '../team/activity.js'
import { describeTape, diagnoseTape } from '../team/research-tape.js'
import { MAX_TOOL_BYTES } from '../format.js'

const WATCH_WINDOWS = ['previousWeek', 'week', 'day']
const watchNumber = value => typeof value === 'number' && Number.isFinite(value)
const watchCount = value => watchNumber(value) && value >= 0

function cloneWatchValue(value) {
  if (Array.isArray(value)) return value.map(cloneWatchValue)
  if (value && typeof value === 'object') {
    const copy = {}
    for (const [key, child] of Object.entries(value)) copy[key] = cloneWatchValue(child)
    return copy
  }
  return value
}

function watchFallbackData(data, omitted) {
  const minimal = {}
  const keep = (key, valid) => {
    if (Object.hasOwn(data, key) && valid(data[key])) minimal[key] = data[key]
  }
  keep('mode', value => value === 'paper' || value === 'broker-paper')
  keep('at', watchNumber)
  keep('source', value => value === 'local-ledger' || value === 'intent-journal')
  keep('stale', value => typeof value === 'boolean')
  keep('gapAt', value => value === null || watchNumber(value))
  for (const key of ['pending', 'overdue', 'invalid', 'unknown', 'unverifiedPaperOrders']) keep(key, watchCount)
  return { ...minimal, unavailable: true, code: 'WATCH_OUTPUT_LIMIT', truncated: true, omitted }
}

function boundWatchJson(envelope) {
  const full = JSON.stringify(envelope)
  if (Buffer.byteLength(full, 'utf8') <= MAX_TOOL_BYTES) return full
  const data = cloneWatchValue(envelope.data)
  const omitted = { periods: { previousWeek: 0, week: 0, day: 0 }, transitions: 0 }
  data.truncated = true
  data.omitted = omitted
  const output = { ...envelope, data }
  const bytes = () => Buffer.byteLength(JSON.stringify(output), 'utf8')
  for (const window of WATCH_WINDOWS) {
    const part = data?.coverage?.[window]
    if (!part || !Array.isArray(part.markets)) continue
    let changed = false
    for (const market of part.markets) {
      if (!market || !Array.isArray(market.periods) || market.periods.length === 0) continue
      omitted.periods[window] += market.periods.length
      delete market.periods
      changed = true
    }
    if (changed && bytes() <= MAX_TOOL_BYTES) return JSON.stringify(output)
  }
  if (Array.isArray(data.transitions) && data.transitions.length) {
    const original = data.transitions.slice()
    const fits = (drop) => {
      data.transitions = original.slice(drop)
      omitted.transitions = drop
      return bytes() <= MAX_TOOL_BYTES
    }
    if (fits(original.length)) {
      let low = 0, high = original.length
      while (low < high) {
        const mid = Math.floor((low + high) / 2)
        if (fits(mid)) high = mid
        else low = mid + 1
      }
      fits(low)
      return JSON.stringify(output)
    }
  }
  const fallback = watchFallbackData(data, omitted)
  const bounded = JSON.stringify({ ...envelope, data: fallback })
  if (Buffer.byteLength(bounded, 'utf8') > MAX_TOOL_BYTES) throw new Error('巡检输出超出上限。')
  return bounded
}
export const OBSERVE_DESCRIPTION =
  '运行观测（只读）。view=health（默认）看模式、对账、保护锁、未解决实盘意图、巡检与调用计数；' +
  'view=events 看本次启动最近几次工具调用与错误（limit、since）；' +
  'view=teams 查看团队、研究进度和本地试点，指定 pipeline 可诊断未运行原因；view=tape 只读长桥逐笔成交与时效，不触发撮合；' +
  'view=trial 查看本地模拟评分试用（仅复盘，不能批准、回滚或改变交易模型）；view=evaluation 看本地模拟相对现金、空仓回撤、费用侵蚀和团队试点当前配置的已核实回合；view=watch 看模拟时段、订单检查与缺口，JSON 含本周及上周分时记录（非行情）；view=report 看本地模拟日周检查覆盖和按币种与计划汇总的成交、费用与已实现盈亏；view=learning 看学习样本、弱样本、模型代与最近一次 apply。'

export const OBSERVE_PARAMETERS = {
  view: { type: 'string', description: 'health（默认）/ events / learning / teams / tape / watch（中间三项仅锁定实盘的模拟环境） / report / evaluation / trial（后三项仅本地模拟）。' },
  pipeline: { type: 'string', description: 'teams 可选：诊断一个已启用团队的计划编号。tape 必填：仅含一只港股的团队计划编号。' },
  period: { type:'string', enum:['current','previous'], description:'仅 report：current（默认）今日和本周，previous 昨日和上周（须锁定实盘），按北京时间。' },
  limit: { type: 'number', description: 'events 最多返回几条，默认 10，最大 50。' },
  since: { type: 'number', description: 'events：毫秒时间戳（含）或同一 bootId 的 nextCursor（不含）。省略时查看最近记录。' },
  format: { type: 'string', description: 'text（默认，人读）或 json（agent 读，带 schemaVersion 与 nextCursor）。' },
}

function describeTrial(data) {
  const lines = [`本地模拟评分试用 · 第 ${data.generation} 版。`]
  const q = data.quality
  if (q) {
    lines.push(`有效回合 ${data.samples}，覆盖 ${q.symbols} 个标的、${q.decisionDays} 个买入决策日（北京时间）。未结束 ${q.open}，排除 ${data.excluded}，超出窗口 ${data.older}。`)
    const labels = { timing:'时序不清', structure:'非单次买入卖清', confidence:'把握值无效', evidence:'证据快照缺失或异常',
      unverified:'无已核验证据', mismatch:'损益不一致', flat:'扣费后持平' }
    const reasons = Object.entries(labels).filter(([key]) => q.reasons[key]).map(([key,label]) => `${label} ${q.reasons[key]}`)
    if (reasons.length) lines.push('排除主因：' + reasons.join('，') + '。')
    if (data.samples) {
      lines.push(`按时间预分：训练 ${q.training}，留出 ${q.reserved}。至少需要 ${q.minTraining} 个训练回合和 ${q.minFresh} 个未用过的新验证回合。`)
      if (q.overlaps) lines.push(`留出中有 ${q.overlaps} 个决策不晚于训练结束或上次变更，不能用这批结果验证。`)
      if (q.symbols === 1 || q.decisionDays === 1) lines.push('样本集中在单一标的或同一天，不能说明其他行情下也有效。')
    }
  }
  const status = { LEDGER:'暂时无法核对账本。', READY:'历史验证达到复盘试用条件。', NO_IMPROVEMENT:'未达到改进或稳定性要求。',
    SAMPLE_IDENTITY:'样本编号或时间异常。', OVERLAP:'需要时间上独立的新结果。', HOLDOUT_EXHAUSTED:'用过的验证回合不能再用。',
    NOT_ENOUGH_SAMPLES:'样本不足，先保留当前评分。', HOLDOUT_TOO_SMALL:'留出的验证回合不足。' }
  lines.push(status[data.code] ?? '暂不调整。')
  if (data.validation) lines.push(`历史验证 ${data.validation.n} 个回合，预测误差（当前 → 候选）${data.validation.before} → ${data.validation.after}。`)
  const f = data.followUp
  if (f) {
    lines.push(f.n ? `变更后新开始并结束 ${f.n} 个回合，预测误差（变更前 → 变更后）${f.before} → ${f.after}。` : '变更后暂无新的有效结果。')
    const w = data.followUpWeeks
    if (w && Array.isArray(w.weeks) && w.weeks.length) {
      const nonEmpty = w.weeks.filter(row => row.n > 0)
      const fixed = v => Number.isFinite(v) ? v.toFixed(6) : '未知'
      const worsening = []
      for (const row of nonEmpty) {
        const before = fixed(row.before), after = fixed(row.after)
        const beforeValue = Number(before), afterValue = Number(after)
        const direction = !Number.isFinite(beforeValue) || !Number.isFinite(afterValue) ? '未知'
          : afterValue < beforeValue ? '变好' : afterValue > beforeValue ? '变差' : '持平'
        if (direction === '变差') worsening.push(row.monday)
        const notes = []
        if (row.phase === 'change') notes.push('变更周')
        if (row.current) notes.push('本周未完')
        lines.push(`决策周 ${row.monday}：${row.n} 个回合来自 ${row.decisionDays} 个决策日、${row.symbols} 个标的，预测误差 ${before} → ${after}，${direction}${notes.length ? `（${notes.join('，')}）` : ''}。`)
      }
      const first = w.weeks[0], last = w.weeks[w.weeks.length - 1]
      if (nonEmpty.length) {
        if (worsening.length) lines.push(`变差周：${worsening.join('、')}。`)
        else lines.push('这些非空周中没有变差周。')
        const total = nonEmpty.reduce((sum, row) => sum + row.n, 0)
        lines.push(`以上 ${nonEmpty.length} 个非空周共 ${total} 个回合；另有 ${w.prior} 个更早的变更后回合在这八周之前，仍计入总对照。`)
      } else if (w.prior > 0) {
        lines.push(`最近八周（${first.monday} 至 ${last.monday}，按北京时间周一）内暂无新的有效结果；窗口前已有 ${w.prior} 个更早的变更后回合，仍计入上面的总对照。`)
      } else {
        lines.push(`最近八周（${first.monday} 至 ${last.monday}，按北京时间周一）内暂无新的有效结果。`)
      }
      const currentMonday = (w.weeks.find(row => row.current) || last).monday
      const currentEnd = new Date(Date.parse(`${currentMonday}T00:00:00Z`) + 7 * 86400000).toISOString().slice(0, 10)
      lines.push(`读取所在周为 ${currentMonday} 至 ${currentEnd}（北京时间，周一 00:00 至下周一 00:00），截至本次读取尚未结束。`)
      let changeMonday = w.weeks.find(row => row.phase === 'change')?.monday
      if (!changeMonday && Number.isFinite(Number(data.updatedAt))) {
        const day = Math.floor((Number(data.updatedAt) + 28800000) / 86400000)
        changeMonday = new Date((day - (((day + 3) % 7) + 7) % 7) * 86400000).toISOString().slice(0, 10)
      }
      if (changeMonday) lines.push(`变更周范围：最近一次变更所在周为 ${changeMonday}（北京时间周一 00:00 至下周一 00:00）；只有决策严格晚于变更时刻的新回合才计入后续对照。`)
      else lines.push('变更周范围：只有决策严格晚于最近一次变更时刻的新回合才计入后续对照。')
      lines.push('周表按买入决策的北京时间自然周（周一 00:00 起）归并，不按成交、清仓或结算；它只是同一批后续回合的另一种展示，不改变候选结论。')
      lines.push('这是截至本次读取的回看，只含最近 500 个有效完整回合（未结束、被排除或窗口外的不进入，更早的变更后回合仍计入上面的总对照）；跨周卖清会补记到决策周，更早的有效回合也可能被挤出窗口，过去周的数字之后可能变化。')
      lines.push('空周不表示没有交易或持续在线；样本集中在少数标的或交易日时不能说明其他情形也有效，误差走低不等于长期有效或盈利。读取不签发、泄露或延长确认，也不改评分或订单。')
    }
  }
  const c = data.sampleCoverage
  if (c && Array.isArray(c.weeks) && c.weeks.length === 8) {
    const nonEmpty = c.weeks.filter(row => row.n > 0)
    const inWindow = nonEmpty.reduce((sum, row) => sum + row.n, 0)
    lines.push(`按北京买入决策周，最近八周有 ${nonEmpty.length} 周共 ${inWindow} 个有效回合，本周 ${c.weeks[7].n}（未完），另有 ${c.prior.n} 个更早回合仍在样本中。留出是预分，不等于独立验证。空周不代表未运行、未交易或零收益。`)
  }
  return [...lines,'误差越低越好。仅用于复盘，不修改交易评分，不代表盈利。批准与回滚须本人在面板确认。'].join('\n')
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
  journalForDisplay,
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
  tape,
  report,
  evaluation,
  trial,
  schemaVersion = 1,
}) {
  function healthText(journal) {
    const mode = effectiveMode()
    const gate = journal?.gate ?? reconcile() ?? {}
    const summary = audit() || {}
    const boot = summary.sinceBoot || summary
    const lockList = (locks() || []).filter(Boolean)
    const wd = watchdog() || {}
    const lines = [
      `交易观测：mode=${mode}，已运行 ${formatUptime(now() - startedAt)}`,
      `对账：${gate.checked ? '已完成' : '尚未完成'}；未解决券商意图（所有账户） ${unresolvedIntents()} 笔` +
        (Number.isFinite(Number(gate.unknown)) ? `，上次对账未知 ${gate.unknown} 笔` : ''),
      ...(journal?.unverified ? [`${journal.unverified} 笔旧委托无法确认属于当前模拟凭证，请核对原账户流水，不要重复提交。`] : []),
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

  function jsonData(view, args, journal) {
    const mode = effectiveMode()
    if (view === 'teams') {
      if (!['paper','broker-paper'].includes(mode) || settings.paperOnly !== true || typeof teams !== 'function') throw new Error('团队观测仅支持锁定实盘的模拟环境。')
      const data = teams(mode)
      if (!data || data.mode !== mode) throw new Error('团队状态尚未核实。')
      return args.pipeline === undefined ? data : inspectTeamActivity(data, args.pipeline)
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
      if (args.period !== 'previous') return report()
      if (settings.paperOnly !== true) throw new Error('上期复盘必须锁定实盘。')
      const data = report('previous')
      if (data?.period !== 'previous' || !data.previousDay || !data.previousWeek) throw new Error('上期报告尚未核实。')
      return data
    }
    if (view === 'watch') {
      if (!['paper','broker-paper'].includes(mode) || typeof watch !== 'function') throw new Error('只读检查仅用于已锁定实盘的模拟环境。')
      const result = watch()
      if (!result || result.mode !== mode) throw new Error('当前模拟账户暂无检查记录。')
      return result
    }
    if (view === 'health') {
      const gate = journal?.gate ?? reconcile() ?? {}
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
        ...(journal?.unverified ? { unverifiedPaperOrders: journal.unverified } : {}),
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

  return async function executeObserve(args = {}, signal) {
    const view = String(args.view || 'health').trim().toLowerCase()
    if (!['health', 'events', 'learning', 'teams', 'tape', 'report', 'watch', 'evaluation', 'trial'].includes(view)) throw new Error('view 只能是 health / events / learning / teams / tape / report / watch / evaluation / trial。')
    const asJson = String(args.format || '').trim().toLowerCase() === 'json'
    if (args.period !== undefined && (view !== 'report' || !['current','previous'].includes(args.period))) {
      throw new Error('period 仅用于 report，只能是 current 或 previous。')
    }
    const brokerWatch = view === 'watch' && typeof watch === 'function' && effectiveMode() === 'broker-paper'
    const journal = view === 'health' || brokerWatch ? await journalForDisplay?.() : null
    if (brokerWatch && effectiveMode() !== 'broker-paper') throw new Error('账户模式已切换，请重新读取状态。')
    let observation
    if (view === 'tape') {
      const mode = effectiveMode()
      if (!['paper','broker-paper'].includes(mode) || settings.paperOnly !== true || typeof tape !== 'function') throw new Error('逐笔成交仅支持已开放行情读取且锁定实盘的模拟环境。')
      observation = await tape(args.pipeline, mode, signal)
      if (effectiveMode() !== mode || observation?.mode !== mode || observation.pipeline !== args.pipeline) throw new Error('团队范围已变化。')
      observation = diagnoseTape(observation, now(), settings.marketHolidays)
      if (!asJson) return describeTape(observation)
    }
    if (asJson) {
      const envelope = {
        ok: true,
        view,
        generatedAt: new Date(observation?.diagnosis.checkedAt ?? Number(now())).toISOString(),
        bootId: bootId() || null,
        schemaVersion,
        data: observation ?? jsonData(view, args, journal),
      }
      if (view === 'watch') return boundWatchJson(envelope)
      return JSON.stringify(envelope)
    }
    if (view === 'report') {
      const data = jsonData(view, args)
      if (!data.available) return data.notes.join('\n')
      const previous = data.period === 'previous'
      const lines = [(previous ? '本地模拟上期复盘 · 重算时间 ' : '本地模拟复盘 · 截至 ') + data.asOf]
      const value = n => Number.isFinite(n) ? n.toFixed(2) : '未知'
      const parts = previous ? [['昨日',data.previousDay],['上周',data.previousWeek]] : [['今日',data.day],['本周',data.week]]
      for (const [title, part] of parts) {
        lines.push(title + ' ' + part.start + ' — ' + part.end, ...part.warnings)
        if ('coverage' in part) lines.push(describeCoverage(part.coverage))
        if (!part.byCurrency.length) lines.push('没有可计入的成交记录。')
        for (const row of [...part.byCurrency, ...part.byPipeline]) {
          const group = row.pipeline === undefined ? '合计' : row.pipeline || '未归属'
          lines.push(group + ' ' + row.currency + ' 成交订单 ' + row.fills + '，已实现 ' + value(row.realized) + '，费用 ' + value(row.fees))
        }
      }
      return [...lines, ...data.notes].join('\n')
    }
    if (view === 'trial') return describeTrial(jsonData(view,args))
    if (view === 'teams') return describeTeamActivity(jsonData(view, args))
    if (view === 'evaluation') return describePaperEvaluation(jsonData(view, args))
    if (view === 'watch') return describeSimulationWatch(jsonData(view, args))
    if (view === 'health') return healthText(journal)
    if (view === 'events') return eventsText(args)
    return learningText()
  }
}
