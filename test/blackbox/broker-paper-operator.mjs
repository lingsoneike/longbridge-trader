// All credentials, accounts and submissions in this suite are fixtures.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createHostReceiptGate } from '../fixtures/isolated-schedule-receipt.mjs'
import { setContextsProvider } from '../../lib/sdk.js'
import { suite } from '../unit/_harness.mjs'
import { boot, cleanup, gate, home } from './_env.mjs'
import { fakeToken, installFakeBroker } from './_fake.mjs'

let now = Date.parse('2026-11-30T10:10:00+08:00')
const realNow = Date.now
Date.now = () => now
const fake = installFakeBroker({ now: () => now })
const s = suite('blackbox-broker-paper-operator')
const path = '/api/longbridge-trader'
const liveFile = join(home(), 'live-credentials.json')
const paperFile = join(home(), 'paper-credentials.json')
const stateFile = join(home(), 'operator-state.json')
const paperKey = 'fixture-paper-key'
const writeCreds = (file, appKey, kind) => writeFileSync(file, JSON.stringify({ appKey, appSecret: `fixture-${appKey}-secret`, accessToken: fakeToken(kind) }))
writeCreds(liveFile, 'fixture-live-key', 'live')
writeCreds(paperFile, paperKey, 'paper')
let paperSubmits = 0, liveWrites = 0, orderReads = 0, previewOrders, dropSubmitReply = false
let paperReplaces = 0, acknowledgeReplace = false, beforeReply
const baseTrade = fake.contexts.trade
const paperTrade = {
  ...baseTrade,
  async replaceOrder(request) {
    const row = fake.state.orders.find(x => x.orderId === request.orderId)
    assert.ok(row)
    assert.equal(Number(request.quantity.toString()), 100)
    paperReplaces++
    row.price = Number(request.price.toString())
    if (!acknowledgeReplace) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })
  },
  async todayOrders(query) {
    orderReads++
    return previewOrders ? previewOrders() : baseTrade.todayOrders(query)
  },
  async submitOrder(request) {
    paperSubmits++
    const result = await baseTrade.submitOrder(request)
    // Resting fake order, so the authenticated cancellation path is testable.
    Object.assign(fake.state.orders.at(-1), { status: 'New', executedQuantity: 0, executedPrice: 0 })
    if (dropSubmitReply) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })
    if (beforeReply) await beforeReply()
    return result
  },
}
const liveTrade = {
  ...baseTrade,
  submitOrder() { liveWrites++; assert.fail('real-side credentials reached submit') },
  cancelOrder() { liveWrites++; assert.fail('real-side credentials reached cancel') },
  replaceOrder() { liveWrites++; assert.fail('real-side credentials reached replace') },
}
setContextsProvider(creds => ({ ...fake.contexts, trade: creds.appKey.startsWith(paperKey) ? paperTrade : liveTrade }))

const app = await boot({ mode: 'live', paperOnly: true, allowBrokerPaperOrders: true, allowAgentPaperPairing: true,
  credentialsFile: liveFile, paperCredentialsFile: paperFile, stateFile, verifyEvidence: false,
  toolExposure: 'custom', toolsets: { intel: true, market: true }, useCli: false, liveFillWaitMs: 0, watchdogEnabled: false,
})
const call = (route, body, headers) => app.call(`${path}/${route}`, body === undefined ? {} : { method: 'POST', body, headers })
const marker = { origin: undefined, 'x-longbridge-operator': '1' }
async function ok(route, body, headers) {
  const res = await call(route, body, headers)
  assert.equal(res.status, 200, res.text)
  return res.json.data
}
async function reject(route, body, code, headers) {
  const res = await call(route, body, headers)
  assert.notEqual(res.status, 200, res.text)
  assert.equal(res.json.error.code, code, res.text)
}
const pipeline = 'PL000001'
const proposal = { action: 'broker-paper-propose', confirm: 'PROPOSE_BROKER_PAPER', clientRequestId: 'fixture-paper-buy',
  pipeline, symbol: '700.HK', side: 'buy', quantity: 100, orderType: 'LO', price: 410,
  thesis: '只检查工作区模拟限价票据，一切数据来自离线假券商。', confidence: 0.8, evidenceIds: ['E000001'] }
