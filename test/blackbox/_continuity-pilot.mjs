// Offline, isolated paper-team continuity driver for the pilot child role.
// It drives the plugin only through real HTTP routes and registered tools, and
// verifies the persisted SQLite rows and paper ledger after shutting it down.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { boot, home, cleanup, gate } from './_env.mjs'
import { fakeToken, installFakeBroker } from './_fake.mjs'
import { normalizeTeamSpec } from '../../lib/team/spec.js'
import {
  DAYS, SLOT_MINUTES,
  slotTime, slotId, readPaper, readTeam,
  assertClock, assertDone, assertPaperSettlement, assertFridayPaper, assertLedgerClean,
} from './_continuity-ledger.mjs'

const PIPE = 'PL000001'
const EVERY_MINUTES = 30
const LEASE_MS = 300_000
const THESIS = '这是本地模拟盘自动化回归使用的虚构证据与固定行情，只用于验证受信操作员提案审核执行和风险边界，不构成投资判断。'
const DESKTOP = { origin: undefined, 'sec-fetch-site': undefined, 'x-longbridge-operator': '1' }

const RAW = {
  apiVersion: 'team/v2', kind: 'TradingTeam',
  metadata: { pipeline: PIPE, generation: 1 },
  spec: {
    mode: 'paper', pool: 'short', currency: 'HKD', capital: 60000, symbols: ['9988.HK'],
    schedule: { timezone: 'Asia/Hong_Kong', everyMinutes: EVERY_MINUTES, pilotUntil: '2026-12-08T16:00:00+08:00' },
    runtime: { requireCycle: true, leaseSeconds: LEASE_MS / 1000 },
    risk: {
      maxOrderNotional: 10000, maxDailyNotional: 20000, maxOrdersPerDay: 2, maxOrdersPerCycle: 1,
      maxMarketDataAgeMs: 60000, minThesisChars: 40, minEvidence: 1,
    },
  },
}
const SPEC = normalizeTeamSpec(RAW)

const realNow = Date.now
let time = slotTime('2026-11-30', 570)
Date.now = () => time
const fake = installFakeBroker({ now: () => time })

const WEEK_SCENARIOS = [
  { key: 'full', skip: null },
  { key: 'monday', skip: { date: '2026-11-30', minute: 780 } },
  { key: 'thursday', skip: { date: '2026-12-03', minute: 780 } },
]

// Independent expected grid: the five-day window always has these 55 slots.
// Missing/complete results below are a set difference against this grid and
// the persisted, independently checked rows, never against the skip directive.
const EXPECTED_WEEK_SLOTS = DAYS.slice(0, 5).flatMap(date => SLOT_MINUTES.map(minute => {
  const hh = String(Math.floor(minute / 60)).padStart(2, '0')
  const mm = String(minute % 60).padStart(2, '0')
  return {
    date, minute, slot: slotId(PIPE, date, minute),
    label: `${date}T${hh}:${mm}+08:00`,
  }
}))

const cents = value => Math.round(value * 100) / 100
// Report what the settled paper ledger actually contains (rounded to cents),
// rather than copying the expected settlement constants into the result.
function settlementOf(paper) {
  const sell = paper.orders.at(-1)
  return {
    gross: cents(paper.orders.reduce((sum, order) => sum +
      (order.side === 'Buy' ? -1 : 1) * order.avgFillPrice * order.quantity, 0)),
    fees: cents(paper.orders.reduce((sum, order) => sum + order.fees.total, 0)),
    net: cents(sell.realizedPnl),
    cash: cents(paper.cash.HKD),
  }
}

// Count every broker capability the fake exposes. Mutating methods absent from
// the fake get a throwing stub; the count and any caught exception both make
// the run fail, even if production code swallowed the error.
const tradeCalls = Object.create(null)
const tradeErrors = []
const TRADE_WRITE_METHODS = ['submitOrder', 'cancelOrder', 'replaceOrder', 'confirmOrder', 'executeOrder', 'amendOrder']
const trade = fake.contexts.trade
for (const [name, original] of Object.entries(trade)) {
  if (typeof original !== 'function') continue
  trade[name] = async (...args) => {
    tradeCalls[name] = (tradeCalls[name] || 0) + 1
    try {
      return await original.apply(trade, args)
    } catch (error) {
      tradeErrors.push(error)
      throw error
    }
  }
}
for (const name of TRADE_WRITE_METHODS) {
  if (typeof trade[name] === 'function') continue
  trade[name] = async () => {
    tradeCalls[name] = (tradeCalls[name] || 0) + 1
    const error = new Error(`offline continuity denied unexpected broker call: ${name}`)
    error.code = 'CONTINUITY_BROKER_CALL_DENIED'
    tradeErrors.push(error)
    throw error
  }
}

function assertNoTradeCalls() {
  assert.deepEqual(tradeErrors, [], 'no caught broker trade exception is allowed')
  for (const [name, count] of Object.entries(tradeCalls)) {
    assert.equal(count, 0, `broker trade method ${name} was called ${count} time(s)`)
  }
}

function createFixture(name, startAt) {
  const dir = join(home(), name)
  mkdirSync(dir, { recursive: true })
  const files = {
    credentialsFile: join(dir, 'credentials.json'),
    paperCredentialsFile: join(dir, 'paper-credentials.json'),
    auditFile: join(dir, 'audit.jsonl'),
    paperFile: join(dir, 'paper.json'),
    evidenceFile: join(dir, 'evidence.json'),
    stateFile: join(dir, 'state.json'),
    pipelinesFile: join(dir, 'pipelines.json'),
    crewsFile: join(dir, 'crews.json'),
    poolsFile: join(dir, 'pools.json'),
    forecastsFile: join(dir, 'forecasts.json'),
    learningFile: join(dir, 'learning.json'),
    backtestFile: join(dir, 'backtest.json'),
  }
  writeFileSync(files.credentialsFile, JSON.stringify({ appKey: 'key', appSecret: 'secret', accessToken: fakeToken() }))
  // A fresh local paper ledger that predates the scenario clock.
  writeFileSync(files.paperFile, JSON.stringify({
    version: 3, createdAt: new Date(startAt - 1000).toISOString(), seq: 0,
    cash: { HKD: 1000000, USD: 100000, CNH: 500000 }, positions: {}, shorts: {}, orders: [], adjustments: [],
    realized: { short: 0, long: 0, unassigned: 0 },
  }))
  return files
}

