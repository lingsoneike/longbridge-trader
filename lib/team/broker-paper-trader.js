// Internal integration prototype. No Agent session, IPC, HTTP, SDK or tool registry.
// Only trusted host code supplies the model, current scope and paper transport.
import { randomUUID } from 'node:crypto'
import { openBrokerPaperDelegation } from './broker-paper-delegation.js'

const deny = (code, message) => { throw Object.assign(new Error(message), { code }) }
const positive = n => Number.isSafeInteger(n) && n > 0
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const exact = (value, keys) => record(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
const oneOf = (value, choices) => Array.isArray(choices) && choices.includes(value)
const securityFields = ['pipeline', 'team', 'accountRef', 'scopeRevision', 'venue', 'currency', 'paperOnly']
const limitFields = ['symbols', 'sides', 'maxOrderCents', 'maxTotalCents', 'maxOrders', 'expiresAt']
const system = '你是券商模拟盘的交易员。没有任何工具。只能输出一个 JSON 对象：{"decision":"hold"}，或包含 decision="submit"、symbol、side（buy/sell）、quantity（正整数）、priceMills（以千分之一港元计的正整数）的对象。只考虑输入范围。引用行情不是交易理由；依据不足就 hold。不要输出代码、身份、请求编号或解释。'

function quoteView(value, symbols, at) {
  if (!exact(value, ['symbol', 'lastMills', 'exchangeAt']) || !oneOf(value.symbol, symbols) ||
      !positive(value.lastMills) || !positive(value.exchangeAt) || at < value.exchangeAt || at - value.exchangeAt > 60_000) {
    deny('TRADER_QUOTE', '缺少白名单内、60 秒内且带交易所时间的报价。')
  }
  return { symbol: value.symbol, lastMills: value.lastMills, exchangeAt: value.exchangeAt }
}

function decisionOf(raw, symbol) {
  let row
  try { row = JSON.parse(raw) } catch { deny('TRADER_OUTPUT', '交易员输出不是有效的单个 JSON 对象。') }
  if (exact(row, ['decision']) && row.decision === 'hold') return null
  if (!exact(row, ['decision', 'symbol', 'side', 'quantity', 'priceMills']) || row.decision !== 'submit' ||
      row.symbol !== symbol || !['buy', 'sell'].includes(row.side) || !positive(row.quantity) || !positive(row.priceMills)) {
    deny('TRADER_OUTPUT', '交易员输出含越界标的、无效委托或未知字段。')
  }
  return { symbol: row.symbol, side: row.side, quantity: row.quantity, priceMills: row.priceMills }
}

async function readDecision(llm, route, input, signal) {
  let finish = false, text = ''
  try {
    for await (const chunk of llm.stream({ provider: route.provider, model: route.model, system,
      messages: [{ role: 'user', content: [{ type: 'text', text: JSON.stringify(input) }] }],
      tools: [], maxTokens: 512, signal })) {
      signal.throwIfAborted()
      if (finish || chunk.type === 'tool-call-delta' ||
          (chunk.type === 'block-start' && !['text', 'reasoning'].includes(chunk.blockType)) ||
          (chunk.type === 'block-end' && !['text', 'reasoning'].includes(chunk.block?.type))) {
        deny('TRADER_OUTPUT', '不接受工具调用或其他可执行输出。')
      }
      if (chunk.type === 'text-delta') {
        if (typeof chunk.text !== 'string' || text.length + chunk.text.length > 2048) deny('TRADER_OUTPUT', '交易员输出过长。')
        text += chunk.text
      } else if (chunk.type === 'finish') {
        if (chunk.reason?.kind !== 'stop') deny('TRADER_OUTPUT', '交易员未正常完成。')
        finish = true
      } else if (!['block-start', 'block-end', 'reasoning-delta', 'usage'].includes(chunk.type)) {
        deny('TRADER_OUTPUT', '未知模型流事件。')
      }
    }
  } catch (error) {
    // Do not propagate arbitrary provider error text, even when it carries a code.
    if (signal.aborted) deny('TRADER_STOPPED', '本次交易员运行已撤销或超时。')
    deny('TRADER_OUTPUT', '交易员模型调用失败或输出无效。')
  }
  if (!finish) deny('TRADER_OUTPUT', '交易员没有完整结束事件。')
  return text
}

export function openBrokerPaperTrader(file, { llm, route, getScope, dispatchPaper, lookupOutcome,
  now = Date.now, decisionTimeoutMs = 20_000, transportTimeoutMs, reviewProposal } = {}) {
  if (typeof llm?.stream !== 'function' || !route || !['provider', 'model'].every(key => typeof route[key] === 'string' && route[key]) ||
      typeof getScope !== 'function' || !positive(decisionTimeoutMs) || decisionTimeoutMs > 60_000) {
    deny('TRADER_UNAVAILABLE', '缺少隔离模型服务或可信管线来源。')
  }
  const model = { provider: route.provider, model: route.model }
  let active = null, working = null, closed = false
  const scopeFor = pipeline => {
    const row = getScope(pipeline)
    if (row?.enabled !== true || row.pipeline !== pipeline || row.venue !== 'broker-paper' || row.currency !== 'HKD' || row.paperOnly !== true) return null
    return row
  }
  const delegation = openBrokerPaperDelegation(file, { now, dispatchPaper, lookupOutcome, timeoutMs: transportTimeoutMs,
    resolveActor: handle => {
      if (!active || active !== working || handle !== active.handle || active.signal.aborted || now() >= active.expiresAt ||
          (reviewProposal !== undefined && active.currentReview?.() !== true)) return null
      const current = scopeFor(active.pipeline)
      if (!current || securityFields.some(key => current[key] !== active[key]) ||
          !active.symbols.every(symbol => oneOf(symbol, current.symbols))) return null
      return { ...active.identity, role: 'trader', active: true, symbols: [...active.symbols] }
    },
  })
  const approve = (pipeline, limits) => {
    if (closed || active || working) deny('TRADER_BUSY', '当前还有交易员运行或授权，请先结束或撤销。')
    const scope = scopeFor(pipeline)
    if (!scope || !exact(limits, limitFields) || !Array.isArray(limits.symbols) ||
        !limits.symbols.every(symbol => oneOf(symbol, scope.symbols))) deny('TRADER_SCOPE', '没有与当前券商模拟盘匹配的授权范围。')
    const identity = { ...Object.fromEntries(securityFields.map(key => [key, scope[key]])), runId: randomUUID(), traderId: randomUUID() }
    const grant = delegation.approve({ ...identity, ...limits })
    const controller = new AbortController()
    active = { ...identity, identity: { ...identity, grantId: grant.id }, symbols: [...limits.symbols], sides: [...limits.sides],
      expiresAt: grant.expiresAt, handle: Object.freeze({}), controller, signal: controller.signal }
    return { runId: identity.runId, traderId: identity.traderId, expiresAt: grant.expiresAt }
  }
  const revoke = () => {
    const run = active
    active = null
    run?.controller.abort()
    return run ? delegation.revoke() : false
  }
  const decide = async (runId, quote) => {
    if (!active || active.runId !== runId || now() >= active.expiresAt) deny('TRADER_STOPPED', '本次交易员运行不存在或已到期。')
    if (working) deny('TRADER_BUSY', '本次交易员已开始。')
    const run = active
    const current = scopeFor(run.pipeline)
    if (!current || securityFields.some(key => current[key] !== run[key]) || !run.symbols.every(symbol => oneOf(symbol, current.symbols))) {
      revoke()
      deny('TRADER_SCOPE', '账户或管线范围已变化。')
    }
    const market = quoteView(quote, run.symbols, now())
    working = run
    let timer
    try {
      const ms = Math.min(decisionTimeoutMs, run.expiresAt - now())
      const aborted = new Promise(resolve => run.signal.addEventListener('abort', () => resolve(null), { once: true }))
      timer = setTimeout(() => run.controller.abort(), Math.max(0, ms))
      const raw = await Promise.race([readDecision(llm, model, { market, sides: [...run.sides] }, run.signal), aborted])
      if (raw === null || run.signal.aborted || active !== run || now() >= run.expiresAt) deny('TRADER_STOPPED', '本次交易员运行已撤销或超时。')
      const proposed = decisionOf(raw, market.symbol)
      if (!proposed) return { runId, state: 'hold' }
      const order = Object.freeze({ ...proposed, requestId: runId, orderType: 'LO' })
      // The host reviewer is optional for the legacy internal prototype. Its
      // result is not a grant: delegation still checks fresh scope and budget.
      if (reviewProposal !== undefined) {
        const reviewed = await Promise.race([Promise.resolve().then(() => reviewProposal({ runId, order, signal: run.signal })), aborted])
        if (run.signal.aborted || active !== run || now() >= run.expiresAt) deny('TRADER_STOPPED', '本次交易员运行已撤销或超时。')
        if (typeof reviewed !== 'function' || reviewed() !== true) return { runId, state: 'review-denied' }
        run.currentReview = reviewed
      }
      clearTimeout(timer)
      quoteView(market, run.symbols, now())
      const receipt = await delegation.submit(run.handle, order)
      return { runId, state: receipt.state, receipt }
    } finally {
      clearTimeout(timer)
      working = null
      if (active === run) revoke()
    }
  }
  const close = () => {
    if (closed) return
    if (working) deny('TRADER_BUSY', '必须等待运行退出后关闭。')
    revoke()
    closed = true
    delegation.close()
  }
  return { approve, decide, revoke, pending: delegation.pending, reconcile: delegation.reconcile, close }
}
