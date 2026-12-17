// Repository-only audit. No plugin startup, profile discovery or account API.
import { openSync, closeSync, readSync, readFileSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { paperWatchReceipt } from '../lib/watch-history.js'
import { parseExchangeTime, SESSIONS, sessionState } from '../lib/market.js'

function ledgerSource(path) {
  const bytes = readFileSync(path)
  const {createdAt,orders} = JSON.parse(bytes.toString('utf8'))
  if (typeof createdAt !== 'string' || !Number.isFinite(Date.parse(createdAt)) || !Array.isArray(orders)) throw new Error()
  return { createdAt, sha256: createHash('sha256').update(bytes).digest('hex') }
}

function identity(path) {
  return [path, ledgerSource(path).createdAt]
}

function checkStore(file) {
  // SQLite can create shared-memory files even on a read-only WAL connection.
  // Only accept the supervisor's normal rollback-journal format.
  if (!statSync(file).isFile()) throw new Error()
  const header = Buffer.alloc(20), fd = openSync(file,'r')
  try { readSync(fd,header,0,20,0) } finally { closeSync(fd) }
  if (header.toString('ascii',0,16) !== 'SQLite format 3\0' || header[18] !== 1 || header[19] !== 1) throw new Error()
}

function receiptWithSource(args, now) {
  const [paper,file,cutoff,expected] = args
  if (![3,4].includes(args.length) || !isAbsolute(paper) || !isAbsolute(file) ||
      (args.length === 4 && !/^[a-f0-9]{64}$/.test(expected))) {
    throw new Error('用法：node scripts/check-paper-watch.mjs <账本绝对路径> <检查库绝对路径> YYYY-MM-DDTHH:mm+08:00 [sha256] [--hk-close] [--hk-week]')
  }
  const until = Date.parse(cutoff)
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d\+08:00$/.test(cutoff) || !Number.isFinite(until) || until > now ||
      new Date(until+8*3600000).toISOString().slice(0,16) !== cutoff.slice(0,16)) throw new Error('截止时间须为已到达的北京时间整分钟')
  let receipt, ledgerSha256
  try {
    const source = ledgerSource(paper)
    checkStore(file)
    const db = new DatabaseSync(file,{readOnly:true})
    try {
      // One ordered SELECT takes the entire snapshot, including its anchor.
      // Do not hold a read lock during calendar projection or hashing.
      db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF')
      if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='minutes' AND type='table' AND rootpage>0").get()) throw new Error()
      receipt = paperWatchReceipt(db,[paper,source.createdAt],until,now)
    } finally { db.close() }
    if (ledgerSource(paper).createdAt !== source.createdAt) throw new Error()
    ledgerSha256 = source.sha256
  } catch (err) {
    if (['已超出保留范围','本周无匹配检查记录'].includes(err.message)) throw err
    throw new Error('本地模拟检查记录不可用；未核实')
  }
  if (expected && expected !== receipt.sha256) throw new Error('复验指纹不符；不能沿用原结论')
  return { receipt, ledgerSha256 }
}

function checkReceipt(args, now) {
  return receiptWithSource(args, now).receipt
}

/** Internal read-only entry for the week reconciliation script. Returns the
 * unchanged receipt plus the ledger-byte digest read at that same moment. */
export function paperWatchCheck(args, now = Date.now()) {
  return receiptWithSource(args, now)
}

const localTime = iso => new Date(Date.parse(iso)+8*3600000).toISOString().slice(0,16)+'+08:00'
function inconsistent() { throw new Error('港股收盘证据不一致；未核实') }

function closeEvidence(session, periods) {
  const edges = periods.filter(p=>p.boundary?.kind==='close')
  if (session !== 'post') {
    if (edges.length) inconsistent()
    return {status:session==='closed'?'not-scheduled':'pending', missing:null, intervalMs:null,
      delayed:null, failed:null, flagged:null}
  }
  // A missing transition is not a transition with missing samples.
  const period = edges[0]
  if (edges.length!==1 || period.phase!=='post' || period.from!==period.boundary.at) inconsistent()
  const {at,missing,intervalMs,failed,flagged} = period.boundary
  const stamp = Date.parse(at)
  if (sessionState('HK',stamp-1).session!=='open' || sessionState('HK',stamp).session!=='post' ||
      typeof failed!=='boolean' || typeof flagged!=='boolean' ||
      (missing===null ? !Number.isInteger(intervalMs) || intervalMs<=0 || intervalMs>=120000 :
        !['before','after','both'].includes(missing) || intervalMs!==null)) inconsistent()
  return {status:missing?'missing':'paired', missing, intervalMs,
    delayed:missing?null:intervalMs>60000, failed, flagged}
}

