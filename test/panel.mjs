// End-to-end-ish panel check: build the real snapshot through the plugin's own
// HTTP handler, then render TradePage with that snapshot using stub React.
// Catches the two failure modes that make a panel "disappear": a snapshot that
// throws, and a render that throws.
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'

const root = join(tmpdir(), 'lbt-harness')
const stubDir = join(root, 'stub', 'dsh-tools', 'lib')
mkdirSync(stubDir, { recursive: true })
writeFileSync(join(stubDir, 'index.js'), 'export function defineTool(options) { return options }\nexport default { defineTool }\n')
process.env.DSH_INSTALL_DIR = join(root, 'stub', 'install')

const entryPath = new URL('../index.js', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
const mod = await import(pathToFileURL(entryPath).href)

const routes = new Map()
const ctx = {
  tools: { register: () => () => {} },
  effect: (fn) => { fn(); return () => {} },
  get: (name) => {
    if (name === 'webServer') {
      return { register: (route) => { routes.set(route.path, route.handler); return () => routes.delete(route.path) } }
    }
    // The HTTP routes now fail closed when admission cannot be checked, so the test
    // context has to answer like the real connection service does.
    if (name === 'connection') return { requestRejection: () => undefined }
    return undefined
  },
  on: () => {},
}
mod.apply(ctx, { mode: 'paper' })

function fakeRes() {
  const res = {
    status: 0,
    body: '',
    headers: {},
    writableEnded: false,
    destroyed: false,
    setHeader() {},
    writeHead(status, headers) { res.status = status; Object.assign(res.headers, headers || {}) },
    end(chunk) { res.body += chunk == null ? '' : String(chunk); res.writableEnded = true },
    on() {},
    removeListener() {},
  }
  return res
}

async function call(method, path, body) {
  const handler = routes.get(`/api/longbridge-trader/${path}`)
  if (!handler) throw new Error(`route ${path} not registered (registered: ${[...routes.keys()].join(', ')})`)
  const req = { method, url: `/api/longbridge-trader/${path}`, headers: { host: '127.0.0.1:60829', 'content-type': 'application/json' }, [Symbol.asyncIterator]: async function* () { if (body !== undefined) yield Buffer.from(JSON.stringify(body)) } }
  const res = fakeRes()
  await handler(req, res)
  const parsed = JSON.parse(res.body || '{}')
  if (!parsed.ok) throw new Error(`${path} → ${parsed.error?.code}: ${parsed.error?.message}`)
  return parsed.data
}

let failures = 0
const check = async (label, fn) => {
  try { await fn(); console.log(`ok   ${label}`) } catch (error) { failures += 1; console.error(`FAIL ${label}: ${error.stack || error.message}`) }
}

const snapshot = await call('GET', 'snapshot')

await check('snapshot handler returns the panel payload', async () => {
  for (const key of ['mode', 'account', 'limits', 'pools', 'pipelines', 'crews', 'tickets', 'resting', 'learning']) {
    if (!(key in snapshot)) throw new Error(`snapshot is missing "${key}"`)
  }
  if (!snapshot.pools?.bounds) throw new Error('pools.bounds missing (settings page would crash)')
  if (!Array.isArray(snapshot.pipelines)) throw new Error('pipelines is not an array')
  if (!snapshot.account || !Array.isArray(snapshot.account.positions)) throw new Error('account.positions missing')
  // The UI decides what to show from these flags instead of comparing mode strings.
  const cap = snapshot.capabilities
  if (!cap) throw new Error('capabilities missing')
  for (const key of ['ledger', 'orders', 'cancel', 'limits', 'pools', 'guard', 'rebalance', 'performance', 'confirmCode', 'shadowBook']) {
    if (!(key in cap)) throw new Error(`capabilities.${key} missing`)
  }
  if (cap.ledger !== 'local' || cap.orders !== 'local' || cap.pools !== 'enforced') {
    throw new Error(`paper capabilities wrong: ${JSON.stringify(cap)}`)
  }
  if (!snapshot.orders || snapshot.orders.source !== 'local') throw new Error('paper orders block should come from the local ledger')
  if (!snapshot.performance || snapshot.performance.source !== 'local') throw new Error('paper performance block should say local')
})

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
let spec = null
globalThis.window = { __ModuleLoader__: { load: (input) => { spec = input } } }
const React = {
  Fragment: Symbol.for('react.fragment'),
  // React puts rest args into props.children; mirror that so components that
  // destructure { children } see them (the panel UI is built from such pieces).
  createElement: (type, props, ...children) => {
    const merged = { ...(props || {}) }
    if (children.length && merged.children === undefined) merged.children = children.length === 1 ? children[0] : children
    return { type, props: merged, children }
  },
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  useEffect: () => {},
  useRef: (value) => ({ current: value }),
  useCallback: (fn) => fn,
}
new Function('window', 'require', source)(globalThis.window, (name) => {
  if (name === 'react') return React
  throw new Error(`unexpected require(${name})`)
})
const client = spec.factory((name) => { if (name === 'react') return React; throw new Error(name) })

function text(node, depth = 0) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map((child) => text(child, depth)).join(' ')
  if (depth > 12) return ''
  // Function components are elements until React reconciles them; render them
  // here (with fresh hook state) so their text is actually visible to the check.
  if (typeof node.type === 'function') return text(node.type(node.props || {}), depth + 1)
  const parts = []
  for (const [key, value] of Object.entries(node.props || {})) {
    if (key === 'children') continue
    if (typeof value === 'string') parts.push(value)
    else if (value && typeof value === 'object') parts.push(text(value, depth))
  }
  return parts.concat(text(node.children || [], depth)).join(' ')
}

