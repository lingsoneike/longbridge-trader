// Read-only replay. Cash is equity only when the currency book is flat.
// Never infer a mark from a cost basis, a limit, or another currency's cash.
import { currencyOf, managedPaperShape } from './paper.js'
import { validateExistingPipeline } from './team/spec.js'

const currencies = ['HKD', 'USD', 'CNH']
const day = at => Math.floor((at + 8 * 3600000) / 86400000)
const stamp = value => typeof value === 'string' && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN
const validSymbol = (symbol, currency) => typeof symbol === 'string' && /^[A-Z0-9.-]{1,20}\.(HK|US|SH|SZ)$/.test(symbol) && currencyOf(symbol) === currency
const near = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 0.00001
const blocked = code => ({ available: false, code })
const reasons = {
  LEDGER: '账本缺失、异常恢复或记录不完整', ADJUSTMENT: '存在分红或拆股等变动，暂不能重建完整路径',
  MIXED: '有其他账本或账户的记录共用资金', PARTIAL: '部分成交缺少逐笔时间',
  REPLAY: '持仓、时间、费用或现金无法与流水核对', EMPTY: '尚无可计入的成交',
}

function replay(currency, orders, paper, now) {
  const { state, initialCash } = paper
  const seed = initialCash?.[currency]
  const fills = []
  let rejected = 0
  if (!Number.isFinite(seed) || seed <= 0) return blocked('REPLAY')
  for (const row of orders) {
    if (row.book !== 'paper' || row.mode !== 'paper') return blocked('MIXED')
    if (row.partialAt != null || (row.status !== 'Filled' && row.filledQuantity > 0)) return blocked('PARTIAL')
    if (row.status !== 'Filled') {
      if (!['New','Rejected','Cancelled','Expired'].includes(row.status) || (row.filledQuantity ?? 0) !== 0 || row.filledAt != null ||
          (row.filledNotional ?? 0) !== 0 || (row.feesTotal ?? 0) !== 0) return blocked('REPLAY')
      if (row.status === 'Rejected') rejected++
      continue
    }
    const at = stamp(row.filledAt), created = stamp(row.createdAt)
    const amount = row.filledNotional ?? row.notional
    const fees = row.feesTotal ?? row.fees?.total
    const qty = row.filledQuantity
    if (!(stamp(state.createdAt) <= created && created <= at && at <= now) || !validSymbol(row.symbol, currency) ||
        !Number.isSafeInteger(qty) || qty <= 0 || qty !== row.quantity || !Number.isFinite(amount) || amount <= 0 ||
        !Number.isFinite(row.avgFillPrice) || !near(row.avgFillPrice * qty, amount) || !Number.isFinite(fees) || fees < 0 ||
        !['Buy','Sell'].includes(row.side) || ![undefined, row.side, row.side === 'Sell' ? 'OpenShort' : 'CloseShort'].includes(row.effect)) return blocked('REPLAY')
    fills.push({ at, amount, fees, qty, row })
  }
  fills.sort((a,b) => a.at - b.at)
  const inventory = new Map()
  let cash = seed, high = seed, drawdown = 0, volume = 0, totalFees = 0, cycles = 0, sameDay = 0
  let opened, lastFlat = null, flatCash = seed, cycleFees = 0, erasedByFees = 0, losses = 0
  for (let i = 0; i < fills.length; i++) {
    const { at, amount, fees, qty, row } = fills[i]
    if (opened == null) opened = at
    const held = inventory.get(row.symbol) ?? 0
    const buy = row.side === 'Buy', next = held + (buy ? qty : -qty)
    const short = row.effect === 'OpenShort' || row.effect === 'CloseShort'
    if (!Number.isSafeInteger(next) || (short ? held > 0 || next > 0 : held < 0 || next < 0)) return blocked('REPLAY')
    if (next) inventory.set(row.symbol, next)
    else inventory.delete(row.symbol)
    cash += (buy ? -amount : amount) - fees
    volume += amount
    totalFees += fees
    cycleFees += fees
    if (![cash, volume, totalFees].every(Number.isFinite)) return blocked('REPLAY')
    // Equal timestamps cannot prove an intermediate flat point.
    if (!inventory.size && fills[i+1]?.at !== at) {
      cycles++
      if (day(opened) === day(at)) sameDay++
      if (cash < flatCash - 1e-8) {
        losses++
        if (cash + cycleFees > flatCash + 1e-8) erasedByFees++
      }
      high = Math.max(high, cash)
      drawdown = Math.max(drawdown, (high - cash) / high)
      lastFlat = at
      flatCash = cash
      opened = null
      cycleFees = 0
    }
  }
  if (!near(cash, state.cash[currency])) return blocked('REPLAY')
  const open = inventory.size
  for (const [book, sign] of [[state.positions, 1], [state.shorts, -1]]) {
    for (const [symbol, pos] of Object.entries(book)) {
      if (pos.currency !== currency) continue
      if (pos.book !== 'paper' || !Number.isSafeInteger(pos.quantity) || pos.quantity <= 0 || inventory.get(symbol) !== sign * pos.quantity) return blocked('REPLAY')
      inventory.delete(symbol)
    }
  }
  if (inventory.size) return blocked('REPLAY')
  if (!fills.length) return { ...blocked('EMPTY'), rejected }
  const turnover = volume / seed, feeFraction = totalFees / seed, net = (flatCash - seed) / seed
  if (![turnover, feeFraction, net, drawdown].every(Number.isFinite)) return blocked('REPLAY')
  return {
    available: true, fills: fills.length, rejected, openSymbols: open, fees: totalFees, grossTurnoverToSeed: turnover, feeFraction,
    completedCycles: cycles, lossCycles: losses, sameDayCycles: sameDay, positiveToLossAfterFees: erasedByFees,
    lastFlatAt: lastFlat == null ? null : new Date(lastFlat).toISOString(),
    vsCashAtLastFlat: cycles ? net : null, observedFlatDrawdown: cycles ? drawdown : null,
    currentReturn: open ? null : net, markToMarketDrawdown: null,
  }
}