const phase = (stage, ticketId) => ({ action: `broker-paper-${stage}`, confirm: `${stage.toUpperCase()}_BROKER_PAPER`, ticketId })
let ticketId, orderId
const fixtureActor = { id: 'pairing-fixture' }
const directFixtureActor = { id: 'proposal-fixture' }
const pairingList = { action: 'agent-paper-pairing-list' }
const pairingTool = app.tools.get('lb_agent_paper_pairing')
const management = app.tools.get('lb_agent_paper_request_management')
const pair = async (agent, confirm, target = pipeline) => {
  const { requestId } = JSON.parse(await pairingTool.execute({}, { agent }))
  await ok('action', { action: 'agent-paper-pairing-bind', requestId, pipeline: target, confirm }, marker)
}
const revoke = (target = pipeline) => ok('action', { action: 'agent-paper-pairing-revoke', pipeline: target, confirm: 'REVOKE_AGENT_PAPER_PIPELINE' }, marker)
const pendingFor = async agent => (await ok('action', { action: 'agent-paper-request-list' }, marker)).pending.filter(row => row.agentId === agent.id)
const state = async (target = pipeline) => {
  const row = (await ok('snapshot')).pipelines.find(item => item.id === target)
  return { enabled: row.enabled, crew: row.crew?.enabled === true }
}
const active = async (target = pipeline) => {
  if (!(await state(target)).enabled) await ok('action', { action: 'pipeline-toggle', pipeline: target, enabled: true }, marker)
  if (!(await state(target)).crew) await ok('action', { action: 'crew-open', pipeline: target }, marker)
}
const submitResting = async (price, clientRequestId) => {
  const issued = await ok('action', { ...proposal, price, clientRequestId }, marker)
  await ok('action', phase('review', issued.ticketId), marker)
  await ok('action', phase('execute', issued.ticketId), marker)
  return fake.state.orders.at(-1)
}
const holdReadFault = process.env.LB_HOLD_READ_FAULT
const holdFirstRead = async (start, whileRead, { timeoutMs = 1000 } = {}) => {
  const rows = await baseTrade.todayOrders({})
  let markRead, resumeRead, first = true, released = false
  const started = new Promise(resolve => { markRead = resolve })
  const delayed = new Promise(resolve => { resumeRead = resolve })
  previewOrders = () => {
    if (!first) return baseTrade.todayOrders({})
    first = false
    markRead()
    return delayed
  }
  const release = () => { previewOrders = null; if (!released) { released = true; resumeRead(rows) } }
  const bounded = async (work, ms) => {
    let timer
    try {
      return await Promise.race([work, new Promise(resolve => { timer = setTimeout(() => resolve({ boundedTimeout: true }), ms) })])
    } finally { clearTimeout(timer) }
  }
  const invokeStart = holdReadFault === 'missing' ? () => new Promise(() => {})
    : holdReadFault === 'early' ? async () => 'early-end' : start
  let outcome
  let failure
  try {
    outcome = Promise.resolve().then(() => invokeStart()).then(value => ({ ok: true, value }), error => ({ ok: false, error }))
    const gate = await bounded(Promise.race([
      started.then(() => ({ kind: 'started' })),
      outcome.then(result => ({ kind: 'finished', result })),
    ]), timeoutMs)
    if (gate.boundedTimeout) throw new Error(`holdFirstRead: first order read was not observed within ${timeoutMs}ms`)
    if (gate.kind === 'finished') {
      const error = new Error('holdFirstRead: call finished before the first order read')
      if (!gate.result.ok) error.cause = gate.result.error
      throw error
    }
    if (holdReadFault === 'wait-throw') throw new Error('holdFirstRead: injected wait failure')
    await whileRead()
  } catch (error) { failure = error }
  finally { release() }
  if (failure) {
    if (outcome) await bounded(outcome, Math.min(timeoutMs, 250))
    throw failure
  }
  return await outcome
}
const writes = () => ({ submits: paperSubmits, cancels: fake.state.cancelled.length, replaces: paperReplaces, live: liveWrites })
const draft = async (agent, operation, target = pipeline) => JSON.parse(await management.execute({ pipeline: target, operation }, { agent }))
const managementListBody = target => ({ action: 'agent-paper-management-list', pipeline: target })
const list = async (target = pipeline) => (await ok('action', managementListBody(target), marker)).pending
const applyBody = (row, operation, target = pipeline) => ({ action: 'agent-paper-management-apply', pipeline: target, requestId: row.id, operation, confirm: 'APPLY_AGENT_PAPER_MANAGEMENT' })
const apply = (row, operation, target = pipeline) => ok('action', applyBody(row, operation, target), marker)
const expired = (row, operation, target = pipeline) => reject('action', applyBody(row, operation, target), 'AGENT_PAPER_REQUEST_EXPIRED', marker)
const mine = (rows, agent) => rows.filter(row => row.agentId === agent.id)
const rowKeys = ['id', 'pipelineId', 'agentId', 'action', 'expiresAt']
const checkRows = (rows, label) => {
  for (const row of rows) {
    assert.deepEqual(Object.keys(row), rowKeys, `${label}: row fields`)
    assert.equal(Object.hasOwn(row, 'account'), false, `${label}: account must not be exposed`)
  }
}
s.test('paper mode is safe at boot; live cannot be switched on and only typed paper creds qualify', async () => {
  assert.equal((await ok('snapshot')).mode, 'paper')
  for (const name of ['lb_propose', 'lb_review', 'lb_execute_ticket', 'lb_cancel']) assert.ok(!app.tools.has(name))
  await reject('mode', { mode: 'live', confirm: 'LIVE' }, 'PAPER_ONLY')
  writeCreds(paperFile, paperKey, 'live')
  await reject('mode', { mode: 'broker-paper' }, 'PAPER_TOKEN_REQUIRED')
  writeCreds(paperFile, paperKey, 'paper')
  await ok('action', { action: 'pipeline-create', pipeline: { name: 'fixture', theme: 'fixture', pool: 'short', capital: 100000, caps: { maxOrderNotional: 45000 }, currency: 'HKD', symbols: ['700.HK'], markets: ['HK'] } })
  await app.tools.get('lb_evidence').execute({ action: 'add', pipeline, symbol: '700.HK', kind: 'filing', title: '隔离测试所用证据',
    url: 'https://www.hkexnews.hk/listedco/listconews/sehk/2026/1130/fixture.pdf', publishedAt: new Date(now).toISOString() }, {})
  const probe = {action:'broker-paper-readonly-probe',pipeline,confirm:'CHECK_PAPER_READONLY'}
  await reject('action',probe,'BROWSER_OPERATOR_REQUIRED',{origin:undefined})
  await reject('action',{...probe,confirm:''},'CONFIRM_REQUIRED',marker)
  writeCreds(paperFile,paperKey,'live')
  assert.deepEqual(await ok('action',probe,marker),{status:'denied',readOnly:true})
  writeCreds(paperFile,paperKey,'paper')
  const readOnly = await ok('action',probe,marker)
  assert.deepEqual(readOnly,{status:'verified',venue:'broker-paper',readOnly:true,checkedAt:readOnly.checkedAt})
  assert.equal((await ok('snapshot')).mode,'paper')
  assert.equal(paperSubmits + liveWrites,0)
  await ok('mode', { mode: 'broker-paper' })
  const pairing = app.tools.get('lb_agent_paper_pairing')
  await assert.rejects(pairing.execute({}, {}), /AGENT_PAIRING_UNAVAILABLE/)
  const { requestId } = JSON.parse(await pairing.execute({}, { agent: fixtureActor }))
  await reject('action', pairingList, 'BROWSER_OPERATOR_REQUIRED', { origin: undefined })
  assert.deepEqual((await ok('action', pairingList, marker)).pending.map(r => [r.id, r.agentId]), [[requestId, fixtureActor.id]])
  const bind = { action: 'agent-paper-pairing-bind', requestId, pipeline, confirm: 'BIND_AGENT_BROKER_PAPER' }
  await reject('action', { ...bind, confirm: '' }, 'CONFIRM_REQUIRED', marker)
  assert.deepEqual(await ok('action', bind, marker), { bound: true, pipeline, permissions: ['inspect'] })
  await reject('action', bind, 'AGENT_PAIRING_EXPIRED', marker)
  await reject('action', { ...pairingList, pipeline }, 'BROWSER_OPERATOR_REQUIRED', { origin: undefined })
  await reject('action', { ...pairingList, pipeline: 'PL999999' }, 'BROKER_PAPER_PIPELINE', marker)
  assert.deepEqual(await ok('action', { ...pairingList, pipeline }, marker), {
    pipeline, pending: [], grants: [{ agentId: fixtureActor.id, permissions: ['inspect'], expiresAt: null }],
  })
  assert.equal((await ok('action', pairingList, marker)).grants, undefined)
  const inspect = app.tools.get('lb_agent_paper_scope')
  await assert.rejects(inspect.execute({ pipeline }, { agent: { id: fixtureActor.id } }), /AGENT_PAPER_SCOPE/)
  await assert.rejects(inspect.execute({ pipeline: 'PL000002' }, { agent: fixtureActor }), /AGENT_PAPER_SCOPE/)
  assert.deepEqual(JSON.parse(await inspect.execute({ pipeline }, { agent: fixtureActor })), { pipeline, symbols: ['700.HK'], team: null, evidence: [{ id: 'E000001', symbol: '700.HK', verified: false }], readOnly: true })
  const health = app.tools.get('lb_agent_paper_quote_health')
  const quote = { pipeline, symbol: '700.HK' }
  await assert.rejects(health.execute(quote, { agent: { id: fixtureActor.id } }), /AGENT_PAPER_SCOPE/)
  await assert.rejects(health.execute({ ...quote, symbol: '9988.HK' }, { agent: fixtureActor }), /AGENT_PAPER_SCOPE/)
  const report = JSON.parse(await health.execute(quote, { agent: fixtureActor }))
  assert.equal(report.readOnly, true)
  assert.equal(report.source, 'broker-paper-sdk')
  assert.equal(report.fresh, true)
  assert.equal(paperSubmits, 0)
  const evidence = app.tools.get('lb_agent_paper_evidence_add')
  const source = { pipeline, symbol: '700.HK', url: 'https://www.hkexnews.hk/listedco/listconews/sehk/2026/1130/fixture-second.pdf', title: '第二份隔离测试证据', publishedAt: new Date(now).toISOString() }
  await assert.rejects(evidence.execute(source, { agent: fixtureActor }), /AGENT_PAPER_SCOPE/)
  const next = JSON.parse(await pairing.execute({}, { agent: fixtureActor }))
  await ok('action', { ...bind, requestId: next.requestId, confirm: 'BIND_AGENT_PAPER_EVIDENCE' }, marker)
  await assert.rejects(evidence.execute({ ...source, symbol: '9988.HK' }, { agent: fixtureActor }), /AGENT_PAPER_SCOPE/)
  assert.deepEqual(JSON.parse(await evidence.execute(source, { agent: fixtureActor })), { id: 'E000002', verified: false })
  assert.equal(paperSubmits + liveWrites, 0)
  const view = await ok('snapshot')
  assert.equal(view.brokerPaperOperator, true)
  assert.equal(view.brokerPaperReadOnly, false)
  assert.deepEqual(view.brokerPaperPipelines.map(row => row.id), [pipeline])
})
s.test('paper proposal is browser-bound, side/limit/symbol constrained, and idempotent', async () => {
  gate.browser = false
  try { await reject('action', proposal, 'BROWSER_OPERATOR_REQUIRED', marker) } finally { gate.browser = true }
  await reject('action', proposal, 'BROWSER_OPERATOR_REQUIRED', { origin: undefined })
  await reject('action', { ...proposal, orderType: 'MO' }, 'BROKER_PAPER_INPUT')
  await reject('action', { ...proposal, symbol: '9988.HK' }, 'BROKER_PAPER_PIPELINE')
  await reject('action', { ...proposal, confirm: '' }, 'CONFIRM_REQUIRED')
  const proposed = await ok('action', proposal, marker)
  ticketId = proposed.ticketId
  assert.match(ticketId, /^T\d+$/)
  assert.equal((await ok('action', proposal, marker)).ticketId, ticketId)
  const { action, confirm, orderType, ...draft } = { ...proposal, price: 409 }
  const actor = directFixtureActor
  const agentPropose = app.tools.get('lb_agent_paper_propose')
  await assert.rejects(agentPropose.execute(draft, { agent: actor }), /AGENT_PAPER_SCOPE/)
  const { requestId } = JSON.parse(await app.tools.get('lb_agent_paper_pairing').execute({}, { agent: actor }))
  await ok('action', { action: 'agent-paper-pairing-bind', requestId, pipeline, confirm: 'BIND_AGENT_PAPER_PROPOSE' }, marker)
  const agentTicket = JSON.parse(await agentPropose.execute(draft, { agent: actor }))
  assert.equal(agentTicket.status, 'proposed')
  assert.notEqual(agentTicket.ticketId, ticketId)
  assert.deepEqual(JSON.parse(await agentPropose.execute(draft, { agent: actor })), agentTicket)
  const review = app.tools.get('lb_agent_paper_review')
  const reviewArgs = { pipeline, ticketId: agentTicket.ticketId }
  await assert.rejects(review.execute(reviewArgs, { agent: actor }), /AGENT_PAPER_SCOPE/)
  const direct = JSON.parse(await app.tools.get('lb_agent_paper_pairing').execute({}, { agent: actor }))
  await ok('action', { action: 'agent-paper-pairing-bind', requestId: direct.requestId, pipeline, confirm: 'BIND_AGENT_PAPER_DIRECT' }, marker)
  await assert.rejects(review.execute(reviewArgs, { agent: { id: actor.id } }), /AGENT_PAPER_SCOPE/)
  await assert.rejects(review.execute({ pipeline, ticketId }, { agent: actor }), /AGENT_PAPER_SCOPE/)
  await assert.rejects(review.execute({ ...reviewArgs, pipeline: 'PL000099' }, { agent: actor }), /AGENT_PAPER_SCOPE/)
  const ownDraft = JSON.parse(await agentPropose.execute({ ...draft, price: 408.8, clientRequestId: 'direct-review-fixture' }, { agent: actor }))
  assert.equal(JSON.parse(await review.execute({ pipeline, ticketId: ownDraft.ticketId }, { agent: actor })).status, 'approved')
  assert.equal((await ok('action', phase('review', ticketId), marker)).status, 'approved')
  assert.equal(paperSubmits + liveWrites, 0)
})
s.test('preflight checks the exact signed paper ticket and account without leaving a write', async () => {
  const body = { action: 'broker-paper-preflight', confirm: 'CHECK_BROKER_PAPER', pipeline, ticketId }
  await reject('action', body, 'TEAM_NOT_READY', marker)
  const opened = await ok('action', { action: 'crew-open', pipeline })
  const snapshot = await ok('snapshot')
  assert.equal(snapshot.brokerPaperOperatorTickets.find(row => row.id === ticketId)?.status, 'approved')
  assert.equal(snapshot.brokerPaperOperatorTickets.find(row => row.id === ticketId)?.currency, 'HKD')
  const before = readFileSync(stateFile)
  const readsBefore = orderReads
  await reject('action', { ...body, confirm: '' }, 'BROKER_PAPER_PREFLIGHT_INPUT', marker)
  await reject('action', { ...body, pipeline: 'PL000099' }, 'BROKER_PAPER_TICKET_SCOPE', marker)
  gate.browser = false
  try { await reject('action', body, 'BROWSER_OPERATOR_REQUIRED', marker) } finally { gate.browser = true }
  previewOrders = () => [{ orderId: 'bad-status', status: 'InvalidStatus' }]
  try { await reject('action', body, 'BROKER_PAPER_PREFLIGHT_RECONCILE', marker) } finally { previewOrders = null }
  previewOrders = () => [{ orderId: 'duplicate', status: 'New' }, { orderId: 'duplicate', status: 'New' }]
  try { await reject('action', body, 'BROKER_PAPER_PREFLIGHT_RECONCILE', marker) } finally { previewOrders = null }
  const result = await ok('action', body, marker)
  assert.deepEqual(result, { ticketId, pipeline, venue: 'broker-paper', checksPassed: true, reconcileChecked: true,
    readOnly: true, authorized: false, submitted: false })
  const agentPreview = app.tools.get('lb_agent_paper_preflight')
  await assert.rejects(agentPreview.execute({ pipeline, ticketId }, { agent: { id: fixtureActor.id } }), /AGENT_PAPER_SCOPE/)
  await assert.rejects(agentPreview.execute({ pipeline: 'PL000099', ticketId }, { agent: fixtureActor }), /AGENT_PAPER_SCOPE/)
  await assert.rejects(agentPreview.execute({ pipeline, ticketId }, { agent: fixtureActor }), /AGENT_PAPER_SCOPE/)
  const rebind = JSON.parse(await app.tools.get('lb_agent_paper_pairing').execute({}, { agent: fixtureActor }))
  await ok('action', { action: 'agent-paper-pairing-bind', requestId: rebind.requestId, pipeline, confirm: 'BIND_AGENT_BROKER_PAPER' }, marker)
  assert.deepEqual(JSON.parse(await agentPreview.execute({ pipeline, ticketId }, { agent: fixtureActor })), result)
  const { requestId: pairingId } = JSON.parse(await app.tools.get('lb_agent_paper_pairing').execute({}, { agent: fixtureActor }))
  await ok('action', { action: 'agent-paper-pairing-bind', requestId: pairingId, pipeline, confirm: 'BIND_AGENT_PAPER_TRADE_REQUEST' }, marker)
  const agentRequest = app.tools.get('lb_agent_paper_request_submit')
  const { requestId } = JSON.parse(await agentRequest.execute({ pipeline, ticketId }, { agent: fixtureActor }))
  const approve = { action: 'agent-paper-request-approve', requestId, pipeline, confirm: 'AUTHORIZE_ONE_PAPER_SUBMIT' }
  await reject('action', approve, 'BROWSER_OPERATOR_REQUIRED', { origin: undefined })
  assert.deepEqual(await ok('action', approve, marker), { approved: true, submitted: false })
  await reject('action', approve, 'AGENT_PAPER_REQUEST_EXPIRED', marker)
  assert.ok(orderReads >= readsBefore + 4, 'preflight must not reuse cached order rows')
  assert.deepEqual(readFileSync(stateFile), before)
  assert.equal(paperSubmits + liveWrites, 0)
  assert.ok(opened.crew.id)
})
s.test('one signed paper submit and scoped cancellation, with credential and auth rejection', async () => {
  const execute = app.tools.get('lb_agent_paper_execute_submit')
  const pair = async () => JSON.parse(await app.tools.get('lb_agent_paper_pairing').execute({}, { agent: fixtureActor })).requestId
  const bind = requestId => ({ action:'agent-paper-pairing-bind', pipeline, requestId, confirm:'BIND_AGENT_PAPER_TRADE_REQUEST' })
  const pending = await pair()
  writeCreds(paperFile, `${paperKey}-changed`, 'paper')
  await reject('action', phase('execute', ticketId), 'BROKER_PAPER_TICKET_SCOPE', marker)
  writeCreds(paperFile, paperKey, 'paper')
  const returned = await ok('snapshot')
  const scope = await ok('action', { ...pairingList, pipeline }, marker)
  assert.deepEqual(returned.brokerPaperOperatorTickets, [])
  assert.deepEqual(scope, { pipeline, grants:[], pending:[] })
  await reject('action', bind(pending), 'AGENT_PAIRING_EXPIRED', marker)
  await reject('action', phase('execute',ticketId), 'BROKER_PAPER_TICKET_SCOPE', marker)
  await assert.rejects(execute.execute({ pipeline,ticketId }, { agent:fixtureActor }), /AGENT_PAPER_APPROVAL_REQUIRED/)
  await ok('action', bind(await pair()), marker)
  await assert.rejects(execute.execute({ pipeline,ticketId }, { agent:fixtureActor }), /AGENT_PAPER_APPROVAL_REQUIRED/)
  // A fresh grant alone does not suffice. Use a distinct order, not a retry.
  const fresh = await ok('action', { ...proposal, clientRequestId:'fresh-after-rotation', price:409.8 }, marker)
  assert.notEqual(fresh.ticketId, ticketId)
  ticketId = fresh.ticketId
  await ok('action', phase('review',ticketId), marker)
  await assert.rejects(execute.execute({ pipeline,ticketId }, { agent:fixtureActor }), /AGENT_PAPER_APPROVAL_REQUIRED/)
  const freshRequest = JSON.parse(await app.tools.get('lb_agent_paper_request_submit').execute({ pipeline,ticketId }, { agent:fixtureActor }))
  await ok('action', { action:'agent-paper-request-approve', requestId:freshRequest.requestId, pipeline, confirm:'AUTHORIZE_ONE_PAPER_SUBMIT' }, marker)
  assert.equal(paperSubmits + liveWrites, 0)
  gate.browser = false
  try { await reject('action', phase('execute', ticketId), 'BROWSER_OPERATOR_REQUIRED', marker) } finally { gate.browser = true }
  await assert.rejects(execute.execute({ pipeline, ticketId }, { agent: { id: fixtureActor.id } }), /AGENT_PAPER_APPROVAL_REQUIRED/)
  const done = JSON.parse(await execute.execute({ pipeline, ticketId }, { agent: fixtureActor }))
  await assert.rejects(execute.execute({ pipeline, ticketId }, { agent: fixtureActor }), /AGENT_PAPER_APPROVAL_REQUIRED/)
  assert.equal(done.status, 'used')
  assert.equal(paperSubmits, 1)
  orderId = fake.state.orders[0].orderId
  const agentOrder = (await ok('snapshot')).orders.rows.find(row => row.id === orderId)
  assert.equal(agentOrder?.cancelable, true)
  assert.equal(agentOrder?.replaceable, false)
  await reject('action', { action: 'broker-paper-order-replace', orderId, price: 409, confirm: 'REPLACE_BROKER_PAPER' }, 'BROKER_PAPER_ORDER_SCOPE', marker)
  const duplicate = await call('action', phase('execute', ticketId), marker)
  assert.notEqual(duplicate.status, 200, duplicate.text)
  assert.equal(paperSubmits, 1)
  await reject('action', { action: 'order-cancel', orderId }, 'CONFIRM_REQUIRED', marker)
  const cancelArgs = { pipeline, orderId }
  const executeCancel = app.tools.get('lb_agent_paper_execute_cancel')
  await assert.rejects(executeCancel.execute(cancelArgs, { agent: fixtureActor }), /AGENT_PAPER_APPROVAL_REQUIRED/)
  const cancelRequest = JSON.parse(await app.tools.get('lb_agent_paper_request_cancel').execute(cancelArgs, { agent: fixtureActor }))
  assert.ok(cancelRequest.requestId)
  const directCancel = JSON.parse(await app.tools.get('lb_agent_paper_pairing').execute({}, { agent: directFixtureActor }))
  await ok('action', { action: 'agent-paper-pairing-bind', requestId: directCancel.requestId, pipeline, confirm: 'BIND_AGENT_PAPER_DIRECT' }, marker)
  await assert.rejects(executeCancel.execute({ ...cancelArgs, pipeline: 'PL000099' }, { agent: directFixtureActor }), /AGENT_PAPER_APPROVAL_REQUIRED/)
  assert.deepEqual(JSON.parse(await executeCancel.execute(cancelArgs, { agent: directFixtureActor })), { orderId, cancelAcknowledged: true })
  await assert.rejects(executeCancel.execute(cancelArgs, { agent: directFixtureActor }), /AGENT_PAPER_ORDER_SCOPE/)
  assert.deepEqual(fake.state.cancelled, [orderId])
  const third = await ok('action', { ...proposal, price: 408, clientRequestId: 'fixture-replace' }, marker)
  await ok('action', phase('review', third.ticketId), marker)
  await ok('action', phase('execute', third.ticketId), marker)
  const change = { pipeline, orderId: fake.state.orders.at(-1).orderId, price: 407 }
  const replace = app.tools.get('lb_agent_paper_execute_replace')
  const request = JSON.parse(await app.tools.get('lb_agent_paper_request_replace').execute(change, { agent: fixtureActor }))
  await ok('action', { action: 'agent-paper-replace-approve', requestId: request.requestId, pipeline, confirm: 'AUTHORIZE_ONE_PAPER_REPLACE' }, marker)
  await assert.rejects(replace.execute({ ...change, price: 406 }, { agent: fixtureActor }), /APPROVAL_REQUIRED/)
  const directReplace = JSON.parse(await app.tools.get('lb_agent_paper_pairing').execute({}, { agent: directFixtureActor }))
  await ok('action', { action: 'agent-paper-pairing-bind', requestId: directReplace.requestId, pipeline, confirm: 'BIND_AGENT_PAPER_DIRECT' }, marker)
  await assert.rejects(replace.execute({ ...change, price: 409 }, { agent: directFixtureActor }), /BROKER_REPLACE_REFUSED/)
  await assert.rejects(replace.execute(change, { agent: directFixtureActor }), /BROKER_REPLACE_UNKNOWN/)
  assert.equal(fake.state.orders.at(-1).price, 407)
  await assert.rejects(replace.execute(change, { agent: directFixtureActor }), /AGENT_PAPER_ORDER_SCOPE/)
  assert.deepEqual(fake.state.cancelled, [orderId])
  assert.equal(paperSubmits, 2)
})