function bootScenario(files) {
  return boot({
    mode: 'paper', paperOnly: true, toolExposure: 'custom', toolsets: { intel: true, market: true },
    credentialsFile: files.credentialsFile, paperCredentialsFile: files.paperCredentialsFile,
    auditFile: files.auditFile, paperFile: files.paperFile, evidenceFile: files.evidenceFile,
    stateFile: files.stateFile, pipelinesFile: files.pipelinesFile, crewsFile: files.crewsFile,
    poolsFile: files.poolsFile, forecastsFile: files.forecastsFile, learningFile: files.learningFile,
    backtestFile: files.backtestFile, teamPilotSpecs: [RAW],
    useCli: false, publicQuotes: false, verifyEvidence: false, watchdogEnabled: false,
  })
}

class Client {
  constructor(app) { this.app = app }
  call(body, headers) {
    return this.app.call('/api/longbridge-trader/action', { method: 'POST', body, headers })
  }
  async action(body, headers) {
    const res = await this.call(body, headers)
    assert.equal(res.status, 200, `${body.action} expected 200, got ${res.status}: ${res.text}`)
    return res.json.data
  }
  async refusal(body, code, headers) {
    const res = await this.call(body, headers)
    assert.notEqual(res.status, 200, `${body.action} expected refusal ${code}, got 200: ${res.text}`)
    assert.equal(res.json?.error?.code, code, `${body.action} expected ${code}: ${res.text}`)
    return res.json?.error
  }
  async startCycle() {
    return this.action({ action: 'team-cycle-start', pipeline: PIPE, digest: SPEC.digest })
  }
  finishCycle(cycle) {
    return this.action({ action: 'team-cycle-finish', pipeline: PIPE, fence: cycle.fence })
  }
  proposal(cycle, side, key) {
    return {
      action: 'team-paper-propose', confirm: 'PROPOSE_LOCAL_PAPER', pipeline: PIPE,
      digest: SPEC.digest, fence: cycle.fence, clientRequestId: key, symbol: '9988.HK', side, quantity: 100,
      confidence: 0.75, thesis: THESIS, evidenceIds: ['E000001'],
    }
  }
  ticketAction(cycle, phase, ticketId) {
    return {
      action: `team-paper-${phase}`, pipeline: PIPE, digest: SPEC.digest, fence: cycle.fence,
      ticketId, confirm: `${phase.toUpperCase()}_LOCAL_PAPER`,
    }
  }
  resume(first, confirm = 'RESUME_EMPTY_PAPER_CYCLE', digest = SPEC.digest) {
    return this.action({
      action: 'team-cycle-resume', pipeline: PIPE, digest, fence: first.fence, confirm,
    }, DESKTOP)
  }
  async snapshot() {
    const res = await this.app.call('/api/longbridge-trader/snapshot')
    assert.equal(res.status, 200, res.text)
    return res.json.data
  }
  async evaluation() {
    const text = await this.app.tools.get('lb_observe').execute({ view: 'evaluation', format: 'json' }, {})
    const envelope = typeof text === 'string' ? JSON.parse(text) : text
    return envelope?.data ?? envelope
  }
}

async function setupPilot(client, now) {
  await client.action({
    action: 'pipeline-create',
    pipeline: { name: 'pilot', theme: 'pilot', pool: 'short', capital: 60000, currency: 'HKD', symbols: ['9988.HK'], markets: ['HK'] },
  })
  const opened = await client.action({ action: 'crew-open', pipeline: PIPE })
  assert.match(opened.brief, /crew="[A-F0-9]+"/)
  await client.app.tools.get('lb_evidence').execute({
    action: 'add', symbol: '9988.HK', pipeline: PIPE,
    url: 'https://www.hkexnews.hk/listedco/listconews/sehk/2026/1120/2026112000001.pdf',
    title: '测试用公司公告', summary: '测试资料', direction: 'neutral', publishedAt: new Date(now).toISOString(),
  }, {})
  const activated = await client.action({ action: 'team-pilot-activate', pipeline: PIPE, confirm: 'ACTIVATE_PAPER', digest: SPEC.digest })
  assert.equal(activated.status, 'active')
}

async function shutdown(app) {
  if (!app) return
  await app.stop()
  await app.close()
}

function assertFinishMatches(started, finished, expected) {
  assert.ok(finished?.cycle, 'finish must return the persisted cycle')
  assert.equal(finished.cycle.fence, started.fence)
  assertClock(finished.cycle, started)
  assertDone(finished.cycle, expected)
}

function eventCounts(team) {
  const counts = {}
  for (const event of team.events) counts[event.type] = (counts[event.type] || 0) + 1
  return counts
}

