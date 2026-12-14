// Historical evidence of the existing supervisor's checks, not market data.
// Only tick() may create the sidecar. Queries never trigger a sample.
import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { normalizeMarket, parseExchangeTime, SESSIONS, sessionState } from './market.js'

const MIN = 60_000, DAY = 1440, WEEK = DAY * 7
const minute = at => Math.floor(at / MIN)
const iso = m => new Date(m * MIN).toISOString()
const date = m => iso(m + 480).slice(0,10)
const midnight = m => Math.floor((m + 480) / DAY) * DAY - 480
const monday = m => midnight(m) - ((new Date((m + 480) * MIN).getUTCDay() + 6) % 7) * DAY
const supported = mode => mode === 'paper' || mode === 'broker-paper'

// Build exchange-local windows first (including DST, holidays and half days),
// then clip to Shanghai report boundaries. Never iterate Intl once per minute.
function windows(market, start, end, holidays) {
  const result = []
  let cursor = start
  while (cursor < end) {
    const state = sessionState(market, cursor * MIN, { holidays })
    const tomorrow = new Date(Date.parse(state.date + 'T00:00:00Z') + DAY * MIN).toISOString().slice(0,10)
    const next = minute(parseExchangeTime(tomorrow + ' 00:00:00', market))
    if (!(next > cursor)) throw new Error('invalid calendar')
    const boundaries = [cursor, Math.min(end, next)]
    if (state.session !== 'closed') {
      const times = SESSIONS[market].flat().map(m => `${String(Math.floor(m / 60)).padStart(2,'0')}:${String(m % 60).padStart(2,'0')}`)
      if (state.earlyCloseAt) times.push(state.earlyCloseAt)
      for (const time of times) {
        const m = minute(parseExchangeTime(`${state.date} ${time}:00`, market))
        if (m > cursor && m < next && m < end) boundaries.push(m)
      }
    }
    boundaries.sort((a,b) => a-b)
    for (let i=1; i<boundaries.length; i++) {
      const from = boundaries[i-1], to = boundaries[i]
      if (from === to) continue
      const phase = sessionState(market, from * MIN, { holidays }).session
      const last = result.at(-1)
      if (last?.date === state.date && last.phase === phase) last.to = to
      else result.push({market, date:state.date, phase, from, to})
    }
    cursor = next
  }
  return result
}

const counters = () => ({checked:0, failed:0, flagged:0, longestGap:null, recentGaps:[], gapCount:0})
function gap(target, from, to) {
  if (to <= from) return
  const span = { from:iso(from), until:iso(to), minutes:to-from }
  if (span.minutes > (target.longestGap?.minutes ?? 0)) target.longestGap = span
  target.gapCount++
  target.recentGaps.push(span)
  if (target.recentGaps.length > 5) target.recentGaps.shift()
}

// Match only same-exchange-day phase changes. An arbitrary report boundary
// (especially Shanghai midnight in a US session) isn't a market transition.
const boundaryKinds = { 'pre-open':'open', 'open-break':'break', 'break-open':'resume', 'open-post':'close' }
function checkBoundary(item, period, from, rows, i) {
  const prev = item.periods.at(-1)
  if (prev?.date !== period.date || prev.until !== period.from) return
  const kind = boundaryKinds[`${prev.phase}-${period.phase}`]
  if (!kind) return

  // After the preceding span, i is the first row at or beyond `from`.
  // Do not substitute earlier/later checks for an absent adjacent minute.
  const left = rows[i-1]?.m === from-1 ? rows[i-1] : null
  const right = rows[i]?.m === from ? rows[i] : null
  const before = left?.last, after = right?.first
  const missing = before == null ? (after == null ? 'both' : 'before') : (after == null ? 'after' : null)
  const intervalMs = missing ? null : after - before
  const failed = Boolean(left?.failed || right?.failed), flagged = Boolean(left?.flagged || right?.flagged)
  const edge = { kind, at:period.from, missing, intervalMs, failed, flagged }
  period.boundary = edge
  const b = item.boundaries
  b.total++
  if (!missing) b.paired++
  if (intervalMs > MIN) b.delayed++
  if (failed) b.failed++
  if (flagged) b.flagged++
  b.last = edge
  if (missing || intervalMs > MIN || failed || flagged) b.lastIssue = edge
}