s.test('isolated schedule receipt wakes one fixture Actor proposal; one authorized lost reply reconciles without resubmit', async () => {
  // Plain context identity, not a native DSH Agent or a scheduled Agent session.
  const agent = { id: 'receipt-proposal-fixture' }
  const tool = async (name, args) => JSON.parse(await app.tools.get(`lb_agent_paper_${name}`).execute(args, { agent }))
  const bind = async (confirm, permissions) => {
    const { requestId } = await tool('pairing', {})
    assert.deepEqual(await ok('action', { action: 'agent-paper-pairing-bind', requestId, pipeline, confirm }, marker),
      { bound: true, pipeline, permissions })
  }
  const registration = { taskId: 'offline-paper-task', sessionId: 'offline-paper-session',
    scheduledAt: new Date(now - 2000).toISOString(), maxLagMs: 10000 }
  const receipt = { messageId: 'offline-paper-message', targetSessionId: registration.sessionId,
    scheduledAt: registration.scheduledAt, deliveredAt: new Date(now - 1000).toISOString() }
  const schedule = { async history(query) {
    assert.deepEqual(query, { id: registration.taskId, limit: 32 })
    return { id: registration.taskId, records: [receipt, { ...receipt, messageId: 'offline-paper-redelivery' }] }
  } }
  const { action, confirm, orderType, ...draft } = { ...proposal, price: 409.2, clientRequestId: 'offline-scheduled-proposal' }
  const beforeSubmits = paperSubmits
  const beforeOrders = fake.state.orders.length
  const db = new DatabaseSync(':memory:')
  let proposed, dispatches = 0
  try {
    const claim = createHostReceiptGate({ get(name) { assert.equal(name, 'schedule'); return schedule } }, db, () => now)
    await assert.rejects(tool('propose', draft), /AGENT_PAPER_SCOPE/)
    await bind('BIND_AGENT_PAPER_PROPOSE', ['inspect', 'propose'])
    const wake = async messageId => {
      if (!await claim(registration, messageId)) return null
      dispatches++ // Count attempts: proposal idempotency must not mask a duplicate wake.
      return tool('propose', draft)
    }
    assert.equal(await wake('forged-message'), null)
    assert.equal(dispatches, 0)
    proposed = await wake(receipt.messageId)
    assert.equal(proposed.status, 'proposed')
    assert.equal(await wake(receipt.messageId), null)
    assert.equal(await wake('offline-paper-redelivery'), null, 'same task slot with another committed ID must not wake twice')
    assert.equal(dispatches, 1)
  } finally { db.close() }
  assert.equal(paperSubmits, beforeSubmits)
  assert.equal(fake.state.orders.length, beforeOrders)

  const faultTicketId = proposed.ticketId
  const fault = { pipeline, ticketId: faultTicketId }
  await assert.rejects(tool('review', fault), /AGENT_PAPER_SCOPE/)
  assert.deepEqual(await ok('action', phase('review', faultTicketId), marker), { ticketId: faultTicketId, status: 'approved' })
  assert.deepEqual(await tool('preflight', fault), { ...fault, venue: 'broker-paper', checksPassed: true,
    reconcileChecked: true, readOnly: true, authorized: false, submitted: false })
  await assert.rejects(tool('request_submit', fault), /AGENT_PAPER_SCOPE/)
  await assert.rejects(tool('execute_submit', fault), /AGENT_PAPER_APPROVAL_REQUIRED/)
  await bind('BIND_AGENT_PAPER_TRADE_REQUEST', ['inspect', 'trade'])
  const request = await tool('request_submit', fault)
  assert.ok(request.requestId)
  assert.deepEqual(request, { requestId: request.requestId, authorized: false, submitted: false })
  await assert.rejects(tool('execute_submit', fault), /AGENT_PAPER_APPROVAL_REQUIRED/)
  assert.equal(paperSubmits, beforeSubmits)
  const approve = { action: 'agent-paper-request-approve', requestId: request.requestId, pipeline, confirm: 'AUTHORIZE_ONE_PAPER_SUBMIT' }
  assert.deepEqual(await ok('action', approve, marker), { approved: true, submitted: false })
  await reject('action', approve, 'AGENT_PAPER_REQUEST_EXPIRED', marker)
  assert.equal(paperSubmits, beforeSubmits)

  const remark = `lbt:${faultTicketId}`
  const intent = () => JSON.parse(readFileSync(stateFile, 'utf8')).liveOrders.find(row => row.ticketId === faultTicketId)
  // An accepted order isn't immediately visible to the automatic unknown-submit reconcile.
  previewOrders = async () => (await baseTrade.todayOrders({})).filter(row => row.remark !== remark)
  dropSubmitReply = true
  try {
    await assert.rejects(tool('execute_submit', fault), { code: 'BROKER_UNCONFIRMED' })
    assert.equal(paperSubmits, beforeSubmits + 1)
    assert.equal(fake.state.orders.length, beforeOrders + 1)
    assert.equal(intent()?.state, 'unknown', 'uncertain submit must leave a recoverable intent')
    await assert.rejects(tool('execute_submit', fault), /AGENT_PAPER_APPROVAL_REQUIRED/)
    assert.equal(intent()?.state, 'unknown')
  } finally {
    dropSubmitReply = false
    previewOrders = null
  }
  const accepted = fake.state.orders.at(-1)
  assert.equal(accepted.remark, remark)
  const beforeReconcileReads = orderReads
  now += 9000 // Expire the eight-second order snapshot cache, without sleeping.
  await ok('snapshot')
  assert.ok(orderReads > beforeReconcileReads)
  const reconciled = intent()
  assert.equal(reconciled?.orderId, accepted.orderId, 'read-only reconciliation must recover the exact broker order')
  assert.notEqual(reconciled?.state, 'unknown')
  await assert.rejects(tool('execute_submit', fault), /AGENT_PAPER_APPROVAL_REQUIRED/)
  assert.equal(paperSubmits, beforeSubmits + 1)
  assert.equal(fake.state.orders.length, beforeOrders + 1)
  assert.equal(liveWrites, 0)
  const revoke = { action: 'agent-paper-pairing-revoke', pipeline, confirm: 'REVOKE_AGENT_PAPER_PIPELINE' }
  await reject('action', revoke, 'BROWSER_OPERATOR_REQUIRED', { origin: undefined })
  assert.deepEqual(await ok('action', revoke, marker), { revoked: true, pipeline })
  assert.deepEqual((await ok('action', { ...pairingList, pipeline }, marker)).grants, [])
  await assert.rejects(app.tools.get('lb_agent_paper_scope').execute({ pipeline }, { agent: fixtureActor }), /AGENT_PAPER_SCOPE/)
  await assert.rejects(app.tools.get('lb_agent_paper_scope').execute({ pipeline }, { agent: directFixtureActor }), /AGENT_PAPER_SCOPE/)
  const state = readFileSync(stateFile, 'utf8')
  assert.doesNotMatch(state, /fixture-paper-key-secret|lb_papertrading/)
  await ok('mode', { mode: 'paper' })
  await ok('mode', { mode: 'broker-paper' })
  assert.deepEqual((await ok('snapshot')).brokerPaperOperatorTickets, [])
  await reject('mode', { mode: 'live', confirm: 'LIVE' }, 'PAPER_ONLY')
})

