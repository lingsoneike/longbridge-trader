import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { buildLearningReport } from '../../lib/team/episodes.js'
import { normalizeTeamSpec } from '../../lib/team/spec.js'
import { paperEvaluation, describePaperEvaluation } from '../../lib/paper-evaluation.js'

const s = suite('paper-team-attribution')
const NOW = Date.parse('2026-12-15T10:00:00+08:00')
const CREATED = Date.parse('2026-11-01T00:00:00+08:00')
const STRATEGY = { version: 'v2', digest: 'a'.repeat(64) }

function teamRaw({ pipeline = 'PL000001', generation = 1, symbols = ['700.HK'], strategy } = {}) {
  return {
    apiVersion: 'team/v2',
    kind: 'TradingTeam',
    metadata: { pipeline, generation },
    spec: {
      mode: 'paper', pool: 'short', currency: 'HKD', capital: 1000, symbols,
      schedule: { timezone: 'Asia/Hong_Kong', everyMinutes: 30, pilotUntil: '2027-01-31T16:00:00+08:00' },
      runtime: { requireCycle: true, leaseSeconds: 300 },
      risk: { maxOrderNotional: 500, maxDailyNotional: 1000, maxOrdersPerDay: 10, maxOrdersPerCycle: 10, maxMarketDataAgeMs: 60000, minThesisChars: 4, minEvidence: 1 },
      ...(strategy ? { strategy } : {}),
    },
  }
}

function scenario() {
  const ledger = { version: 3, seq: 0, cash: { HKD: 1000 }, positions: {}, shorts: {}, orders: [], adjustments: [], createdAt: new Date(CREATED).toISOString() }
  const facts = new Map(), specs = new Map(), roster = [], plans = []
  let orderNo = 0
  function team({ pipeline = 'PL000001', generation = 2, symbols = ['700.HK'], strategy = STRATEGY } = {}) {
    const spec = normalizeTeamSpec(teamRaw({ pipeline, generation, symbols, strategy }))
    specs.set(pipeline, spec)
    roster.push({
      id: pipeline, currency: spec.currency, pool: spec.pool, capital: { amount: spec.capital }, symbols: spec.symbols, enabled: true,
      caps: { maxOrderNotional: spec.maxOrderNotional, maxDailyNotional: spec.maxDailyNotional, maxDailyOrders: spec.maxOrdersPerDay },
    })
    facts.set(pipeline, { intents: [], bindings: [], cycles: [] })
    plans.push({ pipeline, spec, digest: spec.digest, generation, unresolved: 0 })
    return spec
  }
  function trade({ pipeline, side, amount, fee, at, realized = 0, qty = 1, symbol, strategy, digest }) {
    const spec = specs.get(pipeline), fact = facts.get(pipeline)
    const atMs = Date.parse(at), n = ++orderNo
    const id = `P${n}`, ticketKey = `${pipeline}:T${n}:${atMs}`, slot = `${pipeline}:slot-${n}`
    const intentStrategy = strategy === undefined ? spec.strategy : strategy
    const configDigest = digest ?? spec.digest
    const orderSymbol = symbol ?? spec.symbols[0]
    fact.intents.push({
      ticketKey, pipeline, digest: configDigest, slot, currency: 'HKD', state: 'completed', orderId: id, createdAt: atMs,
      symbol: orderSymbol, side, quantity: qty,
      ...(intentStrategy ? { strategyVersion: intentStrategy.version, strategyDigest: intentStrategy.digest } : {}),
    })
    fact.bindings.push({ ticketKey, fence: n })
    fact.cycles.push({ pipeline, digest: configDigest, slot, fence: n, state: 'done', startedAt: atMs - 1, endAt: atMs + 100, finishedAt: atMs + 10 })
    ledger.orders.push({
      id, ticketId: `T${n}`, teamIntentKey: ticketKey, pipeline, symbol: orderSymbol, currency: 'HKD', mode: 'paper', book: 'paper',
      orderType: 'MO', side, quantity: qty, filledQuantity: qty, avgFillPrice: amount / qty, notional: amount, fees: { total: fee }, status: 'Filled',
      createdAt: new Date(atMs).toISOString(), filledAt: new Date(atMs).toISOString(), realizedPnl: realized,
      realizedByPipeline: side === 'Sell' ? { [pipeline]: realized } : null,
    })
    ledger.cash.HKD += (side === 'Buy' ? -amount : amount) - fee
  }
  function protect({ pipeline, amount, fee, at, realized }) {
    const spec = specs.get(pipeline), atMs = Date.parse(at), id = `P${++orderNo}`
    const teamProtection = { id: '11111111-1111-4111-8111-111111111111', source: 'guard', reason: '保护退出' }
    ledger.orders.push({
      id, pipeline, symbol: spec.symbols[0], currency: 'HKD', mode: 'paper', book: 'paper', orderType: 'MO', side: 'Sell',
      quantity: 1, filledQuantity: 1, avgFillPrice: amount, notional: amount, fees: { total: fee }, status: 'Filled',
      createdAt: new Date(atMs).toISOString(), filledAt: new Date(atMs).toISOString(), realizedPnl: realized,
      realizedByPipeline: { [pipeline]: realized }, teamProtection,
    })
    ledger.cash.HKD += amount - fee
  }
  function pilots() {
    return { list: () => plans, learnReport: pipeline => buildLearningReport(facts.get(pipeline), ledger, pipeline) }
  }
  function evaluate({ wrapReport } = {}) {
    const base = pilots(), learn = base.learnReport
    const pilotsView = wrapReport ? { list: base.list, learnReport: (pipeline, state) => wrapReport(learn(pipeline, state), pipeline) } : base
    return paperEvaluation({ state: ledger, initialCash: { HKD: 1000 } }, { now: NOW, pilots: pilotsView, roster: () => roster })
  }
  return { ledger, facts, specs, roster, plans, team, trade, protect, pilots, evaluate }
}

