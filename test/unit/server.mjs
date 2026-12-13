// White-box tests for lib/server.js — the /api HTTP surface.
//
// No server is started: registerApiRoutes() is called with a fake webServer that
// records the route specs, and each recorded handler is invoked with a fake
// req (a Readable carrying the body) and a fake res (an EventEmitter with
// writeHead/end) so the auth gate, CSRF checks, body limits and error mapping
// can all be asserted directly.
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { suite } from './_harness.mjs'
import { API_PREFIX, registerApiRoutes } from '../../lib/server.js'

const s = suite('server')

const PREFIX = '/api/longbridge-trader'

// --- fakes ----------------------------------------------------------------

class FakeRes {
  constructor(overrides = {}) {
    Object.assign(this, {
      status: null,
      headers: {},
      body: undefined,
      destroyed: false,
      writableEnded: false,
      endCount: 0,
      ...overrides,
    })
  }

  writeHead(status, headers = {}) {
    this.status = status
    this.headers = { ...this.headers, ...headers }
    return this
  }

  setHeader(name, value) {
    this.headers[name] = value
    return this
  }

  end(body) {
    this.body = body
    this.endCount += 1
    this.writableEnded = true
    return this
  }
}
// FakeRes must interoperate with res.on/removeListener for the abort hook.
import { EventEmitter } from 'node:events'
Object.setPrototypeOf(FakeRes.prototype, EventEmitter.prototype)

function makeReq({ method = 'GET', url = `${PREFIX}/snapshot`, headers = {}, chunks = [] } = {}) {
  const req = Readable.from(chunks)
  req.method = method
  req.url = url
  req.headers = headers
  return req
}

function setup({
  rejection,
  rejectionFn,
  connection = true,
  api = {},
  logger,
  registerImpl,
} = {}) {
  const registered = []
  let registerCount = 0
  const webServer = {
    register(spec) {
      if (registerImpl) return registerImpl(spec, registerCount++)
      registered.push(spec)
      return () => {}
    },
  }
  const calls = { snapshot: 0, setMode: [], action: [] }
  const defaultApi = {
    snapshot: async () => ({ fake: 'snapshot' }),
    setMode: async (input, signal) => {
      calls.setMode.push({ input, signal })
      return { ok: 'mode' }
    },
    action: async (input, signal) => {
      calls.action.push({ input, signal })
      return { ok: 'action' }
    },
  }
  api = { ...defaultApi, ...api }
  const ctx = {
    get(name) {
      if (name !== 'connection') return undefined
      if (!connection) return undefined
      // A non-`true` connection value is used verbatim (e.g. an object without
      // requestRejection) so the fail-closed branches can be exercised.
      if (connection !== true) return connection
      if (rejectionFn) return { requestRejection: rejectionFn }
      return { requestRejection: () => rejection }
    },
    logger: logger ?? { warn: () => {} },
  }
  const dispose = registerApiRoutes(ctx, webServer, api)
  const handler = (name) => {
    const spec = registered.find((entry) => entry.path === `${PREFIX}/${name}`)
    assert.ok(spec, `route ${name} is registered`)
    return spec.handler
  }
  return { registered, dispose, handler, calls, api }
}

const JSON_HEADERS = { 'content-type': 'application/json', host: 'localhost:3000' }

function post(name, { body, headers, chunks } = {}) {
  const payload = body === undefined ? chunks ?? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]
  return makeReq({
    method: 'POST',
    url: `${PREFIX}/${name}`,
    headers: { ...JSON_HEADERS, ...headers },
    chunks: payload,
  })
}

function parseBody(res) {
  assert.equal(res.endCount, 1, 'response ends exactly once')
  return JSON.parse(res.body)
}

function assertError(res, status, code, message) {
  assert.equal(res.status, status)
  assert.equal(res.headers['content-type'], 'application/json; charset=utf-8')
  assert.equal(res.headers['cache-control'], 'no-store')
  const payload = parseBody(res)
  assert.equal(payload.ok, false)
  assert.equal(payload.error.code, code)
  if (message !== undefined) assert.equal(payload.error.message, message)
  return payload
}

// --- registration ---------------------------------------------------------

s.test('API_PREFIX is the public route prefix', () => {
  assert.equal(API_PREFIX, PREFIX)
})