s.test('manual browser replace is exact, less aggressive and dispatched only once', async () => {
  const submit = async (suffix) => {
    const { ticketId } = await ok('action', { ...proposal, price:409.6, clientRequestId: `manual-replace-${suffix}` }, marker)
    await ok('action', phase('review', ticketId), marker)
    await ok('action', phase('execute', ticketId), marker)
    return fake.state.orders.at(-1)
  }
  const row = await submit('unknown')
  const replace = { action: 'broker-paper-order-replace', orderId: row.orderId, price: 409, confirm: 'REPLACE_BROKER_PAPER' }
  const canReplace = async (id = row.orderId) => (await ok('snapshot')).orders.rows.find(r => r.id === id)?.replaceable
  const before = paperReplaces
  const submits = paperSubmits
  const cancellations = [...fake.state.cancelled]
  assert.equal(await canReplace(), true)
  await reject('action', replace, 'BROWSER_OPERATOR_REQUIRED', { origin: undefined })
  const orderReadBefore = orderReads
  gate.browser = false
  try { await reject('action', replace, 'BROWSER_OPERATOR_REQUIRED', marker) } finally { gate.browser = true }
  await reject('action', { ...replace, confirm: '' }, 'CONFIRM_REQUIRED', marker)
  await reject('action', { ...replace, quantity: 1 }, 'BROKER_PAPER_INPUT', marker)
  await reject('action', { ...replace, orderId: 'external-order' }, 'BROKER_PAPER_ORDER_SCOPE', marker)
  for (const price of [410, 411, 409.01]) await reject('action', { ...replace, price }, 'BROKER_REPLACE_REFUSED', marker)
  for (const rows of [[row, row], [{ ...row, executedQuantity: 1 }], [{ ...row, status: 'PartialFilled', executedQuantity: 1 }],
    [{ ...row, quantity: 101 }], [{ ...row, price: 409.8 }], [{ ...row, side: 'Sell' }], [{ ...row, orderType: 'MO' }]]) {
    previewOrders = () => rows
    try { await reject('action', replace, 'BROKER_PAPER_ORDER_SCOPE', marker) } finally { previewOrders = null }
  }
  previewOrders = () => { gate.browser = false; return [row] }
  try { await reject('action', replace, 'BROWSER_OPERATOR_REQUIRED', marker) } finally { gate.browser = true; previewOrders = null }
  assert.equal(paperReplaces, before)
  assert.ok(orderReads >= orderReadBefore + 10, 'replace checks fresh broker rows, not the snapshot cache')
  const responses = await Promise.all([call('action', replace, marker), call('action', replace, marker)])
  assert.deepEqual(responses.map(r => r.json.error.code).sort(), ['BROKER_PAPER_ORDER_SCOPE', 'BROKER_REPLACE_UNKNOWN'])
  assert.equal(row.price, 409)
  assert.equal(await canReplace(), false)
  await reject('action', { ...replace, price: 408 }, 'BROKER_PAPER_ORDER_SCOPE', marker)
  assert.equal(paperReplaces, before + 1)
  assert.equal(paperSubmits, submits)
  assert.deepEqual(fake.state.cancelled, cancellations)

  const second = await submit('acknowledged')
  const acknowledged = { ...replace, orderId: second.orderId }
  acknowledgeReplace = true
  try { assert.deepEqual(await ok('action', acknowledged, marker), { replaceAcknowledged: true, orderId: second.orderId }) }
  finally { acknowledgeReplace = false }
  const view = (await ok('snapshot')).orders.rows.find(r => r.id === second.orderId)
  assert.equal(view.replaceable, false)
  assert.equal(view.cancelable, true)
  await reject('action', { ...acknowledged, price: 408 }, 'BROKER_PAPER_ORDER_SCOPE', marker)
  assert.equal(paperReplaces, before + 2)

  const third = await submit('epoch-change')
  let resumeRead, markRead
  const started = new Promise(resolve => { markRead = resolve })
  const blocked = new Promise(resolve => { resumeRead = resolve })
  previewOrders = () => { markRead(); return blocked }
  const duringModeChange = call('action', { ...replace, orderId: third.orderId }, marker)
  try {
    await started
    await ok('mode', { mode: 'paper' })
    await reject('action', replace, 'MODE_CHANGED', marker)
    await ok('mode', { mode: 'broker-paper' })
  } finally { previewOrders = null; resumeRead([third]) }
  assert.equal((await duringModeChange).json.error.code, 'MODE_CHANGED')
  assert.equal(await canReplace(third.orderId), false)
  const fourth = await submit('credential-change')
  const changed = { ...replace, orderId:fourth.orderId }
  const cancel = { action:'order-cancel', orderId:fourth.orderId, confirm:'CANCEL_BROKER_PAPER' }
  assert.equal(await canReplace(fourth.orderId), true)
  previewOrders = () => { writeCreds(paperFile, `${paperKey}-changed`, 'paper'); return [fourth] }
  try {
    await reject('action', changed, 'PAPER_ACCOUNT_CHANGED', marker)
    previewOrders = null
    assert.equal(await canReplace(fourth.orderId), false)
    await reject('action', changed, 'BROKER_PAPER_ORDER_SCOPE', marker)
    await reject('action', cancel, 'BROKER_PAPER_ORDER_SCOPE', marker)
  } finally { previewOrders = null; writeCreds(paperFile, paperKey, 'paper') }
  const restored = (await ok('snapshot')).orders.rows.find(o => o.id === fourth.orderId)
  assert.deepEqual([restored.ours,restored.cancelable,restored.replaceable], [true,false,false])
  await reject('action', changed, 'BROKER_PAPER_ORDER_SCOPE', marker)
  await reject('action', cancel, 'BROKER_PAPER_ORDER_SCOPE', marker)
  assert.deepEqual(fake.state.cancelled, cancellations)
  assert.equal(paperReplaces, before + 2)
  assert.equal(liveWrites, 0)
})