function verifyIntentRows(team, receipts, paper) {
  const expected = receipts.filter(receipt => receipt.intent)
  assert.equal(team.intents.length, expected.length, 'one durable intent per executed ticket')
  assert.equal(team.tickets.length, expected.length, 'one ticket binding per executed ticket')
  assert.equal(team.details.length, expected.length, 'one intent detail row per executed ticket')
  assert.equal(paper.orders.length, expected.length, 'one paper fill per executed ticket')
  const intentByKey = new Map(team.intents.map(row => [row.ticketKey, row]))
  const ticketByKey = new Map(team.tickets.map(row => [row.ticketKey, row]))
  const detailByKey = new Map(team.details.map(row => [row.ticketKey, row]))
  const paperByKey = new Map(paper.orders.map(row => [row.teamIntentKey, row]))
  assert.equal(intentByKey.size, expected.length, 'intent ticket keys are unique')
  assert.equal(ticketByKey.size, expected.length, 'ticket binding keys are unique')
  assert.equal(detailByKey.size, expected.length, 'detail ticket keys are unique')
  assert.equal(paperByKey.size, expected.length, 'paper teamIntent keys are unique')
  for (const receipt of expected) {
    const prefix = `${PIPE}:${receipt.intent.ticketId}:`
    const matches = team.intents.filter(row => row.ticketKey.startsWith(prefix))
    assert.equal(matches.length, 1, `exactly one intent matches proposed ticket ${prefix}`)
    const intent = matches[0]
    const ticket = ticketByKey.get(intent.ticketKey)
    const detail = detailByKey.get(intent.ticketKey)
    const paperOrder = paperByKey.get(intent.ticketKey)
    assert.ok(paperOrder, `paper order for ticket ${receipt.intent.ticketId} recorded`)
    assert.ok(ticket, 'ticket binding has the exact intent ticketKey')
    assert.ok(detail, 'intent detail has the exact intent ticketKey')
    assert.equal(ticket.ticketKey, intent.ticketKey)
    assert.equal(detail.ticketKey, intent.ticketKey)
    assert.equal(paperOrder.teamIntentKey, intent.ticketKey)
    assert.equal(intent.pipeline, PIPE)
    assert.equal(intent.digest, SPEC.digest)
    assert.equal(intent.slot, receipt.slot)
    assert.equal(intent.day, receipt.day)
    assert.equal(intent.currency, 'HKD')
    assert.equal(intent.state, 'completed')
    assert.equal(intent.createdAt, receipt.intent.at)
    assert.equal(intent.orderId, paperOrder.id)
    assert.equal(intent.cents, receipt.intent.side === 'buy' ? 882000 : 881000)
    assert.equal(ticket.fence, receipt.fence)
    assert.equal(detail.symbol, '9988.HK')
    assert.equal(detail.side, receipt.intent.side === 'buy' ? 'Buy' : 'Sell')
    assert.equal(detail.quantity, 100)
    assert.equal(paperOrder.ticketId, receipt.intent.ticketId)
    assert.equal(paperOrder.pipeline, PIPE)
    assert.equal(paperOrder.currency, 'HKD')
  }
  const sortedKeys = rows => rows.map(row => row.ticketKey).sort()
  assert.deepEqual(sortedKeys(team.tickets), sortedKeys(team.intents), 'ticket bindings and intents share exact keys')
  assert.deepEqual(sortedKeys(team.details), sortedKeys(team.intents), 'intent details and intents share exact keys')
  assert.deepEqual([...paperByKey.keys()].sort(), sortedKeys(team.intents), 'paper intent keys match intents exactly')
}

function verifyWeekEvidence(files, receipts, { phase }) {
  const paper = readPaper(files.paperFile)
  const team = readTeam(files.stateFile)
  assert.equal(team.cycles.length, receipts.length, `${phase}: persisted cycles == completed HTTP cycles`)
  assert.equal(team.config.length, 1)
  assert.equal(team.config[0].pipeline, PIPE)
  assert.equal(team.config[0].digest, SPEC.digest)
  assert.equal(team.config[0].generation, 1)
  assert.equal(team.config[0].status, 'active')
  const seenSlots = new Set()
  let previousFence = 0
  for (let index = 0; index < receipts.length; index += 1) {
    const receipt = receipts[index]
    const cycle = team.cycles[index]
    assert.equal(cycle.fence, receipt.fence, `${phase}: fence ${index}`)
    assert.ok(cycle.fence > previousFence, 'fences increase')
    previousFence = cycle.fence
    assert.ok(Number.isSafeInteger(cycle.fence) && cycle.fence > 0)
    assert.ok(!seenSlots.has(cycle.slot), `duplicate slot ${cycle.slot}`)
    seenSlots.add(cycle.slot)
    assertClock(cycle, receipt)
    assertDone(cycle, { reason: receipt.reason, finishedAt: receipt.finishedAt })
  }
  verifyIntentRows(team, receipts, paper)
  assert.deepEqual(team.tickets.map(row => row.ticketKey).sort(), team.intents.map(row => row.ticketKey).sort())
  assert.deepEqual(team.details.map(row => row.ticketKey).sort(), team.intents.map(row => row.ticketKey).sort())
  const counts = eventCounts(team)
  assert.equal((counts['cycle.started'] || 0), receipts.length)
  assert.equal((counts['cycle.done'] || 0), receipts.length)
  assert.equal((counts['cycle.failed'] || 0), 0)
  assert.equal((counts['cycle.resumed'] || 0), 0)
  assert.equal((counts['team.activated'] || 0), 1)
  assert.equal((counts['team.paused'] || 0), 0)
  const expectedIntents = receipts.filter(receipt => receipt.intent).length
  assert.equal((counts['cycle.ticket'] || 0), expectedIntents)
  assert.equal((counts['intent.reserved'] || 0), expectedIntents)
  assert.equal((counts['intent.completed'] || 0), expectedIntents)
  assert.ok(team.events.every(event => event.pipeline === PIPE))
  // Rebuild the expected event sequence from the HTTP receipts and compare the core fields.
  const lifecycle = team.events.filter(event => /^cycle\.(started|done|failed|resumed)$/.test(event.type))
  assert.equal(lifecycle.length, receipts.length * 2)
  for (let index = 0; index < receipts.length; index += 1) {
    const receipt = receipts[index]
    const started = lifecycle[index * 2]
    const done = lifecycle[index * 2 + 1]
    assert.equal(started.type, 'cycle.started')
    assert.equal(started.at, receipt.startedAt)
    assert.equal(started.detail.fence, receipt.fence)
    assert.equal(started.detail.slot, receipt.slot)
    assert.equal(done.type, 'cycle.done')
    assert.equal(done.at, receipt.finishedAt)
    assert.equal(done.detail.fence, receipt.fence)
    assert.equal(done.detail.intents, receipt.reason === 'intents-recorded' ? 1 : 0)
  }
  if (phase === 'friday') {
    assertFridayPaper(paper)
  } else {
    assertPaperSettlement(paper)
  }
  return { paper, team }
}