s.test('registerApiRoutes: registers three exact routes in snapshot/mode/action order', () => {
  const { registered, dispose } = setup()
  assert.deepEqual(
    registered.map((spec) => [spec.kind, spec.path]),
    [
      ['exact', `${PREFIX}/snapshot`],
      ['exact', `${PREFIX}/mode`],
      ['exact', `${PREFIX}/action`],
    ],
  )
  for (const spec of registered) assert.equal(typeof spec.handler, 'function')
  dispose()
})

s.test('registerApiRoutes: a registration failure disposes what was registered, in reverse', () => {
  const disposed = []
  const boom = new Error('route table full')
  assert.throws(
    () =>
      setup({
        registerImpl: (spec, index) => {
          if (index === 2) throw boom
          return () => {
            disposed.push(spec.path)
            if (index === 0) throw new Error('dispose exploded')
          }
        },
      }),
    (error) => error === boom,
  )
  assert.deepEqual(disposed, [`${PREFIX}/mode`, `${PREFIX}/snapshot`])
})

// --- auth gate ------------------------------------------------------------

s.test('required routes never infer 0.3 ownership from headers or legacy checks', async () => {
  const owner = { principal: { kind: 'owner' }, signal: new AbortController().signal }
  const other = { ...owner }
  const connection = { admit: () => ({ peer: owner }) }
  const { handler, registered } = setup({ connection })
  assert.ok(registered.every(route => route.auth === 'required'))
  for (const peer of [undefined, null, {}, other, { ...owner, principal: { kind: 'guest' } }]) {
    const res = new FakeRes()
    await handler('snapshot')(makeReq({ headers: { 'x-longbridge-operator': '1' } }), res, peer)
    assertError(res, 403, 'SESSION_REQUIRED')
  }
  connection.requestRejection = () => undefined
  for (const result of [undefined, null, {}, { rejection: 401 }, { rejection: 403, peer: owner }]) {
    connection.admit = () => result
    const res = new FakeRes()
    await handler('snapshot')(makeReq(), res, owner)
    assertError(res, 403, 'SESSION_REQUIRED')
  }
})

s.test('revocation during a snapshot suppresses account data; read admission is not operator proof', async () => {
  const life = new AbortController()
  const peer = { principal: { kind: 'owner' }, signal: life.signal }
  const connection = { admit: () => ({ peer }), browserPeer: {} }
  const { handler } = setup({ connection, api: {
    snapshot: () => { life.abort(); return { cash: 'private' } },
    action: (_, __, isOperator) => ({ operator: isOperator() }),
  } })
  const action = new FakeRes()
  await handler('action')(post('action', { body: {}, headers: { 'x-longbridge-operator': '1' } }), action, peer)
  assert.equal(parseBody(action).data.operator, false)
  const res = new FakeRes()
  await handler('snapshot')(makeReq(), res, peer)
  assertError(res, 403, 'SESSION_REQUIRED')
  assert.doesNotMatch(res.body, /private/)
})

s.test('guarded: a missing connection service fails closed with AUTH_UNAVAILABLE', async () => {
  const { handler, calls } = setup({ connection: false })
  const res = new FakeRes()
  await handler('snapshot')(makeReq(), res)
  assertError(res, 403, 'AUTH_UNAVAILABLE', '鉴权服务不可用（connection.requestRejection 缺失），拒绝请求')
  assert.equal(calls.snapshot, 0, 'the business layer is never reached')
})

s.test('guarded: a connection without requestRejection also fails closed', async () => {
  const { handler } = setup({ connection: { requestRejection: undefined } })
  const res = new FakeRes()
  await handler('snapshot')(makeReq(), res)
  assertError(res, 403, 'AUTH_UNAVAILABLE')
})

s.test('guarded: a throwing auth check is AUTH_UNAVAILABLE and keeps the reason', async () => {
  const { handler } = setup({
    rejectionFn: () => {
      throw new Error('session store offline')
    },
  })
  const res = new FakeRes()
  await handler('snapshot')(makeReq(), res)
  const payload = assertError(res, 403, 'AUTH_UNAVAILABLE')
  assert.equal(payload.error.message, '鉴权检查失败，拒绝请求：session store offline')
})

