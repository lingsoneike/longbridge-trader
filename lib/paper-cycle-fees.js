// Read-only cycle-fee review for local paper snapshots. Trade-week fees and
// closed-cycle fees are independent observations: opening + traded must equal
// closed + closing; a residual is reported, never used to invent a missing item.
import { managedPaperShape } from './paper.js'
import { paperEvaluation, paperCycleTrace } from './paper-evaluation.js'
import { reconcilePaperWeek, weekBounds } from './paper-week-reconcile.js'

const DAY = 86_400_000
const UTC8 = 8 * 3_600_000
const EPSILON = 1e-6
const ORDER = ['HKD', 'USD', 'CNH']

const localIso = ms => new Date(ms + UTC8).toISOString().slice(0, 19) + '+08:00'
const dateKey = ms => new Date(ms + UTC8).toISOString().slice(0, 10)
const mondayDay = at => {
  const day = Math.floor((at + UTC8) / DAY)
  return day - ((new Date(day * DAY).getUTCDay() + 6) % 7)
}
const sortCurrencies = list => [...new Set(list)].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b))

const REASONS = {
  LEDGER: 'ledger', ADJUSTMENT: 'adjustment', DIVERGED: 'diverged', MIXED: 'mixed',
  PARTIAL: 'partial', REPLAY: 'replay', EMPTY: 'empty',
}
const REASON_TEXT = {
  ledger: '账本形状、时间或恢复状态无法核对',
  adjustment: '存在分红、拆股等账本调整',
  diverged: '文件快照与当前账本不一致',
  mixed: '混有其他账本或账户的记录',
  partial: '部分成交缺少逐笔时间',
  replay: '持仓、时间、费用或现金无法与流水核对',
  empty: '尚无可以计入的已成交记录',
  'initial-cash': '缺少可信的初始资金快照',
  'snapshot-file': '不接受带文件对象的快照，不能访问磁盘',
  'ledger-start': '账本在本周开始之后才建立，周初状态不可核实',
  'week-incomplete': '日周核对资料不足',
  'week-different': '日周核对存在差异',
  'fee-mismatch': '周初未结束费用加本周成交费用，与周内结束费用加周末未结束费用不符',
  'evaluation-mismatch': '与原评价按周一对齐的回合统计不一致',
  'fees-unavailable': '费用或损益不是有限数，无法核实',
  time: '读取时间无效',
  'order-execution': '有订单状态或成交量无法核对，相关订单已排除；合计不完整',
  'coverage-unknown': '账本起始时间未覆盖或无法确认覆盖整个周期，仅统计留存记录',
  'duplicate-group': '报表分组出现重复，无法唯一确认',
  'missing-group': '有成交或计划缺少对应报表分组',
  'invalid-count': '报表计数为非法值',
  'amount-missing': '成交额、费用或已实现损益存在缺项',
  'ledger-unavailable': '账本缺失、异常恢复或记录不完整',
  'attribution-unverified': '管线损益归属无法核对',
  'order-id': '订单号缺失或重复',
  'order-book': '账本类型无法核对',
  'record-invalid': '账本中有无法识别的记录',
  'fill-day-time': '分日成交时间与整单无法核对',
  'time-invalid': '成交时间缺失或无效',
  'cross-period': '部分成交可能跨期，缺少逐笔时间',
  'future-fill': '分批成交含未来时间',
  'type-unknown': '账本类型、币种或成交字段无法确认',
  'fill-day-conflict': '分日成交记录与整单无法核对',
}
const STATUS_TEXT = {
  verified: '已核实（费用勾稽相符）',
  empty: '完整为空（无可计入活动）',
  incomplete: '资料不足（不提供费用结论）',
  different: '存在差异（不给已核实损益）',
}

