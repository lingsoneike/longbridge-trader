// Black-box HTTP contract for the panel API.
//
// The suite boots the plugin behind a real HTTP listener and only looks at what
// a browser would see: status codes, error codes, and the snapshot payload. No
// lib/* import lives in this file on purpose — if the wire contract drifts, the
// panel breaks in a way these checks catch first.
import assert from 'node:assert/strict'
import { suite } from '../unit/_harness.mjs'
import { boot, gate, cleanup } from './_env.mjs'

const s = suite('blackbox-http')
const P = '/api/longbridge-trader'
const app = await boot({ mode: 'paper' })

function code(response) {
  return response.json?.error?.code ?? null
}

s.test('GET snapshot returns a usable panel payload', async () => {
  const { status, headers, json } = await app.call(`${P}/snapshot`)
  assert.equal(status, 200)
  assert.match(headers.get('content-type') || '', /application\/json/)
  assert.equal(headers.get('cache-control'), 'no-store')
  assert.equal(json.ok, true)
  const data = json.data
  assert.equal(data.mode, 'paper')
  assert.ok(data.capabilities, 'snapshot must publish capabilities')
  assert.equal(data.capabilities.ledger, 'local')
  assert.equal(data.capabilities.orders, 'local')
  assert.equal(data.capabilities.pools, 'enforced')
  assert.ok(Array.isArray(data.account.positions))
  assert.ok(Array.isArray(data.account.cash))
  assert.ok(Array.isArray(data.tickets))
  assert.ok(data.pools && typeof data.pools.weights === 'object')
  assert.equal(data.orders.source, 'local')
  assert.equal(data.performance.source, 'local')
  // The standing watchdog, the FX table and the fill model are part of the
  // contract now: a panel that cannot see them cannot explain either.
  assert.ok(data.watchdog && typeof data.watchdog.enabled === 'boolean')
  assert.match(data.watchdog.label, /常驻巡检/)
  assert.equal(data.fx.base, 'HKD')
  assert.ok(['builtin', 'config'].includes(data.fx.source))
  assert.match(data.fx.label, /基准 HKD/)
  assert.match(data.fillModel, /参与率|成交量的/)
  assert.ok(Array.isArray(data.pools.base))
  assert.equal(data.pools.base.length, 2)
  // Reconciliation and the broker exposure gate are broker-only: in the plugin
  // paper book there is nothing to reconcile and no broker holdings to weigh.
  // They must still be *present* as null so the panel never has to guess.
  assert.equal(data.reconcile, null)
  assert.equal(data.exposure, null)
  assert.equal(typeof data.watchdog.failures, 'number')
  assert.ok(['ok', 'degraded', 'open'].includes(data.watchdog.circuit))
  assert.equal(data.watchdog.scheduler, null, 'a healthy scheduler says nothing')
  assert.ok(!JSON.stringify(data).includes('undefined'), 'payload must not leak undefined literals')
})

s.test('DSH 0.3 Desktop owner can load balances without requestRejection; revoked sessions cannot', async () => {
  const controller = new AbortController()
  const desktopPeer = { principal: { kind: 'owner' }, signal: controller.signal, interactions: 'answer' }
  const desktop = await boot({ mode: 'paper', paperOnly: true }, { desktopPeer })
  try {
    const response = await desktop.call(`${P}/snapshot`, { headers: { origin: undefined } })
    assert.equal(response.status, 200, code(response))
    assert.equal(response.json.data.mode, 'paper')
    assert.ok(response.json.data.account.cash.some(row => row.currency === 'HKD' && Number.isFinite(row.amount ?? row.cash)))
    assert.deepEqual(response.json.data.account.positions, [])
    assert.equal(desktop.routes.get(`${P}/snapshot`).auth, 'required')
    controller.abort()
    const denied = await desktop.call(`${P}/snapshot`)
    assert.equal(denied.status, 403)
    assert.equal(denied.json?.data, undefined)
  } finally { await desktop.stop(); await desktop.close() }
})

s.test('an unadmitted request fails closed with AUTH_UNAVAILABLE', async () => {
  gate.admitted = false
  try {
    const response = await app.call(`${P}/snapshot`)
    assert.equal(response.status, 403)
    assert.equal(code(response), 'AUTH_UNAVAILABLE')
  } finally {
    gate.admitted = true
  }
})

s.test('a write from another origin is rejected before the body is read', async () => {
  const response = await app.call(`${P}/action`, {
    method: 'POST',
    headers: { origin: 'https://evil.example' },
    body: { action: 'refresh' },
  })
  assert.equal(response.status, 403)
  assert.equal(code(response), 'CROSS_ORIGIN')
})

s.test('a write without a JSON content type is rejected', async () => {
  const response = await app.call(`${P}/action`, {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: { action: 'refresh' },
  })
  assert.equal(response.status, 400)
  assert.equal(code(response), 'NOT_JSON')
})

s.test('a syntactically broken body is INVALID_JSON', async () => {
  const response = await app.call(`${P}/action`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"action":',
    raw: true,
  })
  assert.equal(response.status, 400)
  assert.equal(code(response), 'INVALID_JSON')
})