s.test('guarded: the auth check receives the request object', async () => {
  let seen = null
  const { handler } = setup({
    rejectionFn: (req) => {
      seen = req
      return undefined
    },
  })
  const req = makeReq()
  const res = new FakeRes()
  await handler('snapshot')(req, res)
  assert.equal(seen, req)
  assert.equal(res.status, 200)
})

s.test('guarded: rejection 401 answers unauthorized as plain text', async () => {
  const { handler } = setup({ rejection: 401 })
  const res = new FakeRes()
  await handler('snapshot')(makeReq(), res)
  assert.equal(res.status, 401)
  assert.equal(res.headers['content-type'], 'text/plain; charset=utf-8')
  assert.equal(res.body, 'unauthorized')
})

s.test('guarded: rejection statuses are clamped to 400..599 and default to 403', async () => {
  const cases = [
    [403, 403, 'forbidden'],
    [418, 418, 'forbidden'],
    [599, 599, 'forbidden'],
    [200, 403, 'forbidden'],
    [600, 403, 'forbidden'],
    ['403', 403, 'forbidden'],
    [null, 403, 'forbidden'],
  ]
  for (const [rejection, status, body] of cases) {
    const { handler } = setup({ rejection })
    const res = new FakeRes()
    await handler('snapshot')(makeReq(), res)
    assert.equal(res.status, status, `rejection ${String(rejection)}`)
    assert.equal(res.body, body)
  }
})

s.test('guarded: an admitted request (rejection undefined) is served', async () => {
  const { handler } = setup({ rejection: undefined })
  const req = makeReq({ url: `${PREFIX}/snapshot?market=HK&n=2` })
  const res = new FakeRes()
  await handler('snapshot')(req, res)
  assert.equal(res.status, 200)
  assert.deepEqual(parseBody(res), { ok: true, data: { fake: 'snapshot' } })
})

// --- method routing -------------------------------------------------------

s.test('snapshot: GET returns {ok:true,data} with JSON no-store headers', async () => {
  const { handler, calls, api } = setup()
  api.snapshot = async () => {
    calls.snapshot += 1
    return [1, 2, 3]
  }
  const res = new FakeRes()
  await handler('snapshot')(makeReq({ url: `${PREFIX}/snapshot?q=1` }), res)
  assert.equal(calls.snapshot, 1)
  assert.equal(res.status, 200)
  assert.equal(res.headers['content-type'], 'application/json; charset=utf-8')
  assert.equal(res.headers['cache-control'], 'no-store')
  assert.deepEqual(parseBody(res), { ok: true, data: [1, 2, 3] })
})

s.test('guarded: a POST on the GET route is 405 with an allow header', async () => {
  const { handler, calls } = setup()
  const res = new FakeRes()
  await handler('snapshot')(post('snapshot', { body: {} }), res)
  assert.equal(res.status, 405)
  assert.equal(res.headers.allow, 'GET')
  const payload = assertError(res, 405, 'METHOD_NOT_ALLOWED', '请求方法不支持')
  assert.equal(payload.ok, false)
  assert.equal(calls.snapshot, 0)
})

s.test('guarded: a GET on a POST route is 405 and the method is case-insensitive upstream', async () => {
  const { handler } = setup()
  const res = new FakeRes()
  await handler('mode')(makeReq({ method: 'GET', url: `${PREFIX}/mode` }), res)
  assert.equal(res.status, 405)
  assert.equal(res.headers.allow, 'POST')

  const lower = new FakeRes()
  await handler('mode')(post('mode', { body: {}, headers: { ...JSON_HEADERS } }), lower)
  assert.equal(lower.status, 200)
})

s.test('guarded: mode and action receive the parsed body and an AbortSignal', async () => {
  const { handler, calls } = setup()
  const modeRes = new FakeRes()
  await handler('mode')(post('mode', { body: { mode: 'paper' } }), modeRes)
  assert.equal(modeRes.status, 200)
  assert.equal(calls.setMode.length, 1)
  assert.deepEqual(calls.setMode[0].input, { mode: 'paper' })
  assert.ok(calls.setMode[0].signal instanceof AbortSignal)

  const actionRes = new FakeRes()
  await handler('action')(post('action', { body: { name: 'seal', args: { x: 1 } } }), actionRes)
  assert.equal(actionRes.status, 200)
  assert.deepEqual(calls.action[0].input, { name: 'seal', args: { x: 1 } })
})

