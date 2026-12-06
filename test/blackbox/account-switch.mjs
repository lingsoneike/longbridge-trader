// Public panel API with two distinct fake accounts: no real broker calls.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setContextsProvider } from '../../lib/sdk.js'
import { suite } from '../unit/_harness.mjs'
import { boot, cleanup, home } from './_env.mjs'
import { fakeToken } from './_fake.mjs'

const s = suite('blackbox-account-switch')
const prefix = '/api/longbridge-trader'
const liveFile = join(home(), 'live.json')
const paperFile = join(home(), 'broker-paper.json')
for (const [file, kind] of [[liveFile, 'live'], [paperFile, 'paper']]) {
  writeFileSync(file, JSON.stringify({ appKey: kind, appSecret: 'fixture', accessToken: fakeToken(kind) }))
}
const config = { credentialsFile: liveFile, paperCredentialsFile: paperFile }
const mode = (app, mode, confirm) => app.call(`${prefix}/mode`, { method: 'POST', body: { mode, confirm } })
const snapshot = app => app.call(`${prefix}/snapshot`)
const venues = { paper: '9988.HK', live: '700.HK' }
const counts = { paper: { orders: 0, history: 0 }, live: { orders: 0, history: 0 } }
let arrived, release
const started = new Promise(resolve => { arrived = resolve })
const wait = new Promise(resolve => { release = resolve })
function context(kind) {
  const symbol = venues[kind]
  const order = { orderId: `${kind}-order`, symbol, status: 'New', quantity: 100, price: 80, side: 'Buy' }
  return {
    trade: {
      accountBalance: async () => [{ currency: 'HKD', totalCash: kind === 'live' ? 40000 : 10000 }],
      stockPositions: async () => ({ channels: [{ positions: [{ symbol, quantity: 100, costPrice: 80, currency: 'HKD' }] }] }),
      todayOrders: async () => {
        counts[kind].orders++
        if (kind === 'paper') { arrived(); await wait }
        return [order]
      },
      historyOrders: async () => { counts[kind].history++; return [] },
      submitOrder: async () => assert.fail('no broker submission expected'),
      cancelOrder: async () => assert.fail('no broker cancellation expected'),
    },
    quote: { quote: async () => [] },
  }
}
const accounts = { paper: context('paper'), live: context('live') }
setContextsProvider(creds => accounts[creds.appKey])

s.test('paperOnly controls both boot and admissible panel mode mutations', async () => {
  const stateFile = join(home(), 'locked-state.json')
  writeFileSync(stateFile, JSON.stringify({ mode: 'live', liveOrders: [] }))
  const app = await boot({ ...config, mode: 'live', paperOnly: true, stateFile })
  try {
    const before = await snapshot(app)
    assert.equal(before.status, 200, before.text)
    assert.equal(before.json.data.mode, 'paper')
    assert.deepEqual(before.json.data.modeOptions.map(x => [x.mode, x.allowed, x.code]), [
      ['paper', true, undefined], ['broker-paper', false, 'PAPER_ONLY'], ['live', false, 'PAPER_ONLY'],
    ])
    const raw = readFileSync(stateFile, 'utf8')
    for (const target of ['broker-paper', 'live']) {
      const response = await mode(app, target, 'LIVE')
      assert.equal(response.status, 409)
      assert.equal(response.json.error.code, 'PAPER_ONLY')
    }
    assert.equal(readFileSync(stateFile, 'utf8'), raw)
    assert.equal(counts.live.orders + counts.paper.orders, 0)
  } finally { await app.stop(); await app.close() }
})

