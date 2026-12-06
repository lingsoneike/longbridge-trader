// Offline delegation core. No SDK, credentials, DSH tool registration or panel routes.
// The host, not a model or HTTP body, supplies resolveActor and the paper transport.
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

const deny = (code, message) => { throw Object.assign(new Error(message), { code }) }
const token = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(value)
const positive = (value) => Number.isSafeInteger(value) && value > 0
const match = (value, pattern) => typeof value === 'string' && pattern.test(value)
const modes = { venue: 'broker-paper', currency: 'HKD', role: 'trader' }
const actorFields = ['pipeline', 'team', 'accountRef', 'runId', 'traderId', 'scopeRevision']
const maxLifetimeMs = 8 * 60 * 60 * 1000

function allowlist(list, verify) {
  return Array.isArray(list) && list.length > 0 && list.length <= 25 &&
    list.every(verify) && new Set(list).size === list.length
}

function grantPolicy(raw, at) {
  if (!raw || !match(raw.pipeline, /^PL[0-9]{6,}$/) || !match(raw.team, /^CR[0-9]{6,}$/) ||
      !['accountRef', 'runId', 'traderId', 'scopeRevision'].every(key => token(raw[key])) ||
      !allowlist(raw.symbols, symbol => match(symbol, /^[0-9]{1,5}\.HK$/)) ||
      !allowlist(raw.sides, side => side === 'buy' || side === 'sell') ||
      !positive(raw.maxOrderCents) || !positive(raw.maxTotalCents) || raw.maxOrderCents > raw.maxTotalCents ||
      !positive(raw.maxOrders) || raw.maxOrders > 20 || !positive(raw.expiresAt) ||
      raw.expiresAt <= at || raw.expiresAt - at > maxLifetimeMs) {
    deny('DELEGATION_POLICY', '授权必须明确指定单个团队、交易员、模拟账户、白名单、限额和到期时间。')
  }
  return { ...modes, ...Object.fromEntries(actorFields.map(key => [key, raw[key]])),
    symbols: [...raw.symbols], sides: [...raw.sides], maxOrderCents: raw.maxOrderCents,
    maxTotalCents: raw.maxTotalCents, maxOrders: raw.maxOrders, expiresAt: raw.expiresAt }
}

function limitOrder(raw, policy) {
  // Fail rather than ignoring arbitrary fields such as venue, account or TIF.
  if (!raw || typeof raw !== 'object' || Object.keys(raw).length !== 6 ||
      !['requestId', 'symbol', 'side', 'orderType', 'quantity', 'priceMills'].every(key => Object.hasOwn(raw, key)) ||
      !token(raw.requestId) || !policy.symbols.includes(raw.symbol) || !policy.sides.includes(raw.side) ||
      raw.orderType !== 'LO' || !positive(raw.quantity) || !positive(raw.priceMills)) {
    deny('DELEGATION_ORDER_SCOPE', '订单必须为已授权标的和方向的港股限价单。')
  }
  // HK quotes can carry three decimals. Round notional upward to cents.
  const cents = (BigInt(raw.priceMills) * BigInt(raw.quantity) + 9n) / 10n
  if (cents > BigInt(policy.maxOrderCents)) deny('DELEGATION_LIMIT', '超过单笔名义金额上限。')
  return { requestId: raw.requestId, symbol: raw.symbol, side: raw.side, orderType: 'LO',
    quantity: raw.quantity, priceMills: raw.priceMills, timeInForce: 'day', cents: Number(cents) }
}

function proven(response, row) {
  if (response?.authoritative !== true || response.dispatchId !== row.dispatchId || response.accountRef !== row.accountRef) return null
  if (response.state === 'accepted' && match(response.orderId, /^[A-Za-z0-9_-]{1,128}$/)) {
    return { state: 'accepted', orderId: response.orderId }
  }
  if (response.state === 'rejected') return { state: 'rejected', orderId: null }
  return null
}
const resultOf = ({ dispatchId, state, orderId }) => ({ dispatchId, state, orderId })