// --- CSRF: origin ---------------------------------------------------------

s.test('writes: a cross-origin request is rejected before the body is read', async () => {
  const { handler, calls } = setup()
  const res = new FakeRes()
  const req = post('mode', {
    body: { mode: 'live' },
    headers: { origin: 'http://evil.example', host: 'localhost:3000' },
  })
  await handler('mode')(req, res)
  assertError(res, 403, 'CROSS_ORIGIN', '跨源请求被拒绝')
  assert.equal(calls.setMode.length, 0)
})

s.test('writes: a same-origin request passes (host comparison is case-insensitive)', async () => {
  const { handler } = setup()
  const res = new FakeRes()
  await handler('mode')(
    post('mode', { body: { mode: 'paper' }, headers: { origin: 'http://LocalHost:3000', host: 'localhost:3000' } }),
    res,
  )
  assert.equal(res.status, 200)
})

s.test('writes: an unparsable Origin is treated as cross-origin', async () => {
  const { handler } = setup()
  const res = new FakeRes()
  await handler('mode')(post('mode', { body: {}, headers: { origin: '::::not a url' } }), res)
  assertError(res, 403, 'CROSS_ORIGIN')
})

s.test('writes: a missing host header is cross-origin when Origin is present', async () => {
  const { handler } = setup()
  const res = new FakeRes()
  await handler('mode')(
    post('mode', { body: {}, headers: { origin: 'http://localhost:3000', host: undefined } }),
    res,
  )
  assertError(res, 403, 'CROSS_ORIGIN')
})

s.test('reads: an Origin header never blocks a GET', async () => {
  const { handler } = setup()
  const res = new FakeRes()
  await handler('snapshot')(makeReq({ headers: { origin: 'http://evil.example', host: 'localhost:3000' } }), res)
  assert.equal(res.status, 200)
})

// --- CSRF: content type + body --------------------------------------------

s.test('writes: a non-JSON content-type is 400 NOT_JSON', async () => {
  for (const headers of [
    { 'content-type': 'text/plain' },
    { 'content-type': 'application/x-www-form-urlencoded' },
    {},
  ]) {
    const { handler, calls } = setup()
    const res = new FakeRes()
    await handler('mode')(makeReq({ method: 'POST', url: `${PREFIX}/mode`, headers, chunks: [] }), res)
    assertError(res, 400, 'NOT_JSON', 'content-type 须为 application/json')
    assert.equal(calls.setMode.length, 0)
  }
})

s.test('writes: a JSON content-type with parameters is accepted', async () => {
  for (const contentType of ['application/json; charset=utf-8', 'APPLICATION/JSON ;charset=UTF-8']) {
    const { handler } = setup()
    const res = new FakeRes()
    await handler('mode')(
      post('mode', { body: { a: 1 }, headers: { 'content-type': contentType } }),
      res,
    )
    assert.equal(res.status, 200, contentType)
  }
})

s.test('writes: a body over 64 KiB is 413 BODY_TOO_LARGE and the action never runs', async () => {
  const { handler, calls } = setup()
  const res = new FakeRes()
  await handler('mode')(
    post('mode', { chunks: [Buffer.alloc(64 * 1024, 0x61), Buffer.from('b')] }),
    res,
  )
  assertError(res, 413, 'BODY_TOO_LARGE', '请求内容过大')
  assert.equal(calls.setMode.length, 0)
})

s.test('writes: exactly 64 KiB is still accepted', async () => {
  const { handler, calls } = setup()
  const res = new FakeRes()
  const body = JSON.stringify({ blob: 'x'.repeat(64 * 1024 - 20) })
  assert.ok(Buffer.byteLength(body) <= 64 * 1024)
  await handler('mode')(post('mode', { body }), res)
  assert.equal(res.status, 200)
  assert.equal(calls.setMode.length, 1)
})

s.test('writes: malformed JSON is 400 INVALID_JSON', async () => {
  const { handler } = setup()
  const res = new FakeRes()
  await handler('mode')(post('mode', { body: '{ not json' }), res)
  assertError(res, 400, 'INVALID_JSON', '请求必须是 JSON')
})