function hkPeriods({markets}, date) {
  const items = markets.filter(item=>item.market==='HK')
  if (items.length!==1 || !Array.isArray(items[0].periods)) inconsistent()
  return items[0].periods.filter(period=>period.date===date)
}

function phaseCounts(hk, phase) {
  const counts = {minutes:0,checked:0,missing:0,failed:0,flagged:0}
  for (const p of hk.periods) {
    if (p.phase!==phase) continue
    for (const key of ['minutes','checked','failed','flagged']) counts[key]+=p[key]
    counts.missing+=p.minutes-p.checked
  }
  if (!isDeepStrictEqual(hk.phases[phase],counts.minutes ? counts : undefined)) inconsistent()
  return counts
}

function describeClose({date,cutoff,close,open,post}) {
  const missing = {before:'前一分钟',after:'后一分钟',both:'前后两分钟'}
  const status = {
    'not-scheduled':'默认日历当日无收盘安排', pending:'尚不能判定收盘，首个盘后分钟未结束',
    missing:`收盘${missing[close.missing]}缺少成功检查`,
    paired:`收盘已配对，相隔 ${close.intervalMs} 毫秒，${close.delayed?'延迟（超过 60 秒）':'未延迟'}`,
  }
  const risks = [close.failed && '读取失败',close.flagged && '订单异常'].filter(Boolean)
  const phase = (name,x) => x.minutes ?
    `${name} ${x.checked}/${x.minutes} 分钟，未核实 ${x.missing} 分钟，读取失败 ${x.failed} 分钟，订单异常 ${x.flagged} 分钟。` :
    `${name}暂无已结束的分钟。`
  const gap = open.longestGap
  return `本地模拟 HK 订单检查｜${date}，截至北京时间 ${cutoff.slice(0,16).replace('T',' ')}（不含）。`+
    status[close.status]+(risks.length ? `，收盘相邻分钟出现${risks.join('、')}` : '')+'。'+phase('盘中',open)+
    (gap ? `最长缺口 ${gap.from.slice(11,16)}–${gap.until.slice(11,16)}（不含结束时刻），共 ${gap.minutes} 分钟。` : '')+
    phase('盘后',post)+'有记录不代表持续正常，也不代表已与券商对账。'
}

// Project only the already-verified receipt. Never add fields to its hash input.
export function hkCloseSummary(receipt) {
  const {day,week,mode,sha256} = receipt
  const {date,session} = sessionState('HK',Date.parse(day.until)-1)
  const periods = hkPeriods(day,date)
  const hk = day.markets.find(item=>item.market==='HK')
  if (mode!=='paper' || day.start!==date || day.until!==week.until || !periods.length ||
      periods.length!==hk.periods.length || periods.at(-1).until!==day.until || periods.at(-1).phase!==session ||
      !isDeepStrictEqual(periods,hkPeriods(week,date))) inconsistent()
  const close = closeEvidence(session,periods)
  const open = phaseCounts(hk,'open'), post = phaseCounts(hk,'post'), gap = hk.longestGap
  open.longestGap = gap ? {from:localTime(gap.from),until:localTime(gap.until),minutes:gap.minutes} : null
  const result = {market:'HK',mode,date,cutoff:localTime(day.until),sourceSha256:sha256,close,open,post}
  return {...result,summary:describeClose(result)}
}

const WEEK_MESSAGE = '港股周复核证据不一致；未核实'
const MINUTE_MS = 60_000, DAY_MINUTES = 1440, WEEK_MINUTES = DAY_MINUTES * 7
const WEEK_PHASES = ['pre', 'open', 'break', 'post', 'closed']
const WEEK_PHASE_LABELS = { pre: '盘前', break: '午休', post: '盘后', closed: '休市' }
const WEEK_BOUNDARIES = { 'pre-open': 'open', 'open-break': 'break', 'break-open': 'resume', 'open-post': 'close' }
const minuteOf = ms => Math.floor(ms / MINUTE_MS)
const isoOf = minutes => new Date(minutes * MINUTE_MS).toISOString()
const dateOf = minutes => new Date((minutes + 480) * MINUTE_MS).toISOString().slice(0, 10)
const midnightOf = minutes => Math.floor((minutes + 480) / DAY_MINUTES) * DAY_MINUTES - 480
const mondayOf = minutes => midnightOf(minutes) - ((new Date((minutes + 480) * MINUTE_MS).getUTCDay() + 6) % 7) * DAY_MINUTES
const msTime = ms => new Date(ms + 480 * MINUTE_MS).toISOString().slice(0, 23) + '+08:00'
function weekInconsistent() { throw new Error(WEEK_MESSAGE) }

