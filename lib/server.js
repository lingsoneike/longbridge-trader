/**
 * HTTP surface for the Web UI.
 *
 * The page is a client slot rendered by the shell, so it needs one small JSON API
 * from the Host half. Two rules matter here:
 *
 * 1. DSH 0.3 authenticates required routes before dispatch and supplies the peer
 *    separately from the HTTP request. Older carriers only have requestRejection.
 *    Never infer an operator grant from admission to the panel.
 * 2. Writes additionally need the browser-side CSRF defences: an Origin↔Host match
 *    and a JSON content type (a cross-site form post is a "simple request" and
 *    carries no preflight).
 */

const PREFIX = '/api/longbridge-trader'
const MAX_BODY_BYTES = 64 * 1024
const REJECTION_MIN = 400
const REJECTION_MAX = 599
const DEFAULT_REJECTION = 403
const WRITE_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE'])

function json(res, status, value) {
  if (res.destroyed || res.writableEnded) return
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(value))
}

function rejectionStatus(value) {
  return Number.isInteger(value) && value >= REJECTION_MIN && value <= REJECTION_MAX ? value : DEFAULT_REJECTION
}

function denyUnadmitted(res, code, message) {
  json(res, 403, { ok: false, error: { code, message } })
  return true
}

function rejectUnadmitted(ctx, req, res, peer) {
  let rejection
  try {
    const connection = typeof ctx?.get === 'function' ? ctx.get('connection') : undefined
    if (peer !== undefined || (connection?.admit && !connection.requestRejection)) {
      // Desktop's credential verifier owns a distinct Peer, not browserPeer.
      // A missing, replaced or disposed peer must not fall back to legacy auth.
      if (peer?.principal?.kind !== 'owner' || peer.signal?.aborted !== false || typeof connection?.admit !== 'function') {
        return denyUnadmitted(res, 'SESSION_REQUIRED', '需要有效的 DSH 面板会话。')
      }
      const admission = connection.admit(req)
      if (!admission || 'rejection' in admission || admission.peer !== peer || peer.signal.aborted) {
        return denyUnadmitted(res, 'SESSION_REQUIRED', '需要有效的 DSH 面板会话。')
      }
      return false
    }
    if (!connection || typeof connection.requestRejection !== 'function') {
      // Fail closed: the Host's own gate never runs on this prefix, so without a
      // working `connection` service there is no way to prove the request is
      // admitted. "Unknown" must never mean "authenticated".
      return denyUnadmitted(res, 'AUTH_UNAVAILABLE', '鉴权服务不可用（connection.requestRejection 缺失），拒绝请求')
    }
    rejection = connection.requestRejection(req)
  } catch (error) {
    // A gate that throws is a broken gate, and a broken gate must not mean "authenticated".
    return denyUnadmitted(res, 'AUTH_UNAVAILABLE', `鉴权检查失败，拒绝请求：${error?.message || error}`)
  }
  if (rejection === undefined) return false
  const status = rejectionStatus(rejection)
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' })
  res.end(status === 401 ? 'unauthorized' : 'forbidden')
  return true
}

function rejectCrossOrigin(req, res) {
  const origin = req.headers?.origin
  if (!origin) return false
  const host = req.headers?.host
  let sameOrigin = false
  try {
    sameOrigin = typeof host === 'string' && new URL(origin).host.toLowerCase() === host.toLowerCase()
  } catch {
    sameOrigin = false
  }
  if (sameOrigin) return false
  json(res, 403, { ok: false, error: { code: 'CROSS_ORIGIN', message: '跨源请求被拒绝' } })
  return true
}

function isBrowserOperator(ctx, req) {
  // The actual authority is the host-issued browser peer. The extra header is
  // a CSRF guard, not authentication: forms cannot set it and cross-origin
  // fetches would need a preflight this API does not allow.
  const origin = req.headers?.origin
  const host = req.headers?.host
  const fetchSite = req.headers?.['sec-fetch-site']
  if (typeof host !== 'string' || !host || (fetchSite !== undefined && fetchSite !== 'same-origin')) return false
  try {
    if (origin === undefined) {
      // DSH Desktop checks its app Origin before stripping it (and Fetch
      // Metadata) and forwarding with the host-issued browser cookie.
      if (req.headers?.['x-longbridge-operator'] !== '1') return false
    } else {
      if (typeof origin !== 'string' || !origin) return false
      const url = new URL(origin)
      if (!['http:', 'https:'].includes(url.protocol) || url.origin !== origin || url.host.toLowerCase() !== host.toLowerCase()) return false
    }
    const connection = ctx.get('connection')
    const peer = connection?.browserPeer
    return Boolean(peer && connection.admit?.(req)?.peer === peer)
  } catch {
    return false
  }
}