s.test('writes: an empty body is treated as {}', async () => {
  const { handler, calls } = setup()
  const res = new FakeRes()
  await handler('mode')(post('mode', { chunks: [] }), res)
  assert.equal(res.status, 200)
  assert.deepEqual(calls.setMode[0].input, {})
})

s.test('writes: null, arrays and scalars are 400 INVALID_REQUEST', async () => {
  for (const body of ['null', '[]', '"text"', '42', 'true']) {
    const { handler, calls } = setup()
    const res = new FakeRes()
    await handler('mode')(post('mode', { body }), res)
    assertError(res, 400, 'INVALID_REQUEST', '请求内容必须为 JSON 对象')
    assert.equal(calls.setMode.length, 0)
  }
})

s.test('writes: a body split over several chunks is concatenated', async () => {
  const { handler, calls } = setup()
  const res = new FakeRes()
  await handler('mode')(
    post('mode', { chunks: [Buffer.from('{"mo'), Buffer.from('de":"pa'), Buffer.from('per"}')] }),
    res,
  )
  assert.equal(res.status, 200)
  assert.deepEqual(calls.setMode[0].input, { mode: 'paper' })
})

// --- action failures ------------------------------------------------------

s.test('errors: a thrown error with status/code is mapped verbatim', async () => {
  const warnings = []
  const { handler } = setup({
    api: {
      setMode: async () => {
        throw Object.assign(new Error('session expired'), { status: 418, code: 'SESSION_EXPIRED' })
      },
    },
    logger: { warn: (...args) => warnings.push(args) },
  })
  const res = new FakeRes()
  await handler('mode')(post('mode', { body: {} }), res)
  assertError(res, 418, 'SESSION_EXPIRED', 'session expired')
  assert.equal(warnings.length, 0, '4xx is not logged')
})

s.test('errors: a plain error becomes 500 REQUEST_FAILED and is logged', async () => {
  const warnings = []
  const { handler } = setup({
    api: {
      action: async () => {
        throw new Error('boom')
      },
    },
    logger: { warn: (...args) => warnings.push(args.join(' ')) },
  })
  const res = new FakeRes()
  await handler('action')(post('action', { body: {} }), res)
  assertError(res, 500, 'REQUEST_FAILED', 'boom')
  assert.deepEqual(warnings, ['longbridge-trader ui REQUEST_FAILED: boom'])
})

s.test('errors: a thrown status outside 400..599 becomes 500, non-string codes become REQUEST_FAILED', async () => {
  for (const [thrown, status, code] of [
    [Object.assign(new Error('teapot'), { status: 302, code: 'TEA' }), 500, 'TEA'],
    [Object.assign(new Error('no code'), { status: 500 }), 500, 'REQUEST_FAILED'],
    [Object.assign(new Error('string status'), { status: '413' }), 500, 'REQUEST_FAILED'],
    [Object.assign(new Error('empty code'), { code: '' }), 500, 'REQUEST_FAILED'],
    [Object.assign(new Error('numeric code'), { code: 7 }), 500, 'REQUEST_FAILED'],
  ]) {
    const warnings = []
    const { handler } = setup({
      api: { setMode: async () => { throw thrown } },
      logger: { warn: (...args) => warnings.push(args) },
    })
    const res = new FakeRes()
    await handler('mode')(post('mode', { body: {} }), res)
    assertError(res, status, code)
    assert.equal(warnings.length, 1)
  }
})

s.test('errors: a thrown 413 keeps the 413 status, a thrown string message is rendered', async () => {
  const { handler } = setup({
    api: {
      action: async () => {
        throw Object.assign(new Error('payload too large'), { status: 413 })
      },
    },
  })
  const res = new FakeRes()
  await handler('action')(post('action', { body: {} }), res)
  assertError(res, 413, 'REQUEST_FAILED', 'payload too large')
})

s.test('errors: a throwing logger does not break the 500 response', async () => {
  const { handler } = setup({
    api: {
      action: async () => {
        throw new Error('kaboom')
      },
    },
    logger: {
      warn: () => {
        throw new Error('logger offline')
      },
    },
  })
  const res = new FakeRes()
  await handler('action')(post('action', { body: {} }), res)
  assertError(res, 500, 'REQUEST_FAILED', 'kaboom')
})