const reasonOf = code => REASONS[code] ?? 'ledger'
const failed = (currency, status, reason) => ({ currency, status, reason })
const ok = (a, b) => a === b || (Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < EPSILON)
const WEEK_REASONS = [
  'coverage-unknown', 'order-execution', 'duplicate-group', 'missing-group',
  'invalid-count', 'amount-missing', 'ledger-unavailable', 'attribution-unverified',
  'order-id', 'order-book', 'record-invalid', 'fill-day-time', 'time-invalid',
  'cross-period', 'future-fill', 'type-unknown', 'fill-day-conflict',
]
const weekIncompleteReason = reasons => {
  const list = Array.isArray(reasons) ? reasons : []
  return WEEK_REASONS.find(code => list.includes(code)) ?? 'week-incomplete'
}

function feesAt(positions, boundary) {
  let last = null
  for (const snapshot of positions) {
    if (snapshot.at < boundary) last = snapshot
    else break
  }
  if (!last || last.flat) return 0
  return last.fees
}

function lastBefore(positions, boundary) {
  let last = null
  for (const snapshot of positions) {
    if (snapshot.at < boundary) last = snapshot
    else break
  }
  return last
}

function currenciesFromState(state) {
  const orders = Array.isArray(state?.orders) ? state.orders : []
  return sortCurrencies(orders.map(order => order?.currency).filter(currency => ORDER.includes(currency)))
}

function statusOf(rows) {
  if (rows.some(row => row.status === 'incomplete')) return 'incomplete'
  if (rows.some(row => row.status === 'different')) return 'different'
  if (rows.some(row => row.status === 'verified')) return 'verified'
  return 'empty'
}

function display(value) {
  if (!Number.isFinite(value)) return '未提供'
  return String(Math.round(value * 1e6) / 1e6)
}

/** Chinese summary for the whitelist result. Never includes ledger rows,
 * order identifiers, plan names, paths or free-form errors. */
export function describePaperCycleFees(data) {
  const lines = []
  if (data.start && data.until) lines.push(`本地模拟交易回合费用复盘｜${data.start} 至 ${data.until}（北京时间，不含结束时刻）。`)
  else lines.push('本地模拟交易回合费用复盘：读取时间无效，未核实。')
  lines.push(`结论：${STATUS_TEXT[data.status] ?? '资料不足'}。成交周费用按成交发生时间归属；回合费用按该币种全部持仓回到空仓的结束时间归属，两者口径不同，不能直接比较。`)
  for (const row of data.byCurrency ?? []) {
    if (row.status === 'verified') {
      if (row.closed === 0) {
        lines.push(`${row.currency}：已核实。周初未结束回合费用 ${display(row.openingFees)}，本周成交费用 ${display(row.tradedFees)}，周内无回合结束（结束回合费用、扣费前后损益和由盈转亏数不提供），周末未结束费用 ${display(row.closingFees)}；费用核对 ${display(row.openingFees)} + ${display(row.tradedFees)} = 0 + ${display(row.closingFees)}（无结束回合时仅采用加总恒等元 0，空周不代表零收益）。`)
      } else {
        lines.push(`${row.currency}：已核实。周初未结束回合费用 ${display(row.openingFees)}，本周成交费用 ${display(row.tradedFees)}，周内结束 ${row.closed} 轮回合费用 ${display(row.closedFees)}，周末未结束费用 ${display(row.closingFees)}；费用核对 ${display(row.openingFees)} + ${display(row.tradedFees)} = ${display(row.closedFees)} + ${display(row.closingFees)}。结束回合扣费前损益 ${display(row.beforeFees)}，扣费后损益 ${display(row.netPnl)}，扣费导致由盈转亏 ${row.feeReversals} 轮。`)
      }
    } else {
      const label = row.status === 'empty' ? '完整为空' : row.status === 'different' ? '存在差异' : '资料不足'
      lines.push(`${row.currency}：${label}（固定原因：${REASON_TEXT[row.reason] ?? row.reason}）。不提供已核实的费用或损益数字。`)
    }
  }
  if (!data.byCurrency?.length) lines.push('未形成可按币种核实的费用结论。')
  lines.push('仅依据无文件本地模拟快照与统一日周口径的内部复核，不构成收益率、券商对账或实盘能力证明。')
  return lines.join('\n')
}