function summarize(start, end, calendar, rows) {
  const summary = { start:date(start), until:iso(end), elapsed:end-start, ...counters(),
    interruptions:0, lastRecovery:null, markets:[] }
  // Use the same lookback whether this report is current or historical.
  // Older boundary samples are not evidence for a later week's recovery.
  const earliest = monday(start) - WEEK
  let prev, missing = start
  for (const r of rows) {
    if (r.m >= end) break
    if (r.m >= start) {
      summary.failed += r.failed
      summary.flagged += r.flagged
      if (r.first !== null) {
        summary.checked++
        gap(summary, missing, r.m)
        missing = r.m + 1
        if (prev != null && r.first - prev > MIN) {
          summary.interruptions++
          summary.lastRecovery = { before:prev, after:r.first }
        }
      }
    }
    if (r.m >= earliest && r.last !== null) prev = r.last
  }
  gap(summary, missing, end)
  summary.missing = summary.elapsed - summary.checked
  for (const [market, spans] of calendar) {
    const item = { market, open:0, ...counters(), periods:[], phases:{},
      boundaries:{ total:0, paired:0, delayed:0, failed:0, flagged:0, last:null, lastIssue:null } }
    let i = 0
    for (const span of spans) {
      const from = Math.max(start, span.from), to = Math.min(end, span.to)
      if (from >= to) continue
      const period = { date:span.date, phase:span.phase, from:iso(from), until:iso(to), minutes:to-from, checked:0, failed:0, flagged:0 }
      checkBoundary(item, period, from, rows, i)
      // Start a new gap cursor at each session. Intersecting the last five
      // all-day gaps would lose earlier outages and could merge lunch breaks.
      const trading = span.phase === 'open'
      let next = from
      while (i < rows.length && rows[i].m < to) {
        const r = rows[i++]
        if (r.m < from) continue
        period.failed += r.failed
        period.flagged += r.flagged
        if (r.first === null) continue
        period.checked++
        if (trading) { gap(item, next, r.m); next = r.m + 1 }
      }
      if (trading) gap(item, next, to)
      item.periods.push(period)
      // Reports omit individual spans. Keep one total per observed phase,
      // not a synthetic zero for a phase that has not started or a holiday.
      const phase = item.phases[span.phase] ??= {minutes:0,checked:0,missing:0,failed:0,flagged:0}
      phase.minutes += period.minutes
      phase.checked += period.checked
      phase.missing += period.minutes - period.checked
      phase.failed += period.failed
      phase.flagged += period.flagged
    }
    const open = item.phases.open
    if (open) {
      item.open = open.minutes
      item.checked = open.checked
      item.failed = open.failed
      item.flagged = open.flagged
    }
    item.missing = item.open - item.checked
    summary.markets.push(item)
  }
  return summary
}

const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const watchKey = (mode, source, testClock, allowed, holidays) =>
  sha(['watch-v1',mode,source,testClock,allowed,holidays,SESSIONS])

function readRows(db, id, start, end) {
  const rows = db.prepare('SELECT m,first,last,stamp,failed,flagged FROM minutes WHERE scope=? AND m>=? AND m<? ORDER BY m').all(id,start,end)
  // CHECK constraints apply on write, not when reading existing records.
  if (rows.some((r,i) => !Number.isSafeInteger(r.m) || !Number.isSafeInteger(r.stamp) || minute(r.stamp) !== r.m ||
    (i > 0 && rows[i-1].m >= r.m) || ![0,1].includes(r.failed) || ![0,1].includes(r.flagged) ||
    (r.first === null ? r.last !== null || !r.failed || r.flagged :
      !Number.isSafeInteger(r.first) || minute(r.first) !== r.m || !Number.isSafeInteger(r.last) || r.last < r.first || r.last > r.stamp))) {
    throw new Error('invalid minutes')
  }
  return rows
}