const accountRow = data => data.byCurrency.find(row => row.currency === 'HKD')
const teamRow = (data, pipeline) => data.pilots.rows.find(row => row.pipeline === pipeline)
const week = (row, monday) => row.review.weeks.find(item => item.monday === monday)

function evaluateT4(env, { fail = [], rosterError = false, listError = false, reverse = false } = {}) {
  const base = env.pilots(), learn = base.learnReport
  const calls = { list: 0, learn: {} }
  const pilots = {
    list: () => {
      calls.list++
      if (listError) throw Error('SENTINEL-T4-LIST')
      return reverse ? [...env.plans].reverse() : env.plans
    },
    learnReport: (pipeline, state) => {
      calls.learn[pipeline] = (calls.learn[pipeline] ?? 0) + 1
      if (fail.includes(pipeline)) throw Error('SENTINEL-T4-REPORT')
      return learn(pipeline, state)
    },
  }
  const data = paperEvaluation({ state: env.ledger, initialCash: { HKD: 1000 } }, {
    now: NOW, pilots, roster: () => {
      if (rosterError) throw Error('SENTINEL-T4-ROSTER')
      return env.roster
    },
  })
  return { data, calls, text: describePaperEvaluation(data) }
}

s.test('T1 team attribution matches account economics and keeps the account when attribution fails', () => {
  const env = scenario()
  env.team({ pipeline: 'PL000001', generation: 2, symbols: ['700.HK'], strategy: STRATEGY })
  env.trade({ pipeline: 'PL000001', side: 'Buy', amount: 100, fee: 2, at: '2026-12-07T10:00:00+08:00', realized: 0 })
  env.trade({ pipeline: 'PL000001', side: 'Sell', amount: 110, fee: 3, at: '2026-12-08T10:00:00+08:00', realized: 5 })
  const base = env.evaluate()
  const account = accountRow(base)
  const team = teamRow(base, 'PL000001')
  assert.equal(account.available, true)
  assert.equal(account.review.beforeFees, 10)
  assert.equal(account.review.fees, 5)
  assert.equal(account.review.netPnl, 5)
  assert.equal(account.completedCycles, 1)
  assert.equal(week(account, '2026-12-07').closed, 1)
  assert.equal(week(account, '2026-12-07').netPnl, 5)
  assert.deepEqual(team, {
    pipeline: 'PL000001', generation: 2, currency: 'HKD', code: 'VERIFIED', closed: 1, netPnl: 5, fees: 5,
    sameDay: 0, feeReversals: 0, protectedExits: 0, review: team.review,
  })
  assert.equal(team.review.beforeFees, 10)
  assert.equal(week(team, '2026-12-07').closed, 1)
  assert.equal(week(team, '2026-12-07').netPnl, 5)
  const text = describePaperEvaluation(base)
  assert.match(text, /已结束回合：扣费前 10\.00，费用 5\.00，扣费后 5\.00/)
  assert.match(text, /PL000001 第 2 版 HKD：1 回合，扣费前 10\.00，净损益 5\.00（已扣费 5\.00）/)

  const bindings = env.facts.get('PL000001').bindings
  const removed = bindings.pop()
  const broken = env.evaluate()
  assert.equal(accountRow(broken).available, true)
  assert.equal(accountRow(broken).review.netPnl, 5)
  assert.deepEqual(teamRow(broken, 'PL000001'), { pipeline: 'PL000001', generation: 2, currency: 'HKD', code: 'UNVERIFIED' })
  assert.match(describePaperEvaluation(broken), /PL000001 第 2 版 HKD：记录未核实，暂不评价。/)

  bindings.push(removed)
  assert.deepEqual(env.evaluate(), base)
})