s.test('delayed broker-paper read cannot publish, reconcile or cache against live after switching', async () => {
  const app = await boot({ ...config, quoteTimeoutMs: 3000, stateFile: join(home(), 'race-state.json') })
  let old
  try {
    assert.equal((await mode(app, 'broker-paper')).status, 200)
    old = snapshot(app)
    const reached = await Promise.race([started.then(() => true), old.then(r => r.text)])
    assert.equal(reached, true, 'the paper order request should be in flight')
    assert.equal((await mode(app, 'live', 'LIVE')).status, 200)
    const live = await snapshot(app)
    assert.equal(live.status, 200, live.text)
    release()
    const retried = await old
    const later = await snapshot(app)
    for (const response of [live, retried, later]) {
      assert.equal(response.status, 200, response.text)
      const view = response.json.data
      assert.equal(view.mode, 'live')
      assert.deepEqual(view.account.positions.map(row => row.symbol), [venues.live])
      assert.equal(view.account.cash[0].cash, 40000)
      assert.deepEqual(view.orders.rows.map(row => [row.id, row.venue]), [['live-order', 'live']])
      assert.equal(view.reconcile.unknown, 0)
    }
    assert.deepEqual(counts, { paper: { orders: 1, history: 1 }, live: { orders: 1, history: 1 } })
  } finally { release(); await old; await app.stop(); await app.close() }
})

s.test('broker-paper read-only never accepts a live token in the paper file', async () => {
  const app = await boot({ ...config, paperOnly: true, allowBrokerPaperReadOnly: true,
    paperCredentialsFile: liveFile, stateFile: join(home(), 'invalid-paper-token.json') })
  try {
    const before = await snapshot(app)
    assert.deepEqual(before.json.data.modeOptions.map(row => [row.mode, row.allowed, row.code]), [
      ['paper', true, undefined], ['broker-paper', false, 'PAPER_TOKEN_REQUIRED'], ['live', false, 'PAPER_ONLY'],
    ])
    const countsBefore = JSON.stringify(counts)
    const denied = await mode(app, 'broker-paper')
    assert.equal(denied.status, 409)
    assert.equal(denied.json.error.code, 'PAPER_TOKEN_REQUIRED')
    assert.equal(JSON.stringify(counts), countsBefore)
  } finally { await app.stop(); await app.close() }
})

s.test('broker-paper read-only presents paper balances and orders but denies direct broker mutations', async () => {
  const stateFile = join(home(), 'paper-read-only.json')
  const liveOrders = [{ orderId: 'paper-order', ticketId: 'fixture', venue: 'broker-paper', state: 'submitted', symbol: venues.paper }]
  writeFileSync(stateFile, JSON.stringify({ mode: 'broker-paper', liveOrders }))
  const app = await boot({ ...config, paperOnly: true, allowBrokerPaperReadOnly: true, stateFile })
  try {
    const before = await snapshot(app)
    assert.equal(before.json.data.mode, 'paper')
    assert.deepEqual(before.json.data.modeOptions.find(row => row.mode === 'broker-paper'),
      { mode: 'broker-paper', allowed: true, readOnly: true })
    const denied = await mode(app, 'live', 'LIVE')
    assert.equal(denied.json.error.code, 'PAPER_ONLY')
    assert.equal((await mode(app, 'broker-paper')).status, 200)
    const raw = readFileSync(stateFile, 'utf8')
    const liveBefore = { ...counts.live }
    const view = (await snapshot(app)).json.data
    assert.equal(view.brokerPaperReadOnly, true)
    assert.equal(view.capabilities.cancel, 'none')
    assert.equal(view.account.cash[0].cash, 10000)
    assert.deepEqual(view.account.positions.map(row => row.symbol), [venues.paper])
    assert.deepEqual(view.orders.rows.map(row => [row.id, row.venue, row.cancelable]), [['paper-order', 'broker-paper', false]])
    assert.deepEqual(counts.live, liveBefore)
    const canceled = await app.call(`${prefix}/action`, { method: 'POST', body: { action: 'order-cancel', orderId: 'paper-order' } })
    assert.equal(canceled.status, 409)
    assert.equal(canceled.json.error.code, 'PAPER_ONLY')
    assert.equal(readFileSync(stateFile, 'utf8'), raw, 'account reads and rejected actions do not update the transaction journal')
    assert.equal((await mode(app, 'paper')).status, 200)
  } finally { await app.stop(); await app.close() }
})

try { await s.run() } finally { setContextsProvider(null); cleanup() }