s.test('observed rotation during read-only preflight invalidates the ticket even on return', async () => {
  const before = paperSubmits
  const preview = async (price, name) => {
    const {ticketId} = await ok('action', { ...proposal, price, clientRequestId:name }, marker)
    await ok('action', phase('review',ticketId), marker)
    return { action:'broker-paper-preflight', confirm:'CHECK_BROKER_PAPER', pipeline, ticketId }
  }
  const body = await preview(407.8,'preflight-rotation')
  previewOrders = () => { writeCreds(paperFile, `${paperKey}-changed`, 'paper'); return [] }
  try { await reject('action', body, 'PAPER_ACCOUNT_CHANGED', marker) } finally {
    previewOrders = null
    writeCreds(paperFile, paperKey, 'paper')
  }
  await ok('snapshot')
  await reject('action', body, 'BROKER_PAPER_TICKET_SCOPE', marker)
  const waiting = await preview(407.6,'preflight-return')
  let resume, started
  const reading = new Promise(resolve => { started = resolve })
  const delayed = new Promise(resolve => { resume = resolve })
  previewOrders = () => { started(); return delayed }
  const inFlight = call('action', waiting, marker)
  try {
    await reading
    previewOrders = null
    writeCreds(paperFile, `${paperKey}-changed`, 'paper')
    await ok('snapshot')
    await reject('action', waiting, 'BROKER_PAPER_TICKET_SCOPE', marker)
    writeCreds(paperFile, paperKey, 'paper')
    await ok('snapshot')
  } finally { previewOrders = null; writeCreds(paperFile, paperKey, 'paper'); resume([]) }
  assert.equal((await inFlight).json.error.code, 'MODE_CHANGED')
  assert.equal(paperSubmits, before)
})

s.test('late broker acceptance is journaled without recreating cancel or replace authority', async () => {
  const issued = await ok('action', { ...proposal, price:407.4, clientRequestId:'late-acceptance' }, marker)
  await ok('action', phase('review', issued.ticketId), marker)
  const before = paperSubmits
  assert.ok(app.tools.has('lb_observe'))
  const health = async () => JSON.parse(await app.tools.get('lb_observe').execute({view:'health',format:'json'},{})).data
  let observations
  beforeReply = async () => {
    writeCreds(paperFile, `${paperKey}-changed`, 'paper')
    const other = await health()
    writeCreds(paperFile, paperKey, 'paper')
    const original = await health()
    observations = [other.reconcile.checked, original.reconcile.checked]
  }
  try { await ok('action', phase('execute', issued.ticketId), marker) }
  finally { beforeReply = null; writeCreds(paperFile, paperKey, 'paper') }
  assert.deepEqual(observations,[false,false])
  const accepted = fake.state.orders.at(-1)
  const view = await ok('snapshot')
  const order = view.orders.rows.find(row => row.id === accepted.orderId)
  assert.deepEqual([order.ours,order.cancelable,order.replaceable],[true,false,false])
  assert.deepEqual(view.brokerPaperOperatorTickets, [])
  await reject('action', phase('execute',issued.ticketId), 'BROKER_PAPER_TICKET_SCOPE', marker)
  assert.equal(paperSubmits, before+1)
})

s.test('invalid token clears management drafts, pending requests and direct grants without switching mode', async () => {
  const operator = { id:'management-before-rotation' }, direct = { id:'direct-before-rotation' }
  await pair(operator,'BIND_AGENT_PAPER_MANAGE')
  await pair(direct,'BIND_AGENT_PAPER_DIRECT')
  const operation = 'pause-pipeline'
  const draft = JSON.parse(await management.execute({ pipeline,operation }, { agent:operator }))
  const requests = { action:'agent-paper-management-list', pipeline }
  assert.equal((await ok('action', requests, marker)).pending.length,1)
  const before = paperSubmits
  writeCreds(paperFile, paperKey, 'live')
  try {
    await reject('action', requests, 'MODE_CHANGED', marker)
    await assert.rejects(app.tools.get('lb_agent_paper_pairing').execute({}, {agent:direct}), /PAPER_PAIRING_UNAVAILABLE/)
  } finally { writeCreds(paperFile, paperKey, 'paper') }
  assert.equal((await ok('snapshot')).mode, 'broker-paper')
  assert.deepEqual((await ok('action',requests,marker)).pending,[])
  await assert.rejects(management.execute({pipeline,operation}, {agent:direct}), /AGENT_PAPER_SCOPE/)
  await pair(operator,'BIND_AGENT_PAPER_MANAGE')
  await reject('action', { action:'agent-paper-management-apply', requestId:draft.id, pipeline, operation, confirm:'APPLY_AGENT_PAPER_MANAGEMENT' }, 'AGENT_PAPER_REQUEST_EXPIRED', marker)
  assert.equal(paperSubmits,before)
  assert.equal(liveWrites,0)
})

s.test('knowledge needs a separate scoped grant and produces no tickets', async () => {
  const actor = { id: 'knowledge-fixture' }
  const knowledge = app.tools.get('lb_agent_paper_knowledge')
  const pairing = app.tools.get('lb_agent_paper_pairing')
  const call = async (operation, payload, id = pipeline, agent = actor) => JSON.parse(await knowledge.execute({ pipeline: id, operation, ...(payload ? { payload: JSON.stringify(payload) } : {}) }, { agent }))
  const get = { action: 'pipeline-agent-policy-get', pipeline }
  const { policy } = await ok('action', get, marker)
  const { requestId } = JSON.parse(await pairing.execute({}, { agent: actor }))
  const bind = { action: 'agent-paper-pairing-bind', requestId, pipeline, confirm: 'BIND_AGENT_PAPER_KNOWLEDGE' }
  await reject('action', bind, 'AGENT_POLICY_DENIED', marker)
  const save = { ...get, action: 'pipeline-agent-policy-save', confirm: 'SAVE_PIPELINE_AGENT_POLICY', policy: { ...policy, permissions: [...policy.permissions, 'knowledge'] } }
  const updated = (await ok('action', save, marker)).policy
  await reject('action', save, 'AGENT_POLICY_CHANGED', marker)
  await ok('action', bind, marker)
  const before = (await ok('snapshot')).brokerPaperOperatorTickets
  await assert.rejects(call('list', null, 'PL000099'), /AGENT_PAPER_SCOPE/)
  await assert.rejects(call('list', null, pipeline, { id: actor.id }), /AGENT_PAPER_SCOPE/)
  await assert.rejects(call('publish'), /BAD_ARGS/)
  assert.deepEqual(await call('list'), { cards: [] })
  const { crew } = await ok('action', { action: 'crew-open', pipeline }, marker)
  await ok('action', { action: 'crew-close', crew: crew.id }, marker)
  await ok('action', { action: 'crew-open', pipeline }, marker)
  assert.deepEqual((await ok('action', get, marker)).policy, updated)
  await assert.rejects(call('list'), /AGENT_PAPER_SCOPE/)
  const successor = { id: 'successor-fixture' }
  await assert.rejects(call('list', null, pipeline, successor), /AGENT_PAPER_SCOPE/)
  const next = JSON.parse(await pairing.execute({}, { agent: successor }))
  await ok('action', { ...bind, requestId: next.requestId }, marker)
  assert.deepEqual(await call('list', null, pipeline, successor), { cards: [] })
  const symbol = '700.HK'
  const source = ['Fixture source', '@title Agent candidate', `@symbol ${symbol}`, '@effect allow-proposal', '@if fixture true 120000'].join('\n')
  const distilled = await call('distill', { source }, pipeline, successor)
  assert.equal(distilled.readyForReview, true)
  await call('draft', { card: distilled.candidate }, pipeline, successor)
  assert.equal((await call('list', null, pipeline, successor)).cards.length, 1)
  const preview = await call('preview', { symbol, facts: { fixture: { value: true, at: Date.now() - 1 } } }, pipeline, successor)
  assert.equal(preview.decision, 'no-trade')
  assert.equal(preview.simulatedInputs, true)
  const beforeWrites = paperSubmits + liveWrites
  const knowledgeActor = { agent: successor }
  const brokerArgs = { pipeline, ticketId }
  await assert.rejects(app.tools.get('lb_agent_paper_review').execute(brokerArgs, knowledgeActor), /AGENT_PAPER_SCOPE/)
  await assert.rejects(app.tools.get('lb_agent_paper_execute_submit').execute(brokerArgs, knowledgeActor), /AGENT_PAPER_APPROVAL_REQUIRED/)
  assert.equal(paperSubmits + liveWrites, beforeWrites, 'knowledge-only grant must not dispatch writes')
  await ok('action', { ...save, policy: { ...updated, permissions: policy.permissions } }, marker)
  await assert.rejects(call('list', null, pipeline, successor), /AGENT_PAPER_SCOPE/)
  await assert.rejects(call('list'), /AGENT_PAPER_SCOPE/)
  assert.deepEqual((await ok('snapshot')).brokerPaperOperatorTickets, before)
  assert.equal(liveWrites, 0)
})

s.test('management is a scoped, single-use operator decision', async () => {
  const actor = { id: 'management-fixture' }
  const tool = app.tools.get('lb_agent_paper_request_management')
  const operation = 'pause-pipeline'
  await assert.rejects(tool.execute({ pipeline, operation }, { agent: actor }), /AGENT_PAPER_SCOPE/)
  const { requestId } = JSON.parse(await app.tools.get('lb_agent_paper_pairing').execute({}, { agent: actor }))
  await ok('action', { action: 'agent-paper-pairing-bind', requestId, pipeline, confirm: 'BIND_AGENT_PAPER_MANAGE' }, marker)
  await assert.rejects(tool.execute({ pipeline, operation }, { agent: { id: actor.id } }), /AGENT_PAPER_SCOPE/)
  const draft = JSON.parse(await tool.execute({ pipeline, operation }, { agent: actor }))
  assert.equal(draft.applied, false)
  const listed = await ok('action', { action: 'agent-paper-management-list', pipeline }, marker)
  assert.deepEqual(listed.pending.map(row => row.id), [draft.id])
  assert.equal(Object.hasOwn(listed.pending[0], 'account'), false)
  const close = JSON.parse(await tool.execute({ pipeline, operation: 'close-team' }, { agent: actor }))
  const closeApply = { action: 'agent-paper-management-apply', pipeline, requestId: close.id, operation: 'close-team', confirm: 'APPLY_AGENT_PAPER_MANAGEMENT' }
  assert.deepEqual(await ok('action', closeApply, marker), { applied: true, operation: 'close-team', pipeline })
  await reject('action', closeApply, 'AGENT_PAPER_REQUEST_EXPIRED', marker)
  await assert.rejects(tool.execute({ pipeline, operation }, { agent: actor }), /AGENT_PAPER_SCOPE/)
  const renew = JSON.parse(await app.tools.get('lb_agent_paper_pairing').execute({}, { agent: actor }))
  await ok('action', { action: 'agent-paper-pairing-bind', requestId: renew.requestId, pipeline, confirm: 'BIND_AGENT_PAPER_MANAGE' }, marker)
  const freshDraft = JSON.parse(await tool.execute({ pipeline, operation }, { agent: actor }))
  const apply = { action: 'agent-paper-management-apply', pipeline, requestId: freshDraft.id, operation, confirm: 'APPLY_AGENT_PAPER_MANAGEMENT' }
  await reject('action', apply, 'BROWSER_OPERATOR_REQUIRED', { origin: undefined })
  await reject('action', { ...apply, operation: 'close-team' }, 'AGENT_PAPER_REQUEST_EXPIRED', marker)
  assert.deepEqual(await ok('action', apply, marker), { applied: true, operation, pipeline })
  await reject('action', apply, 'AGENT_PAPER_REQUEST_EXPIRED', marker)
  await assert.rejects(app.tools.get('lb_agent_paper_scope').execute({ pipeline }, { agent: actor }), /AGENT_PAPER_SCOPE/)
  await ok('action', { action: 'pipeline-toggle', pipeline, enabled: true }, marker)
  const direct = JSON.parse(await app.tools.get('lb_agent_paper_pairing').execute({}, { agent: actor }))
  await ok('action', { action: 'agent-paper-pairing-bind', requestId: direct.requestId, pipeline, confirm: 'BIND_AGENT_PAPER_DIRECT' }, marker)
  await assert.rejects(tool.execute({ pipeline: 'PL000099', operation }, { agent: actor }), /AGENT_PAPER_SCOPE/)
  assert.deepEqual(JSON.parse(await tool.execute({ pipeline, operation }, { agent: actor })), { applied: true, pipeline, operation })
  await assert.rejects(tool.execute({ pipeline, operation }, { agent: actor }), /AGENT_PAPER_SCOPE/)
  assert.equal(liveWrites, 0)
})