// A pipeline label alone is not proof of a team decision. Only count episodes
// joined to completed intents and cycles by the pilot's own ledger verifier.
// Do not export order IDs, strategy digests, prompts or credentials.
function evaluatePilots(pilots, roster, state, byCurrency, now) {
  try {
    // Pilot registrations survive deletion of a plan. Match the live roster
    // before limiting results so old registrations never crowd out new ones.
    const validId = id => typeof id === 'string' && /^PL\d{6,32}$/.test(id)
    const teams = roster()
    const current = new Map(teams.map(team => [team.id, team]))
    if (teams.length !== current.size || teams.some(team => !validId(team.id))) throw new Error('Invalid roster')
    const registered = new Set(), plans = [], excluded = []
    for (const row of pilots.list()) {
      const { pipeline, spec } = row
      if (!validId(pipeline) || registered.has(pipeline)) throw new Error('Invalid pilot ID')
      registered.add(pipeline)
      const team = current.get(pipeline)
      let code
      if (!team) code = 'NOT_ON_ROSTER'
      else if (!spec) code = 'SPEC_REMOVED'
      else {
        try { validateExistingPipeline(spec, team) }
        catch { code = 'CONFIG_MISMATCH' }
      }
      if (code) excluded.push({ pipeline, code, needsReconciliation:row.unresolved !== 0 })
      else plans.push(row)
    }
    const withoutPilot = [...current.keys()].filter(id => !registered.has(id))
    // Show unresolved orders first; within each group keep current plans
    // ahead of archived ones. Counts are always over the full record set.
    excluded.sort((a,b) => Number(b.needsReconciliation) - Number(a.needsReconciliation) ||
      Number(a.code === 'NOT_ON_ROSTER') - Number(b.code === 'NOT_ON_ROSTER'))
    const rows = plans.slice(0, 20).map(({pipeline, digest, generation, spec, unresolved}) => {
      if (spec.pipeline !== pipeline ||
          !Number.isSafeInteger(generation) || generation < 1 || generation !== spec.generation ||
          !/^[a-f0-9]{64}$/.test(digest) || digest !== spec.digest || spec.mode !== 'paper' ||
          !['HKD','USD'].includes(spec.currency)) throw new Error('Invalid pilot')
      const base = { pipeline, generation, currency:spec.currency }
      const withheld = { ...base, code:'UNVERIFIED' }
      const book = byCurrency.find(row => row.currency === spec.currency)
      if (unresolved !== 0) return { ...withheld, needsReconciliation:true }
      if (book && !book.available && book.code !== 'EMPTY') return withheld
      const report = pilots.learnReport(pipeline, state)
      if (report.pipeline !== pipeline || report.mode !== 'local-paper' || report.quality.complete !== true) return withheld
      const episodes = report.episodes.filter(e => e.digest === digest)
      if (!episodes.length) return { ...base, code:'NO_CLOSED_EPISODES' }
      if (!book?.available) return withheld
      let netPnl = 0, fees = 0, sameDay = 0, protectedExits = 0, feeReversals = 0
      for (const e of episodes) {
        if (e.pipeline !== pipeline || e.currency !== spec.currency || !Number.isSafeInteger(e.openedAt) ||
            !Number.isSafeInteger(e.closedAt) || e.openedAt > e.closedAt || e.closedAt > now ||
            !(e.fees >= 0) || !Number.isFinite(e.fees) || !near(e.netProceeds - e.buyCost, e.netPnl)) return withheld
        netPnl += e.netPnl
        fees += e.fees
        if (day(e.openedAt) === day(e.closedAt)) sameDay++
        if (e.protectionEvents?.length) protectedExits++
        if (e.netPnl < -1e-8 && e.netPnl + e.fees > 1e-8) feeReversals++
      }
      if (!Number.isFinite(netPnl) || !Number.isFinite(fees) || fees > book.fees + 1e-5) return withheld
      return { ...base, code:'VERIFIED', closed:episodes.length, netPnl, fees, sameDay, feeReversals, protectedExits }
    })
    return { available:true, rows, omitted:plans.length - rows.length, withoutPilot,
      excluded:excluded.slice(0,20), excludedOmitted:Math.max(0,excluded.length-20),
      excludedPending:excluded.filter(row => row.needsReconciliation).length }
  } catch { return { available:false } }
}