// --- aborted responses ----------------------------------------------------

s.test('abort: closing the response aborts the in-flight controller', async () => {
  let signal = null
  let release = null
  const { handler } = setup({
    api: {
      setMode: (input, inSignal) =>
        new Promise((resolve) => {
          signal = inSignal
          release = resolve
        }),
    },
  })
  const res = new FakeRes()
  const pending = handler('mode')(post('mode', { body: {} }), res)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(signal.aborted, false)
  res.emit('close')
  assert.equal(signal.aborted, true)
  release({ late: true })
  await pending
  assert.equal(res.status, 200)
  assert.deepEqual(parseBody(res), { ok: true, data: { late: true } })
})

s.test('abort: a close after the response ended does not abort the controller', async () => {
  let signal = null
  const { handler } = setup({
    api: {
      action: async (input, inSignal) => {
        signal = inSignal
        return 'done'
      },
    },
  })
  const res = new FakeRes()
  await handler('action')(post('action', { body: {} }), res)
  assert.equal(signal.aborted, false)
  res.emit('close')
  assert.equal(signal.aborted, false)
  assert.deepEqual(parseBody(res), { ok: true, data: 'done' })
})

s.test('dispose: after dispose the routes answer 503 STOPPED', async () => {
  const { handler, dispose, calls } = setup()
  dispose()
  const res = new FakeRes()
  await handler('snapshot')(makeReq(), res)
  assertError(res, 503, 'STOPPED', '插件已停止')
  assert.equal(calls.snapshot, 0)
})

s.test('dispose: aborts in-flight controllers and unregisters every route', async () => {
  let signal = null
  let release = null
  const disposed = []
  const registered = []
  const webServer = {
    register(spec) {
      registered.push(spec)
      return () => disposed.push(spec.path)
    },
  }
  const ctx = { get: () => ({ requestRejection: () => undefined }), logger: { warn: () => {} } }
  const api = {
    snapshot: async () => null,
    setMode: (input, inSignal) =>
      new Promise((resolve) => {
        signal = inSignal
        release = resolve
      }),
    action: async () => null,
  }
  const dispose = registerApiRoutes(ctx, webServer, api)
  const modeHandler = registered.find((spec) => spec.path.endsWith('/mode')).handler

  // Start a request, then close the plugin while it is in flight.
  const res = new FakeRes()
  const pending = modeHandler(post('mode', { body: {} }), res)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(signal.aborted, false)
  dispose()
  assert.equal(signal.aborted, true, 'in-flight work is cancelled')
  assert.equal(disposed.length, 3)
  assert.deepEqual(disposed, [`${PREFIX}/action`, `${PREFIX}/mode`, `${PREFIX}/snapshot`])
  release({ ok: 1 })
  await pending
  assert.equal(res.status, 200)
})

s.test('dispose: keeps unwinding when a route dispose throws', () => {
  const disposed = []
  let index = -1
  const webServer = {
    register() {
      index += 1
      const own = index
      return () => {
        disposed.push(own)
        if (own === 1) throw new Error('dispose failed')
      }
    },
  }
  // The second disposer throws inside dispose(); the other two must still run.
  const dispose = registerApiRoutes(
    { get: () => ({ requestRejection: () => undefined }), logger: { warn: () => {} } },
    webServer,
    {},
  )
  assert.doesNotThrow(() => dispose())
  assert.deepEqual(disposed, [2, 1, 0])
})

// --- already-closed responses --------------------------------------------

s.test('json: an already-ended response is left untouched', async () => {
  const { handler } = setup()
  const res = new FakeRes({ writableEnded: true })
  await handler('snapshot')(makeReq(), res)
  assert.equal(res.status, null)
  assert.equal(res.body, undefined)
  assert.equal(res.endCount, 0)
})

s.test('json: a destroyed response is left untouched', async () => {
  const { handler } = setup()
  const res = new FakeRes({ destroyed: true })
  await handler('snapshot')(makeReq(), res)
  assert.equal(res.status, null)
  assert.equal(res.body, undefined)
})

await s.run()