// Rebuild the default HK calendar once per report, mirroring watch-history's
// exchange-local day segmentation. This never calls Intl per minute.
function hkSpans(start, end) {
  const spans = []
  let cursor = start
  while (cursor < end) {
    const state = sessionState('HK', cursor * MINUTE_MS)
    const tomorrow = new Date(Date.parse(state.date + 'T00:00:00Z') + DAY_MINUTES * MINUTE_MS).toISOString().slice(0, 10)
    const next = minuteOf(parseExchangeTime(`${tomorrow} 00:00:00`, 'HK'))
    if (!Number.isFinite(next) || !(next > cursor)) weekInconsistent()
    const boundaries = [cursor, Math.min(end, next)]
    if (state.session !== 'closed') {
      const times = SESSIONS.HK.flat().map(m =>
        `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`)
      if (state.earlyCloseAt) times.push(state.earlyCloseAt)
      for (const time of times) {
        const m = minuteOf(parseExchangeTime(`${state.date} ${time}:00`, 'HK'))
        if (!Number.isFinite(m)) weekInconsistent()
        if (m > cursor && m < next && m < end) boundaries.push(m)
      }
    }
    boundaries.sort((a, b) => a - b)
    for (let i = 1; i < boundaries.length; i++) {
      const from = boundaries[i - 1], to = boundaries[i]
      if (from === to) continue
      const phase = sessionState('HK', from * MINUTE_MS).session
      const last = spans.at(-1)
      if (last?.date === state.date && last.phase === phase) last.to = to
      else spans.push({ date: state.date, phase, from, to })
    }
    cursor = next
  }
  return spans
}

function aggregatePhases(periods) {
  const phases = {}
  for (const period of periods) {
    const totals = phases[period.phase] ??= { minutes: 0, checked: 0, missing: 0, failed: 0, flagged: 0 }
    totals.minutes += period.minutes
    totals.checked += period.checked
    totals.failed += period.failed
    totals.flagged += period.flagged
  }
  for (const totals of Object.values(phases)) totals.missing = totals.minutes - totals.checked
  return phases
}

function validateWeekPeriods(periods, spans) {
  if (!Array.isArray(periods) || periods.length !== spans.length) weekInconsistent()
  for (let i = 0; i < periods.length; i++) {
    const period = periods[i], span = spans[i]
    if (!period || typeof period !== 'object' || period.date !== span.date || period.phase !== span.phase ||
        period.from !== isoOf(span.from) || period.until !== isoOf(span.to) || period.minutes !== span.to - span.from) weekInconsistent()
    for (const key of ['minutes', 'checked', 'failed', 'flagged']) {
      if (!Number.isSafeInteger(period[key]) || period[key] < 0) weekInconsistent()
    }
    if (period.checked > period.minutes || period.failed > period.minutes || period.flagged > period.checked) weekInconsistent()
    if (i && periods[i - 1].until !== period.from) weekInconsistent()
  }
}