s.test('T5 team weeks and the account flat point split independently at the Beijing week boundary', () => {
  const env = scenario()
  env.team({ pipeline: 'PL000001', generation: 2, symbols: ['700.HK'], strategy: STRATEGY })
  env.team({ pipeline: 'PL000002', generation: 1, symbols: ['9988.HK'], strategy: STRATEGY })
  env.trade({ pipeline: 'PL000001', side: 'Buy', amount: 100, fee: 2, at: '2026-12-07T10:00:00+08:00', realized: 0 })
  env.trade({ pipeline: 'PL000001', side: 'Sell', amount: 110, fee: 3, at: '2026-12-11T10:00:00+08:00', realized: 5 })
  env.trade({ pipeline: 'PL000002', side: 'Buy', amount: 50, fee: 1, at: '2026-12-09T10:00:00+08:00', realized: 0 })
  env.trade({ pipeline: 'PL000002', side: 'Sell', amount: 48, fee: 1, at: '2026-12-14T00:00:00+08:00', realized: -4 })
  assert.equal(env.ledger.cash.HKD, 1001)

  const data = env.evaluate()
  const account = accountRow(data), a = teamRow(data, 'PL000001'), b = teamRow(data, 'PL000002')
  assert.equal(account.review.beforeFees, 8)
  assert.equal(account.review.fees, 7)
  assert.equal(account.review.netPnl, 1)
  assert.equal(account.completedCycles, 1)
  assert.equal(week(account, '2026-12-14').closed, 1)
  assert.equal(week(account, '2026-12-14').carried, 1)
  assert.equal(week(account, '2026-12-14').netPnl, 1)
  assert.equal(week(account, '2026-12-07').closed, 0)
  assert.equal(week(account, '2026-12-07').netPnl, null)
  assert.equal(a.code, 'VERIFIED')
  assert.equal(a.closed, 1)
  assert.equal(a.netPnl, 5)
  assert.equal(a.review.beforeFees, 10)
  assert.equal(week(a, '2026-12-07').closed, 1)
  assert.equal(week(a, '2026-12-07').carried, 0)
  assert.equal(week(a, '2026-12-14').closed, 0)
  assert.equal(week(a, '2026-12-14').netPnl, null)
  assert.equal(b.code, 'VERIFIED')
  assert.equal(b.closed, 1)
  assert.equal(b.netPnl, -4)
  assert.equal(b.review.beforeFees, -2)
  assert.equal(week(b, '2026-12-14').closed, 1)
  assert.equal(week(b, '2026-12-14').carried, 1)
  assert.equal(week(b, '2026-12-14').netPnl, -4)
  assert.equal(week(b, '2026-12-07').closed, 0)
  assert.equal(week(b, '2026-12-07').netPnl, null)
  const text = describePaperEvaluation(data)
  assert.match(text, /已结束回合：扣费前 8\.00，费用 7\.00，扣费后 1\.00/)
  assert.match(text, /PL000001 第 2 版 HKD：1 回合，扣费前 10\.00，净损益 5\.00（已扣费 5\.00）/)
  assert.match(text, /PL000002 第 1 版 HKD：1 回合，扣费前 -2\.00，净损益 -4\.00（已扣费 2\.00）/)

  const earlier = Date.parse('2026-12-13T23:59:59.999+08:00')
  const lastOrder = env.ledger.orders.at(-1)
  lastOrder.filledAt = lastOrder.createdAt = new Date(earlier).toISOString()
  const lastIntent = env.facts.get('PL000002').intents.at(-1)
  lastIntent.createdAt = earlier
  const lastCycle = env.facts.get('PL000002').cycles.at(-1)
  lastCycle.startedAt = earlier - 1
  lastCycle.endAt = earlier + 100
  lastCycle.finishedAt = earlier + 10
  const moved = env.evaluate()
  const movedAccount = accountRow(moved), movedB = teamRow(moved, 'PL000002')
  assert.equal(movedAccount.completedCycles, 1)
  assert.equal(week(movedAccount, '2026-12-07').closed, 1)
  assert.equal(week(movedAccount, '2026-12-07').carried, 0)
  assert.equal(week(movedAccount, '2026-12-07').netPnl, 1)
  assert.equal(week(movedAccount, '2026-12-14').closed, 0)
  assert.equal(week(movedAccount, '2026-12-14').netPnl, null)
  assert.equal(week(movedB, '2026-12-07').closed, 1)
  assert.equal(week(movedB, '2026-12-07').netPnl, -4)
  assert.equal(week(movedB, '2026-12-14').closed, 0)
  assert.equal(week(movedB, '2026-12-14').netPnl, null)
})