async function runWeekScenario(scenario) {
  const startAt = slotTime('2026-11-30', 570)
  time = startAt
  const files = createFixture(scenario.key, startAt)
  const receipts = []
  let app = null
  let client = null
  let buyTicketId = null
  let sellTicketId = null
  try {
    app = await bootScenario(files)
    client = new Client(app)
    await setupPilot(client, startAt)

    for (const date of DAYS.slice(0, 5)) {
      if (date === '2026-12-02') {
        // Reboot at the Wednesday open boundary, before any Wednesday round.
        const beforeReload = receipts.length
        await shutdown(app)
        app = null
        assert.equal(readTeam(files.stateFile).cycles.length, beforeReload)
        time = slotTime(date, 570)
        app = await bootScenario(files)
        client = new Client(app)
      }
      for (const minute of SLOT_MINUTES) {
        if (scenario.skip && scenario.skip.date === date && scenario.skip.minute === minute) {
          continue
        }
        time = slotTime(date, minute)
        const started = await client.startCycle()
        const cycle = started.cycle
        const expected = {
          pipeline: PIPE, digest: SPEC.digest, slot: slotId(PIPE, date, minute),
          startedAt: time, endAt: slotTime(date, minute + EVERY_MINUTES),
          leaseUntil: Math.min(slotTime(date, minute + EVERY_MINUTES), time + LEASE_MS),
        }
        assertClock(cycle, expected)
        assert.equal(cycle.state, 'running')
        let reason = 'no-intent'
        let intent = null
        if (date === '2026-12-04' && minute === 600) {
          time = slotTime(date, minute, 1000)
          const body = client.proposal(cycle, 'buy', 'continuity-buy-01')
          const first = await client.action(body, DESKTOP)
          assert.equal(first.status, 'proposed')
          assert.ok(typeof first.ticketId === 'string' && first.ticketId.length > 0)
          const second = await client.action(body, DESKTOP)
          assert.equal(second.ticketId, first.ticketId, 'repeated proposal is idempotent')
          assert.equal(second.status, 'proposed')
          const reviewed = await client.action(client.ticketAction(cycle, 'review', first.ticketId), DESKTOP)
          assert.equal(reviewed.status, 'approved')
          const executed = await client.action(client.ticketAction(cycle, 'execute', first.ticketId), DESKTOP)
          assert.equal(executed.status, 'used')
          await client.refusal(client.ticketAction(cycle, 'execute', first.ticketId), 'ALREADY_USED', DESKTOP)
          time = slotTime(date, minute, 2000)
          const finished = await client.finishCycle(cycle)
          assertFinishMatches(cycle, finished, { reason: 'intents-recorded', finishedAt: time })
          reason = 'intents-recorded'
          buyTicketId = first.ticketId
          intent = { ticketId: first.ticketId, side: 'buy', at: slotTime(date, minute, 1000) }
        } else {
          time = slotTime(date, minute, 1000)
          const finished = await client.finishCycle(cycle)
          assertFinishMatches(cycle, finished, { reason: 'no-intent', finishedAt: time })
        }
        receipts.push({
          ...expected, fence: cycle.fence, day: date, minute, reason, finishedAt: time, intent,
        })
        if (date === '2026-12-04' && minute === 600) {
          // Immediately after the round finishes, at the same clock instant,
          // a same-slot reopen is refused and persisted as no extra row.
          await client.refusal({ action: 'team-cycle-start', pipeline: PIPE, digest: SPEC.digest }, 'TEAM_CYCLE_DUPLICATE')
        }
      }
    }

    // The Friday long position is open. A read-only review must show zero
    // closed episodes, one open position, and must not change the ledger.
    const fridayBeforeReview = readFileSync(files.paperFile)
    const fridayReport = await client.action({ action: 'team-learn-report', pipeline: PIPE })
    const fridayEvaluation = await client.evaluation()
    assert.ok(readFileSync(files.paperFile).equals(fridayBeforeReview), 'Friday open-position review is read-only')
    assert.equal(fridayReport.episodes.length, 0, 'an open position produces zero closed episodes')
    assert.equal(fridayReport.open?.length, 1, 'the Friday buy is visible as one open position')
    assert.equal(fridayReport.open[0].symbol, '9988.HK')
    assert.equal(fridayReport.open[0].quantity, 100)
    assert.equal(fridayReport.open[0].orderCount, 1)
    assert.equal(fridayReport.quality?.complete, true)
    assert.equal(fridayReport.quality?.unresolved, 0)
    assert.equal(fridayReport.quality?.incompleteCompletedIntents, 0)
    assert.equal(fridayEvaluation.pilots?.rows?.length, 1)
    assert.equal(fridayEvaluation.pilots.rows[0].pipeline, PIPE)
    assert.equal(fridayEvaluation.pilots.rows[0].code, 'NO_CLOSED_EPISODES')
    assert.equal(fridayEvaluation.pilots.rows[0].closed ?? 0, 0)

    // Closed-session starts on Friday afternoon/Saturday do not create rows.
    time = slotTime('2026-12-04', 960)
    await client.refusal({ action: 'team-cycle-start', pipeline: PIPE, digest: SPEC.digest }, 'TEAM_SESSION')
    time = slotTime('2026-12-05', 600)
    await client.refusal({ action: 'team-cycle-start', pipeline: PIPE, digest: SPEC.digest }, 'TEAM_SESSION')
    await shutdown(app)
    app = null
    const friday = verifyWeekEvidence(files, receipts, { phase: 'friday' })
    assert.ok(buyTicketId)
    assert.equal(friday.team.intents.length, 1)
    assert.equal(friday.team.cycles.length, receipts.length)
    assert.equal(friday.paper.orders.length, 1)
    // Capture the Friday-persisted rows independently. The shared receipts
    // array grows again on Monday and final.team later includes that new row;
    // neither may change what the Friday report and this week's stats say.
    const fridayRows = friday.team.cycles.map(cycle => ({ ...cycle }))
    const cycleCounts = rows => ({
      done: rows.filter(cycle => cycle.state === 'done').length,
      failed: rows.filter(cycle => cycle.state === 'failed').length,
      noIntent: rows.filter(cycle => cycle.state === 'done' && cycle.reason === 'no-intent').length,
    })
    assert.deepEqual(fridayReport.cycles, cycleCounts(fridayRows),
      'Friday report cycle counts equal the rows persisted in SQLite before any cross-week work')

    // Cross-day sell only after a reload on Monday; the Friday ticket is stale and rejected.
    time = slotTime('2026-12-07', 630)
    app = await bootScenario(files)
    client = new Client(app)
    const mondayStarted = await client.startCycle()
    const mondayCycle = mondayStarted.cycle
    const mondayExpected = {
      pipeline: PIPE, digest: SPEC.digest, slot: slotId(PIPE, '2026-12-07', 630),
      startedAt: time, endAt: slotTime('2026-12-07', 660), leaseUntil: time + LEASE_MS,
    }
    assertClock(mondayCycle, mondayExpected)
    assert.equal(mondayCycle.state, 'running')
    time = slotTime('2026-12-07', 630, 1000)
    // The stale Friday ticket is refused without touching positions, cash,
    // tickets/intents, rounds, events or the paper ledger bytes.
    const staleSnapshotBefore = await client.snapshot()
    const stalePaperBefore = readFileSync(files.paperFile)
    const staleTeamBefore = readTeam(files.stateFile)
    assert.equal(staleSnapshotBefore.teamPilots?.length, 1)
    assert.deepEqual(staleSnapshotBefore.teamPilots[0].operatorTickets, [],
      'the prior Friday ticket is not an actionable current-cycle ticket after reload')
    assert.equal(staleSnapshotBefore.account?.positions?.length, 1,
      'the reloaded Monday account holds exactly one position')
    assert.equal(staleSnapshotBefore.account.positions[0].symbol, '9988.HK')
    assert.equal(staleSnapshotBefore.account.positions[0].side, 'long')
    assert.equal(staleSnapshotBefore.account.positions[0].quantity, 100)
    await client.refusal(client.ticketAction(mondayCycle, 'execute', buyTicketId), 'TEAM_STALE_TICKET', DESKTOP)
    const staleSnapshotAfter = await client.snapshot()
    assert.deepEqual(staleSnapshotAfter.account, staleSnapshotBefore.account, 'stale ticket leaves positions and cash unchanged')
    assert.deepEqual(staleSnapshotAfter.teamPilots?.[0]?.operatorTickets, staleSnapshotBefore.teamPilots?.[0]?.operatorTickets,
      'stale ticket leaves operator intent rows unchanged')
    assert.deepEqual(staleSnapshotAfter.teamPortfolio, staleSnapshotBefore.teamPortfolio)
    assert.ok(readFileSync(files.paperFile).equals(stalePaperBefore), 'stale ticket leaves paper bytes unchanged')
    const staleTeamAfter = readTeam(files.stateFile)
    assert.deepEqual(staleTeamAfter, staleTeamBefore, 'stale ticket leaves all durable team rows and events unchanged')
    const sell = await client.action(client.proposal(mondayCycle, 'sell', 'continuity-sell-01'), DESKTOP)
    assert.equal(sell.status, 'proposed')
    sellTicketId = sell.ticketId
    assert.ok(sellTicketId && sellTicketId !== buyTicketId)
    const sellReviewed = await client.action(client.ticketAction(mondayCycle, 'review', sellTicketId), DESKTOP)
    assert.equal(sellReviewed.status, 'approved')
    const sellExecuted = await client.action(client.ticketAction(mondayCycle, 'execute', sellTicketId), DESKTOP)
    assert.equal(sellExecuted.status, 'used')
    await client.refusal(client.ticketAction(mondayCycle, 'execute', sellTicketId), 'ALREADY_USED', DESKTOP)
    time = slotTime('2026-12-07', 630, 2000)
    const mondayFinished = await client.finishCycle(mondayCycle)
    assertFinishMatches(mondayCycle, mondayFinished, { reason: 'intents-recorded', finishedAt: time })
    receipts.push({
      ...mondayExpected, fence: mondayCycle.fence, day: '2026-12-07', minute: 630,
      reason: 'intents-recorded', finishedAt: time,
      intent: { ticketId: sellTicketId, side: 'sell', at: slotTime('2026-12-07', 630, 1000) },
    })

    // Refused afternoon starts are not persisted as done or failed rounds.
    const beforeClosed = receipts.length
    time = slotTime('2026-12-07', 720)
    await client.refusal({ action: 'team-cycle-start', pipeline: PIPE, digest: SPEC.digest }, 'TEAM_SESSION')
    time = slotTime('2026-12-07', 960)
    await client.refusal({ action: 'team-cycle-start', pipeline: PIPE, digest: SPEC.digest }, 'TEAM_SESSION')
    assert.equal(readTeam(files.stateFile).cycles.length, beforeClosed)

    const before = readFileSync(files.paperFile)
    const report = await client.action({ action: 'team-learn-report', pipeline: PIPE })
    const evaluation = await client.evaluation()
    assert.ok(readFileSync(files.paperFile).equals(before), 'report/evaluation are read-only')
    assert.equal(report.quality?.complete, true)
    assert.equal(report.quality?.unresolved, 0)
    assert.equal(report.quality?.incompleteCompletedIntents, 0)
    assert.equal(report.episodes.length, 1)
    const episode = report.episodes[0]
    assert.equal(episode.pipeline, PIPE)
    const reviewPaper = readPaper(files.paperFile)
    assert.deepEqual(episode.orderIds, reviewPaper.orders.map(order => order.id),
      'episode orderIds are exactly the two paper fills in order')
    assert.deepEqual(episode.cycleIds, [slotId(PIPE, '2026-12-04', 600), slotId(PIPE, '2026-12-07', 630)],
      'episode cycleIds are exactly the two persisted slot ids, not fences')
    assert.equal(episode.fees, 29.5)
    assert.equal(episode.netPnl, -39.5)
    assert.equal(episode.buyCost, 8834.75)
    assert.equal(episode.netProceeds, 8795.25)
    assert.ok(Math.abs(episode.netReturn - (-39.5 / 8834.75)) < 1e-12)
    const expectedDone = receipts.length
    const expectedNoIntent = receipts.filter(receipt => receipt.reason === 'no-intent').length
    assert.equal(report.cycles?.done, expectedDone)
    assert.equal(report.cycles?.noIntent, expectedNoIntent)
    assert.equal(report.cycles?.failed, 0)
    assert.equal(evaluation.pilots?.rows?.length, 1)
    const row = evaluation.pilots.rows[0]
    assert.equal(row.pipeline, PIPE)
    assert.equal(row.code, 'VERIFIED')
    assert.equal(row.closed, 1)
    assert.equal(row.netPnl, -39.5)
    assert.equal(row.fees, 29.5)
    assert.equal(row.sameDay, 0)
    assert.equal(row.review?.weeksWithCloses, 1)
    assert.equal(row.review?.weeks?.length, 8)
    assert.equal(row.review.weeks.filter(bucket => bucket.closed !== 0).length, 1)
    for (const [index, bucket] of row.review.weeks.slice(0, 7).entries()) {
      assert.equal(bucket.current, false, `week ${index} is a prior week`)
      assert.equal(bucket.closed, 0)
      assert.equal(bucket.carried, 0)
      assert.equal(bucket.beforeFees, null)
      assert.equal(bucket.fees, null)
      assert.equal(bucket.netPnl, null)
    }
    const week = row.review.weeks[7]
    assert.equal(week.current, true)
    assert.equal(week.monday, '2026-12-07')
    assert.equal(week.closed, 1)
    assert.equal(week.carried, 1)
    assert.equal(week.beforeFees, -10)
    assert.equal(week.fees, 29.5)
    assert.equal(week.netPnl, -39.5)

    await shutdown(app)
    app = null
    const final = verifyWeekEvidence(files, receipts, { phase: 'monday' })
    assert.ok(readFileSync(files.paperFile).equals(before), 'ledger bytes remain stable after shutdown')
    assert.equal(final.team.intents.length, 2)
    assert.equal(final.team.tickets.length, 2)
    assert.equal(final.team.details.length, 2)
    // Derive every reported weekly count from the independent 55-slot grid and
    // the Friday-persisted rows captured before Monday's cross-week cycle. A
    // skip is only an action the driver omits; it is never copied into the report.
    const expectedBySlot = new Map(EXPECTED_WEEK_SLOTS.map(entry => [entry.slot, entry]))
    const weeklyRows = fridayRows.filter(cycle => {
      assert.ok(expectedBySlot.has(cycle.slot), `unexpected persisted weekly slot ${cycle.slot}`)
      return expectedBySlot.has(cycle.slot)
    })
    const laterRows = final.team.cycles.filter(cycle => !expectedBySlot.has(cycle.slot))
    assert.equal(laterRows.length, 1, 'one Monday cross-week completion follows the persisted week')
    assert.equal(laterRows[0].slot, slotId(PIPE, '2026-12-07', 630))
    assert.equal(laterRows[0].state, 'done')
    assert.equal(final.team.cycles.length, fridayRows.length + laterRows.length)
    assert.equal(weeklyRows.length, new Set(weeklyRows.map(cycle => cycle.slot)).size,
      'at most one persisted cycle per expected weekly slot')
    const persistedSlots = new Set(weeklyRows.map(cycle => cycle.slot))
    const missing = EXPECTED_WEEK_SLOTS.filter(entry => !persistedSlots.has(entry.slot)).map(entry => entry.label)
    const completed = weeklyRows.filter(cycle => cycle.state === 'done').length
    const noIntent = weeklyRows.filter(cycle => cycle.state === 'done' && cycle.reason === 'no-intent').length
    const failed = weeklyRows.filter(cycle => cycle.state === 'failed').length
    return {
      scenario: scenario.key,
      expected: EXPECTED_WEEK_SLOTS.length,
      completed,
      noIntent,
      failed,
      missing: [...missing],
      complete: missing.length === 0 && failed === 0,
      settlement: settlementOf(final.paper),
    }
  } finally {
    if (app) await shutdown(app)
  }
}