function validateWeekBoundaries(item) {
  const periods = item.periods, edges = []
  for (let i = 0; i < periods.length; i++) {
    const period = periods[i], prev = periods[i - 1]
    const kind = prev && prev.date === period.date && prev.until === period.from
      ? WEEK_BOUNDARIES[`${prev.phase}-${period.phase}`] : undefined
    if (!kind) {
      if (period.boundary !== undefined) weekInconsistent()
      continue
    }
    const boundary = period.boundary
    if (!boundary || typeof boundary !== 'object' || boundary.kind !== kind || boundary.at !== period.from ||
        typeof boundary.failed !== 'boolean' || typeof boundary.flagged !== 'boolean') weekInconsistent()
    if (boundary.missing === null) {
      if (!Number.isSafeInteger(boundary.intervalMs) || boundary.intervalMs <= 0 || boundary.intervalMs >= 2 * MINUTE_MS) weekInconsistent()
    } else if (['before', 'after', 'both'].includes(boundary.missing)) {
      if (boundary.intervalMs !== null) weekInconsistent()
    } else weekInconsistent()
    edges.push(boundary)
  }
  const counts = {
    total: edges.length,
    paired: edges.filter(edge => edge.missing === null).length,
    missing: edges.filter(edge => edge.missing !== null).length,
    delayed: edges.filter(edge => edge.missing === null && edge.intervalMs > MINUTE_MS).length,
    failed: edges.filter(edge => edge.failed).length,
    flagged: edges.filter(edge => edge.flagged).length,
  }
  const original = item.boundaries
  if (!original || typeof original !== 'object' || original.total !== counts.total || original.paired !== counts.paired ||
      original.delayed !== counts.delayed || original.failed !== counts.failed || original.flagged !== counts.flagged) weekInconsistent()
  if (original.missing !== undefined && original.missing !== counts.missing) weekInconsistent()
  if (counts.total && !isDeepStrictEqual(original.last, edges.at(-1))) weekInconsistent()
  const issue = edges.findLast(edge => edge.missing !== null || edge.intervalMs > MINUTE_MS || edge.failed || edge.flagged)
  if (!isDeepStrictEqual(original.lastIssue ?? null, issue ?? null)) weekInconsistent()
  return counts
}

function validateWeekItem(part, spans) {
  const items = part.markets.filter(item => item?.market === 'HK')
  if (items.length !== 1 || !Array.isArray(items[0].periods)) weekInconsistent()
  const item = items[0]
  validateWeekPeriods(item.periods, spans)
  const phases = aggregatePhases(item.periods)
  if (!item.phases || typeof item.phases !== 'object' || Array.isArray(item.phases) ||
      !isDeepStrictEqual(Object.keys(item.phases).sort(), Object.keys(phases).sort())) weekInconsistent()
  for (const key of Object.keys(phases)) if (!isDeepStrictEqual(item.phases[key], phases[key])) weekInconsistent()
  const open = phases.open
  if (item.open !== (open?.minutes ?? 0) || item.checked !== (open?.checked ?? 0) ||
      item.failed !== (open?.failed ?? 0) || item.flagged !== (open?.flagged ?? 0) ||
      item.missing !== item.open - item.checked) weekInconsistent()
  const boundaries = validateWeekBoundaries(item)
  const total = key => Object.values(phases).reduce((sum, phase) => sum + phase[key], 0)
  if (part.checked !== total('checked') || part.failed !== total('failed') || part.flagged !== total('flagged') ||
      part.missing !== total('missing') || part.elapsed !== total('minutes') ||
      part.missing !== part.elapsed - part.checked) weekInconsistent()
  return { item, phases, boundaries }
}

function validateLongestGap(item, phases) {
  const openMissing = phases.open?.missing ?? 0
  const gap = item.longestGap
  if (gap === null) {
    if (openMissing > 0) weekInconsistent()
    return null
  }
  if (!gap || typeof gap !== 'object' || typeof gap.from !== 'string' || typeof gap.until !== 'string' ||
      !Number.isSafeInteger(gap.minutes) || gap.minutes <= 0 || openMissing <= 0) weekInconsistent()
  const from = Date.parse(gap.from), until = Date.parse(gap.until)
  if (!Number.isFinite(from) || !Number.isFinite(until) || from % MINUTE_MS !== 0 || until % MINUTE_MS !== 0 ||
      until - from !== gap.minutes * MINUTE_MS) weekInconsistent()
  const inside = item.periods.some(period => period.phase === 'open' && from >= Date.parse(period.from) &&
    until <= Date.parse(period.until) && gap.minutes <= period.minutes - period.checked)
  if (!inside) weekInconsistent()
  return { from: localTime(gap.from), until: localTime(gap.until), minutes: gap.minutes }
}

function validateRecovery(week, startMin, endMin) {
  const interruptions = week.interruptions
  if (!Number.isSafeInteger(interruptions) || interruptions < 0) weekInconsistent()
  const recovery = week.lastRecovery
  if (interruptions === 0) {
    if (recovery !== null) weekInconsistent()
    return { interruptions, lastRecovery: null }
  }
  if (!recovery || typeof recovery !== 'object') weekInconsistent()
  const { before, after } = recovery
  if (!Number.isSafeInteger(before) || !Number.isSafeInteger(after)) weekInconsistent()
  const earliest = (mondayOf(startMin) - WEEK_MINUTES) * MINUTE_MS
  if (after - before <= MINUTE_MS || before < earliest || after < startMin * MINUTE_MS || after >= endMin * MINUTE_MS) weekInconsistent()
  return { interruptions, lastRecovery: { before: msTime(before), after: msTime(after) } }
}