s.test('T2 wrong or missing symbols reject the whole team while the account stays independent', () => {
  const env = scenario()
  env.team({ pipeline: 'PL000001', generation: 2, symbols: ['700.HK'], strategy: STRATEGY })
  env.trade({ pipeline: 'PL000001', side: 'Buy', amount: 100, fee: 2, at: '2026-12-07T10:00:00+08:00', realized: 0 })
  env.trade({ pipeline: 'PL000001', side: 'Sell', amount: 110, fee: 3, at: '2026-12-08T10:00:00+08:00', realized: 5 })
  const base = env.evaluate()

  const intents = env.facts.get('PL000001').intents, orders = env.ledger.orders
  for (const row of [...intents, ...orders]) row.symbol = '388.HK'
  const wrong = env.evaluate()
  assert.deepEqual(teamRow(wrong, 'PL000001'), { pipeline: 'PL000001', generation: 2, currency: 'HKD', code: 'UNVERIFIED' })
  assert.equal(accountRow(wrong).review.netPnl, 5)
  assert.match(describePaperEvaluation(wrong), /PL000001 第 2 版 HKD：记录未核实，暂不评价。/)
  assert.doesNotMatch(describePaperEvaluation(wrong), /PL000001 第 2 版 HKD：1 回合/)
  for (const row of [...intents, ...orders]) row.symbol = '700.HK'
  assert.deepEqual(env.evaluate(), base)

  const missing = env.evaluate({
    wrapReport: report => ({ ...report, episodes: report.episodes.map(({ symbol, ...episode }) => episode) }),
  })
  assert.deepEqual(teamRow(missing, 'PL000001'), { pipeline: 'PL000001', generation: 2, currency: 'HKD', code: 'UNVERIFIED' })
  assert.equal(accountRow(missing).review.netPnl, 5)

  const mixed = scenario()
  mixed.team({ pipeline: 'PL000001', generation: 2, symbols: ['700.HK'], strategy: STRATEGY })
  mixed.trade({ pipeline: 'PL000001', side: 'Buy', amount: 100, fee: 2, at: '2026-12-07T10:00:00+08:00', symbol: '700.HK' })
  mixed.trade({ pipeline: 'PL000001', side: 'Sell', amount: 110, fee: 3, at: '2026-12-08T10:00:00+08:00', symbol: '700.HK', realized: 5 })
  mixed.trade({ pipeline: 'PL000001', side: 'Buy', amount: 100, fee: 2, at: '2026-12-07T11:00:00+08:00', symbol: '388.HK' })
  mixed.trade({ pipeline: 'PL000001', side: 'Sell', amount: 110, fee: 3, at: '2026-12-08T11:00:00+08:00', symbol: '388.HK', realized: 5 })
  const both = mixed.evaluate()
  const reversed = mixed.evaluate({ wrapReport: report => ({ ...report, episodes: [...report.episodes].reverse() }) })
  assert.deepEqual(teamRow(both, 'PL000001'), { pipeline: 'PL000001', generation: 2, currency: 'HKD', code: 'UNVERIFIED' })
  assert.deepEqual(teamRow(reversed, 'PL000001'), teamRow(both, 'PL000001'))
  assert.equal(accountRow(both).review.netPnl, 10)

  const legacy = scenario()
  legacy.team({ pipeline: 'PL000001', generation: 2, symbols: ['700.HK'], strategy: STRATEGY })
  legacy.trade({ pipeline: 'PL000001', side: 'Buy', amount: 100, fee: 2, at: '2026-12-07T10:00:00+08:00', digest: 'b'.repeat(64) })
  legacy.trade({ pipeline: 'PL000001', side: 'Sell', amount: 110, fee: 3, at: '2026-12-08T10:00:00+08:00', realized: 5, digest: 'b'.repeat(64) })
  const history = legacy.evaluate()
  assert.deepEqual(teamRow(history, 'PL000001'), { pipeline: 'PL000001', generation: 2, currency: 'HKD', code: 'NO_CLOSED_EPISODES' })
  assert.equal(accountRow(history).review.netPnl, 5)
})