s.test('holdFirstRead bounds a missing read and leaves subsequent reads usable', async () => {
  const beforeReads = orderReads
  await assert.rejects(holdFirstRead(async () => new Promise(() => {}), async () => {}, { timeoutMs: 30 }),
    /holdFirstRead: first order read was not observed within 30ms/)
  assert.equal(previewOrders, null)
  assert.equal(orderReads, beforeReads)
  const rows = await paperTrade.todayOrders({})
  assert.ok(Array.isArray(rows))
  assert.equal(orderReads, beforeReads + 1)
  assert.equal(previewOrders, null)
})

s.test('in-flight cancel and replace requests fail when their pairing is replaced', async () => {
  const request = async (operation, agent, args) => await app.tools.get(
    operation === 'replace' ? 'lb_agent_paper_request_replace' : 'lb_agent_paper_request_cancel').execute(args, { agent })
  await active()
  const other = (await ok('action', { action: 'pipeline-create', pipeline: { name: 'fixture-second', theme: 'fixture',
    pool: 'long', capital: 100000, currency: 'HKD', symbols: ['700.HK'], markets: ['HK'] } }, marker)).pipeline.id

  const first = await submitResting(409.2, 'inflight-revoke-only')
  const revokeOnly = { id: 'inflight-revoke-only' }
  await pair(revokeOnly, 'BIND_AGENT_PAPER_TRADE_REQUEST')
  const noRepair = await holdFirstRead(
    () => request('cancel', revokeOnly, { pipeline, orderId: first.orderId }),
    async () => { await revoke(pipeline) },
  )
  assert.equal(noRepair.ok, false)
  assert.match(String(noRepair.error?.message || noRepair.error), /AGENT_PAPER_APPROVAL_REQUIRED/)
  assert.deepEqual(await pendingFor(revokeOnly), [])
  assert.equal(fake.state.orders.find(row => row.orderId === first.orderId).status, 'New')
  assert.equal(fake.state.cancelled.includes(first.orderId), false)

  const second = await submitResting(409.4, 'inflight-repair')
  const repaired = { id: 'inflight-repair' }
  await pair(repaired, 'BIND_AGENT_PAPER_TRADE_REQUEST')
  const beforeReplaces = paperReplaces
  const repairedOutcome = await holdFirstRead(
    () => request('replace', repaired, { pipeline, orderId: second.orderId, price: 409.2 }),
    async () => { await revoke(pipeline); await pair(repaired, 'BIND_AGENT_PAPER_TRADE_REQUEST') },
  )
  assert.equal(repairedOutcome.ok, false)
  assert.match(String(repairedOutcome.error?.message || repairedOutcome.error), /AGENT_PAPER_APPROVAL_REQUIRED/)
  assert.deepEqual(await pendingFor(repaired), [])
  assert.equal(fake.state.orders.find(row => row.orderId === second.orderId).price, 409.4)
  assert.equal(paperReplaces, beforeReplaces)

  const third = await submitResting(409.6, 'inflight-direct-rebind')
  const rebound = { id: 'inflight-direct-rebind' }
  await pair(rebound, 'BIND_AGENT_PAPER_TRADE_REQUEST')
  const reboundOutcome = await holdFirstRead(
    () => request('cancel', rebound, { pipeline, orderId: third.orderId }),
    async () => { await pair(rebound, 'BIND_AGENT_PAPER_TRADE_REQUEST') },
  )
  assert.equal(reboundOutcome.ok, false)
  assert.match(String(reboundOutcome.error?.message || reboundOutcome.error), /AGENT_PAPER_APPROVAL_REQUIRED/)
  assert.deepEqual(await pendingFor(rebound), [])
  assert.equal(fake.state.cancelled.includes(third.orderId), false)

  const fourth = await submitResting(409.8, 'inflight-other-revoke')
  const otherRevoked = { id: 'inflight-other-revoke' }
  await pair(otherRevoked, 'BIND_AGENT_PAPER_TRADE_REQUEST')
  const beforeCancels = fake.state.cancelled.length
  const otherOutcome = await holdFirstRead(
    () => request('cancel', otherRevoked, { pipeline, orderId: fourth.orderId }),
    async () => { await revoke(other) },
  )
  assert.equal(otherOutcome.ok, true)
  const normal = JSON.parse(otherOutcome.value)
  assert.equal(normal.authorized, false)
  assert.equal(normal.submitted, false)
  assert.deepEqual((await pendingFor(otherRevoked)).map(row => [row.id, row.operation, row.ticketId]),
    [[normal.requestId, 'cancel', fourth.orderId]])
  assert.equal(fake.state.cancelled.length, beforeCancels)

  const fifth = await submitResting(410.2, 'inflight-normal')
  const normalActor = { id: 'inflight-normal' }
  await pair(normalActor, 'BIND_AGENT_PAPER_TRADE_REQUEST')
  const normalOutcome = await holdFirstRead(
    () => request('cancel', normalActor, { pipeline, orderId: fifth.orderId }),
    async () => {},
  )
  assert.equal(normalOutcome.ok, true)
  assert.equal(JSON.parse(normalOutcome.value).submitted, false)
  assert.equal(fake.state.cancelled.includes(fifth.orderId), false)
  assert.equal(liveWrites, 0)
})

s.test('A cancel: A1 approves the new request, A2 rejects the stale execution, A3 cancels once', async () => {
  const requestCancel = app.tools.get('lb_agent_paper_request_cancel')
  const executeCancel = app.tools.get('lb_agent_paper_execute_cancel')
  await active()

  const order = await submitResting(409.4, 'exec-cancel')
  const agent = { id: 'exec-cancel-fixture' }
  await pair(agent, 'BIND_AGENT_PAPER_TRADE_REQUEST')
  const firstRequest = JSON.parse(await requestCancel.execute({ pipeline, orderId: order.orderId }, { agent }))
  assert.equal(firstRequest.authorized, false, 'cancel / prepare: request must not execute')
  assert.equal(firstRequest.submitted, false, 'cancel / prepare: request must not submit')
  const approvedFirst = await ok('action', { action: 'agent-paper-cancel-approve', requestId: firstRequest.requestId, pipeline,
    confirm: 'AUTHORIZE_ONE_PAPER_CANCEL' }, marker)
  assert.deepEqual(approvedFirst, { approved: true, submitted: false }, 'cancel / prepare: old request approved')
  const writesBefore = writes()
  assert.equal(fake.state.cancelled.includes(order.orderId), false, 'cancel / prepare: approval must not write')
  assert.equal(fake.state.orders.find(row => row.orderId === order.orderId).status, 'New', 'cancel / prepare: resting status')
  let nextRequest
  const oldExec = await holdFirstRead(
    () => executeCancel.execute({ pipeline, orderId: order.orderId }, { agent }),
    async () => {
      console.log('[cancel / prepare] old execution paused at first order read')
      await revoke()
      await pair(agent, 'BIND_AGENT_PAPER_TRADE_REQUEST')
      nextRequest = JSON.parse(await requestCancel.execute({ pipeline, orderId: order.orderId }, { agent }))
      assert.notEqual(nextRequest.requestId, firstRequest.requestId, 'cancel / prepare: new request id')
      assert.equal(nextRequest.authorized, false, 'cancel / prepare: new request must not execute')
      assert.equal(nextRequest.submitted, false, 'cancel / prepare: new request must not submit')
      console.log(`[cancel / A1] approve new request ${nextRequest.requestId}`)
      const res = await call('action', { action: 'agent-paper-cancel-approve', requestId: nextRequest.requestId, pipeline,
        confirm: 'AUTHORIZE_ONE_PAPER_CANCEL' }, marker)
      console.log(`[cancel / A1] -> ${res.status} ${res.json?.error?.code ?? 'ok'}`)
      assert.equal(res.status, 200, `cancel / A1: new approval failed: ${res.text}`)
      assert.equal(res.json?.data?.approved, true, `cancel / A1: approved flag: ${res.text}`)
      assert.equal(res.json?.data?.submitted, false, `cancel / A1: approval must not submit: ${res.text}`)
      assert.deepEqual(writes(), writesBefore, 'cancel / A1: approval must not write')
    },
  )
  console.log(`[cancel / A2] old execution -> ${oldExec.ok ? 'ok' : String(oldExec.error?.message || oldExec.error)}`)
  console.log(`[cancel / A2] writes before=${JSON.stringify(writesBefore)} after=${JSON.stringify(writes())}`)
  assert.equal(oldExec.ok, false, 'cancel / A2: old execution must be rejected')
  assert.match(String(oldExec.error?.message || oldExec.error), /AGENT_PAPER_APPROVAL_REQUIRED/, 'cancel / A2: rejection code')
  assert.deepEqual(writes(), writesBefore, 'cancel / A2: old execution must not write')
  assert.equal(fake.state.orders.find(row => row.orderId === order.orderId).status, 'New', 'cancel / A2: order status unchanged')
  assert.equal(fake.state.cancelled.includes(order.orderId), false, 'cancel / A2: no cancel record')
  assert.deepEqual(await pendingFor(agent), [], 'cancel / A2: no stale pending request')
  console.log(`[cancel / A3] execute new request ${nextRequest.requestId}`)
  assert.deepEqual(JSON.parse(await executeCancel.execute({ pipeline, orderId: order.orderId }, { agent })),
    { orderId: order.orderId, cancelAcknowledged: true }, 'cancel / A3: new execution acknowledges')
  const afterA3 = writes()
  assert.equal(afterA3.cancels, writesBefore.cancels + 1, 'cancel / A3: target cancel delta is one')
  assert.equal(afterA3.submits, writesBefore.submits, 'cancel / A3: submits unchanged')
  assert.equal(afterA3.replaces, writesBefore.replaces, 'cancel / A3: replaces unchanged')
  assert.equal(fake.state.cancelled.filter(id => id === order.orderId).length, 1, 'cancel / A3: single cancel record')
  console.log('[cancel / A3] repeat execution')
  await assert.rejects(executeCancel.execute({ pipeline, orderId: order.orderId }, { agent }),
    /AGENT_PAPER_(ORDER_SCOPE|APPROVAL_REQUIRED)/, 'cancel / A3: repeat must be rejected')
  assert.deepEqual(writes(), afterA3, 'cancel / A3: repeat must not write')

  // Direct grant keeps its existing behaviour: a rebind still invalidates the
  // in-flight direct cancel, and the new direct grant can cancel once.
  const directOrder = await submitResting(409.6, 'exec-direct')
  const direct = { id: 'exec-direct-fixture' }
  await pair(direct, 'BIND_AGENT_PAPER_DIRECT')
  const oldDirect = await holdFirstRead(
    () => executeCancel.execute({ pipeline, orderId: directOrder.orderId }, { agent: direct }),
    async () => { await revoke(); await pair(direct, 'BIND_AGENT_PAPER_DIRECT') },
  )
  assert.equal(oldDirect.ok, false, 'cancel / direct: stale execution must be rejected')
  assert.match(String(oldDirect.error?.message || oldDirect.error), /AGENT_PAPER_APPROVAL_REQUIRED/, 'cancel / direct: rejection code')
  assert.equal(fake.state.cancelled.includes(directOrder.orderId), false, 'cancel / direct: no write')
  assert.deepEqual(JSON.parse(await executeCancel.execute({ pipeline, orderId: directOrder.orderId }, { agent: direct })),
    { orderId: directOrder.orderId, cancelAcknowledged: true }, 'cancel / direct: fresh grant cancels once')
  await assert.rejects(executeCancel.execute({ pipeline, orderId: directOrder.orderId }, { agent: direct }),
    /AGENT_PAPER_ORDER_SCOPE/, 'cancel / direct: repeat rejected')
  assert.equal(liveWrites, 0, 'cancel / live writes')
})

