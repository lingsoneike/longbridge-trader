// Passive, process-local observations. No timers, account access, price fetches,
// order actions or writes. The existing supervisor supplies the heartbeat.
import { normalizeMarket, sessionState } from './market.js'

const GAP = 60_000
const RETAIN = 32
function inspect(mode, read, now) {
  if (mode === 'broker-paper') {
    const journal = read.brokerJournal()
    if (!Array.isArray(journal)) throw new Error('no journal')
    const rows = journal.filter(x => x?.venue === 'broker-paper')
    return { source:'intent-journal', pending:rows.filter(x => x.state === 'accepted' && x.orderId).length,
      unknown:rows.filter(x => !['rejected','filled','settled'].includes(x.state) && (x.state !== 'accepted' || !x.orderId)).length }
  }
  const ledger = read.localLedger()
  if (!ledger?.state || ledger.loadProblem || ledger.recovered || !Array.isArray(ledger.state.orders)) throw new Error('no ledger')
  let pending = 0, overdue = 0, invalid = 0
  for (const order of ledger.state.orders) {
    if (order?.book === 'shadow') continue
    if (order?.book !== 'paper' || (order.mode != null && order.mode !== 'paper')) { invalid++; continue }
    if (order.status !== 'New') continue
    pending++
    if (!Number.isFinite(order.expiresAt) || order.expiresAt <= 0) invalid++
    else if (order.expiresAt <= now) overdue++
  }
  return { source:'local-ledger', pending, overdue, invalid }
}

export function createSimulationWatch({ scope, markets, holidays, now, ...read }) {
  const allowed = [...new Set(markets.map(normalizeMarket).filter(Boolean))]
  let last, epoch, transitions = [], gapAt = null
  function reset() { last = undefined; transitions = []; gapAt = null }
  function tick() {
    const current = scope()
    if (!['paper','broker-paper'].includes(current.mode)) { reset(); return }
    const at = now()
    const {mode} = current
    if (current.epoch !== epoch || last?.mode !== mode) reset()
    epoch = current.epoch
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
      const summary = inspect(mode, read, at)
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
  }
  function snapshot() {
    const current = scope()
    if (!last || epoch !== current.epoch || last.mode !== current.mode) return null
    const age = now() - last.at
    return { ...last, stale:age < 0 || age > GAP, gapAt, transitions:[...transitions] }
  }
  return { tick, snapshot, reset }
}

export function describeSimulationWatch(data) {
  if (!data || data.unavailable || data.stale) return '只读检查暂不可用或已过期，不能判断订单状态，请刷新并核对账户。'
  const phases = { pre:'盘前', open:'盘中', break:'午休', post:'盘后', closed:'休市', unknown:'时段未知' }
  const lines = ['只读检查 · ' + new Date(data.at).toISOString() + ' · 仅按配置日历，不读取行情或提交交易。']
  for (const row of data.sessions) lines.push(`${row.market} ${row.date} ${row.time}（当地）${phases[row.phase]}`)
  if (data.source === 'intent-journal') {
    lines.push(`仅插件记录，不代表长桥模拟账户全量订单。待跟踪 ${data.pending}，结果待核对 ${data.unknown}。`)
    if (data.unknown) lines.push('请先核对订单，不要重复提交。')
  } else {
    lines.push(`本地模拟挂单 ${data.pending}，其中超时未更新 ${data.overdue}，记录异常 ${data.invalid}。`)
  }
  if (data.gapAt !== null) lines.push('本次运行有检查间断，未补造遗漏时段。')
  return lines.join('\n')
}