s.test('T3 strategy conflicts reject, unclaimed strategies stay compatible and protection counts once', () => {
  const env = scenario()
  env.team({ pipeline: 'PL000001', generation: 2, symbols: ['700.HK'], strategy: STRATEGY })
  env.trade({ pipeline: 'PL000001', side: 'Buy', amount: 100, fee: 2, at: '2026-12-07T10:00:00+08:00' })
  env.trade({ pipeline: 'PL000001', side: 'Sell', amount: 110, fee: 3, at: '2026-12-08T10:00:00+08:00', realized: 5 })
  const base = env.evaluate()
  assert.equal(teamRow(base, 'PL000001').code, 'VERIFIED')
  assert.equal(teamRow(base, 'PL000001').netPnl, 5)

  const intents = env.facts.get('PL000001').intents
  const rejected = () => assert.deepEqual(teamRow(env.evaluate(), 'PL000001'), { pipeline: 'PL000001', generation: 2, currency: 'HKD', code: 'UNVERIFIED' })
  for (const intent of intents) intent.strategyVersion = 'v1'
  rejected()
  assert.equal(accountRow(env.evaluate()).review.netPnl, 5)
  for (const intent of intents) intent.strategyVersion = 'v2'
  assert.deepEqual(env.evaluate(), base)

  for (const intent of intents) intent.strategyDigest = 'b'.repeat(64)
  rejected()
  for (const intent of intents) intent.strategyDigest = 'a'.repeat(64)
  assert.deepEqual(env.evaluate(), base)

  for (const intent of intents) { delete intent.strategyVersion; delete intent.strategyDigest }
  rejected()
  for (const intent of intents) { intent.strategyVersion = 'v2'; intent.strategyDigest = 'a'.repeat(64) }
  assert.deepEqual(env.evaluate(), base)

  const half = env.evaluate({ wrapReport: report => ({ ...report, episodes: report.episodes.map(episode => ({ ...episode, strategy: { version: 'v2' } })) }) })
  assert.deepEqual(teamRow(half, 'PL000001'), { pipeline: 'PL000001', generation: 2, currency: 'HKD', code: 'UNVERIFIED' })

  const oneSided = scenario()
  oneSided.team({ pipeline: 'PL000001', generation: 2, symbols: ['700.HK'], strategy: null })
  oneSided.trade({ pipeline: 'PL000001', side: 'Buy', amount: 100, fee: 2, at: '2026-12-07T10:00:00+08:00', strategy: STRATEGY })
  oneSided.trade({ pipeline: 'PL000001', side: 'Sell', amount: 110, fee: 3, at: '2026-12-08T10:00:00+08:00', realized: 5, strategy: STRATEGY })
  assert.deepEqual(teamRow(oneSided.evaluate(), 'PL000001'), { pipeline: 'PL000001', generation: 2, currency: 'HKD', code: 'UNVERIFIED' })

  const noStrategy = scenario()
  noStrategy.team({ pipeline: 'PL000001', generation: 2, symbols: ['700.HK'], strategy: null })
  noStrategy.trade({ pipeline: 'PL000001', side: 'Buy', amount: 100, fee: 2, at: '2026-12-07T10:00:00+08:00' })
  noStrategy.trade({ pipeline: 'PL000001', side: 'Sell', amount: 110, fee: 3, at: '2026-12-08T10:00:00+08:00', realized: 5 })
  const plain = noStrategy.evaluate()
  assert.equal(teamRow(plain, 'PL000001').code, 'VERIFIED')
  assert.equal(teamRow(plain, 'PL000001').closed, 1)
  assert.equal(teamRow(plain, 'PL000001').netPnl, 5)
  assert.equal(teamRow(plain, 'PL000001').review.beforeFees, 10)
  assert.equal(teamRow(plain, 'PL000001').review.fees, 5)

  const protection = scenario()
  protection.team({ pipeline: 'PL000001', generation: 2, symbols: ['700.HK'], strategy: STRATEGY })
  protection.trade({ pipeline: 'PL000001', side: 'Buy', amount: 100, fee: 2, at: '2026-12-07T10:00:00+08:00' })
  protection.protect({ pipeline: 'PL000001', amount: 110, fee: 3, at: '2026-12-08T10:00:00+08:00', realized: 5 })
  const guarded = protection.evaluate()
  const guardedRow = teamRow(guarded, 'PL000001')
  assert.equal(guardedRow.code, 'VERIFIED')
  assert.equal(guardedRow.closed, 1)
  assert.equal(guardedRow.netPnl, 5)
  assert.equal(guardedRow.protectedExits, 1)
  assert.match(describePaperEvaluation(guarded), /PL000001 第 2 版 HKD：1 回合，扣费前 10\.00，净损益 5\.00（已扣费 5\.00），日内 0，费用导致转亏 0，含保护退出 1/)
})