s.test('A replace: A1 approves the new request, A2 rejects the stale execution, A3 replaces once', async () => {
  const requestReplace = app.tools.get('lb_agent_paper_request_replace')
  const executeReplace = app.tools.get('lb_agent_paper_execute_replace')
  await active()

  const order = await submitResting(409.4, 'exec-replace')
  const replacer = { id: 'exec-replace-fixture' }
  await pair(replacer, 'BIND_AGENT_PAPER_TRADE_REQUEST')
  const priceOf = () => fake.state.orders.find(row => row.orderId === order.orderId).price
  const statusOf = () => fake.state.orders.find(row => row.orderId === order.orderId).status
  const firstReplace = JSON.parse(await requestReplace.execute({ pipeline, orderId: order.orderId, price: 409.2 }, { agent: replacer }))
  assert.equal(firstReplace.authorized, false, 'replace / prepare: request must not execute')
  assert.equal(firstReplace.submitted, false, 'replace / prepare: request must not submit')
  const approvedFirst = await ok('action', { action: 'agent-paper-replace-approve', requestId: firstReplace.requestId, pipeline,
    confirm: 'AUTHORIZE_ONE_PAPER_REPLACE' }, marker)
  assert.deepEqual(approvedFirst, { approved: true, submitted: false }, 'replace / prepare: old request approved')
  const writesBefore = writes()
  assert.equal(priceOf(), 409.4, 'replace / prepare: original price')
  assert.equal(statusOf(), 'New', 'replace / prepare: resting status')
  let nextReplace
  const oldReplace = await holdFirstRead(
    () => executeReplace.execute({ pipeline, orderId: order.orderId, price: 409.2 }, { agent: replacer }),
    async () => {
      console.log('[replace / prepare] old execution paused at first order read')
      await revoke()
      await pair(replacer, 'BIND_AGENT_PAPER_TRADE_REQUEST')
      nextReplace = JSON.parse(await requestReplace.execute({ pipeline, orderId: order.orderId, price: 409.2 }, { agent: replacer }))
      assert.notEqual(nextReplace.requestId, firstReplace.requestId, 'replace / prepare: new request id')
      assert.equal(nextReplace.authorized, false, 'replace / prepare: new request must not execute')
      assert.equal(nextReplace.submitted, false, 'replace / prepare: new request must not submit')
      console.log(`[replace / A1] approve new request ${nextReplace.requestId}`)
      const res = await call('action', { action: 'agent-paper-replace-approve', requestId: nextReplace.requestId, pipeline,
        confirm: 'AUTHORIZE_ONE_PAPER_REPLACE' }, marker)
      console.log(`[replace / A1] -> ${res.status} ${res.json?.error?.code ?? 'ok'}`)
      assert.equal(res.status, 200, `replace / A1: new approval failed: ${res.text}`)
      assert.equal(res.json?.data?.approved, true, `replace / A1: approved flag: ${res.text}`)
      assert.equal(res.json?.data?.submitted, false, `replace / A1: approval must not submit: ${res.text}`)
      assert.deepEqual(writes(), writesBefore, 'replace / A1: approval must not write')
    },
  )
  console.log(`[replace / A2] old execution -> ${oldReplace.ok ? 'ok' : String(oldReplace.error?.message || oldReplace.error)}`)
  console.log(`[replace / A2] writes before=${JSON.stringify(writesBefore)} after=${JSON.stringify(writes())}`)
  assert.equal(oldReplace.ok, false, 'replace / A2: old execution must be rejected')
  assert.match(String(oldReplace.error?.message || oldReplace.error), /AGENT_PAPER_APPROVAL_REQUIRED/, 'replace / A2: rejection code')
  assert.deepEqual(writes(), writesBefore, 'replace / A2: old execution must not write')
  assert.equal(priceOf(), 409.4, 'replace / A2: original price unchanged')
  assert.equal(statusOf(), 'New', 'replace / A2: order status unchanged')
  console.log(`[replace / A3] execute new request ${nextReplace.requestId}`)
  acknowledgeReplace = true
  let replaced
  try {
    replaced = JSON.parse(await executeReplace.execute({ pipeline, orderId: order.orderId, price: 409.2 }, { agent: replacer }))
  } finally { acknowledgeReplace = false }
  assert.deepEqual(replaced, { replaceAcknowledged: true, orderId: order.orderId }, 'replace / A3: new execution acknowledges')
  const afterA3 = writes()
  assert.equal(afterA3.replaces, writesBefore.replaces + 1, 'replace / A3: target replace delta is one')
  assert.equal(afterA3.cancels, writesBefore.cancels, 'replace / A3: cancels unchanged')
  assert.equal(afterA3.submits, writesBefore.submits, 'replace / A3: submits unchanged')
  assert.equal(priceOf(), 409.2, 'replace / A3: price updated')
  console.log('[replace / A3] repeat execution')
  await assert.rejects(executeReplace.execute({ pipeline, orderId: order.orderId, price: 409.2 }, { agent: replacer }),
    /AGENT_PAPER_(ORDER_SCOPE|APPROVAL_REQUIRED)/, 'replace / A3: repeat must be rejected')
  assert.deepEqual(writes(), afterA3, 'replace / A3: repeat must not write')
  assert.equal(priceOf(), 409.2, 'replace / A3: rebuilt price unchanged by repeat')
  assert.equal(liveWrites, 0, 'replace / live writes')
})

s.test('management drafts are tied to the pairing that created them', async () => {
  await active()

  const actor = { id: 'draft-rebind' }
  await pair(actor, 'BIND_AGENT_PAPER_MANAGE')
  const paused = await draft(actor, 'pause-pipeline')
  const closed = await draft(actor, 'close-team')
  assert.notEqual(paused.id, closed.id)
  const listed = await list()
  assert.deepEqual(mine(listed, actor).map(row => [row.id, row.action]),
    [[paused.id, 'pause-pipeline'], [closed.id, 'close-team']])
  assert.deepEqual(Object.keys(listed.find(row => row.id === paused.id)), ['id', 'pipelineId', 'agentId', 'action', 'expiresAt'])
  await revoke()
  await pair(actor, 'BIND_AGENT_PAPER_MANAGE')
  assert.deepEqual(mine(await list(), actor), [])
  await expired(paused, 'pause-pipeline')
  await expired(closed, 'close-team')
  assert.deepEqual(await state(), { enabled: true, crew: true })
  const fresh = await draft(actor, 'pause-pipeline')
  assert.deepEqual(mine(await list(), actor).map(row => row.id), [fresh.id])
  assert.deepEqual(await apply(fresh, 'pause-pipeline'), { applied: true, operation: 'pause-pipeline', pipeline })
  await expired(fresh, 'pause-pipeline')
  assert.equal((await state()).enabled, false)

  await ok('action', { action: 'pipeline-toggle', pipeline, enabled: true }, marker)
  const directRebind = { id: 'draft-direct-rebind' }
  await pair(directRebind, 'BIND_AGENT_PAPER_MANAGE')
  const before = await draft(directRebind, 'close-team')
  await pair(directRebind, 'BIND_AGENT_PAPER_MANAGE')
  assert.deepEqual(mine(await list(), directRebind), [])
  await expired(before, 'close-team')
  assert.deepEqual(await state(), { enabled: true, crew: true })
  const closeDraft = await draft(directRebind, 'close-team')
  assert.deepEqual(mine(await list(), directRebind).map(row => row.id), [closeDraft.id])
  assert.deepEqual(await apply(closeDraft, 'close-team'), { applied: true, operation: 'close-team', pipeline })
  await expired(closeDraft, 'close-team')
  assert.deepEqual(await state(), { enabled: true, crew: false })

  const noManage = { id: 'draft-no-manage' }
  await pair(noManage, 'BIND_AGENT_PAPER_TRADE_REQUEST')
  await assert.rejects(management.execute({ pipeline, operation: 'pause-pipeline' }, { agent: noManage }), /AGENT_PAPER_SCOPE/)
  assert.equal(liveWrites, 0)
})