export function paperEvaluation(paper, { now = Date.now(), pilots, roster } = {}) {
  const state = paper?.state
  if (!Number.isSafeInteger(now) || !Number.isFinite(new Date(now).getTime()) || paper?.loadProblem || paper?.recovered ||
      !managedPaperShape(state) || state.version !== 3 || !(stamp(state.createdAt) <= now)) return blocked('LEDGER')
  if (state.adjustments.length) return blocked('ADJUSTMENT')
  const grouped = new Map(), ids = new Set()
  for (const row of state.orders) {
    if (!currencies.includes(row.currency) || !/^P\d{1,16}$/.test(row.id) || ids.has(row.id)) return blocked('LEDGER')
    ids.add(row.id)
    if (!grouped.has(row.currency)) grouped.set(row.currency, [])
    grouped.get(row.currency).push(row)
  }
  for (const book of [state.positions, state.shorts]) {
    for (const [symbol, pos] of Object.entries(book)) {
      if (!grouped.has(pos.currency) || !validSymbol(symbol, pos.currency) || pos.symbol !== symbol) return blocked('REPLAY')
    }
  }
  const byCurrency = [...grouped].map(([currency, orders]) => ({ currency, ...replay(currency, orders, paper, now) }))
  const teamView = pilots ? { pilots:evaluatePilots(pilots, roster, state, byCurrency, now) } : {}
  if (!grouped.size) return { ...blocked('EMPTY'), ...teamView }
  return {
    available: byCurrency.some(row => row.available), byCurrency, asOf: new Date(now).toISOString(),
    ...teamView,
    since: new Date(stamp(state.createdAt)).toISOString(), benchmark: 'idle-cash-no-interest',
    notes: ['仅本地模拟留存账本；各币种独立，以不计息现金为基准，成交价已体现滑点，费用只扣一次。',
      '每轮从空仓到再次空仓。回撤只采样空仓时点，不能代替持仓期间最大回撤；日内按北京时间。',
      '双边成交额相对初始资金、日内往返与费用侵蚀仅供排查频繁交易；不能据此证明盈利能力。'],
  }
}

