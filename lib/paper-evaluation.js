// Read-only replay. Cash is equity only when the currency book is flat.
// Never infer a mark from a cost basis, a limit, or another currency's cash.
import { currencyOf, managedPaperShape, matchesPaperReplay } from './paper.js'
import { validateExistingPipeline } from './team/spec.js'

const currencies = ['HKD', 'USD', 'CNH']
const day = at => Math.floor((at + 8 * 3600000) / 86400000)
const stamp = value => typeof value === 'string' && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN
const validSymbol = (symbol, currency) => typeof symbol === 'string' && /^[A-Z0-9.-]{1,20}\.(HK|US|SH|SZ)$/.test(symbol) && currencyOf(symbol) === currency
const near = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 0.00001
const blocked = code => ({ available: false, code })
const reasons = {
  LEDGER: '账本缺失、异常恢复或记录不完整', ADJUSTMENT: '存在分红或拆股等变动，暂不能重建完整路径',
  DIVERGED: '无法确认磁盘账本与当前记录一致，请先核对，不要重复提交',
  MIXED: '有其他账本或账户的记录共用资金', PARTIAL: '部分成交缺少逐笔时间',
  REPLAY: '持仓、时间、费用或现金无法与流水核对', EMPTY: '尚无可计入的成交',
}

// Calendar buckets describe when a complete sample became available. Never
// split a cycle, infer weekly NAV, or use absence of a close as zero P&L.
const monday = at => day(at) - ((day(at) + 3) % 7 + 7) % 7
function closedReview(since, now) {
  const start = monday(now) - 49
  const weeks = Array.from({length:8}, (_,i) => {
    const d = start + 7*i
    return {
      monday:new Date(d * 86400000).toISOString().slice(0,10), current:i === 7,
      ledgerStart:day(since) >= d + 7 ? 'later' : since > d * 86400000 - 28800000 ? 'within' : 'by-start',
      closed:0, carried:0, beforeFees:null, fees:null, netPnl:null,
    }
  })
  let prior = 0, net = 0, cost = 0, count = 0
  function add(opened, closed, netPnl, fees) {
    count++
    net += netPnl
    cost += fees
    const bucket = weeks[Math.floor((day(closed) - start)/7)]
    if (!bucket) { prior++; return }
    bucket.closed++
    if (monday(opened) !== monday(closed)) bucket.carried++
    bucket.netPnl = (bucket.netPnl ?? 0) + netPnl
    bucket.fees = (bucket.fees ?? 0) + fees
    bucket.beforeFees = bucket.netPnl + bucket.fees
  }
  function result() {
    if (![net,cost,net+cost].every(Number.isFinite) || weeks.some(w => w.closed &&
        ![w.netPnl,w.fees,w.beforeFees].every(Number.isFinite))) return null
    return { beforeFees:count ? net+cost : null, fees:count ? cost : null, netPnl:count ? net : null,
      prior, weeksWithCloses:weeks.filter(w=>w.closed).length, weeks }
  }
  return { add, result }
}

