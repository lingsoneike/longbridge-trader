// Real plugin routes, fake host admission, fake market data and no broker writes.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { suite } from '../unit/_harness.mjs'
import { boot, cleanup, gate, home } from './_env.mjs'
import { fakeToken, installFakeBroker } from './_fake.mjs'

const originalNow = Date.now
Date.now = () => Date.parse('2026-11-30T10:00:00+08:00')
const fake = installFakeBroker({ now: Date.now })
const credentialsFile = join(home(), 'quote-fixture.json')
writeFileSync(credentialsFile, JSON.stringify({ appKey: 'key', appSecret: 'secret', accessToken: fakeToken() }))
const pilotSpec = { apiVersion: 'team/v2', kind: 'TradingTeam', metadata: { pipeline: 'PL000003', generation: 1 }, spec: {
  mode: 'paper', pool: 'short', currency: 'HKD', capital: 60000, symbols: ['9988.HK'],
  schedule: { timezone: 'Asia/Hong_Kong', everyMinutes: 30, pilotUntil: '2026-12-02T16:00:00+08:00' },
  runtime: { requireCycle: true, leaseSeconds: 300 },
  risk: { maxOrderNotional: 10000, maxDailyNotional: 20000, maxOrdersPerDay: 2, maxOrdersPerCycle: 1, maxMarketDataAgeMs: 60000, minThesisChars: 40, minEvidence: 1 },
} }
const app = await boot({ paperOnly: false, credentialsFile, watchdogEnabled: false, verifyEvidence: false,
  toolExposure: 'full', teamPilotSpecs: [pilotSpec],
  paperFile: join(home(), 'local-paper.json'), stateFile: join(home(), 'local-state.json'),
})
const request = (body, headers) => app.call('/api/longbridge-trader/action', { method: 'POST', body, headers })
async function action(body) {
  const response = await request(body)
  assert.equal(response.status, 200, response.text)
  return response.json.data
}
async function refused(body, code, headers) {
  const response = await request(body, headers)
  assert.notEqual(response.status, 200, response.text)
  assert.equal(response.json?.error.code, code, response.text)
}
async function snapshot() {
  const response = await app.call('/api/longbridge-trader/snapshot')
  assert.equal(response.status, 200, response.text)
  return response.json.data
}
const pipeline = 'PL000001'
const crewPipeline = 'PL000002'
const pilotPipeline = 'PL000003'
const proposal = { action: 'local-paper-propose', confirm: 'PROPOSE_LOCAL_PAPER', pipeline,
  symbol: '700.HK', side: 'Buy', orderType: 'LO', quantity: 100, price: 414, confidence: 0.75,
  clientRequestId: 'local-buy-001', thesis: 'Fixture quote and evidence for local paper simulation only.', evidenceIds: ['E000001'],
}
const ticketAction = (phase, ticketId) => ({ action: `local-paper-${phase}`, pipeline, ticketId,
  confirm: `${phase.toUpperCase()}_LOCAL_PAPER`, ...(phase === 'review' ? { decision: 'approve' } : {}),
})
const s = suite('blackbox-local-paper-operator')
s.test('requires admitted same-origin browser, explicit confirmation, LO and ordinary pipeline scope', async () => {
  const create = (name, symbols, capital) => action({ action: 'pipeline-create', pipeline: {
    name, theme: name, pool: 'short', capital, currency: 'HKD', symbols, markets: ['HK'],
  } })
  await create('ordinary', ['700.HK', '9988.HK'], 200000)
  await create('crew', ['700.HK'], 60000)
  await create('pilot', ['9988.HK'], 60000)
  await action({ action: 'crew-open', pipeline: crewPipeline })
  const view = await snapshot()
  assert.equal(view.localPaperOperator, true)
  assert.deepEqual(view.localPaperOperatorPipelines.map(({ id, symbols }) => [id, symbols]), [[pipeline, ['700.HK']]])
  assert.deepEqual(view.localPaperOperatorTickets, [])
  gate.browser = false
  try { await refused(proposal, 'BROWSER_OPERATOR_REQUIRED') } finally { gate.browser = true }
  await refused(proposal, 'CROSS_ORIGIN', { origin: 'https://other.example' })
  await refused({ ...proposal, confirm: false }, 'CONFIRM_REQUIRED')
  await refused({ ...proposal, orderType: 'MO' }, 'LOCAL_PAPER_INPUT')
  await refused({ ...proposal, pipeline: crewPipeline }, 'LOCAL_PAPER_PIPELINE')
  await refused({ ...proposal, pipeline: pilotPipeline, symbol: '9988.HK' }, 'LOCAL_PAPER_PIPELINE')
  await refused({ ...proposal, symbol: '9988.HK' }, 'LOCAL_PAPER_PIPELINE')
  await refused(ticketAction('review', 'T900000'), 'LOCAL_PAPER_TICKET_SCOPE')
})
s.test('reuses proposal idempotency, signed review and a single local fill', async () => {
  await app.tools.get('lb_evidence').execute({ action: 'add', pipeline, symbol: '700.HK',
    url: 'https://www.hkexnews.hk/listedco/listconews/sehk/2026/1120/2026112000001.pdf',
    title: 'Synthetic fixture notice', summary: 'Fixture evidence', direction: 'neutral', publishedAt: new Date().toISOString(),
  }, {})
  const ticket = await action(proposal)
  assert.equal(ticket.status, 'proposed')
  await assert.rejects(() => app.tools.get('lb_review').execute({ ticketId: ticket.ticketId }, {}), /面板创建/)
  assert.deepEqual(await action(proposal), ticket)
  await refused({ ...proposal, price: 413.8 }, 'IDEMPOTENCY_MISMATCH')
  await refused({ ...ticketAction('review', ticket.ticketId), pipeline: crewPipeline }, 'LOCAL_PAPER_TICKET_SCOPE')
  await refused({ ...ticketAction('review', ticket.ticketId), decision: false }, 'LOCAL_PAPER_INPUT')
  assert.equal((await action(ticketAction('review', ticket.ticketId))).status, 'approved')
  await assert.rejects(() => app.tools.get('lb_execute_ticket').execute({ ticketId: ticket.ticketId }, {}), /面板创建/)
  assert.equal((await snapshot()).localPaperOperatorTickets[0].status, 'approved')
  assert.equal((await snapshot()).localPaperOperatorTickets[0].currency, 'HKD')
  const originalQuote = fake.contexts.quote.quote
  let reached, release
  const atQuote = new Promise(resolve => { reached = resolve })
  const resume = new Promise(resolve => { release = resolve })
  fake.contexts.quote.quote = async function (...args) {
    reached()
    await resume
    return originalQuote.apply(this, args)
  }
  const pending = request(ticketAction('execute', ticket.ticketId))
  try {
    assert.equal(await Promise.race([atQuote.then(() => 'quote'), pending.then(res => res.text)]), 'quote')
    gate.browser = false
    release()
    assert.equal((await pending).json.error.code, 'BROWSER_OPERATOR_REQUIRED')
  } finally {
    gate.browser = true
    release()
    fake.contexts.quote.quote = originalQuote
  }
  const before = await snapshot()
  assert.equal(before.localPaperOperatorTickets[0].status, 'approved')
  assert.deepEqual(before.account.positions, [])
  const submissions = await Promise.all([request(ticketAction('execute', ticket.ticketId)), request(ticketAction('execute', ticket.ticketId))])
  assert.deepEqual(submissions.filter(row => row.status === 200).map(row => row.json.data), [{ ticketId: ticket.ticketId, status: 'used' }])
  await refused(ticketAction('execute', ticket.ticketId), 'ALREADY_USED')
  const after = await snapshot()
  assert.equal(after.localPaperOperatorTickets.find(row => row.id === ticket.ticketId)?.status, 'used')
  assert.equal(after.account.positions[0].quantity, 100)
  const ledger = JSON.parse(readFileSync(join(home(), 'local-paper.json'), 'utf8'))
  const fills = ledger.orders.filter(row => row.symbol === proposal.symbol)
  assert.equal(fills.length, 1)
  assert.ok(fills[0].id)
  assert.deepEqual(fake.state.submitted, [])
})
try { await s.run() } finally { await app.stop(); await app.close(); fake.restore(); Date.now = originalNow; cleanup() }