export function describePaperEvaluation(data) {
  const pct = value => !Number.isFinite(value) || !Number.isFinite(value * 100) ? '暂无' : (value * 100).toFixed(5) + '%'
  const lines = [data.code ? `本地模拟暂不评价：${reasons[data.code]}。` : `本地模拟评价 ${data.since} — ${data.asOf}`]
  for (const r of data.byCurrency ?? []) {
    if (!r.available) { lines.push(`${r.currency} 暂不评价：${reasons[r.code]}。`); continue }
    lines.push(`${r.currency} 成交订单 ${r.fills}，拒单 ${r.rejected}，费用 ${r.fees.toFixed(2)}，双边成交额/初始资金 ${pct(r.grossTurnoverToSeed)}。`,
      `已结束 ${r.completedCycles} 轮，亏损 ${r.lossCycles} 轮，日内往返 ${r.sameDayCycles} 轮，扣费后由盈转亏 ${r.positiveToLossAfterFees} 轮。`,
      `截至最近空仓${r.lastFlatAt ? ' ' + r.lastFlatAt : ''}：相对现金 ${pct(r.vsCashAtLastFlat)}，空仓采样最大回撤 ${pct(r.observedFlatDrawdown)}。`)
    if (r.openSymbols) lines.push('当前仍有持仓，缺少完整估值，不计算当前收益率。')
  }
  if (data.pilots?.available === false) lines.push('团队试点记录暂时无法核对，不评价团队成效。')
  const scope = data.pilots
  if (scope?.withoutPilot?.length) lines.push(`已启用团队 ${scope.withoutPilot.join('、')} 尚未登记本地模拟试点，暂无可归属业绩。`)
  if (scope?.excluded?.length) {
    const old = scope.excluded.filter(x => x.code === 'NOT_ON_ROSTER').map(x => x.pipeline)
    const drift = scope.excluded.filter(x => x.code !== 'NOT_ON_ROSTER').map(x => x.pipeline)
    if (old.length) lines.push(`历史或停用试点 ${old.join('、')} 不属于当前启用团队，不计入团队业绩。`)
    if (drift.length) lines.push(`试点 ${drift.join('、')} 配置缺失或与当前计划不符，暂不评价。`)
    if (scope.excludedOmitted) lines.push(`另有 ${scope.excludedOmitted} 个排除项未列出。`)
    if (scope.excludedPending) {
      const ids = scope.excluded.filter(x => x.needsReconciliation).map(x => x.pipeline)
      lines.push(`排除项中有 ${scope.excludedPending} 个试点仍需核对订单（${ids.join('、')}${scope.excludedPending > ids.length ? '等' : ''}），不要重复提交。`)
    }
  }
  if (data.pilots?.rows?.length) {
    lines.push('团队试点只统计当前配置版本可核实的已平仓回合，含保护退出；不等于当前成员或某个 Agent 的个人业绩。')
    for (const r of data.pilots.rows) {
      const label = `${r.pipeline} 第 ${r.generation} 版 ${r.currency}`
      if (r.needsReconciliation) lines.push(`${label}：仍需核对订单，不要重复提交，暂不评价。`)
      else if (r.code !== 'VERIFIED') lines.push(`${label}：${r.code === 'NO_CLOSED_EPISODES' ? '尚无完整回合' : '记录未核实，暂不评价'}。`)
      else lines.push(`${label}：${r.closed} 回合，净损益 ${r.netPnl.toFixed(2)}（已扣费 ${r.fees.toFixed(2)}），日内 ${r.sameDay}，费用导致转亏 ${r.feeReversals}，含保护退出 ${r.protectedExits}。`)
    }
    if (data.pilots.omitted) lines.push(`另有 ${data.pilots.omitted} 个试点未列出。`)
  }
  return [...lines, ...(data.notes ?? [])].join('\n')
}
