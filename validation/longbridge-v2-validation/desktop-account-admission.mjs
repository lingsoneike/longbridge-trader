// Offline contract with the installed Cordis, Connection and Desktop verifier.
// No profile, network listener, real session, broker or browser is used here.
import { createRequire } from 'node:module'
import { randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { registerApiRoutes, API_PREFIX } from '../longbridge-trader/lib/server.js'

const load = createRequire(process.env.DSH_INSTALL_DIR + '/package.json')
const { Context } = load('@deepseek-ai/cordis')
const transport = load('@deepseek-ai/dsh-client-connection')
const desktop = load('@deepseek-ai/dsh-host-authentication-desktop')
const ctx = new Context()
const temporary = randomBytes(32).toString('base64url')
const routes = new Map()
const server = { register(route) { routes.set(route.path, route); return () => routes.delete(route.path) } }
const path = API_PREFIX + '/snapshot'
let calls = 0
const timeout = setTimeout(() => { throw new Error('Connection test timed out') }, 8000)
try {
  ctx.plugin(transport)
  const host = await new Promise(resolve => ctx.inject(['connection', 'connection.authentication'], c => { resolve(c) }))
  desktop.apply(host, { readSecret: () => temporary })
  const close = registerApiRoutes(host, server, { snapshot() { calls++; return { mode: 'paper', account: { cash: [{ currency: 'HKD', amount: 123 }], positions: [] } } } })
  try {
    const route = routes.get(path)
    assert.equal(route.auth, 'required')
    assert.equal(typeof host.connection.requestRejection, 'undefined')
    const request = { url: new URL('http://127.0.0.1:3000' + path), method: 'GET', transport: 'http', headers: { host: '127.0.0.1:3000' } }
    const admit = () => host.bail(server, 'webserver/authorize', request, route.auth)
    assert.equal(admit().kind, 'deny')
    request.headers.cookie = 'dsh-desktop-session=' + temporary
    const admitted = admit()
    assert.equal(admitted.kind, 'allow')
    assert.ok(admitted.peer && admitted.peer !== host.connection.browserPeer)
    async function read() {
      const response = Object.assign(new EventEmitter(), {
        writeHead(status) { this.status = status }, end(body) { this.body = JSON.parse(body); this.writableEnded = true },
      })
      await route.handler({ headers: request.headers, url: path, method: 'GET' }, response, admitted.peer)
      return response
    }
    const result = await read()
    assert.equal(result.status, 200)
    assert.equal(result.body.data.account.cash[0].amount, 123)
    delete request.headers.cookie
    assert.equal((await read()).status, 403)
    assert.equal(calls, 1)
    console.log('PASS: installed DSH Desktop verifier + Connection + plugin route: absent denied, isolated owner 200, withdrawn denied')
  } finally { close() }
} finally {
  clearTimeout(timeout)
  await ctx.fiber.dispose()
}
