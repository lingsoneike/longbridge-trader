// Black-box harness: boot the plugin the way the Host does — a real HTTP
// server in front of the routes the plugin registers — and talk to it only
// through HTTP or through the registered tool definitions. Nothing here
// imports lib/*, so a passing run says the public surface works without
// white-box knowledge.
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

const root = join(tmpdir(), `lbt-blackbox-${process.pid}-${Math.random().toString(36).slice(2, 8)}`)
mkdirSync(root, { recursive: true })
process.env.USERPROFILE = root
process.env.HOME = root

const stubDir = join(root, 'stub', 'dsh-tools', 'lib')
mkdirSync(stubDir, { recursive: true })
writeFileSync(join(stubDir, 'index.js'), 'export function defineTool(options) { return options }\nexport default { defineTool }\n')
process.env.DSH_INSTALL_DIR = join(root, 'stub', 'install')

const entry = new URL('../../index.js', import.meta.url)
const mod = await import(entry.href)

/** Mutable admission switch: flipping it simulates the Host losing its auth service. */
export const gate = { admitted: true, crossOrigin: null, browser: true }
const browserPeer = {}, apiPeer = {}

export function home() {
  return root
}

export function cleanup() {
  try {
    rmSync(root, { recursive: true, force: true })
  } catch {
    // temp dir cleanup must not fail a passing run
  }
}

/**
 * Apply the plugin once and return the surface a Host would hold: registered
 * tools plus an HTTP endpoint that dispatches to the plugin's own handlers.
 */
export async function boot(config = {}, { services = new Map(), events, desktopPeer } = {}) {
  const tools = new Map()
  const routes = new Map()
  const disposers = []
  const ctx = {
    tools: {
      register(definition) {
        tools.set(definition.name, definition)
        return () => tools.delete(definition.name)
      },
    },
    effect(fn) {
      const dispose = fn()
      const teardown = () => (typeof dispose === 'function' ? dispose() : undefined)
      disposers.push(teardown)
      return teardown
    },
    get(name) {
      if (name === 'connection') {
        if (!gate.admitted) return undefined
        // DSH 0.3: a Desktop session has its own peer, not browserPeer.
        if (desktopPeer) return { browserPeer, admit: () => ({ peer: desktopPeer }) }
        return { requestRejection: () => undefined, browserPeer, admit: () => ({ peer: gate.browser ? browserPeer : apiPeer }) }
      }
      if (name === 'webServer') {
        return {
          register(route) {
            routes.set(route.path, route)
            return () => routes.delete(route.path)
          },
        }
      }
      return null
    },
    inject(keys, apply) {
      if (keys.every(key => services.has(key))) apply({
        get: key => services.get(key),
        effect: ctx.effect,
      })
    },
    on(name, listener) {
      if (events) {
        events.on(name, listener)
        disposers.push(() => events.off(name, listener))
      }
    },
  }

  const applied = mod.apply(ctx, {
    mode: 'paper',
    allowedMarkets: ['HK', 'US'],
    publicQuotes: false,
    useCli: false,
    ...config,
  })
  if (applied && typeof applied.then === 'function') await applied

  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://local').pathname
    const route = routes.get(path)
    if (!route) {
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: { code: 'NO_ROUTE', message: path } }))
      return
    }
    try {
      await route.handler(req, res, gate.admitted ? desktopPeer : undefined)
    } catch (error) {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' })
      if (!res.writableEnded) res.end(JSON.stringify({ ok: false, error: { code: 'HARNESS', message: String(error) } }))
    }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`

  /** One request through the real socket, with the browser-ish headers the panel sends. */
  async function call(path, { method = 'GET', body, headers = {}, raw = false } = {}) {
    const init = { method, headers: { origin: base, host: new URL(base).host, ...headers } }
    for (const key of Object.keys(init.headers)) if (init.headers[key] === undefined) delete init.headers[key]
    if (body !== undefined) {
      init.body = raw ? body : typeof body === 'string' ? body : JSON.stringify(body)
      if (!('content-type' in init.headers)) init.headers['content-type'] = 'application/json'
    }
    const response = await fetch(base + path, init)
    const text = await response.text()
    let json = null
    try {
      json = JSON.parse(text)
    } catch {
      json = null
    }
    return { status: response.status, headers: response.headers, text, json }
  }

  return {
    tools,
    routes,
    ctx,
    base,
    call,
    async close() {
      await new Promise((resolve) => server.close(resolve))
    },
    // Same teardown the Host runs on reload: every ctx.effect disposer, newest
    // first. Routes must disappear — a request after this gets the host's 404.
    async stop() {
      for (const dispose of disposers.reverse()) {
        try {
          dispose()
        } catch {
          // one failing disposer must not block the rest
        }
      }
    },
  }
}