// Count symbol-level round trips independently of a continuously invested
// currency book. Only the net position after an entire timestamp is observed.
function intradayReview() {
  // Cash flow (signed amount, before fees) and raw fees are accumulated per
  // symbol for the current round only. A round ends, and its amounts are
  // cleared, whenever the symbol's position returns to flat after a timestamp.
  const opened = new Map(), touched = new Set(), today = new Map(), pending = new Map()
  let date, trips = 0, repeats = 0, repeatDays = 0, max = 0, costRounds = 0
  let beforeFees = 0, fees = 0, feeReversals = 0
  function fill(symbol, at, inventory, lastAtTime, cashFlow, fee) {
    touched.add(symbol)
    const round = pending.get(symbol) ?? { gross: 0, fees: 0 }
    round.gross += cashFlow
    round.fees += fee
    pending.set(symbol, round)
    if (!lastAtTime) return
    const d = day(at)
    if (d !== date) { today.clear(); date = d }
    for (const name of touched) {
      if (inventory.has(name)) {
        if (!opened.has(name)) opened.set(name,d)
      } else {
        // No earlier position: opened and closed within this timestamp.
        if (!opened.has(name) || opened.get(name) === d) {
          const n = (today.get(name) ?? 0) + 1
          today.set(name,n)
          trips++
          if (n > 1) {
            repeats++
            const done = pending.get(name)
            if (done) {
              costRounds++
              beforeFees += done.gross
              fees += done.fees
              if (done.gross > 1e-8 && done.gross - done.fees < -1e-8) feeReversals++
            }
          }
          if (n === 2) repeatDays++
          max = Math.max(max,n)
        }
        opened.delete(name)
        pending.delete(name)
      }
    }
    touched.clear()
  }
  return {
    fill,
    result:() => ({ trips, repeats, repeatedSymbolDays:repeatDays, maxPerSymbolDay:max }),
    costs:() => ({ count:costRounds, beforeFees, fees, netPnl:beforeFees - fees, feeReversals }),
  }
}

function replayInputs(paper, now) {
  const state = paper?.state
  if (!Number.isSafeInteger(now) || !Number.isFinite(new Date(now + 28800000).getTime()) || now < 0 || paper?.loadProblem || paper?.recovered ||
      !managedPaperShape(state) || state.version !== 3 || !(stamp(state.createdAt) <= now)) return { code: 'LEDGER' }
  if ('file' in paper && !matchesPaperReplay(paper)) return { code: 'DIVERGED' }
  if (state.adjustments.length) return { code: 'ADJUSTMENT' }
  const grouped = new Map(), ids = new Set()
  for (const row of state.orders) {
    if (!currencies.includes(row.currency) || !/^P\d{1,16}$/.test(row.id) || ids.has(row.id)) return { code: 'LEDGER' }
    ids.add(row.id)
    if (!grouped.has(row.currency)) grouped.set(row.currency, [])
    grouped.get(row.currency).push(row)
  }
  for (const book of [state.positions, state.shorts]) {
    for (const [symbol, pos] of Object.entries(book)) {
      if (!grouped.has(pos.currency) || !validSymbol(symbol, pos.currency) || pos.symbol !== symbol) return { code: 'REPLAY' }
    }
  }
  return { state, grouped }
}