s.test('T4 pending reminders survive report failures and untrusted registrations stay silent', () => {
  const env = scenario()
  env.team({ pipeline: 'PL000001', generation: 2, symbols: ['700.HK'], strategy: STRATEGY })
  env.team({ pipeline: 'PL000002', generation: 2, symbols: ['9988.HK'], strategy: STRATEGY })
  env.trade({ pipeline: 'PL000001', side: 'Buy', amount: 100, fee: 2, at: '2026-12-07T10:00:00+08:00' })
  env.trade({ pipeline: 'PL000001', side: 'Sell', amount: 110, fee: 3, at: '2026-12-08T10:00:00+08:00', realized: 5 })
  env.trade({ pipeline: 'PL000002', side: 'Buy', amount: 100, fee: 2, at: '2026-12-09T10:00:00+08:00', symbol: '9988.HK' })
  env.trade({ pipeline: 'PL000002', side: 'Sell', amount: 110, fee: 3, at: '2026-12-10T10:00:00+08:00', realized: 5, symbol: '9988.HK' })
  const pending = env.plans.find(plan => plan.pipeline === 'PL000002')
  pending.unresolved = 1
  const reminder = { pipeline: 'PL000002', generation: 2, currency: 'HKD', code: 'UNVERIFIED', needsReconciliation: true }

  const baseline = evaluateT4(env)
  assert.equal(baseline.data.pilots.available, true)
  assert.equal(teamRow(baseline.data, 'PL000001').code, 'VERIFIED')
  assert.equal(teamRow(baseline.data, 'PL000001').netPnl, 5)
  assert.deepEqual(teamRow(baseline.data, 'PL000002'), reminder)
  assert.equal(accountRow(baseline.data).review.netPnl, 10)
  assert.deepEqual(baseline.calls, { list: 1, learn: { PL000001: 1 } })
  assert.match(baseline.text, /PL000002 第 2 版 HKD：仍需核对订单，不要重复提交，暂不评价。/)
  assert.match(baseline.text, /PL000001 第 2 版 HKD：1 回合/)

  const failed = evaluateT4(env, { fail: ['PL000001'] })
  assert.equal(failed.data.pilots.available, false)
  assert.deepEqual(failed.data.pilots.rows, [reminder])
  assert.deepEqual(failed.data.pilots.excluded, [])
  assert.equal(failed.data.pilots.excludedPending, 0)
  assert.equal(failed.data.pilots.excludedOmitted, 0)
  assert.equal(failed.data.pilots.omitted, 1)
  assert.deepEqual(failed.data.pilots.withoutPilot, [])
  assert.equal(accountRow(failed.data).review.netPnl, 10)
  assert.deepEqual(failed.calls, { list: 1, learn: { PL000001: 1 } })
  assert.match(failed.text, /团队试点记录暂时无法核对，不评价团队成效。/)
  assert.match(failed.text, /PL000002 第 2 版 HKD：仍需核对订单，不要重复提交，暂不评价。/)
  assert.doesNotMatch(failed.text, /净损益/)
  assert.doesNotMatch(JSON.stringify(failed.data.pilots), /netPnl|fees|review|SENTINEL/)

  const swapped = evaluateT4(env, { fail: ['PL000001'], reverse: true })
  assert.deepEqual(swapped.data.pilots, failed.data.pilots)
  assert.deepEqual(swapped.calls, { list: 1, learn: { PL000001: 1 } })

  const recovered = evaluateT4(env)
  assert.equal(recovered.data.pilots.available, true)
  assert.equal(teamRow(recovered.data, 'PL000001').code, 'VERIFIED')
  assert.deepEqual(teamRow(recovered.data, 'PL000002'), reminder)
  assert.deepEqual(recovered.calls, { list: 1, learn: { PL000001: 1 } })

  pending.unresolved = 0
  const lifted = evaluateT4(env)
  assert.equal(lifted.data.pilots.available, true)
  assert.equal(teamRow(lifted.data, 'PL000002').code, 'VERIFIED')
  assert.equal(teamRow(lifted.data, 'PL000002').netPnl, 5)
  assert.deepEqual(lifted.calls, { list: 1, learn: { PL000001: 1, PL000002: 1 } })

  pending.unresolved = 1
  for (let i = 1; i <= 21; i++) env.plans.push({ pipeline: `PL0010${String(i).padStart(2, '0')}`, spec: null, unresolved: 1 })
  const many = evaluateT4(env, { fail: ['PL000001'] })
  assert.equal(many.data.pilots.available, false)
  assert.deepEqual(many.data.pilots.rows, [reminder])
  assert.equal(many.data.pilots.excluded.length, 20)
  assert.equal(many.data.pilots.excludedOmitted, 1)
  assert.equal(many.data.pilots.excludedPending, 21)
  assert.equal(many.data.pilots.excluded.every(row => row.code === 'NOT_ON_ROSTER' && row.needsReconciliation === true), true)
  assert.deepEqual(many.calls, { list: 1, learn: { PL000001: 1 } })
  assert.match(many.text, /另有 1 个排除项未列出。/)
  assert.match(many.text, /排除项中有 21 个试点仍需核对订单/)
  assert.doesNotMatch(JSON.stringify(many.data.pilots), /netPnl|fees|review|SENTINEL/)
  env.plans.splice(-21)

  const saved = env.plans.map(plan => ({ ...plan }))
  env.plans.push({ ...saved[0], unresolved: 0 })
  const duplicate = evaluateT4(env)
  assert.deepEqual(duplicate.data.pilots, { available: false })
  assert.equal(duplicate.calls.learn.PL000001 ?? 0, 0)
  assert.equal(duplicate.calls.list, 1)
  env.plans.pop()
  for (const bad of [-1, 1.5, NaN, '1', undefined]) {
    env.plans[0].unresolved = bad
    const untrusted = evaluateT4(env)
    assert.deepEqual(untrusted.data.pilots, { available: false })
    assert.equal(untrusted.calls.learn.PL000001 ?? 0, 0)
    assert.equal(untrusted.calls.learn.PL000002 ?? 0, 0)
  }
  env.plans[0].unresolved = 0

  const listFail = evaluateT4(env, { listError: true })
  assert.deepEqual(listFail.data.pilots, { available: false })
  assert.equal(listFail.calls.learn.PL000001 ?? 0, 0)
  assert.equal(listFail.calls.learn.PL000002 ?? 0, 0)
  const rosterFail = evaluateT4(env, { rosterError: true })
  assert.deepEqual(rosterFail.data.pilots, { available: false })
  assert.equal(rosterFail.calls.learn.PL000001 ?? 0, 0)
  assert.equal(rosterFail.calls.learn.PL000002 ?? 0, 0)

  pending.unresolved = 0
  const none = evaluateT4(env, { fail: ['PL000001'] })
  assert.deepEqual(none.data.pilots, { available: false })
  assert.equal(none.calls.learn.PL000002 ?? 0, 0)
  assert.doesNotMatch(none.text, /PL000002/)
})