// Offline verification of a fixed prefix, not a replacement for read(). No
// claim about the current supervisor or a live broker can be made from this.
export function paperWatchReceipt(db, source, until, now) {
  const end = minute(until), today = midnight(end-1), week = monday(end-1)
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(until) || until > now || until % MIN) throw new Error('截止时间无效')
  if (week < monday(minute(now))-WEEK) throw new Error('已超出保留范围')
  const allowed = ['HK','US'], id = watchKey('paper',source,false,allowed,{})
  const rows = readRows(db,id,week-WEEK,end)
  const current = rows.filter(r => r.m >= week)
  if (!current.length) throw new Error('本周无匹配检查记录')
  // Only this timestamp participates in recovery detection. Earlier rows
  // may later be pruned; that must not alter an otherwise identical receipt.
  const anchor = rows.findLast(r => r.m < week && r.last !== null)?.last ?? null
  const calendar = allowed.map(market => [market,windows(market,week,end,{})])
  const receipt = { schema:1, mode:'paper', timeZone:'Asia/Shanghai', unit:'completed-minute',
    dayRowsSha256:sha(current.filter(r => r.m >= today)),
    day:summarize(today,end,calendar,rows), week:summarize(week,end,calendar,rows) }
  return {...receipt,sha256:sha([id,anchor,current,receipt])}
}

export function createWatchHistory({ file, markets, holidays, identity, testClock = false }) {
  const allowed = [...new Set(markets.map(normalizeMarket).filter(Boolean))].sort()
  const key = mode => {
    const source = identity(mode)
    if (!source || !allowed.length) throw new Error('missing scope')
    return watchKey(mode,source,testClock,allowed,holidays)
  }
  let db, cached, active, closed = false, retainedFrom
  function open() {
    if (db) return
    mkdirSync(dirname(file), { recursive:true })
    const store = new DatabaseSync(file)
    try {
      store.exec(`PRAGMA trusted_schema=OFF;
        CREATE TABLE IF NOT EXISTS minutes (
          scope TEXT NOT NULL, m INTEGER NOT NULL, stamp INTEGER NOT NULL,
          first INTEGER, last INTEGER, failed INTEGER NOT NULL, flagged INTEGER NOT NULL,
          PRIMARY KEY(scope,m), CHECK(stamp >= m*60000 AND stamp < (m+1)*60000),
          CHECK((first IS NULL AND last IS NULL AND failed=1 AND flagged=0) OR
            (first IS NOT NULL AND last IS NOT NULL AND first >= m*60000 AND first <= last AND last <= stamp)),
          CHECK(failed IN (0,1) AND flagged IN (0,1))
        ) STRICT, WITHOUT ROWID;`)
      db = store
    } catch (err) { store.close(); throw err }
  }
  const latest = id => db.prepare('SELECT stamp FROM minutes WHERE scope=? ORDER BY m DESC LIMIT 1').get(id)?.stamp
  function tick({ mode, at, unavailable, unknown, overdue, invalid }) {
    active = null
    if (closed || !supported(mode) || !Number.isSafeInteger(at)) return
    try {
      const id = key(mode), m = minute(at), success = unavailable ? null : at
      const flagged = Number(!unavailable && Boolean(unknown || overdue || invalid))
      open()
      db.exec('BEGIN IMMEDIATE')
      try {
        if (latest(id) > at) throw new Error('clock reversed')
        const cutoff = monday(m) - WEEK
        // Retain just the preceding week's final successful minute per scope.
        // Sunday 23:59 alone may have no sample or only a failed read.
        if (cutoff !== retainedFrom) db.prepare(`WITH anchors AS MATERIALIZED (
          SELECT scope, max(m) AS m FROM minutes
          WHERE m >= ? AND m < ? AND last IS NOT NULL GROUP BY scope
        ) DELETE FROM minutes WHERE m < ? AND (scope,m) NOT IN (SELECT scope,m FROM anchors)`)
          .run(cutoff-WEEK,cutoff,cutoff)
        db.prepare(`INSERT INTO minutes VALUES(?,?,?,?,?,?,?) ON CONFLICT(scope,m) DO UPDATE SET
          stamp=excluded.stamp, first=coalesce(first,excluded.first), last=coalesce(excluded.last,last),
          failed=max(failed,excluded.failed), flagged=max(flagged,excluded.flagged)`)
          .run(id,m,at,success,success,Number(Boolean(unavailable)),flagged)
        db.exec('COMMIT')
        if (cached && m < cached.end) cached = null
        retainedFrom = cutoff
        active = id
      } catch (err) { db.exec('ROLLBACK'); throw err }
    } catch { cached = null } // Storage failure cannot stop the supervisor or authorize anything.
  }
  function read(mode, at, period = 'current') {
    const unavailable = { available:false }
    if (closed || !supported(mode) || !active || !Number.isSafeInteger(at)) return unavailable
    if (period !== 'current' && (mode !== 'paper' || period !== 'previous')) return unavailable
    try {
      const id = key(mode), end = minute(at), week = monday(end), prior = week - WEEK
      const stamp = latest(id)
      if (id !== active || !Number.isSafeInteger(stamp) || stamp > at) return unavailable
      const version = db.prepare('PRAGMA data_version').get().data_version
      if (cached?.id === id && cached.end === end && cached.version === version) return cached[period]
      const rows = readRows(db,id,prior-WEEK,end)
      const calendar = allowed.map(market => [market, windows(market,prior,end,holidays)])
      const shared = { available:true, mode, timeZone:'Asia/Shanghai', unit:'completed-minute',
        previousWeek:summarize(prior,week,calendar,rows) }
      const today = midnight(end)
      cached = { id, end, version,
        current:{...shared,day:summarize(today,end,calendar,rows),week:summarize(week,end,calendar,rows)},
        previous:mode === 'paper' ? {...shared,previousDay:summarize(today-DAY,today,calendar,rows)} : unavailable }
      return cached[period]
    } catch { return unavailable }
  }
  return { tick, read, close() { closed = true; cached = null; db?.close(); db = null } }
}

