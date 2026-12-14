// Abrupt exit *inside* the fake broker, before the caller can handle a reply,
// classify an exception or flush on shutdown. Only a disposable parent home
// survives into the recovery pass; no signing key or Actor is shared.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { boot, cleanup, home } from './_env.mjs'
import { fakeToken, installFakeBroker } from './_fake.mjs'
import { setContextsProvider } from '../../lib/sdk.js'

const child = process.argv[2] === '--fixture-crash'
const crashCode = 73
const originalNow = Date.now
let now = Date.parse('2026-11-30T10:10:00+08:00')
Date.now = () => now
const fake = installFakeBroker({ now: Date.now })
const pipeline = 'PL000001', agent = { id: 'crash-fixture' }
const prefix = '/api/longbridge-trader/'
const proposal = { action: 'broker-paper-propose', confirm: 'PROPOSE_BROKER_PAPER', pipeline,
  clientRequestId: 'crash-proposal', symbol: '700.HK', side: 'buy', quantity: 100, orderType: 'LO', price: 410,
  thesis: 'Synthetic crash fixture for offline operator tests only.', confidence: 0.8, evidenceIds: ['E000001'] }
const read = file => JSON.parse(readFileSync(file, 'utf8'))
let app, writes = 0, invalidList = false
function lostProcessHome() {
  const root = home()
  const result = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--fixture-crash'], {
    timeout: 25000, stdio: 'inherit', windowsHide: true,
    env: { ELECTRON_RUN_AS_NODE: '1', SystemRoot: process.env.SystemRoot, HOME: root, USERPROFILE: root,
      TEMP: root, TMP: root, TMPDIR: root },
  })
  if (result.error) throw result.error
  assert.equal(result.status, crashCode, 'child must stop at the broker acceptance boundary')
  const dirs = readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory() && d.name.startsWith(`lbt-blackbox-${result.pid}-`))
  assert.equal(dirs.length, 1)
  return join(root, dirs[0].name)
}
async function ok(route, body) {
  const res = await app.call(prefix + route, body ? { method: 'POST', body } : {})
  assert.equal(res.status, 200, res.text)
  return res.json.data
}
const action = body => ok('action', body)
const tool = async (name, input) => JSON.parse(await app.tools.get('lb_agent_paper_' + name).execute(input, { agent }))
async function denied(body, code) {
  const res = await app.call(prefix + 'action', { method: 'POST', body })
  assert.notEqual(res.status, 200, res.text)
  assert.equal(res.json.error.code, code, res.text)
}
try {
  const dir = child ? home() : lostProcessHome()
  const receipt = join(dir, 'fake-accepted.json')
  const config = { paperOnly: true, allowBrokerPaperOrders: true, allowAgentPaperPairing: true,
    verifyEvidence: false, watchdogEnabled: false, useCli:false, toolExposure: 'custom', toolsets: { intel: true, market: true }, liveFillWaitMs: 0 }
  for (const key of ['state','paper','pipelines','crews','credentials','paperCredentials','evidence']) {
    config[key + 'File'] = join(dir, `${key}.json`)
  }
  if (child) {
    for (const kind of ['paper','quote']) writeFileSync(kind === 'paper' ? config.paperCredentialsFile : config.credentialsFile,
      JSON.stringify({ appKey: kind, appSecret: 'fixture-only', accessToken: fakeToken(kind) }))
  } else now += 1000
  const base = fake.contexts.trade
  const forbidden = () => { writes++; assert.fail('unexpected write to fake transport') }
  const trade = { ...base, cancelOrder: forbidden, replaceOrder: forbidden,
    async todayOrders(query) { return invalidList ? null : base.todayOrders(query) },
    async submitOrder(request) {
      if (!child || writes !== 0) return forbidden()
      writes++
      await base.submitOrder(request)
      assert.equal(fake.state.submitted.length, 1)
      const order = { ...fake.state.orders[0], status: 'New', executedQuantity: 0, executedPrice: 0 }
      writeFileSync(receipt, JSON.stringify(order), { flag: 'wx' })
      process.exit(crashCode)
    },
  }
  setContextsProvider(creds => {
    assert.ok(['quote', 'paper'].includes(creds.appKey))
    return { ...fake.contexts, trade: creds.appKey === 'paper' ? trade : { ...trade, submitOrder: forbidden } }
  })
  const journal = () => read(config.stateFile)
  const intent = () => { const rows = journal().liveOrders; assert.equal(rows.length, 1); return rows[0] }
  if (!child) {
    assert.equal(intent().state, 'submitting')
    assert.equal(intent().orderId, null)
    assert.equal(intent().venue, 'broker-paper')
    assert.equal(journal().key, null)
    assert.equal(read(receipt).remark, 'lbt:' + intent().ticketId)
  }
  app = await boot(config)
  if (child) {
    await action({ action: 'pipeline-create', pipeline: { name: 'fixture', theme: 'fixture', pool: 'short', capital: 100000,
      caps: { maxOrderNotional: 45000 }, currency: 'HKD', symbols: ['700.HK'], markets: ['HK'] } })
    await app.tools.get('lb_evidence').execute({ action: 'add', pipeline, symbol: '700.HK', kind: 'filing', title: 'Synthetic only',
      url: 'https://www.hkexnews.hk/listedco/listconews/sehk/2026/1130/fixture.pdf', publishedAt: new Date(now).toISOString() }, {})
    await ok('mode', { mode: 'broker-paper' })
    await ok('snapshot')
    const { ticketId } = await action(proposal)
    await action({ action: 'broker-paper-review', ticketId, confirm: 'REVIEW_BROKER_PAPER' })
    await action({ action: 'crew-open', pipeline })
    const pair = await tool('pairing', {})
    await action({ action: 'agent-paper-pairing-bind', pipeline, requestId: pair.requestId, confirm: 'BIND_AGENT_PAPER_TRADE_REQUEST' })
    const args = { pipeline, ticketId }
    const { requestId } = await tool('request_submit', args)
    await action({ action: 'agent-paper-request-approve', pipeline, requestId, confirm: 'AUTHORIZE_ONE_PAPER_SUBMIT' })
    await tool('execute_submit', args)
    assert.fail('submit returned before process exit')
  }
  const order = read(receipt), ticketId = intent().ticketId
  const original = read(config.paperCredentialsFile)
  const rotate = other => writeFileSync(config.paperCredentialsFile, JSON.stringify(other ? { ...original, appSecret: 'other-fixture' } : original))
  const before = intent()
  rotate(true)
  fake.state.orders.push(order)
  await ok('mode', { mode: 'broker-paper' })
  const foreign = await ok('snapshot')
  assert.equal(foreign.reconcile.unknown, 1, 'another credential must not claim the matching marker')
  assert.equal(foreign.reconcile.unresolved[0].reason, 'PAPER_SCOPE_UNVERIFIED')
  assert.deepEqual(foreign.orders.rows.map(row => [row.id, row.ours, row.cancelable]), [[order.orderId, false, false]])
  assert.deepEqual(intent(), before)
  assert.match(before.paperRef, /^[a-f0-9]{64}$/)
  assert.ok(!JSON.stringify(foreign).includes(before.paperRef))
  assert.ok(!JSON.stringify(before).includes(original.appSecret))
  const readOrders = () => app.tools.get('lb_orders').execute({scope:'today'}, {})
  const health = async () => JSON.parse(await app.tools.get('lb_observe').execute({view:'health',format:'json'},{})).data
  assert.match(await readOrders(), /无法确认属于当前模拟凭证/)
  assert.deepEqual(intent(), before, 'tool sync must not claim a marker from another account')
  assert.equal((await health()).unverifiedPaperOrders, 1)
  assert.match(await app.tools.get('lb_status').execute({},{}), /无法确认属于当前模拟凭证/)
  await denied({ ...proposal, clientRequestId: 'rotated-after-crash' }, 'RECONCILE_PENDING')
  rotate(false)
  fake.state.orders.length = 0
  const first = await ok('snapshot')
  assert.deepEqual(first.brokerPaperOperatorTickets, [])
  await assert.rejects(tool('scope', { pipeline }), /AGENT_PAPER_SCOPE/)
  await assert.rejects(tool('execute_submit', { pipeline, ticketId }), /AGENT_PAPER_APPROVAL_REQUIRED/)
  await denied({ action: 'broker-paper-execute', ticketId, confirm: 'EXECUTE_BROKER_PAPER' }, 'BROKER_PAPER_TICKET_SCOPE')
  assert.equal(first.reconcile.unresolved[0].reason, 'TOO_EARLY')
  assert.equal(first.reconcile.unknown, 1, first.reconcile.label)
  assert.doesNotMatch(first.reconcile.label, /没有不确定项/)
  await denied({ ...proposal, clientRequestId: 'new-after-crash', price: 409 }, 'RECONCILE_PENDING')
  now += 310000
  assert.equal((await ok('snapshot')).reconcile.unknown, 1)
  assert.equal(intent().orderId, null)
  fake.state.orders.push(order, { ...order, orderId: 'CONFLICT' })
  now += 9000
  assert.equal((await ok('snapshot')).reconcile.unknown, 1)
  assert.equal(intent().orderId, null)
  fake.state.orders.pop()
  for (const patch of [{ side: undefined }, { currency: 'USD' }, { status: 'InvalidStatus' }]) {
    fake.state.orders[0] = { ...order, ...patch }
    now += 9000
    const view = await ok('snapshot')
    assert.equal(view.reconcile.unknown, 1)
    assert.equal(intent().orderId, null)
    assert.equal(view.orders.reconcileSource, undefined)
    if (patch.status) assert.equal(view.reconcile.unresolved[0].reason, 'UNKNOWN_STATUS')
  }
  fake.state.orders[0] = order
  invalidList = true
  now += 9000
  const stale = await ok('snapshot')
  assert.match(stale.orders.note, /未返回有效委托列表/)
  assert.equal(stale.reconcile, null)
  assert.equal(intent().orderId, null)
  invalidList = false
  now += 9000
  const accepted = await ok('snapshot')
  assert.equal(accepted.reconcile.unknown, 0)
  assert.deepEqual(accepted.orders.rows.map(row => row.id), [order.orderId])
  assert.equal(accepted.orders.counts.total, 1)
  assert.equal((await ok('snapshot')).orders.rows.length, 1, 'cached rows may not revive the placeholder')
  assert.equal(intent().orderId, order.orderId)
  assert.equal(intent().state, 'accepted')
  rotate(true)
  assert.equal((await health()).reconcile.checked, false, 'the last successful reconciliation was for another credential')
  await denied({ ...proposal, clientRequestId: 'changed-before-refresh', price:408 }, 'RECONCILE_PENDING')
  fake.state.orders[0] = { ...order, status:'Filled', executedQuantity:100, executedPrice:410 }
  const wrongFill = await ok('snapshot')
  assert.equal(wrongFill.reconcile.unknown, 1)
  assert.equal(wrongFill.orders.counts.filled, 1, 'same transport must not reuse orders cached under a different credential')
  assert.equal(intent().state, 'accepted')
  rotate(false)
  fake.state.orders[0] = order
  now += 9000
  const resting = (await ok('snapshot')).orders.rows.find(row => row.id === order.orderId)
  assert.equal(resting.cancelable, false)
  assert.equal(resting.replaceable, false)
  Object.assign(order, { status: 'Filled', executedQuantity: 100, executedPrice: 410 })
  now += 9000
  assert.equal((await ok('snapshot')).reconcile.unknown, 0)
  assert.equal(intent().state, 'filled')
  assert.equal(intent().filledQuantity, 100)
  rotate(true)
  fake.state.orders[0] = { ...order, status:'New', executedQuantity:0 }
  const different = await ok('snapshot')
  assert.equal(different.orders.rows[0].ours, false)
  assert.equal(different.reconcile.unknown, 0)
  assert.equal(intent().state, 'filled')
  console.log('PASS: rotated credentials cannot claim matching markers, ids, cache rows or fills')
  assert.equal(writes, 0)
  assert.deepEqual(fake.state.submitted, [])
  console.log('PASS: one fake acceptance, abrupt exit before reply; cold +1s, overdue and ambiguous held; accepted then filled, no restored authority or writes')
} finally {
  if (app) { await app.stop(); await app.close() }
  fake.restore()
  Date.now = originalNow
  cleanup()
}