s.test('a non-object body is INVALID_REQUEST', async () => {
  const response = await app.call(`${P}/action`, { method: 'POST', body: '[1,2,3]' })
  assert.equal(response.status, 400)
  assert.equal(code(response), 'INVALID_REQUEST')
})

s.test('an oversized body is BODY_TOO_LARGE, not a crash', async () => {
  const response = await app.call(`${P}/action`, {
    method: 'POST',
    body: JSON.stringify({ action: 'refresh', pad: 'a'.repeat(70_000) }),
  })
  assert.equal(response.status, 413)
  assert.equal(code(response), 'BODY_TOO_LARGE')
})

s.test('the wrong method reports 405 with an allow header', async () => {
  const post = await app.call(`${P}/snapshot`, { method: 'POST', body: {} })
  assert.equal(post.status, 405)
  assert.equal(code(post), 'METHOD_NOT_ALLOWED')
  assert.equal(post.headers.get('allow'), 'GET')

  const get = await app.call(`${P}/action`)
  assert.equal(get.status, 405)
  assert.equal(get.headers.get('allow'), 'POST')
})

s.test('unknown actions are named in the error instead of silently ignored', async () => {
  const response = await app.call(`${P}/action`, { method: 'POST', body: { action: 'do-everything' } })
  assert.equal(response.status, 400)
  assert.equal(code(response), 'BAD_ACTION')
  assert.match(response.json.error.message, /pool-allocate/)
})

s.test('refresh round-trips through the action route', async () => {
  const response = await app.call(`${P}/action`, { method: 'POST', body: { action: 'refresh' } })
  assert.equal(response.status, 200)
  assert.equal(response.json.data.mode, 'paper')
})

s.test('pipeline commitments allow equality, reject excess and roll back create/update/enable', async () => {
  const action = (body) => app.call(`${P}/action`, { method: 'POST', body })
  const budget = (await app.call(`${P}/snapshot`)).json.data.pools.base.find((row) => row.pool === 'short').budgetBase
  const make = (name, cap) => action({ action: 'pipeline-create', pipeline: { name, pool: 'short', theme: name, currency: 'HKD', capital: budget, caps: { maxNotional: cap } } })
  const toggle = (id, enabled) => action({ action: 'pipeline-toggle', pipeline: id, enabled })
  const first = await make('quota A', budget / 2)
  const second = await make('quota B', budget / 2)
  assert.equal(first.status, 200, first.text)
  assert.equal(second.status, 200, second.text)
  const a = first.json.data.pipeline.id, b = second.json.data.pipeline.id
  assert.equal(code(await make('quota C', budget / 2)), 'POOL_QUOTA')
  const update = (amount) => action({ action: 'pipeline-update', pipeline: a, confirm: 'UPDATE', patch: { caps: { maxNotional: amount } } })
  assert.equal(code(await update(budget)), 'POOL_QUOTA')
  const detail = (id) => action({ action: 'pipeline-detail', pipeline: id })
  assert.equal((await detail(a)).json.data.pipeline.caps.maxNotional, budget / 2)
  assert.equal((await toggle(b, false)).status, 200)
  assert.equal((await update(budget)).status, 200)
  assert.equal(code(await toggle(b, true)), 'POOL_QUOTA')
  assert.equal((await detail(b)).json.data.pipeline.enabled, false)
})

s.test('a half-specified pool allocation is BAD_WEIGHT', async () => {
  const response = await app.call(`${P}/action`, {
    method: 'POST',
    body: { action: 'pool-allocate', shortWeight: 0.5 },
  })
  assert.equal(response.status, 400)
  assert.equal(code(response), 'BAD_WEIGHT')
})

s.test('switching to broker-paper without paper credentials is refused by code', async () => {
  const response = await app.call(`${P}/mode`, { method: 'POST', body: { mode: 'broker-paper' } })
  assert.equal(response.status, 409)
  assert.equal(code(response), 'PAPER_TOKEN_REQUIRED')
  const snapshot = await app.call(`${P}/snapshot`)
  assert.equal(snapshot.json.data.mode, 'paper', 'a refused switch must not move the mode')
})

s.test('switching to live needs the confirmation word first', async () => {
  const noWord = await app.call(`${P}/mode`, { method: 'POST', body: { mode: 'live' } })
  assert.equal(noWord.status, 400)
  assert.equal(code(noWord), 'CONFIRM_REQUIRED')

  const wrongWord = await app.call(`${P}/mode`, { method: 'POST', body: { mode: 'live', confirm: 'live' } })
  assert.equal(wrongWord.status, 400)
  assert.equal(code(wrongWord), 'CONFIRM_REQUIRED')
})

s.test('an unknown mode is BAD_MODE', async () => {
  const response = await app.call(`${P}/mode`, { method: 'POST', body: { mode: 'yolo' } })
  assert.equal(response.status, 400)
  assert.equal(code(response), 'BAD_MODE')
})

s.test('teardown removes every route the plugin registered', async () => {
  assert.ok(app.routes.size >= 3)
  await app.stop()
  assert.equal(app.routes.size, 0)
  const after = await app.call(`${P}/snapshot`)
  assert.equal(after.status, 404, 'a disposed plugin must not answer panel requests')
})

await s.run()
await app.close()
cleanup()