async function attempt(call, ms) {
  let timeout
  const controller = new AbortController()
  try {
    // This stops a transport that has not dispatched yet, but cannot prove that
    // a broker call already sent was canceled or rejected.
    return await Promise.race([new Promise(resolve => { timeout = setTimeout(() => {
      controller.abort()
      resolve(null)
    }, ms) }), call(controller.signal)])
  } catch { return null }
  finally { clearTimeout(timeout) }
}

/** Internal-only prototype. An unverified Agent integration must not instantiate it. */
export function openBrokerPaperDelegation(file, { resolveActor, dispatchPaper, lookupOutcome, now = Date.now, timeoutMs = 15_000 } = {}) {
  if (typeof resolveActor !== 'function' || typeof dispatchPaper !== 'function' || typeof lookupOutcome !== 'function' ||
      !positive(timeoutMs) || timeoutMs > 60_000) {
    deny('DELEGATION_UNAVAILABLE', '没有可信宿主身份或独立券商模拟接口。')
  }
  const db = new DatabaseSync(file)
  const boot = randomUUID()
  try {
    db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS paper_grants(
        id TEXT PRIMARY KEY,boot TEXT NOT NULL,status TEXT NOT NULL CHECK(status IN ('active','revoked')),policy TEXT NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS one_paper_grant ON paper_grants(status) WHERE status='active';
      CREATE TABLE IF NOT EXISTS paper_submissions(
        dispatchId TEXT PRIMARY KEY,grantId TEXT NOT NULL REFERENCES paper_grants(id),accountRef TEXT NOT NULL,
        requestId TEXT NOT NULL,orderJson TEXT NOT NULL,cents INTEGER NOT NULL CHECK(cents>0),
        state TEXT NOT NULL CHECK(state IN ('pending','unknown','accepted','rejected')),orderId TEXT,
        UNIQUE(accountRef,requestId));
      CREATE INDEX IF NOT EXISTS paper_submissions_grant ON paper_submissions(grantId);`)
  } catch (error) { db.close(); throw error }
  const tx = fn => {
    db.exec('BEGIN IMMEDIATE')
    try { const result = fn(); db.exec('COMMIT'); return result }
    catch (error) { db.exec('ROLLBACK'); throw error }
  }
  const activeGrant = () => db.prepare("SELECT * FROM paper_grants WHERE status='active'").get()
  const byDispatch = id => db.prepare('SELECT * FROM paper_submissions WHERE dispatchId=?').get(id)
  const unsettled = () => db.prepare("SELECT 1 FROM paper_submissions WHERE state IN ('pending','unknown') LIMIT 1").get()
  const revokeActive = () => db.prepare("UPDATE paper_grants SET status='revoked' WHERE status='active'").run()
  const settle = (row, proof) => tx(() => {
    const current = byDispatch(row.dispatchId)
    if (!['pending','unknown'].includes(current.state)) return resultOf(current)
    const result = proof || { state: 'unknown', orderId: null }
    db.prepare('UPDATE paper_submissions SET state=?,orderId=? WHERE dispatchId=?').run(result.state, result.orderId, row.dispatchId)
    return resultOf({ dispatchId: row.dispatchId, ...result })
  })
  const approve = raw => tx(() => {
    const policy = grantPolicy(raw, now())
    if (unsettled()) deny('DELEGATION_RECONCILE', '先核对上次提交结果，不能通过换授权绕过。')
    // Replacing a grant always requires a new host/operator approval; this is not a model API.
    revokeActive()
    const id = randomUUID()
    db.prepare("INSERT INTO paper_grants VALUES(?,?,'active',?)").run(id, boot, JSON.stringify(policy))
    return { id, expiresAt: policy.expiresAt }
  })
  const revoke = () => tx(() => Boolean(revokeActive().changes))
  const assertActor = (handle, grant, policy) => {
    if (now() >= policy.expiresAt) deny('DELEGATION_EXPIRED', '模拟授权已到期。')
    const actor = handle && typeof handle === 'object' ? resolveActor(handle) : null
    if (!actor || actor.grantId !== grant.id || actor.active !== true || actor.paperOnly !== true || actor.role !== policy.role ||
        actor.venue !== policy.venue || actor.currency !== policy.currency || actorFields.some(key => actor[key] !== policy[key])) {
      deny('DELEGATION_IDENTITY', '无法验证当前交易员、轮次、团队或模拟账户。')
    }
    return actor
  }
  const assertSymbol = (actor, symbol) => {
    if (!Array.isArray(actor.symbols) || !actor.symbols.includes(symbol)) deny('DELEGATION_ORDER_SCOPE', '标的已退出当前管线白名单。')
  }
  const submit = async (handle, input) => {
    const reserved = tx(() => {
      const grant = activeGrant()
      if (!grant || grant.boot !== boot) deny('DELEGATION_INACTIVE', '没有本次运行已批准的模拟授权。')
      const policy = JSON.parse(grant.policy)
      const actor = assertActor(handle, grant, policy)
      const order = limitOrder(input, policy)
      assertSymbol(actor, order.symbol)
      const orderJson = JSON.stringify(order)
      const old = db.prepare('SELECT * FROM paper_submissions WHERE accountRef=? AND requestId=?').get(policy.accountRef, order.requestId)
      if (old) {
        if (old.grantId !== grant.id || old.orderJson !== orderJson) deny('DELEGATION_CONFLICT', '请求编号已绑定另一笔订单。')
        return { old }
      }
      if (unsettled()) deny('DELEGATION_RECONCILE', '上次提交结果待核对，停止新的委托。')
      const used = db.prepare('SELECT COUNT(*) AS count,SUM(cents) AS cents FROM paper_submissions WHERE grantId=?').get(grant.id)
      if (used.count >= policy.maxOrders || order.cents > policy.maxTotalCents - (used.cents || 0)) {
        deny('DELEGATION_LIMIT', '超过本次授权的总额度或委托次数。')
      }
      const row = { dispatchId: randomUUID(), grantId: grant.id, accountRef: policy.accountRef }
      db.prepare("INSERT INTO paper_submissions VALUES(?,?,?,?,?,?,'pending',NULL)")
        .run(row.dispatchId, row.grantId, row.accountRef, order.requestId, orderJson, order.cents)
      return { row, order, policy }
    })
    if (reserved.old) return resultOf(reserved.old)
    const { row, order, policy } = reserved
    // Reservation commits before dispatch. No await between the admission fence and
    // invoking transport. A crash or timeout after the commit always requires proof.
    const response = await attempt(signal => dispatchPaper({ dispatchId: row.dispatchId, accountRef: row.accountRef,
      pipeline: policy.pipeline, team: policy.team, venue: 'broker-paper', currency: 'HKD',
      symbol: order.symbol, side: order.side, orderType: order.orderType, quantity: order.quantity,
      priceMills: order.priceMills, timeInForce: order.timeInForce }, {
      signal,
      assertCurrent() {
        if (signal.aborted) deny('DELEGATION_TIMEOUT', '提交前等待超时。')
        const current = activeGrant()
        if (current?.id !== row.grantId || current.boot !== boot || byDispatch(row.dispatchId)?.state !== 'pending') {
          deny('DELEGATION_INACTIVE', '授权已撤销或提交已不在等待状态。')
        }
        assertSymbol(assertActor(handle, current, policy), order.symbol)
      },
    }), timeoutMs)
    return settle(row, proven(response, row))
  }
  const reconcile = async dispatchId => {
    const row = byDispatch(dispatchId)
    if (!row) deny('DELEGATION_NOT_FOUND', '没有这笔提交记录。')
    if (!['pending','unknown'].includes(row.state)) return resultOf(row)
    const order = JSON.parse(row.orderJson)
    const response = await attempt(signal => lookupOutcome({ dispatchId, accountRef: row.accountRef, venue: 'broker-paper',
      currency: 'HKD', symbol: order.symbol, side: order.side, quantity: order.quantity, priceMills: order.priceMills,
      orderType: order.orderType, timeInForce: order.timeInForce }, { signal }), timeoutMs)
    const proof = proven(response, row)
    return proof ? settle(row, proof) : resultOf(byDispatch(dispatchId))
  }
  // An aborted caller may never have learned its dispatch ID. This host-only
  // index lets recovery locate persisted reservations without resubmitting them.
  const pending = () => db.prepare("SELECT dispatchId,state,orderId FROM paper_submissions WHERE state IN ('pending','unknown') ORDER BY rowid").all().map(resultOf)
  return { approve, revoke, submit, reconcile, pending, close: () => db.close() }
}