function describeWeek(result, days) {
  const { start, cutoff, weekEnded, phases, longestOpenGap, boundaries, recovery } = result
  const open = phases.open
  const head = `本地模拟 HK 周检查复核｜${start} 至 ${cutoff.slice(0, 16).replace('T', ' ')}（北京时间，不含结束时刻）。` +
    (weekEnded ? '周已结束：覆盖完整的北京自然周。' : '周未结束：未到的分钟不按缺失报告。')
  let coverage
  if (open) {
    const missingDays = days.filter(day => day.phases.open?.missing > 0)
    coverage = `盘中检查 ${open.checked}/${open.minutes} 分钟，未核实 ${open.missing} 分钟` +
      (missingDays.length ? `（未核实日期：${missingDays.map(day => `${day.date} ${day.phases.open.missing} 分钟`).join('、')}）` : '') +
      (longestOpenGap
        ? `；最长缺口 ${longestOpenGap.from.slice(0, 10)} ${longestOpenGap.from.slice(11, 16)}–${longestOpenGap.until.slice(11, 16)}（北京时间，不含结束时刻），共 ${longestOpenGap.minutes} 分钟`
        : '；无盘中缺口') + '。'
  } else coverage = '盘中尚无已结束的分钟。'
  const others = WEEK_PHASES.filter(key => key !== 'open' && phases[key])
  const otherText = others.length
    ? `其他时段（已查/应查，未核实）：${others.map(key =>
        `${WEEK_PHASE_LABELS[key]} ${phases[key].checked}/${phases[key].minutes}（${phases[key].missing}）`).join('，')}。`
    : '其他时段暂无已结束的分钟。'
  const total = key => Object.values(phases).reduce((sum, phase) => sum + phase[key], 0)
  const firstDate = predicate => days.find(predicate)?.date
  const firstFailed = firstDate(day => Object.values(day.phases).some(phase => phase.failed > 0))
  const firstFlagged = firstDate(day => Object.values(day.phases).some(phase => phase.flagged > 0))
  const risk = `读取失败 ${total('failed')} 分钟${firstFailed ? `（首次 ${firstFailed}）` : ''}，` +
    `订单异常 ${total('flagged')} 分钟${firstFlagged ? `（首次 ${firstFlagged}）` : ''}。`
  const firstMissing = firstDate(day => day.boundaries.some(edge => edge.missing !== null))
  const firstDelayed = firstDate(day => day.boundaries.some(edge => edge.delayed === true))
  const boundaryText = `切换核对：共 ${boundaries.total} 次，双侧配对 ${boundaries.paired} 次，缺侧 ${boundaries.missing} 次` +
    `${firstMissing ? `（首次 ${firstMissing}）` : ''}，延迟 ${boundaries.delayed} 次${firstDelayed ? `（首次 ${firstDelayed}）` : ''}；` +
    `切换相邻分钟读取失败 ${boundaries.failed} 次、订单异常 ${boundaries.flagged} 次。`
  const rec = recovery.lastRecovery
  const recoveryText = `全时段恢复记录 ${recovery.interruptions} 次` +
    (rec ? `；最近一次 ${rec.before} 至 ${rec.after}` : '') + '；无恢复记录不代表检查一直进行。'
  const caution = '仅据固定截止凭证与默认日历的本地模拟检查记录，不能替代真实连续观察或券商核对。'
  return head + coverage + otherText + risk + boundaryText + recoveryText + caution
}