function rejectNonJson(req, res) {
  const raw = String(req.headers?.['content-type'] || '')
  const essence = raw.split(';', 1)[0].trim().toLowerCase()
  if (essence === 'application/json') return false
  json(res, 400, { ok: false, error: { code: 'NOT_JSON', message: 'content-type 须为 application/json' } })
  return true
}

async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error('请求内容过大'), { status: 413, code: 'BODY_TOO_LARGE' })
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8') || '{}'
  try {
    return JSON.parse(text)
  } catch {
    throw Object.assign(new Error('请求必须是 JSON'), { status: 400, code: 'INVALID_JSON' })
  }
}

/**
 * @param {object} ctx plugin context
 * @param {{ register: Function }} webServer host web server service
 * @param {{ snapshot: Function, setMode: Function }} api host operations
 * @returns {() => void} disposer that unregisters every route and aborts in-flight work
 */
export function registerApiRoutes(ctx, webServer, api) {
  const controllers = new Set()
  const disposers = []
  let stopped = false

  const handlers = {
    snapshot: ['GET', () => api.snapshot()],
    mode: ['POST', (input, signal) => api.setMode(input, signal)],
    action: ['POST', (input, signal, request) => api.action(input, signal, () => isBrowserOperator(ctx, request))],
  }

  const guarded = (method, action) => async (req, res, peer) => {
    if (rejectUnadmitted(ctx, req, res, peer)) return
    if (stopped) return json(res, 503, { ok: false, error: { code: 'STOPPED', message: '插件已停止' } })
    if (String(req.method || '').toUpperCase() !== method) {
      res.setHeader('allow', method)
      return json(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: '请求方法不支持' } })
    }
    const controller = new AbortController()
    controllers.add(controller)
    const onClose = () => {
      if (!res.writableEnded) controller.abort()
    }
    res.on('close', onClose)
    try {
      let input = {}
      if (WRITE_METHODS.has(method)) {
        if (rejectCrossOrigin(req, res)) return
        if (rejectNonJson(req, res)) return
        input = await readBody(req)
        if (input === null || typeof input !== 'object' || Array.isArray(input)) {
          return json(res, 400, { ok: false, error: { code: 'INVALID_REQUEST', message: '请求内容必须为 JSON 对象' } })
        }
      } else {
        input = Object.fromEntries(new URL(req.url, 'http://local').searchParams)
      }
      if (peer && WRITE_METHODS.has(method) && rejectUnadmitted(ctx, req, res, peer)) return
      const data = await action(input, controller.signal, req)
      if (peer && method === 'GET' && rejectUnadmitted(ctx, req, res, peer)) return
      json(res, 200, { ok: true, data })
    } catch (error) {
      const status = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599 ? error.status : 500
      const code = typeof error?.code === 'string' && error.code ? error.code : 'REQUEST_FAILED'
      if (status >= 500) {
        try {
          ctx?.logger?.warn?.(`longbridge-trader ui ${code}: ${error?.message || error}`)
        } catch {
          // logging must never mask the response
        }
      }
      json(res, status, { ok: false, error: { code, message: error?.message || String(error) } })
    } finally {
      controllers.delete(controller)
      res.removeListener?.('close', onClose)
    }
  }

  try {
    for (const [name, [method, action]] of Object.entries(handlers)) {
      disposers.push(webServer.register({ kind: 'exact', path: `${PREFIX}/${name}`, auth: 'required', handler: guarded(method, action) }))
    }
  } catch (error) {
    for (const dispose of disposers.reverse()) {
      try {
        dispose()
      } catch {
        // keep unwinding
      }
    }
    throw error
  }

  return () => {
    stopped = true
    for (const dispose of disposers.reverse()) {
      try {
        dispose()
      } catch {
        // dispose order must not hide the rest
      }
    }
    for (const controller of controllers) controller.abort()
    controllers.clear()
  }
}

export { PREFIX as API_PREFIX }