const beijing = stamp => new Date(Date.parse(stamp) + 480 * MIN).toISOString().slice(0,16).replace('T',' ')
const longest = span => span ? `；最长缺口 ${span.minutes} 分钟（${beijing(span.from)} 至 ${beijing(span.until)}，北京时间）` : ''
const boundaryLabels = { open:'开盘', break:'午休', resume:'复市', close:'收盘' }
function describeEdge(x, label) {
  const reason = [({before:'前一分钟未核实',after:'后一分钟未核实',both:'前后两分钟未核实'})[x.missing],
    x.intervalMs != null ? `相隔 ${x.intervalMs / 1000} 秒` : null, x.failed && '读取失败', x.flagged && '订单异常'].filter(Boolean)
  return `${label}：${beijing(x.at)}（北京时间）${boundaryLabels[x.kind]}，${reason.join('、')}。`
}
function describeBoundaries(b) {
  if (!b?.total) return ''
  return ` 切换前后均有检查 ${b.paired}/${b.total} 次，其中相隔超过 60 秒 ${b.delayed} 次。` +
    (b.lastIssue ? describeEdge(b.lastIssue,'最近需核对') : '') +
    (b.lastIssue?.at === b.last.at ? '' : describeEdge(b.last,'最近切换'))
}
const phaseLabels = { pre:'盘前', break:'午休', post:'盘后', closed:'休市' }
function describeOtherPhases(phases) {
  const parts = []
  for (const [key,label] of Object.entries(phaseLabels)) {
    const x = phases?.[key]
    if (!x) continue
    const issues = [x.failed && `读取失败 ${x.failed}`, x.flagged && `订单异常 ${x.flagged}`].filter(Boolean)
    parts.push(`${label} ${x.checked}/${x.minutes}` + (issues.length ? `（${issues.join('，')}）` : ''))
  }
  return parts.length ? ` 其他时段检查（分钟）：${parts.join('，')}。` : ''
}
export function describeCoverage(part) {
  if (!part) return '检查历史不可用，不能判断覆盖情况。'
  const markets = part.markets.map(x => `${x.market} ` + (x.open ?
    `盘中检查 ${x.checked}/${x.open} 分钟，未核实 ${x.missing} 分钟（${x.gapCount} 段），读取失败 ${x.failed}，出现异常 ${x.flagged}${longest(x.longestGap)}。` : '暂无已结束的盘中分钟。') + describeBoundaries(x.boundaries) + describeOtherPhases(x.phases))
  return [...markets, `订单记录检查（已结束的自然分钟，含休市）：有记录 ${part.checked}/${part.elapsed}，未核实 ${part.missing}，读取失败 ${part.failed}，出现异常 ${part.flagged}${longest(part.longestGap)}。`,
    `超过 60 秒后恢复 ${part.interruptions} 次；有采样不代表持续正常，缺记录不代表漏单。`].join('\n')
}