async function runExpiryScenario() {
  const startAt = slotTime('2026-11-30', 660)
  time = startAt
  const files = createFixture('expiry', startAt)
  let app = null
  try {
    app = await bootScenario(files)
    let client = new Client(app)
    await setupPilot(client, startAt)
    time = startAt
    const before = await client.startCycle()
    const first = before.cycle
    const expected = {
      pipeline: PIPE, digest: SPEC.digest, slot: slotId(PIPE, '2026-11-30', 660),
      startedAt: startAt, endAt: slotTime('2026-11-30', 690),
      leaseUntil: startAt + LEASE_MS,
    }
    assertClock(first, expected)
    assert.equal(first.state, 'running')
    assert.deepEqual(before.context.usage, { dailyOrders: 0, dailyNotional: 0, cycleOrders: 0 })
    assert.deepEqual(before.context.remaining, { dailyOrders: 2, dailyNotional: 20000, cycleOrders: 1 })
    time = startAt + 1000
    const ticket = await client.action(client.proposal(first, 'buy', 'continuity-expiry-01'), DESKTOP)
    assert.equal(ticket.status, 'proposed')
    const reviewed = await client.action(client.ticketAction(first, 'review', ticket.ticketId), DESKTOP)
    assert.equal(reviewed.status, 'approved')

    // Just before the lease boundary the old round is still not resumable.
    time = first.leaseUntil - 1
    const body = { action: 'team-cycle-resume', pipeline: PIPE, digest: SPEC.digest, fence: first.fence, confirm: 'RESUME_EMPTY_PAPER_CYCLE' }
    await client.refusal(body, 'TEAM_CYCLE_RESUME', DESKTOP)
    time = first.leaseUntil
    const view = (await client.snapshot()).teamPilots?.[0]
    assert.equal(view?.cycleWindow?.state, 'resumable')
    assert.deepEqual(view?.operatorTickets, [], 'an expired lease exposes no stale operator tickets')
    await client.refusal({ ...body, confirm: 'ACTIVATE_PAPER' }, 'CONFIRM_REQUIRED', DESKTOP)
    const resumed = await client.resume(first)
    const second = resumed.cycle
    const resumedExpected = {
      pipeline: PIPE, digest: SPEC.digest, slot: first.slot,
      startedAt: first.leaseUntil, endAt: expected.endAt,
      leaseUntil: Math.min(expected.endAt, first.leaseUntil + LEASE_MS),
    }
    assert.equal(second.fence, first.fence + 1)
    assert.equal(second.state, 'running')
    assertClock(second, resumedExpected)
    assert.deepEqual(resumed.context.usage, before.context.usage)
    assert.deepEqual(resumed.context.remaining, before.context.remaining)
    await client.refusal(client.ticketAction(second, 'execute', ticket.ticketId), 'TEAM_STALE_TICKET', DESKTOP)
    time = first.leaseUntil + 1000
    const finished = await client.finishCycle(second)
    assertFinishMatches(second, finished, { reason: 'no-intent', finishedAt: time })
    // Neither a second resume of the same slot nor opening it again may add a row.
    await client.refusal(body, 'TEAM_CYCLE_RESUME', DESKTOP)
    await client.refusal({ action: 'team-cycle-start', pipeline: PIPE, digest: SPEC.digest }, 'TEAM_CYCLE_DUPLICATE')

    await shutdown(app)
    app = null
    const team = readTeam(files.stateFile)
    const paper = readPaper(files.paperFile)
    assert.equal(team.cycles.length, 2)
    assert.equal(team.cycles[0].fence, first.fence)
    assertClock(team.cycles[0], expected)
    assert.equal(team.cycles[0].state, 'failed')
    assert.equal(team.cycles[0].finishedAt, first.leaseUntil)
    assert.equal(team.cycles[0].reason, 'CYCLE_EXPIRED')
    assert.equal(team.cycles[1].fence, second.fence)
    assertClock(team.cycles[1], resumedExpected)
    assert.equal(team.cycles[1].state, 'done')
    assert.equal(team.cycles[1].finishedAt, time)
    assert.equal(team.cycles[1].reason, 'no-intent')
    assert.equal(new Set(team.cycles.map(row => row.slot)).size, 1)
    assert.equal(team.config.length, 1)
    assert.equal(team.config[0].status, 'active')
    assert.equal(team.intents.length, 0)
    assert.equal(team.tickets.length, 1)
    assert.ok(team.tickets[0].ticketKey.startsWith(`${PIPE}:${ticket.ticketId}:`))
    assert.equal(team.tickets[0].fence, first.fence)
    assert.equal(team.details.length, 0)
    assertLedgerClean(paper)
    const counts = eventCounts(team)
    assert.equal(counts['cycle.started'], 1)
    assert.equal(counts['cycle.failed'], 1)
    assert.equal(counts['cycle.resumed'], 1)
    assert.equal(counts['cycle.done'], 1)
    assert.equal(counts['cycle.ticket'], 1)
    assert.equal(counts['intent.reserved'] || 0, 0)
    assert.equal(counts['team.activated'], 1)
    assert.equal(counts['team.paused'] || 0, 0)
    const events = team.events
    const failed = events.find(event => event.type === 'cycle.failed')
    assert.equal(failed.fence ?? failed.detail.fence, first.fence)
    assert.equal(failed.detail.reason, 'CYCLE_EXPIRED')
    assert.equal(failed.at, first.leaseUntil)
    const resumedEvent = events.find(event => event.type === 'cycle.resumed')
    assert.equal(resumedEvent.at, first.leaseUntil)
    assert.equal(resumedEvent.detail.fence, second.fence)
    assert.equal(resumedEvent.detail.previousFence, first.fence)
    const done = events.find(event => event.type === 'cycle.done')
    assert.equal(done.at, time)
    assert.equal(done.detail.fence, second.fence)
    assert.equal(done.detail.intents, 0)
    return {
      attempts: team.cycles.length,
      slots: new Set(team.cycles.map(row => row.slot)).size,
      recovered: team.events.filter(event => event.type === 'cycle.resumed').length,
    }
  } finally {
    if (app) await shutdown(app)
  }
}