/** D2 pure read-only entry. Rejects file-backed/recovered snapshots without any
 * disk access; evaluation is taken per currency, never from one aggregate flag. */
export function reviewPaperCycleFees(paper, { now = Date.now() } = {}) {
  const ms = now instanceof Date ? now.getTime() : now
  let bounds = null
  if (Number.isSafeInteger(ms) && ms >= 0 && Number.isFinite(new Date(ms + UTC8).getTime())) {
    try { bounds = weekBounds(ms) } catch { bounds = null }
  }
  const base = bounds ? {
    start: localIso(bounds.start), until: localIso(bounds.end), asOf: new Date(ms).toISOString(),
  } : { start: null, until: null, asOf: null }
  const finish = (status, byCurrency) => {
    const result = { ...base, status, byCurrency }
    result.summary = describePaperCycleFees(result)
    return result
  }
  if (!bounds) return finish('incomplete', [])

  const failCurrencies = (reason, status = 'incomplete', list = null) => {
    const currencies = list ?? currenciesFromState(paper?.state)
    return currencies.length ? currencies.map(currency => failed(currency, status, reason)) : []
  }
  if (!paper || typeof paper !== 'object') return finish('incomplete', [])
  if ('file' in paper) return finish('incomplete', failCurrencies('snapshot-file'))
  if (paper.loadProblem || paper.recovered) return finish('incomplete', failCurrencies('ledger'))
  const state = paper.state
  if (!managedPaperShape(state) || state.version !== 3) return finish('incomplete', failCurrencies('ledger'))
  const stateCash = state.cash && typeof state.cash === 'object' && !Array.isArray(state.cash) ? state.cash : {}
  if (!paper.initialCash || typeof paper.initialCash !== 'object' || Array.isArray(paper.initialCash)) {
    const known = sortCurrencies([...Object.keys(stateCash), ...currenciesFromState(state)]
      .filter(currency => ORDER.includes(currency)))
    return finish('incomplete', failCurrencies('initial-cash', 'incomplete', known))
  }

  const fundingKeys = [...Object.keys(paper.initialCash), ...Object.keys(stateCash)]
  const unknownFunding = fundingKeys.some(currency => !ORDER.includes(currency))
  const fundingCurrencies = sortCurrencies(fundingKeys.filter(currency => ORDER.includes(currency)))
  const evaluation = paperEvaluation(paper, { now: ms })
  const week = reconcilePaperWeek(paper, { now: ms })
  const evaluationRows = Array.isArray(evaluation.byCurrency) ? evaluation.byCurrency : []
  const evalRows = new Map(evaluationRows.map(row => [row.currency, row]))
  const orderCurrencies = currenciesFromState(state)
  const ledgerCurrencies = sortCurrencies([...evalRows.keys(), ...orderCurrencies, ...fundingCurrencies])
  const hasOrders = currency => orderCurrencies.includes(currency)
  const seedBad = currency => !(Object.hasOwn(paper.initialCash, currency) &&
    Number.isFinite(paper.initialCash[currency]) && paper.initialCash[currency] > 0)
  const enforce = (status, rows) => {
    if (!unknownFunding) return finish(status, rows)
    const safe = rows.map(row => row.status === 'verified'
      ? failed(row.currency, 'incomplete', 'type-unknown') : row)
    return finish('incomplete', safe)
  }
  const idleFailure = currency => {
    const current = Object.hasOwn(stateCash, currency) ? stateCash[currency] : NaN
    if (!Number.isFinite(current)) return failed(currency, 'incomplete', 'replay')
    if (Math.abs(current - paper.initialCash[currency]) > 0.00001) {
      return failed(currency, 'incomplete', 'replay')
    }
    return null
  }
  const idleRows = currencies => {
    const rows = []
    for (const currency of currencies) {
      if (seedBad(currency)) {
        rows.push(failed(currency, 'incomplete', 'initial-cash'))
        continue
      }
      const failure = idleFailure(currency)
      if (failure) rows.push(failure)
    }
    return rows
  }
  if (evaluation.code) {
    if (evaluation.code === 'EMPTY') {
      const rows = idleRows(fundingCurrencies.filter(currency => !hasOrders(currency)))
      const weekStatus = week.ledger.status === 'empty' ? 'empty'
        : week.ledger.status === 'incomplete' ? 'incomplete' : 'different'
      return enforce(rows.length ? statusOf(rows) : weekStatus, rows)
    }
    const reason = reasonOf(evaluation.code)
    const known = sortCurrencies([...orderCurrencies, ...fundingCurrencies])
    return enforce('incomplete', failCurrencies(reason, 'incomplete', known))
  }
  const weekStatus = week.ledger.status
  if (weekStatus === 'incomplete' || weekStatus === 'different') {
    const weekReason = weekStatus === 'incomplete' ? weekIncompleteReason(week.ledger.reasons) : 'week-different'
    const rows = []
    for (const currency of ledgerCurrencies) {
      if (seedBad(currency)) {
        rows.push(failed(currency, 'incomplete', 'initial-cash'))
        continue
      }
      if (!hasOrders(currency)) {
        const failure = idleFailure(currency)
        if (failure) rows.push(failure)
        continue
      }
      if (weekStatus === 'incomplete') {
        rows.push(failed(currency, 'incomplete', weekReason))
        continue
      }
      const row = evalRows.get(currency)
      if (row && !row.available && row.code !== 'EMPTY') {
        rows.push(failed(currency, 'incomplete', reasonOf(row.code)))
        continue
      }
      rows.push(failed(currency, 'different', 'week-different'))
    }
    const status = rows.some(row => row.status === 'incomplete') ? 'incomplete'
      : rows.some(row => row.status === 'different') ? 'different' : weekStatus
    return enforce(status, rows)
  }

  const trace = paperCycleTrace(paper, { now: ms })
  const traceRows = new Map((trace.byCurrency ?? []).map(row => [row.currency, row]))
  const weekRows = new Map((week.ledger.week?.byCurrency ?? []).map(row => [row.currency, row]))
  const dayRows = (week.ledger.days ?? []).flatMap(day => Array.isArray(day.byCurrency) ? day.byCurrency : [])
  const rows = []
  for (const currency of ledgerCurrencies) {
    if (seedBad(currency)) {
      rows.push(failed(currency, 'incomplete', 'initial-cash'))
      continue
    }
    if (!hasOrders(currency)) {
      const failure = idleFailure(currency)
      if (failure) rows.push(failure)
      continue
    }
    const row = evalRows.get(currency)
    if (!row) {
      rows.push(failed(currency, 'incomplete', 'replay'))
      continue
    }
    if (!row.available) {
      if (row.code === 'EMPTY') continue
      rows.push(failed(row.currency, 'incomplete', reasonOf(row.code)))
      continue
    }
    const traceRow = traceRows.get(row.currency)
    if (!traceRow || !traceRow.available) {
      rows.push(failed(row.currency, 'incomplete', reasonOf(traceRow?.code ?? 'REPLAY')))
      continue
    }
    const weekRow = weekRows.get(row.currency)
    let tradedFees = 0
    if (weekRow) {
      if (!Number.isFinite(weekRow.fees)) {
        rows.push(failed(row.currency, 'incomplete', 'fees-unavailable'))
        continue
      }
      tradedFees = weekRow.fees
    }
    const observation = traceRow.trace
    const snapshots = Array.isArray(observation.positions) ? observation.positions : []
    const inWeek = snapshots.some(snapshot => snapshot.at >= bounds.start && snapshot.at < bounds.end)
    const beforeStart = lastBefore(snapshots, bounds.start)
    const beforeEnd = lastBefore(snapshots, bounds.end)
    const heldAtStart = Boolean(beforeStart && !beforeStart.flat)
    const heldAtEnd = Boolean(beforeEnd && !beforeEnd.flat)
    const hasFillEvidence = weekRows.has(row.currency)
      || dayRows.some(evidence => evidence?.currency === row.currency)
    // The timestamp facts and the day/week report must agree on whether
    // there were fills in the target week. Contradictory evidence is not
    // silently treated as an idle week.
    if (inWeek !== hasFillEvidence) {
      rows.push(failed(row.currency, 'different', 'evaluation-mismatch'))
      continue
    }
    const openingFees = feesAt(observation.positions, bounds.start)
    const closingFees = feesAt(observation.positions, bounds.end)
    const closedCycles = observation.cycles.filter(cycle => cycle.closed >= bounds.start && cycle.closed < bounds.end)
    const closed = closedCycles.length
    const values = [openingFees, closingFees, tradedFees, ...closedCycles.flatMap(cycle => [cycle.fees, cycle.gross, cycle.netPnl])]
    if (!values.every(Number.isFinite)) {
      rows.push(failed(row.currency, 'incomplete', 'fees-unavailable'))
      continue
    }
    const closedFees = closed ? closedCycles.reduce((total, cycle) => total + cycle.fees, 0) : null
    const beforeFees = closed ? closedCycles.reduce((total, cycle) => total + cycle.gross, 0) : null
    const netPnl = closed ? closedCycles.reduce((total, cycle) => total + cycle.netPnl, 0) : null
    const feeReversals = closed
      ? closedCycles.filter(cycle => cycle.gross > 1e-8 && cycle.netPnl < -1e-8).length : null
    if (closed && ![closedFees, beforeFees, netPnl].every(Number.isFinite)) {
      rows.push(failed(row.currency, 'incomplete', 'fees-unavailable'))
      continue
    }
    const entry = row.review?.weeks?.find(week => week.monday === dateKey(bounds.start))
    if (!entry) {
      rows.push(failed(row.currency, 'incomplete', 'evaluation-mismatch'))
      continue
    }
    if (entry.ledgerStart !== 'by-start') {
      rows.push(failed(row.currency, 'incomplete', 'ledger-start'))
      continue
    }
    const carried = closedCycles.filter(cycle => mondayDay(cycle.opened) !== mondayDay(cycle.closed)).length
    if (entry.closed !== closed || entry.carried !== carried || !ok(entry.fees, closedFees) ||
        !ok(entry.beforeFees, beforeFees) || !ok(entry.netPnl, netPnl)) {
      rows.push(failed(row.currency, 'different', 'evaluation-mismatch'))
      continue
    }
    const left = openingFees + tradedFees
    const right = (closed ? closedFees : 0) + closingFees
    if (!Number.isFinite(left) || !Number.isFinite(right)) {
      rows.push(failed(row.currency, 'incomplete', 'fees-unavailable'))
      continue
    }
    if (Math.abs(left - right) >= EPSILON) {
      rows.push(failed(row.currency, 'different', 'fee-mismatch'))
      continue
    }
    // Only after the full replay, closed-cycle facts and fee equation agree
    // may a really quiet currency be omitted. Any in-week fill or position
    // held across either boundary is activity even when every fee is zero.
    if (!inWeek && !heldAtStart && !heldAtEnd && !hasFillEvidence) continue
    rows.push({
      currency: row.currency, status: 'verified', openingFees, tradedFees, closingFees,
      closed, closedFees, beforeFees, netPnl, feeReversals,
    })
  }
  return enforce(statusOf(rows), rows)
}