// TradePage's useState order, so the first render can be given a loaded snapshot.
const overrides = new Map([[0, { loading: false, data: snapshot, error: null }], [9, true]])
function renderTradePage(view) {
  let call = 0
  const hooks = { ...React, useState: (initial) => {
    const index = call++
    if (index === 10) return [view, () => {}]
    if (overrides.has(index)) return [overrides.get(index), () => {}]
    return [typeof initial === 'function' ? initial() : initial, () => {}]
  } }
  globalThis.window.__ModuleLoader__.load = (input) => { spec = input }
  new Function('window', 'require', source)(globalThis.window, (name) => { if (name === 'react') return hooks; throw new Error(name) })
  const local = spec.factory((name) => { if (name === 'react') return hooks; throw new Error(name) })
  return local.__testing.TradePage({ layout: {} })
}

for (const view of ['trade', 'pipelines', 'crews', 'settings']) {
  await check(`TradePage renders "${view}" with the live snapshot`, async () => {
    const body = text(renderTradePage(view))
    if (!body.includes('交易')) throw new Error(`empty render for ${view}`)
    if (view === 'settings' && !body.includes('资金池分配')) throw new Error(`settings view did not render the pool card; got: ${body.slice(0, 400)}`)
    if (view === 'pipelines' && !body.includes('管线管理')) throw new Error(`pipelines view did not render; got: ${body.slice(0, 400)}`)
  })
}