function replay(currency, orders, paper, now, trace = null) {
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
        !Number.isFinite(row.avgFillPrice) || row.avgFillPrice <= 0 || !near(row.avgFillPrice * qty, amount) || !Number.isFinite(fees) || fees < 0 ||
        (row.notional != null && !near(row.notional, amount)) || (row.fees?.total != null && !near(row.fees.total, fees)) ||
        !['Buy','Sell'].includes(row.side) || ![undefined, row.side, row.side === 'Sell' ? 'OpenShort' : 'CloseShort'].includes(row.effect)) return blocked('REPLAY')
    fills.push({ at, amount, fees, qty, row })
  }
  fills.sort((a,b) => a.at - b.at)
  const inventory = new Map()
  const history = closedReview(stamp(state.createdAt),now), intraday = intradayReview()
  let cash = seed, high = seed, drawdown = 0, volume = 0, totalFees = 0, cycles = 0, sameDay = 0
  let opened, lastFlat = null, flatCash = seed, cycleFees = 0, cycleGross = 0, erasedByFees = 0, losses = 0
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
    cycleGross += buy ? -amount : amount
    if (![cash, volume, totalFees].every(Number.isFinite)) return blocked('REPLAY')
    // Equal timestamps cannot prove an intermediate flat point.
    const lastAtTime = fills[i+1]?.at !== at
    intraday.fill(row.symbol,at,inventory,lastAtTime,buy ? -amount : amount,fees)
    if (!inventory.size && lastAtTime) {
      if (!near(cycleGross-cycleFees,cash-flatCash)) return blocked('REPLAY')
      if (trace) trace.cycles.push({ opened, closed: at, gross: cycleGross, fees: cycleFees, netPnl: cycleGross - cycleFees })
      history.add(opened,at,cycleGross-cycleFees,cycleFees)
      cycles++
      if (day(opened) === day(at)) sameDay++
      if (cycleGross-cycleFees < -1e-8) {
        losses++
        if (cycleGross > 1e-8) erasedByFees++
      }
      high = Math.max(high, cash)
      drawdown = Math.max(drawdown, (high - cash) / high)
      lastFlat = at
      flatCash = cash
      opened = null
      cycleFees = 0
      cycleGross = 0
      if (trace) trace.positions.push({ at, flat: true, fees: cycleFees, gross: cycleGross, opened })
    } else if (lastAtTime && trace) trace.positions.push({ at, flat: false, fees: cycleFees, gross: cycleGross, opened })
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
  const closed = history.result()
  if (!closed || !near((closed.fees ?? 0) + cycleFees,totalFees) || !near(closed.netPnl ?? 0,flatCash-seed) ||
      ![turnover, feeFraction, net, drawdown].every(Number.isFinite)) return blocked('REPLAY')
  const intradayResult = intraday.result(), repeat = intraday.costs()
  if (repeat.count !== intradayResult.repeats) return blocked('REPLAY')
  let repeatCosts
  if (intradayResult.repeats > 0) {
    if (![repeat.beforeFees, repeat.fees, repeat.netPnl].every(Number.isFinite) || repeat.fees < 0 || repeat.fees > totalFees + 1e-5) return blocked('REPLAY')
    repeatCosts = { beforeFees:repeat.beforeFees, fees:repeat.fees, netPnl:repeat.netPnl, feeReversals:repeat.feeReversals }
  }
  return {
    review:closed, unfinishedCycleFees:cycleFees, intraday:intradayResult, ...(repeatCosts ? { repeatCosts } : {}),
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
  let reminder = null
  try {
    // Pilot registrations survive deletion of a plan. Match the live roster
    // before limiting results so old registrations never crowd out new ones.
    const validId = id => typeof id === 'string' && /^PL\d{6,32}$/.test(id)
    const declaration = value => value !== undefined && value !== null && typeof value === 'object' && !Array.isArray(value) &&
      typeof value.version === 'string' && value.version.length > 0 && typeof value.digest === 'string' && value.digest.length > 0
    const teams = roster()
    const current = new Map(teams.map(team => [team.id, team]))
    if (teams.length !== current.size || teams.some(team => !validId(team.id))) throw new Error('Invalid roster')
    const registered = new Set(), plans = [], excluded = []
    for (const row of pilots.list()) {
      const { pipeline, spec } = row
      if (!validId(pipeline) || registered.has(pipeline)) throw new Error('Invalid pilot ID')
      if (!Number.isSafeInteger(row.unresolved) || row.unresolved < 0) throw new Error('Invalid unresolved count')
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
    const excludedCut = excluded.slice(0, 20)
    const excludedOmitted = Math.max(0, excluded.length - 20)
    const excludedPending = excluded.filter(row => row.needsReconciliation).length
    const identities = plans.map(row => {
      const { pipeline, digest, generation, spec, unresolved } = row
      if (spec.pipeline !== pipeline ||
          !Number.isSafeInteger(generation) || generation < 1 || generation !== spec.generation ||
          !/^[a-f0-9]{64}$/.test(digest) || digest !== spec.digest || spec.mode !== 'paper' ||
          !['HKD','USD'].includes(spec.currency)) throw new Error('Invalid pilot')
      return { pipeline, digest, generation, spec, unresolved, base: { pipeline, generation, currency:spec.currency } }
    })
    // Project known unresolved reminders before reading any report, so a
    // later report failure cannot erase them or depend on list order.
    const pendingRows = identities.filter(item => item.unresolved !== 0).slice(0, 20)
      .map(item => ({ ...item.base, code:'UNVERIFIED', needsReconciliation:true }))
    reminder = () => {
      if (!pendingRows.length && !excludedPending) return { available:false }
      return { available:false, rows:pendingRows, omitted:identities.length - pendingRows.length,
        withoutPilot, excluded:excludedCut, excludedOmitted, excludedPending }
    }
    const rows = identities.slice(0, 20).map(({pipeline, digest, generation, spec, unresolved, base}) => {
      const withheld = { ...base, code:'UNVERIFIED' }
      const book = byCurrency.find(row => row.currency === spec.currency)
      if (unresolved !== 0) return { ...withheld, needsReconciliation:true }
      if (!state || (book && !book.available && book.code !== 'EMPTY')) return withheld
      const report = pilots.learnReport(pipeline, state)
      if (report.pipeline !== pipeline || report.mode !== 'local-paper' || report.quality.complete !== true) return withheld
      const episodes = report.episodes.filter(e => e.digest === digest)
      if (!episodes.length) return { ...base, code:'NO_CLOSED_EPISODES' }
      if (!book?.available) return withheld
      const history = closedReview(stamp(state.createdAt),now)
      let sameDay = 0, protectedExits = 0, feeReversals = 0
      for (const e of episodes) {
        const strategyMatches = spec.strategy === undefined && e.strategy === undefined
          ? true
          : declaration(spec.strategy) && declaration(e.strategy) &&
            spec.strategy.version === e.strategy.version && spec.strategy.digest === e.strategy.digest
        if (!Array.isArray(spec.symbols) || !spec.symbols.includes(e.symbol) || !strategyMatches ||
            e.pipeline !== pipeline || e.currency !== spec.currency || !Number.isSafeInteger(e.openedAt) ||
            !Number.isSafeInteger(e.closedAt) || e.openedAt < stamp(state.createdAt) || e.openedAt > e.closedAt || e.closedAt > now ||
            !(e.fees >= 0) || !Number.isFinite(e.fees) || !near(e.netProceeds - e.buyCost, e.netPnl)) return withheld
        history.add(e.openedAt,e.closedAt,e.netPnl,e.fees)
        if (day(e.openedAt) === day(e.closedAt)) sameDay++
        if (e.protectionEvents?.length) protectedExits++
        if (e.netPnl < -1e-8 && e.netPnl + e.fees > 1e-8) feeReversals++
      }
      const review = history.result()
      if (!review || review.fees > book.fees + 1e-5) return withheld
      return { ...base, code:'VERIFIED', closed:episodes.length, netPnl:review.netPnl, fees:review.fees, sameDay, feeReversals, protectedExits, review }
    })
    return { available:true, rows, omitted:plans.length - rows.length, withoutPilot,
      excluded:excludedCut, excludedOmitted, excludedPending }
  } catch { return reminder ? reminder() : { available:false } }
}

export function paperEvaluation(paper, { now = Date.now(), pilots, roster } = {}) {
  const state = paper?.state
  // Keep unresolved-intent warnings even if we cannot attribute any returns.
  const unavailable = code => pilots ? { ...blocked(code), pilots:evaluatePilots(pilots,roster,null,[],now) } : blocked(code)
  const inputs = replayInputs(paper, now)
  if (inputs.code) return unavailable(inputs.code)
  const { grouped } = inputs
  const byCurrency = [...grouped].map(([currency, orders]) => ({ currency, ...replay(currency, orders, paper, now) }))
  const teamView = pilots ? { pilots:evaluatePilots(pilots, roster, state, byCurrency, now) } : {}
  if (!grouped.size) return { ...blocked('EMPTY'), ...teamView }
  return {
    available: byCurrency.some(row => row.available), byCurrency, asOf: new Date(now).toISOString(),
    ...teamView,
    since: new Date(stamp(state.createdAt)).toISOString(), benchmark: 'idle-cash-no-interest',
    notes: ['仅本地模拟留存账本；各币种独立，以不计息现金为基准，成交价已体现滑点，费用只扣一次。',
      '每轮从空仓到再次空仓。回撤只采样空仓时点，不能代替持仓期间最大回撤；日内按北京时间。',
      '最近八周含本周，回合损益和费用归入结束周，不是周收益率。没有结束回合不代表零收益；账本起始时间不能证明连续运行。',
      '双边成交额相对初始资金、日内往返与费用侵蚀仅供排查频繁交易；不能据此证明盈利能力。'],
  }
}

/** Internal checkpoint trace for the read-only cycle-fee review. It runs the
 * same validation and replay rules as `paperEvaluation`; the extra positions
 * and closed cycles never reach public tool output. */
export function paperCycleTrace(paper, { now = Date.now() } = {}) {
  const inputs = replayInputs(paper, now)
  if (inputs.code) return { available: false, code: inputs.code, byCurrency: [] }
  const byCurrency = [...inputs.grouped].map(([currency, orders]) => {
    const trace = { positions: [], cycles: [] }
    const result = replay(currency, orders, paper, now, trace)
    return { currency, available: result.available === true, code: result.code, trace }
  })
  return { available: byCurrency.some(row => row.available), byCurrency }
}

export function describePaperEvaluation(data) {
  const pct = value => !Number.isFinite(value) || !Number.isFinite(value * 100) ? '暂无' : (value * 100).toFixed(5) + '%'
  const lines = [data.code ? `本地模拟暂不评价：${reasons[data.code]}。` : `本地模拟评价 ${data.since} — ${data.asOf}`]
  for (const r of data.byCurrency ?? []) {
    if (!r.available) { lines.push(`${r.currency} 暂不评价：${reasons[r.code]}。`); continue }
    lines.push(`${r.currency} 成交订单 ${r.fills}，拒单 ${r.rejected}，费用 ${r.fees.toFixed(2)}，双边成交额/初始资金 ${pct(r.grossTurnoverToSeed)}。`,
      `已结束 ${r.completedCycles} 轮，亏损 ${r.lossCycles} 轮，日内往返 ${r.sameDayCycles} 轮，扣费后由盈转亏 ${r.positiveToLossAfterFees} 轮。`,
      `截至最近空仓${r.lastFlatAt ? ' ' + r.lastFlatAt : ''}：相对现金 ${pct(r.vsCashAtLastFlat)}，空仓采样最大回撤 ${pct(r.observedFlatDrawdown)}。`)
    if (r.completedCycles) lines.push(`已结束回合：扣费前 ${r.review.beforeFees.toFixed(2)}，费用 ${r.review.fees.toFixed(2)}，扣费后 ${r.review.netPnl.toFixed(2)}。最近八周有 ${r.review.weeksWithCloses} 周结束过回合。`)
    if (r.openSymbols) lines.push(`未结束回合另有费用 ${r.unfinishedCycleFees.toFixed(2)}，不计入已结束回合。当前仍有持仓，缺少完整估值，不计算当前收益率。`)
    if (r.intraday.repeats) lines.push(`按单个标的另计：日内往返 ${r.intraday.trips} 次，其中同一标的同日第二次及以后 ${r.intraday.repeats} 次。建议核对交易理由和费用，不据此判定过度交易。`)
    if (r.repeatCosts) lines.push(`${r.currency} 第二次及以后往返：扣费前 ${r.repeatCosts.beforeFees.toFixed(2)}，费用 ${r.repeatCosts.fees.toFixed(2)}，扣费后 ${r.repeatCosts.netPnl.toFixed(2)}，由盈转亏 ${r.repeatCosts.feeReversals} 次。已包含在账户流水中，请勿相加。`)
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
      else lines.push(`${label}：${r.closed} 回合，扣费前 ${r.review.beforeFees.toFixed(2)}，净损益 ${r.netPnl.toFixed(2)}（已扣费 ${r.fees.toFixed(2)}），日内 ${r.sameDay}，费用导致转亏 ${r.feeReversals}，含保护退出 ${r.protectedExits}。最近八周有 ${r.review.weeksWithCloses} 周结束过回合。`)
    }
    if (data.pilots.omitted) lines.push(`另有 ${data.pilots.omitted} 个试点未列出。`)
  }
  return [...lines, ...(data.notes ?? [])].join('\n')
}