s.test('T6 frozen inputs, recovery, history and open positions stay honest without sentinels', () => {
  const deepFreeze = value => {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
      const items = value instanceof Map ? [...value.values()] : value instanceof Set ? [...value] : Object.values(value)
      for (const item of items) deepFreeze(item)
      Object.freeze(value)
    }
    return value
  }
  const env = scenario()
  env.team({ pipeline: 'PL000001', generation: 2, symbols: ['700.HK'], strategy: STRATEGY })
  env.trade({ pipeline: 'PL000001', side: 'Buy', amount: 100, fee: 2, at: '2026-12-07T10:00:00+08:00' })
  env.trade({ pipeline: 'PL000001', side: 'Sell', amount: 110, fee: 3, at: '2026-12-08T10:00:00+08:00', realized: 5 })
  env.ledger.note = 'SENTINEL-T6-LEDGER'
  env.ledger.orders[0].rawTicket = 'SENTINEL-T6-TICKET'
  env.facts.get('PL000001').note = 'SENTINEL-T6-FACTS'
  deepFreeze(env.ledger)
  deepFreeze(env.facts)
  deepFreeze(env.specs)
  deepFreeze(env.roster)
  deepFreeze(env.plans)
  const before = JSON.stringify({ state: env.ledger, facts: [...env.facts], specs: [...env.specs], roster: env.roster, plans: env.plans })
  const evaluateFrozen = ({ fault, episodes } = {}) => {
    const base = env.pilots(), learn = base.learnReport
    const pilots = {
      list: base.list,
      learnReport: (pipeline, state) => {
        const report = learn(pipeline, state)
        return { ...report, sentinel: 'SENTINEL-T6-REPORT', episodes: report.episodes.map(episode => {
          const sentinelEpisode = { ...episode, sentinel: 'SENTINEL-T6-EPISODE' }
          return fault === 'symbol' ? { ...sentinelEpisode, symbol: '388.HK' } : sentinelEpisode
        }) }
      },
    }
    const data = paperEvaluation({ state: env.ledger, initialCash: { HKD: 1000 } }, { now: NOW, pilots, roster: () => env.roster })
    return { data, text: describePaperEvaluation(data) }
  }

  const baseline = evaluateFrozen()
  assert.equal(teamRow(baseline.data, 'PL000001').code, 'VERIFIED')
  assert.equal(teamRow(baseline.data, 'PL000001').netPnl, 5)
  assert.doesNotMatch(JSON.stringify(baseline.data), /SENTINEL-T6/)
  assert.doesNotMatch(baseline.text, /SENTINEL-T6/)

  const faulted = evaluateFrozen({ fault: 'symbol' })
  assert.deepEqual(teamRow(faulted.data, 'PL000001'), { pipeline: 'PL000001', generation: 2, currency: 'HKD', code: 'UNVERIFIED' })
  assert.equal(accountRow(faulted.data).review.netPnl, 5)
  assert.doesNotMatch(JSON.stringify(faulted.data), /SENTINEL-T6/)
  assert.doesNotMatch(faulted.text, /SENTINEL-T6/)

  const recovered = evaluateFrozen()
  assert.deepEqual(recovered.data, baseline.data)
  assert.equal(recovered.text, baseline.text)
  assert.equal(JSON.stringify({ state: env.ledger, facts: [...env.facts], specs: [...env.specs], roster: env.roster, plans: env.plans }), before)
  assert.equal(Object.isFrozen(env.ledger), true)
  assert.equal(Object.isFrozen(env.facts.get('PL000001')), true)
  assert.equal(Object.isFrozen(env.plans), true)

  const historical = scenario()
  historical.team({ pipeline: 'PL000001', generation: 2, symbols: ['700.HK'], strategy: STRATEGY })
  historical.trade({ pipeline: 'PL000001', side: 'Buy', amount: 100, fee: 2, at: '2026-12-07T10:00:00+08:00', digest: 'b'.repeat(64) })
  historical.trade({ pipeline: 'PL000001', side: 'Sell', amount: 110, fee: 3, at: '2026-12-08T10:00:00+08:00', realized: 5, digest: 'b'.repeat(64) })
  const history = historical.evaluate()
  const historyTeam = teamRow(history, 'PL000001')
  assert.deepEqual(historyTeam, { pipeline: 'PL000001', generation: 2, currency: 'HKD', code: 'NO_CLOSED_EPISODES' })
  assert.equal(historyTeam.netPnl, undefined)
  assert.equal(accountRow(history).review.netPnl, 5)
  assert.match(describePaperEvaluation(history), /PL000001 第 2 版 HKD：尚无完整回合。/)

  const open = scenario()
  open.team({ pipeline: 'PL000001', generation: 2, symbols: ['700.HK'], strategy: STRATEGY })
  open.trade({ pipeline: 'PL000001', side: 'Buy', amount: 100, fee: 2, at: '2026-12-03T10:00:00+08:00', digest: 'b'.repeat(64) })
  open.trade({ pipeline: 'PL000001', side: 'Sell', amount: 110, fee: 3, at: '2026-12-04T10:00:00+08:00', realized: 5, digest: 'b'.repeat(64) })
  open.trade({ pipeline: 'PL000001', side: 'Buy', amount: 100, fee: 2, at: '2026-12-07T10:00:00+08:00' })
  open.ledger.positions['700.HK'] = { symbol: '700.HK', currency: 'HKD', book: 'paper', quantity: 1, avgCost: 102, pipeline: 'PL000001' }
  const opening = open.evaluate()
  const openAccount = accountRow(opening), openTeam = teamRow(opening, 'PL000001')
  assert.equal(openAccount.available, true)
  assert.equal(openAccount.completedCycles, 1)
  assert.equal(openAccount.openSymbols, 1)
  assert.equal(openAccount.review.netPnl, 5)
  assert.equal(openAccount.unfinishedCycleFees, 2)
  assert.equal(openAccount.currentReturn, null)
  assert.deepEqual(openTeam, { pipeline: 'PL000001', generation: 2, currency: 'HKD', code: 'NO_CLOSED_EPISODES' })
  assert.equal(openTeam.netPnl, undefined)
  const openText = describePaperEvaluation(opening)
  assert.match(openText, /未结束回合另有费用 2\.00，不计入已结束回合。当前仍有持仓/)
  assert.doesNotMatch(openText, /PL000001 第 2 版 HKD：0 回合/)
  assert.doesNotMatch(openText, /PL000001 第 2 版 HKD：.*净损益/)
})

await s.run()