async function runPauseScenario() {
  const startAt = slotTime('2026-11-30', 600)
  time = startAt
  const files = createFixture('pause', startAt)
  let app = null
  try {
    app = await bootScenario(files)
    let client = new Client(app)
    await setupPilot(client, startAt)
    time = startAt
    const first = (await client.startCycle()).cycle
    const firstExpected = {
      pipeline: PIPE, digest: SPEC.digest, slot: slotId(PIPE, '2026-11-30', 600),
      startedAt: startAt, endAt: slotTime('2026-11-30', 630), leaseUntil: startAt + LEASE_MS,
    }
    assertClock(first, firstExpected)
    time = startAt + 1000
    const pauseAt = time
    const paused = await client.action({ action: 'team-pilot-pause', pipeline: PIPE })
    assert.equal(paused.status, 'paused')
    assert.equal((await client.snapshot()).teamPilots[0].status, 'paused')

    // Reboot at the same time: the paused deployment must stay paused.
    await shutdown(app)
    app = await bootScenario(files)
    client = new Client(app)
    time = pauseAt
    const resumeBody = { action: 'team-cycle-resume', pipeline: PIPE, digest: SPEC.digest, fence: first.fence, confirm: 'RESUME_EMPTY_PAPER_CYCLE' }
    await client.refusal(resumeBody, 'TEAM_CYCLE_RESUME', DESKTOP)
    // Even after the old lease has fully elapsed, the same paused slot must
    // still refuse resume (not merely because the lease is not yet due).
    time = first.leaseUntil
    await client.refusal(resumeBody, 'TEAM_CYCLE_RESUME', DESKTOP)
    const pausedAfterReload = (await client.snapshot()).teamPilots[0].status === 'paused'
    assert.equal(pausedAfterReload, true)
    assert.equal(readTeam(files.stateFile).config[0].status, 'paused')
    assert.equal(readTeam(files.stateFile).cycles[0].finishedAt, pauseAt)
    assert.equal(readTeam(files.stateFile).cycles[0].reason, 'operator')
    // Advancing to the next slot does not turn the paused deployment into an open one.
    time = slotTime('2026-11-30', 630)
    await client.refusal({ action: 'team-cycle-start', pipeline: PIPE, digest: SPEC.digest }, 'TEAM_NOT_READY')
    const activated = await client.action({ action: 'team-pilot-activate', pipeline: PIPE, confirm: 'ACTIVATE_PAPER', digest: SPEC.digest })
    assert.equal(activated.status, 'active')
    const second = (await client.startCycle()).cycle
    const secondExpected = {
      pipeline: PIPE, digest: SPEC.digest, slot: slotId(PIPE, '2026-11-30', 630),
      startedAt: time, endAt: slotTime('2026-11-30', 660), leaseUntil: time + LEASE_MS,
    }
    assertClock(second, secondExpected)
    assert.equal(second.fence, first.fence + 1)
    assert.equal(second.state, 'running')
    time += 1000
    const finishAt = time
    const finished = await client.finishCycle(second)
    assertFinishMatches(second, finished, { reason: 'no-intent', finishedAt: finishAt })

    await shutdown(app)
    app = null
    const team = readTeam(files.stateFile)
    const paper = readPaper(files.paperFile)
    assert.equal(team.cycles.length, 2)
    assert.equal(team.cycles[0].fence, first.fence)
    assertClock(team.cycles[0], firstExpected)
    assert.equal(team.cycles[0].state, 'failed')
    assert.equal(team.cycles[0].finishedAt, pauseAt)
    assert.equal(team.cycles[0].reason, 'operator')
    assert.equal(team.cycles[1].fence, second.fence)
    assertClock(team.cycles[1], secondExpected)
    assert.equal(team.cycles[1].state, 'done')
    assert.equal(team.cycles[1].finishedAt, finishAt)
    assert.equal(team.cycles[1].reason, 'no-intent')
    assert.equal(new Set(team.cycles.map(row => row.slot)).size, 2)
    assert.equal(team.config.length, 1)
    assert.equal(team.config[0].status, 'active')
    assert.equal(team.intents.length, 0)
    assert.equal(team.tickets.length, 0)
    assert.equal(team.details.length, 0)
    assertLedgerClean(paper)
    const counts = eventCounts(team)
    assert.equal(counts['cycle.started'], 2)
    assert.equal(counts['cycle.failed'], 1)
    assert.equal(counts['cycle.done'], 1)
    assert.equal(counts['cycle.resumed'] || 0, 0)
    assert.equal(counts['team.paused'], 1)
    assert.equal(counts['team.activated'], 2)
    assert.equal(counts['intent.reserved'] || 0, 0)
    const pauseEvent = team.events.find(event => event.type === 'team.paused')
    assert.equal(pauseEvent.at, pauseAt)
    assert.equal(pauseEvent.detail.reason, 'operator')
    const failed = team.events.find(event => event.type === 'cycle.failed')
    assert.equal(failed.at, pauseAt)
    assert.equal(failed.detail.fence, first.fence)
    assert.equal(failed.detail.reason, 'operator')
    const done = team.events.find(event => event.type === 'cycle.done')
    assert.equal(done.at, finishAt)
    assert.equal(done.detail.fence, second.fence)
    assert.equal(done.detail.intents, 0)
    return { paused: pausedAfterReload }
  } finally {
    if (app) await shutdown(app)
  }
}

export async function run() {
  try {
    gate.admitted = true
    gate.browser = true
    gate.crossOrigin = null
    const weeks = []
    for (const scenario of WEEK_SCENARIOS) weeks.push(await runWeekScenario(scenario))
    const expired = await runExpiryScenario()
    const paused = await runPauseScenario()
    assertNoTradeCalls()
    assert.equal(fake.state.submitted.length, 0, 'local paper never submits a broker order')
    assert.equal(fake.state.cancelled.length, 0)
    assert.equal(fake.state.orders.length, 0)
    return {
      weeks,
      interruptions: {
        attempts: expired.attempts,
        slots: expired.slots,
        recovered: expired.recovered,
        paused: paused.paused,
      },
    }
  } finally {
    Date.now = realNow
    fake.restore()
    cleanup()
  }
}
