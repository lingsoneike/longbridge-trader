// Validation only. Everything below runs in _env's disposable home, with the model
// fetch replaced, an in-memory broker, synthetic Host peers and a fixture Actor.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizeTeamSpec } from './longbridge-trader/lib/team/spec.js'
import { setContextsProvider } from './longbridge-trader/lib/sdk.js'
import { fakeToken } from './longbridge-trader/test/blackbox/_fake.mjs'
import { gate, home } from './longbridge-trader/test/blackbox/_env.mjs'

const realNow = Date.now
const readJson = path => JSON.parse(readFileSync(path, 'utf8'))
export function simulatorHarness(fake, cold = null) {
  const origin = realNow()
  const start = cold?.now ?? Date.parse('2026-11-30T10:00:00+08:00')
  let shift = 0, hidden = cold?.hidden, active = false, deniedWrites = 0, reads = 0
  Date.now = () => start + (realNow() - origin) + shift
  const quoteFile = join(home(), 'fixture-quote-only.json')
  writeFileSync(quoteFile, JSON.stringify({ appKey: 'fixture-quote', appSecret: 'offline', accessToken: fakeToken() }))
  const base = fake.contexts.trade
  const deny = () => { deniedWrites++; assert.fail('write outside explicit fixture window') }
  const trade = {
    ...base,
    async todayOrders(query) {
      reads++
      return (await base.todayOrders(query)).filter(row => row.remark !== hidden)
    },
    async submitOrder(request) {
      if (active !== request.remark) return deny()
      active = false
      const answer = await base.submitOrder(request)
      Object.assign(fake.state.orders.at(-1), { status: 'New', executedQuantity: 0, executedPrice: 0 })
      if (hidden) throw Object.assign(new Error('lost reply'), { code: 'ECONNRESET' })
      return answer
    },
    async cancelOrder(id) {
      if (active !== `cancel:${id}`) return deny()
      active = false
      return base.cancelOrder(id)
    },
    replaceOrder: deny,
  }
  setContextsProvider(creds => {
    assert(['fixture-paper', 'fixture-quote'].includes(creds.appKey))
    return { ...fake.contexts, trade: creds.appKey === 'fixture-paper' ? trade : { ...base, submitOrder: deny, cancelOrder: deny, replaceOrder: deny } }
  })
  const capital = 200000
  const caps = { maxOrderNotional: 45000, maxDailyNotional: 90000, maxDailyOrders: 2 }
  function configure(config, pipeline, mode) {
    Object.assign(config, { credentialsFile: quoteFile, toolExposure: 'custom', toolsets: { intel: true },
      verifyEvidence: false, liveFillWaitMs: 0, watchdogEnabled: false,
      allowBrokerPaperOrders: mode === 'broker-paper', allowAgentPaperPairing: mode === 'broker-paper',
      evidenceFile: join(home(), `${mode}-evidence.json`) })
    if (mode === 'paper') config.teamPilotSpecs = [{ apiVersion: 'team/v2', kind: 'TradingTeam', metadata: { pipeline, generation: 1 }, spec: {
      mode, pool: 'short', currency: 'HKD', capital, symbols: ['700.HK'],
      schedule: { timezone: 'Asia/Hong_Kong', everyMinutes: 30, pilotUntil: '2026-12-02T16:00:00+08:00' },
      runtime: { requireCycle: true, leaseSeconds: 300 },
      risk: { maxOrderNotional: 45000, maxDailyNotional: 90000, maxOrdersPerDay: 2, maxOrdersPerCycle: 1, maxMarketDataAgeMs: 60000, minThesisChars: 40, minEvidence: 1 },
    } }]
  }
  async function afterReview({ app, mode, config, pipeline, draft, runId, action, data, prefix }) {
    const panel = body => data(action(app, body))
    const snapshot = () => data(app.call(`${prefix}/snapshot`))
    const refused = async (body, code) => {
      const response = await action(app, body)
      assert.notEqual(response.status, 200, response.text)
      assert.equal(response.json.error.code, code, response.text)
    }
    const browserOnly = async body => {
      gate.browser = false
      try { await refused(body, 'BROWSER_OPERATOR_REQUIRED') } finally { gate.browser = true }
    }
    const live = await app.call(`${prefix}/mode`, { method: 'POST', body: { mode: 'live', confirm: 'LIVE' } })
    assert.equal(live.json.error.code, 'PAPER_ONLY')
    for (const name of ['lb_propose', 'lb_review', 'lb_execute_ticket', 'lb_cancel']) assert(!app.tools.has(name))
    const before = await snapshot()
    assert.equal(before.mode, mode)
    assert.deepEqual(before.orders.rows, [])
    assert.deepEqual(fake.state.submitted, [])
    assert.deepEqual(mode === 'paper' ? before.teamPilots[0].operatorTickets : before.brokerPaperOperatorTickets, [])
    // Insufficient-data output is NOT trade evidence. Simulate a separate human
    // decision and independent evidence, never promote the model's text or score.
    assert.equal(draft.confidence, 0.2)
    await app.tools.get('lb_evidence').execute({ action: 'add', pipeline, symbol: draft.symbol,
      url: 'https://www.hkexnews.hk/listedco/listconews/sehk/2026/1130/fixture.pdf', kind: 'filing',
      title: 'Independent synthetic fixture', publishedAt: new Date(Date.now()).toISOString() }, {})
    const proposal = { pipeline, symbol: draft.symbol, side: 'buy', quantity: 100, confidence: 0.75,
      thesis: 'Independent offline operator scenario; synthetic evidence only, not a recommendation.', evidenceIds: ['E000001'] }
    if (mode === 'paper') {
      assert(!app.tools.has('lb_agent_paper_pairing'))
      const { digest } = normalizeTeamSpec(config.teamPilotSpecs[0])
      await panel({ action: 'team-pilot-activate', pipeline, confirm: 'ACTIVATE_PAPER', digest })
      const { cycle: { fence } } = await panel({ action: 'team-cycle-start', pipeline, digest })
      const phase = (name, ticketId) => ({ action: `team-paper-${name}`, pipeline, digest, fence, ticketId, confirm: `${name.toUpperCase()}_LOCAL_PAPER` })
      const request = { ...phase('propose'), ...proposal, clientRequestId: 'independent-local-buy' }
      await browserOnly(request)
      const ticket = await panel(request)
      assert.equal(ticket.status, 'proposed')
      assert.deepEqual(await panel(request), ticket)
      const review = phase('review', ticket.ticketId)
      await browserOnly(review)
      assert.equal((await panel(review)).status, 'approved')
      const execute = phase('execute', ticket.ticketId)
      await refused({ ...execute, fence: fence + 1 }, 'TEAM_STALE_CYCLE')
      await browserOnly(execute)
      assert.deepEqual((await snapshot()).account.positions, [])
      assert.equal((await panel(execute)).status, 'used')
      await refused(execute, 'ALREADY_USED')
      assert.equal((await panel({ action: 'team-cycle-finish', pipeline, fence })).cycle.reason, 'intents-recorded')
      const final = await snapshot()
      assert.equal(final.teamPilots[0].unresolved, 0)
      assert.equal(final.account.positions[0].quantity, 100)
      const rows = readJson(config.paperFile).orders
      assert.equal(rows.length, 1)
      assert.equal(rows[0].symbol, draft.symbol)
      assert.equal(rows[0].pipeline, pipeline)
      assert.equal(rows[0].ticketId, ticket.ticketId)
      assert.ok(rows[0].teamIntentKey)
      assert.deepEqual(rows[0].evidenceIds, proposal.evidenceIds)
      assert.deepEqual(fake.state.submitted, [])
      console.log(`PASS: ${mode} ${pipeline} reviewed ${runId}; separate operator cycle ${fence}, signed ${ticket.ticketId}, ledger ${rows[0].id}, 0 unresolved; no broker`)
    } else {
      const agent = { id: 'independent-fixture-trader' }
      const tool = async (key, args, actor = agent) => JSON.parse(await app.tools.get(`lb_agent_paper_${key}`).execute(args, { agent: actor }))
      const bind = async (kind, permission) => {
        const { requestId } = await tool('pairing', {})
        const body = { action: 'agent-paper-pairing-bind', requestId, pipeline, confirm: `BIND_AGENT_PAPER_${kind}` }
        await browserOnly(body)
        assert.deepEqual((await panel(body)).permissions, ['inspect', permission])
      }
      async function approve(op, args) {
        const request = await tool(`request_${op}`, args)
        assert.ok(request.requestId)
        const body = { action: `agent-paper-${op === 'submit' ? 'request' : op}-approve`, pipeline,
          requestId: request.requestId, confirm: `AUTHORIZE_ONE_PAPER_${op.toUpperCase()}` }
        await browserOnly(body)
        await assert.rejects(tool(`execute_${op}`, args), /AGENT_PAPER_APPROVAL_REQUIRED/)
        assert.deepEqual(await panel(body), { approved: true, submitted: false })
        await refused(body, 'AGENT_PAPER_REQUEST_EXPIRED')
        await assert.rejects(tool(`execute_${op}`, args, { ...agent }), /AGENT_PAPER_APPROVAL_REQUIRED/)
      }
      await assert.rejects(tool('scope', { pipeline }), /AGENT_PAPER_SCOPE/)
      for (const loseReply of [false, true]) {
        const count = Number(loseReply)
        await bind('PROPOSE', 'propose')
        const scope = await tool('scope', { pipeline })
        assert.equal(scope.team.enabled, true)
        assert.equal(scope.evidence[0].id, proposal.evidenceIds[0])
        assert.equal((await tool('quote_health', { pipeline, symbol: draft.symbol })).fresh, true)
        const order = { ...proposal, price: 410 - count, clientRequestId: `independent-broker-${count}` }
        const ticket = await tool('propose', order)
        assert.equal(ticket.status, 'proposed')
        assert.deepEqual(await tool('propose', order), ticket)
        const args = { pipeline, ticketId: ticket.ticketId }
        await assert.rejects(tool('review', args), /AGENT_PAPER_SCOPE/)
        const review = { action: 'broker-paper-review', ticketId: ticket.ticketId, confirm: 'REVIEW_BROKER_PAPER' }
        await browserOnly(review)
        assert.equal((await panel(review)).status, 'approved')
        assert.deepEqual(await tool('preflight', args), { ...args, venue: 'broker-paper', checksPassed: true,
          reconcileChecked: true, readOnly: true, authorized: false, submitted: false })
        await assert.rejects(tool('request_submit', args), /AGENT_PAPER_SCOPE/)
        await bind('TRADE_REQUEST', 'trade')
        await approve('submit', args)
        assert.equal(fake.state.submitted.length, count)
        const remark = `lbt:${ticket.ticketId}`
        const intent = () => readJson(config.stateFile).liveOrders.find(row => row.ticketId === ticket.ticketId)
        active = remark
        if (!loseReply) {
          assert.equal((await tool('execute_submit', args)).status, 'used')
          const orderId = fake.state.orders.at(-1).orderId
          assert.equal(intent()?.orderId, orderId)
          const row = (await snapshot()).orders.rows.find(item => item.id === orderId)
          assert.equal(row?.cancelable, true)
          assert.equal(row.replaceable, false)
          const cancel = { pipeline, orderId }
          await approve('cancel', cancel)
          assert.deepEqual(fake.state.cancelled, [])
          active = `cancel:${orderId}`
          assert.deepEqual(await tool('execute_cancel', cancel), { orderId, cancelAcknowledged: true })
          await assert.rejects(tool('execute_cancel', cancel), /AGENT_PAPER_(ORDER_SCOPE|APPROVAL_REQUIRED)/)
          assert.deepEqual(fake.state.cancelled, [orderId])
          shift += 9000
          const closed = (await snapshot()).orders
          assert.equal(closed.note, null)
          assert.deepEqual(closed.rows, [])
          assert.equal(intent()?.state, 'settled')
        } else {
          hidden = remark
          await assert.rejects(tool('execute_submit', args), { code: 'BROKER_UNCONFIRMED' })
          assert.equal(intent()?.state, 'unknown')
          await assert.rejects(tool('execute_submit', args), /AGENT_PAPER_APPROVAL_REQUIRED/)
          assert.equal(intent()?.state, 'unknown')
          assert.equal(readJson(config.stateFile).tickets.find(t => t.id === ticket.ticketId)?.status, 'unconfirmed')
          // Keep the broker row invisible through the restart. A missing row is
          // not a rejection, even after the reconciliation grace period.
          shift += 310000
        }
        assert.equal(active, false)
        await assert.rejects(tool('execute_submit', args), /AGENT_PAPER_APPROVAL_REQUIRED/)
        assert.equal(fake.state.submitted.length, count + 1)
        assert.equal(fake.state.orders.at(-1).remark, remark)
      }
      await panel({ action: 'agent-paper-pairing-revoke', pipeline, confirm: 'REVOKE_AGENT_PAPER_PIPELINE' })
      await assert.rejects(tool('scope', { pipeline }), /AGENT_PAPER_SCOPE/)
      console.log(`PASS: ${mode} ${pipeline} reviewed ${runId}; separate fixture Actor, paired proposal, human review, preflight, one-shot submit/cancel, lost second reply held across shutdown without resubmit`)
    }
    assert.equal(deniedWrites, 0)
  }
  function coldRestart({ mode, pipeline }) {
    const child = fileURLToPath(new URL('./cold-simulator-child.mjs', import.meta.url))
    const input = JSON.stringify({ parent: process.pid, root: home(), mode, pipeline, now: Date.now(), hidden, orders: fake.state.orders })
    const result = spawnSync(process.execPath, [child], { input, encoding: 'utf8', timeout: 30000, windowsHide: true,
      env: { ELECTRON_RUN_AS_NODE: '1', SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP,
        HOME: home(), USERPROFILE: home() } })
    if (result.error) throw result.error
    assert.equal(result.status, 0, `${mode} cold restart failed: ${result.signal ?? ''}\n${result.stderr}\n${result.stdout}`)
    assert.ok(result.stdout.includes(`PASS: ${mode} cold process ${result.pid};`), result.stdout)
    process.stdout.write(result.stdout)
  }
  async function afterRestart({ app, config, mode, pipeline, data, action, prefix }) {
    if (mode === 'broker-paper') {
      await data(app.call(`${prefix}/mode`, { method: 'POST', body: { mode } }))
      const snapshot = () => data(app.call(`${prefix}/snapshot`))
      const order = fake.state.orders.at(-1)
      const ticketId = hidden.slice(4)
      const intent = () => readJson(config.stateFile).liveOrders.find(row => row.ticketId === ticketId)
      const missing = await snapshot()
      assert.equal(missing.orders.note, null)
      assert.equal(missing.reconcile.unknown, 1)
      assert.equal(intent()?.state, 'unknown')
      const saved = readJson(config.stateFile)
      if (cold) {
        assert.deepEqual(saved.tickets, [])
        assert.equal(saved.ticketSequence, cold.sequence)
      } else assert.equal(saved.tickets.find(t => t.id === ticketId)?.status, 'unconfirmed')
      assert.deepEqual(missing.brokerPaperOperatorTickets, [])
      assert.equal(fake.state.submitted.length, cold ? 0 : 2)
      const previous = reads
      hidden = undefined
      shift += 9000
      const reported = await snapshot()
      assert(reads > previous)
      assert.equal(reported.reconcile.unknown, 0)
      assert.equal(intent()?.orderId, order.orderId)
      assert.equal(intent()?.state, 'accepted')
      assert.equal(intent()?.filledQuantity, 0)
      const recovered = reported.orders.rows.find(item => item.id === order.orderId)
      assert.equal(recovered?.cancelable, false)
      assert.equal(recovered.replaceable, false)
      // A read-side match never recreates the original account-bound grant.
      Object.assign(order, { status: 'Filled', executedQuantity: order.quantity, executedPrice: order.price })
      const stock = fake.state.positions[0]
      stock.quantity = stock.availableQuantity = String(Number(stock.quantity) + order.quantity)
      shift += 9000
    }
    if (!cold) {
      const state = await data(action(app, { action: 'research-draft-list', pipeline, mode }))
      assert.equal(state.schedule.state, 'duplicate')
      assert.deepEqual(state.drafts, [])
    }
    const view = await data(app.call(`${prefix}/snapshot`))
    assert.equal(view.mode, mode)
    assert.deepEqual(view.orders.rows, [])
    assert.equal(view.orders.note, null)
    if (mode === 'paper') {
      assert.equal(view.teamPilots[0].unresolved, 0)
      assert.equal(readJson(config.paperFile).orders.length, 1)
      assert.equal(view.account.positions[0].quantity, 100)
      assert.deepEqual(fake.state.submitted, [])
    } else {
      assert.equal(Number(view.account.positions.find(p => p.symbol === '700.HK')?.quantity), 400)
      const intents = readJson(config.stateFile).liveOrders
      assert.equal(intents.length, 2)
      for (const [i, order] of fake.state.orders.entries()) {
        const row = intents.find(x => x.orderId === order.orderId)
        assert.equal(`lbt:${row.ticketId}`, order.remark)
        assert.equal(row.state, i ? 'filled' : 'settled')
        assert.equal(row.filledQuantity, i ? 100 : 0)
      }
    }
    assert.equal(deniedWrites, 0)
    if (!cold) console.log(`PASS: ${mode} restart, no replay, terminal ledger and position reconciliation`)
  }
  return { capital, caps, configure, afterReview, coldRestart, afterRestart,
    restore() { Date.now = realNow },
    assertNoDeniedWrites() { assert.equal(deniedWrites, 0) },
  }
}