// Broker-paper mode must not reuse local-ledger labels/quotas: the account card
// says 长桥模拟账户, the quota card says 不限额, and the local resting table is
// replaced by a pointer to lb_orders.
const brokerSnapshot = {
  ...snapshot,
  mode: 'broker-paper',
  modeState: 'broker-paper',
  modeLabel: '长桥模拟盘',
  limitsEnforced: false,
  enforced: false,
  capabilities: {
    ...snapshot.capabilities,
    ledger: 'broker',
    orders: 'broker',
    cancel: 'broker-own',
    limits: false,
    pools: 'advisory',
    guard: 'report',
    rebalance: 'none',
    performance: 'broker',
  },
  account: {
    cash: [{ currency: 'HKD', amount: 14144300, cash: 14144300, buyPower: 14144300 }],
    positions: [],
    totals: [],
    note: null,
  },
  orders: {
    source: 'broker',
    counts: { total: 2, open: 2, filled: 0, rejected: 0 },
    note: null,
    rows: [
      { id: 'B-1', symbol: '700.HK', side: 'Buy', quantity: 100, executed: 0, price: 415, status: 'New', statusLabel: '未成交', open: true, ours: true, cancelable: true, pool: null, unknown: false },
      { id: 'B-2', symbol: '9988.HK', side: 'Sell', quantity: 200, executed: 0, price: 120, status: 'New', statusLabel: '未成交', open: true, ours: false, cancelable: false, pool: null, unknown: false },
    ],
  },
  performance: {
    source: 'broker',
    fills: 2,
    closes: 1,
    wins: 1,
    losses: 0,
    winRate: 1,
    realized: 1000,
    commission: 12,
    byCurrency: { HKD: { currency: 'HKD', fills: 2, closes: 1, wins: 1, losses: 0, realized: 1000, commission: 12 } },
    mixedCurrency: false,
    note: null,
  },
  guard: [{ symbol: '700.HK', pool: 'unassigned', quantity: 100, pnlPct: -0.12, holdDays: null, triggers: ['STOP_LOSS'] }],
  guardSource: 'broker',
  guardNote: '按券商持仓成本价算止损/止盈；券商不报开仓时间，持有到期这一条不适用。',
  rebalance: { rows: [], totals: {}, minDriftPct: 0.05, unsupported: '券商持仓没有资金池归属，漂移算不出来；资金池权重在券商模式下只是建议。' },
  // Two of the orders never came back from the broker and the account is over
  // its pool budget: both have to be visible, not just logged.
  reconcile: { examined: 2, matched: 1, settled: 0, unknown: 1, stale: 0, at: '2026-11-29T04:00:00.000Z', unresolved: [], label: '对账：2 笔在途，1 笔提交结果未知，先查券商流水' },
  exposure: { byCurrency: { HKD: { heldValue: 0, committed: 520000, openBuyNotional: 520000 } }, currencies: ['HKD'], committed: 520000, heldValue: 0, openBuyNotional: 520000, unpriced: [], gate: { any: true, blocking: ['HKD'], label: '券商敞口超出池预算' }, label: '券商敞口 HK$520,000，超出池预算' },
}
await check('broker-paper trade view is not labelled as the local paper book', async () => {
  overrides.set(0, { loading: false, data: brokerSnapshot, error: null })
  const body = text(renderTradePage('trade'))
  if (!body.includes('长桥模拟账户')) throw new Error(`broker account card missing; got: ${body.slice(0, 400)}`)
  if (!body.includes('不限额')) throw new Error(`broker quota should say 不限额; got: ${body.slice(0, 400)}`)
  if (body.includes('本地账本，不是真钱')) throw new Error('broker view still uses the local-paper account hint')
  if (body.includes('模拟盘现金')) throw new Error('broker view still uses the local-paper cash label')
  if (!body.includes('lb_orders')) throw new Error('broker resting card should point at lb_orders')
  // Broker rows replace the local resting table, and only our own orders are cancelable.
  if (!body.includes('券商委托')) throw new Error('broker order card missing')
  if (!body.includes('券商人工单')) throw new Error('broker orders card should mark orders the plugin cannot cancel')
  if (body.includes('没有未成交的挂单')) throw new Error('broker view still renders the local empty-order text')
  // Figures and warnings must come from the broker, not from the frozen paper book.
  if (!body.includes('业绩（券商成交')) throw new Error('broker performance card still claims the local ledger')
  if (!body.includes('券商持仓巡检')) throw new Error('broker guard card missing')
  if (body.includes('权重与持仓一致')) throw new Error('broker rebalance must not fake a balanced book')
  if (!body.includes('券商模式不适用')) throw new Error('broker rebalance should say why it is unsupported')
  // An order the broker never acknowledged must not look like an order that was
  // simply cancelled; and an over-budget account must be flagged on the pools card.
  if (!body.includes('提交结果未知')) throw new Error('broker view hides the unreconciled order')
  if (!body.includes('超出池预算')) throw new Error('broker view hides the exposure overrun')
})

if (failures) { console.error(`\n${failures} panel check(s) failed`); process.exit(1) }
console.log('\npanel checks passed')