function projectWeek(receipt) {
  const { day, week, mode, sha256 } = receipt
  if (!receipt || typeof receipt !== 'object' || receipt.schema !== 1 || mode !== 'paper' ||
      receipt.timeZone !== 'Asia/Shanghai' || receipt.unit !== 'completed-minute' ||
      typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) weekInconsistent()
  if (!day || !week || day.until !== week.until || typeof week.until !== 'string' ||
      typeof week.start !== 'string' || typeof day.start !== 'string') weekInconsistent()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(week.start) || !/^\d{4}-\d{2}-\d{2}$/.test(day.start)) weekInconsistent()
  const until = Date.parse(week.until)
  if (!Number.isFinite(until) || until % MINUTE_MS !== 0 || week.until !== isoOf(until / MINUTE_MS)) weekInconsistent()
  const endMin = until / MINUTE_MS
  const startMs = Date.parse(`${week.start}T00:00:00+08:00`)
  if (!Number.isFinite(startMs) || dateOf(startMs / MINUTE_MS) !== week.start) weekInconsistent()
  const startMin = startMs / MINUTE_MS
  if (dateOf(mondayOf(startMin)) !== week.start ||
      !Number.isSafeInteger(week.elapsed) || week.elapsed !== endMin - startMin ||
      week.elapsed <= 0 || week.elapsed > WEEK_MINUTES) weekInconsistent()
  const dayStartMs = Date.parse(`${day.start}T00:00:00+08:00`)
  if (!Number.isFinite(dayStartMs)) weekInconsistent()
  const dayStartMin = dayStartMs / MINUTE_MS
  if (dateOf(dayStartMin) !== day.start || day.elapsed !== endMin - dayStartMin || dayStartMin >= endMin ||
      day.start !== dateOf(endMin - 1)) weekInconsistent()
  const dates = []
  for (let cursor = startMin; cursor < endMin;) {
    dates.push(dateOf(cursor))
    cursor = midnightOf(cursor) + DAY_MINUTES
  }
  if (!dates.length || dates[0] !== week.start || dates.at(-1) !== dateOf(endMin - 1)) weekInconsistent()
  const weekEvidence = validateWeekItem(week, hkSpans(startMin, endMin))
  const dayEvidence = validateWeekItem(day, hkSpans(dayStartMin, endMin))
  if (!isDeepStrictEqual(dayEvidence.item.periods, weekEvidence.item.periods.filter(period => period.date === day.start))) weekInconsistent()
  const longestOpenGap = validateLongestGap(weekEvidence.item, weekEvidence.phases)
  validateLongestGap(dayEvidence.item, dayEvidence.phases)
  const weekGap = weekEvidence.item.longestGap, dayGap = dayEvidence.item.longestGap
  if (dayGap !== null && (weekGap === null || weekGap.minutes < dayGap.minutes)) weekInconsistent()
  if (weekGap !== null && dateOf(Date.parse(weekGap.from) / MINUTE_MS) === day.start &&
      (!dayGap || weekGap.from !== dayGap.from || weekGap.until !== dayGap.until)) weekInconsistent()
  const recovery = validateRecovery(week, startMin, endMin)
  const ordered = phases => {
    const result = {}
    for (const key of WEEK_PHASES) if (phases[key]) result[key] = { ...phases[key] }
    return result
  }
  const days = dates.map(date => {
    const periods = weekEvidence.item.periods.filter(period => period.date === date)
    const phases = ordered(aggregatePhases(periods))
    const edges = periods.filter(period => period.boundary).map(period => {
      const edge = period.boundary
      return {
        kind: edge.kind, at: localTime(edge.at), missing: edge.missing, intervalMs: edge.intervalMs,
        failed: edge.failed, flagged: edge.flagged,
        delayed: edge.missing === null ? edge.intervalMs > MINUTE_MS : null,
      }
    })
    return { date, phases, boundaries: edges }
  })
  const result = {
    mode: 'paper', market: 'HK', calendar: 'default', timeZone: 'Asia/Shanghai',
    start: week.start, cutoff: localTime(week.until), weekEnded: week.elapsed === WEEK_MINUTES,
    sourceSha256: sha256, days, phases: ordered(weekEvidence.phases), longestOpenGap,
    boundaries: weekEvidence.boundaries, recovery,
  }
  result.summary = describeWeek(result, days)
  return result
}

export function hkWeekSummary(receipt) {
  try { return projectWeek(receipt) }
  catch (err) {
    if (err?.message === WEEK_MESSAGE) throw err
    throw new Error(WEEK_MESSAGE)
  }
}

export function checkPaperWatch(args, now = Date.now()) {
  const flag = args.at(-1)
  if (flag!=='--hk-close' && flag!=='--hk-week') return checkReceipt(args,now)
  const receipt = checkReceipt(args.slice(0,-1),now)
  if (flag==='--hk-close') {
    try { return hkCloseSummary(receipt) } catch { inconsistent() }
  }
  try { return hkWeekSummary(receipt) } catch { throw new Error(WEEK_MESSAGE) }
}

if (import.meta.main === undefined) throw new Error('需要 Node.js 24.2 或更高的 24.x 版本')
if (import.meta.main) {
  try { console.log(JSON.stringify(checkPaperWatch(process.argv.slice(2)),null,2)) }
  catch (err) { console.error(err.message); process.exitCode=1 }
}