s.test('management drafts expire exactly and stay scoped to their pipeline', async () => {
  if (!(await state(pipeline)).crew) await ok('action', { action: 'crew-open', pipeline }, marker)
  const second = (await ok('action', { action: 'pipeline-create', pipeline: { name: 'fixture-management', theme: 'fixture',
    pool: 'long', capital: 100000, currency: 'HKD', symbols: ['700.HK'], markets: ['HK'] } }, marker)).pipeline.id
  assert.notEqual(second, pipeline)

  const otherActor = { id: 'draft-other-pipeline' }
  await pair(otherActor, 'BIND_AGENT_PAPER_MANAGE', second)
  const otherDraft = await draft(otherActor, 'pause-pipeline', second)
  await revoke(pipeline)
  assert.deepEqual(mine(await list(second), otherActor).map(row => row.id), [otherDraft.id])
  await revoke(second)
  await pair(otherActor, 'BIND_AGENT_PAPER_MANAGE', second)
  assert.deepEqual(mine(await list(second), otherActor), [])
  await expired(otherDraft, 'pause-pipeline', second)
  const otherFresh = await draft(otherActor, 'pause-pipeline', second)
  assert.deepEqual(await apply(otherFresh, 'pause-pipeline', second),
    { applied: true, operation: 'pause-pipeline', pipeline: second })
  assert.equal((await state(second)).enabled, false)
  assert.equal((await state(pipeline)).enabled, true)

  const waiter = { id: 'draft-expiry' }
  await pair(waiter, 'BIND_AGENT_PAPER_MANAGE', pipeline)
  const expiring = await draft(waiter, 'pause-pipeline', pipeline)
  now = expiring.expiresAt - 1
  assert.deepEqual(mine(await list(pipeline), waiter).map(row => row.id), [expiring.id])
  now = expiring.expiresAt
  assert.deepEqual(mine(await list(pipeline), waiter), [])
  await expired(expiring, 'pause-pipeline', pipeline)
  assert.equal((await state(pipeline)).enabled, true)
  assert.equal(liveWrites, 0)
})

s.test('M1 old management drafts reject direct confirmation for every operation and invalidation', async () => {
  await active()
  const second = (await ok('action', { action: 'pipeline-create', pipeline: { name: 'fixture-rebind-matrix-apply', theme: 'fixture',
    pool: 'long', capital: 100000, currency: 'HKD', symbols: ['700.HK'], markets: ['HK'] } }, marker)).pipeline.id
  assert.notEqual(second, pipeline)
  let counter = 0
  for (const operation of ['pause-pipeline', 'close-team']) {
    for (const event of ['revoke-repair', 'direct-rebind', 'exact-expiry']) {
      const label = `${operation} / ${event} / apply`
      await active()
      const before = await state(pipeline)
      const writesBefore = writes()
      const actor = { id: `matrix-${++counter}` }
      await pair(actor, 'BIND_AGENT_PAPER_MANAGE')
      const target = await draft(actor, operation)
      assert.equal(target.applied, false, `${label}: draft creation must not apply`)
      // Create the cross-plan control at a later instant so it stays valid even when
      // the target draft's expiry is reached exactly.
      now += 60_000
      const controlActor = { id: `matrix-control-${counter}` }
      await pair(controlActor, 'BIND_AGENT_PAPER_MANAGE', second)
      const control = await draft(controlActor, 'pause-pipeline', second)
      if (event === 'exact-expiry') now = target.expiresAt
      if (event === 'revoke-repair') {
        await revoke(pipeline)
        await pair(actor, 'BIND_AGENT_PAPER_MANAGE')
      }
      if (event === 'direct-rebind') await pair(actor, 'BIND_AGENT_PAPER_MANAGE')
      const res = await call('action', applyBody(target, operation), marker)
      console.log(`[${label}] draft=${target.id} first=apply -> ${res.status} ${res.json?.error?.code ?? 'ok'}`)
      assert.equal(res.status, 409, `${label}: ${res.text}`)
      assert.equal(res.json?.error?.code, 'AGENT_PAPER_REQUEST_EXPIRED', `${label}: ${res.text}`)
      assert.equal((await list(pipeline)).some(row => row.id === target.id), false, `${label}: stale id after rejection`)
      const controlRows = await list(second)
      checkRows(controlRows, `${label}: control list`)
      assert.equal(controlRows.some(row => row.id === control.id), true, `${label}: valid control draft disappeared`)
      checkRows(await list(pipeline), `${label}: list`)
      assert.deepEqual(await state(pipeline), before, `${label}: plan or team toggle changed`)
      assert.deepEqual(writes(), writesBefore, `${label}: broker write counters changed`)
      assert.equal(liveWrites, 0, `${label}: live writes`)
    }
  }
})

s.test('M2 old management drafts disappear from an independent list for every operation and invalidation', async () => {
  await active()
  const second = (await ok('action', { action: 'pipeline-create', pipeline: { name: 'fixture-rebind-matrix-list', theme: 'fixture',
    pool: 'long', capital: 100000, currency: 'HKD', symbols: ['700.HK'], markets: ['HK'] } }, marker)).pipeline.id
  assert.notEqual(second, pipeline)
  let counter = 0
  for (const operation of ['pause-pipeline', 'close-team']) {
    for (const event of ['revoke-repair', 'direct-rebind', 'exact-expiry']) {
      const label = `${operation} / ${event} / list`
        await active()
        const before = await state(pipeline)
        const writesBefore = writes()
        const actor = { id: `matrix-${++counter}` }
        await pair(actor, 'BIND_AGENT_PAPER_MANAGE')
        const target = await draft(actor, operation)
        assert.equal(target.applied, false, `${label}: draft creation must not apply`)
        // Create the cross-plan control at a later instant so it stays valid even when
        // the target draft's expiry is reached exactly.
        now += 60_000
        const controlActor = { id: `matrix-control-${counter}` }
        await pair(controlActor, 'BIND_AGENT_PAPER_MANAGE', second)
        const control = await draft(controlActor, 'pause-pipeline', second)
        if (event === 'exact-expiry') now = target.expiresAt
        if (event === 'revoke-repair') {
          await revoke(pipeline)
          await pair(actor, 'BIND_AGENT_PAPER_MANAGE')
        }
        if (event === 'direct-rebind') await pair(actor, 'BIND_AGENT_PAPER_MANAGE')
        const res = await call('action', managementListBody(pipeline), marker)
        console.log(`[${label}] draft=${target.id} first=list -> ${res.status}`)
        assert.equal(res.status, 200, `${label}: ${res.text}`)
        const rows = res.json.data.pending
        checkRows(rows, `${label}: list`)
        assert.equal(rows.some(row => row.id === target.id), false, `${label}: stale id visible`)
        assert.equal(rows.every(row => row.pipelineId === pipeline), true, `${label}: cross-plan leak`)
        assert.equal(rows.some(row => row.id === control.id), false, `${label}: control id in wrong plan`)
        const controlRows = await list(second)
        checkRows(controlRows, `${label}: control list`)
        assert.equal(controlRows.some(row => row.id === control.id), true, `${label}: valid control draft disappeared`)
        assert.deepEqual(await state(pipeline), before, `${label}: plan or team toggle changed`)
        assert.deepEqual(writes(), writesBefore, `${label}: broker write counters changed`)
        assert.equal(liveWrites, 0, `${label}: live writes`)
    }
  }
})

s.test('fresh management drafts succeed once before expiry and after rebinding; non-owners cannot confirm', async () => {
  const expired409 = async (label, body) => {
    const res = await call('action', body, marker)
    console.log(`[${label}] -> ${res.status} ${res.json?.error?.code ?? 'ok'}`)
    assert.equal(res.status, 409, `${label}: ${res.text}`)
    assert.equal(res.json?.error?.code, 'AGENT_PAPER_REQUEST_EXPIRED', `${label}: ${res.text}`)
  }
  const prepare = async (id, operation, { rebind = false } = {}) => {
    await active()
    const actor = { id }
    await pair(actor, 'BIND_AGENT_PAPER_MANAGE')
    const first = await draft(actor, operation)
    assert.equal(first.applied, false, `${labelOf(id, operation)}: creation must not apply`)
    if (!rebind) return { actor, fresh: first }
    await revoke()
    await pair(actor, 'BIND_AGENT_PAPER_MANAGE')
    assert.equal((await list()).some(row => row.id === first.id), false, `${labelOf(id, operation)}: old id after rebind`)
    const fresh = await draft(actor, operation)
    assert.notEqual(fresh.id, first.id, `${labelOf(id, operation)}: new id must differ`)
    assert.equal(fresh.applied, false, `${labelOf(id, operation)}: new creation must not apply`)
    return { actor, fresh }
  }
  const labelOf = (id, operation) => `${operation} / ${id}`

  const rebindPause = await prepare('m3-rebind-pause', 'pause-pipeline', { rebind: true })
  await assert.rejects(management.execute({ pipeline, operation: 'pause-pipeline' }, { agent: { ...rebindPause.actor } }), /AGENT_PAPER_SCOPE/)
  await assert.rejects(management.execute({ pipeline, operation: 'pause-pipeline' }, { agent: { id: 'm3-outsider' } }), /AGENT_PAPER_SCOPE/)
  await reject('action', applyBody(rebindPause.fresh, 'pause-pipeline'), 'BROWSER_OPERATOR_REQUIRED', { origin: undefined })
  try {
    gate.browser = false
    await reject('action', applyBody(rebindPause.fresh, 'pause-pipeline'), 'BROWSER_OPERATOR_REQUIRED', marker)
  } finally { gate.browser = true }
  await expired409('pause-pipeline / m3-rebind-pause / wrong-operation', applyBody(rebindPause.fresh, 'close-team'))
  assert.equal((await list()).some(row => row.id === rebindPause.fresh.id), true, 'wrong action must not consume the draft')
  assert.deepEqual(await ok('action', applyBody(rebindPause.fresh, 'pause-pipeline'), marker),
    { applied: true, operation: 'pause-pipeline', pipeline })
  assert.equal((await state()).enabled, false, 'pause-pipeline must disable the plan')
  await expired409('pause-pipeline / m3-rebind-pause / repeat', applyBody(rebindPause.fresh, 'pause-pipeline'))

  const rebindClose = await prepare('m3-rebind-close', 'close-team', { rebind: true })
  assert.deepEqual(await ok('action', applyBody(rebindClose.fresh, 'close-team'), marker),
    { applied: true, operation: 'close-team', pipeline })
  assert.deepEqual(await state(), { enabled: true, crew: false }, 'close-team must close the team and keep the plan enabled')
  await expired409('close-team / m3-rebind-close / repeat', applyBody(rebindClose.fresh, 'close-team'))

  const pauseBefore = await prepare('m3-before-pause', 'pause-pipeline')
  now = pauseBefore.fresh.expiresAt - 1
  assert.deepEqual(await ok('action', applyBody(pauseBefore.fresh, 'pause-pipeline'), marker),
    { applied: true, operation: 'pause-pipeline', pipeline })
  assert.equal((await state()).enabled, false, 'before-expiry pause must disable the plan once')
  await expired409('pause-pipeline / m3-before-pause / repeat', applyBody(pauseBefore.fresh, 'pause-pipeline'))

  const closeBefore = await prepare('m3-before-close', 'close-team')
  now = closeBefore.fresh.expiresAt - 1
  assert.deepEqual(await ok('action', applyBody(closeBefore.fresh, 'close-team'), marker),
    { applied: true, operation: 'close-team', pipeline })
  assert.deepEqual(await state(), { enabled: true, crew: false }, 'before-expiry close-team must close the team only once')
  await expired409('close-team / m3-before-close / repeat', applyBody(closeBefore.fresh, 'close-team'))
  assert.equal(liveWrites, 0)
})

try { await s.run() } finally { await app.stop(); await app.close(); fake.restore(); Date.now = realNow; cleanup() }
