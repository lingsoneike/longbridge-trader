// Passive observations. Only the supervisor heartbeat can append a minute
// to the optional history. No timers, account requests, prices or order writes.
import { normalizeMarket, sessionState } from './market.js'
import { describeCoverage } from './watch-history.js'
import { journalScope } from './paper-journal-scope.js'
import { duplicatePaperIds, paperOrderProblem } from './paper-order-review.js'

const GAP = 60_000
const RETAIN = 32
function inspect({mode, paperRef}, read, now) {
  if (mode === 'broker-paper') {
    if (typeof paperRef !== 'string' || !/^[a-f0-9]{64}$/.test(paperRef)) throw new Error('missing journal scope')
    const journal = read.brokerJournal()
    if (!Array.isArray(journal)) throw new Error('no journal')
    const {rows, unverified} = journalScope(journal, mode, paperRef)
    // The workbench uses unknown as the total requiring operator attention.
    // Never report a foreign acceptance as a pending order in this session.
    return { source:'intent-journal', pending:rows.filter(x => x.state === 'accepted' && x.orderId).length,
      unverifiedPaperOrders:unverified,
      unknown:unverified + rows.filter(x => !['rejected','filled','settled'].includes(x.state) && (x.state !== 'accepted' || !x.orderId)).length }
  }
  const ledger = read.localLedger()
  if (!ledger?.state || ledger.loadProblem || ledger.recovered || !Array.isArray(ledger.state.orders)) throw new Error('no ledger')
  let pending = 0, overdue = 0, invalid = 0
  const duplicates = duplicatePaperIds(ledger.state.orders)
  for (const order of ledger.state.orders) {
    if (order?.book === 'shadow') continue
    if (paperOrderProblem(order, duplicates)) { invalid++; continue }
    if (order.status !== 'New') continue
    if (!Number.isFinite(order.quantity) || order.quantity <= 0) { invalid++; continue }
    pending++
    if (!Number.isFinite(order.expiresAt) || order.expiresAt <= 0) invalid++
    else if (order.expiresAt <= now) overdue++
  }
  return { source:'local-ledger', pending, overdue, invalid }
}

export function createSimulationWatch({ scope, markets, holidays, now, history, ...read }) {
  const allowed = [...new Set(markets.map(normalizeMarket).filter(Boolean))]
  let last, epoch, ref, transitions = [], gapAt = null
  function reset() { last = undefined; ref = undefined; transitions = []; gapAt = null }
  const identity = current => current.mode === 'broker-paper' ? current.paperRef : current.localRef
  const matches = current => last?.mode === current.mode && epoch === current.epoch &&
    identity(current) === ref
  function invalidateLocal() {
    if (last?.mode !== 'paper') return
    // No new timestamp, no write, and no revival until the next heartbeat.
    last = {mode:last.mode, at:last.at, sessions:[], unavailable:true}
    transitions = []
  }
  function tick() {
    const current = scope()
    if (!['paper','broker-paper'].includes(current.mode)) { reset(); return }
    const at = now()
    const {mode} = current
    if (!matches(current)) reset()
    epoch = current.epoch
    ref = identity(current)
    const interrupted = last && (at < last.at || at - last.at > GAP)
    if (interrupted) {
      if (at < last.at) transitions = []
      gapAt = at
    }
    try {
      const sessions = allowed.map(market => {
        const { date, time, session } = sessionState(market, at, { holidays })
        return {market, date, time, phase:session}
      })
      const summary = inspect(current, read, at)
      for (const row of sessions) {
        const prev = last?.sessions.find(x => x.market === row.market)
        if (prev?.date === row.date && prev.phase === row.phase && !interrupted && !last?.unavailable) continue
        transitions.push({at, ...row, ...summary})
      }
      transitions = transitions.slice(-RETAIN)
      last = {mode, at, sessions, ...summary}
    } catch {
      last = {mode, at, sessions:[], unavailable:true}
    }
    history?.tick(last)
    return !last.unavailable
  }
  function snapshot() {
    const current = scope()
    if (!last || !matches(current)) return null
    const at = now(), age = at - last.at
    return { ...last, stale:age < 0 || age > GAP, gapAt, transitions:[...transitions],
      ...(history ? {coverage:history.read(current.mode,at)} : {}) }
  }
  return { tick, snapshot, reset, invalidateLocal }
}

export function describeSimulationWatch(data) {
  const coverage = data?.coverage ? '\n本周 · ' + describeCoverage(data.coverage.week) : ''
  if (!data || data.unavailable || data.stale) return '只读检查暂不可用或已过期，不能判断订单状态，请刷新并核对账户。' + coverage
  const phases = { pre:'盘前', open:'盘中', break:'午休', post:'盘后', closed:'休市', unknown:'时段未知' }
  const lines = ['只读检查 · ' + new Date(data.at).toISOString() + ' · 仅按配置日历，不读取行情或提交交易。']
  for (const row of data.sessions) lines.push(`${row.market} ${row.date} ${row.time}（当地）${phases[row.phase]}`)
  if (data.source === 'intent-journal') {
    lines.push(`仅插件记录，不代表长桥模拟账户全量订单。待跟踪 ${data.pending}，结果待核对 ${data.unknown}。`)
    if (data.unverifiedPaperOrders) lines.push(`其中 ${data.unverifiedPaperOrders} 笔无法确认属于当前模拟凭证，请核对原账户流水。`)
    if (data.unknown) lines.push('请先核对订单，不要重复提交。')
  } else {
    lines.push(`已识别本地模拟挂单 ${data.pending}，其中超时未更新 ${data.overdue}，记录异常 ${data.invalid}。`)
    if (data.invalid) lines.push('有订单记录无法核对，不能确认挂单总数。请先核对本地账本，不要重复提交。')
  }
  if (data.gapAt !== null) lines.push('本次运行有检查间断，未补造遗漏时段。')
  return lines.join('\n') + coverage
}
