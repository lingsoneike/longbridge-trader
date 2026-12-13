// End-to-end-ish panel check: build the real snapshot through the plugin's own
// HTTP handler, then render TradePage with that snapshot using stub React.
// Catches the two failure modes that make a panel "disappear": a snapshot that
// throws, and a render that throws.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'

const root = mkdtempSync(join(tmpdir(), 'lbt-panel-'))
process.env.USERPROFILE = root
process.env.HOME = root
process.on('exit', () => { try { rmSync(root, { recursive: true, force: true }) } catch {} })
const stubDir = join(root, 'stub', 'dsh-tools', 'lib')
mkdirSync(stubDir, { recursive: true })
writeFileSync(join(stubDir, 'index.js'), 'export function defineTool(options) { return options }\nexport default { defineTool }\n')
process.env.DSH_INSTALL_DIR = join(root, 'stub', 'install')

const mod = await import(new URL('../index.js', import.meta.url).href)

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
mod.apply(ctx, { mode: 'paper', paperOnly: true, publicQuotes: false, useCli: false, watchdog: { enabled: false } })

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

globalThis.window = {}
// Exercise UI source without writing the shipped bundle. Its explicit module IDs
// make discovery order irrelevant, just as in the generated client factory.
const uiDir = new URL('../ui/', import.meta.url)
const registerUi = new Function('define', 'React', 'h', readdirSync(uiDir, { recursive: true })
  .filter(file => file.endsWith('.js'))
  .map(file => readFileSync(join(fileURLToPath(uiDir), file), 'utf8'))
  .join('\n'))

function loadUi(react) {
  const definitions = new Map()
  const modules = new Map()
  registerUi((name, deps, factory) => {
    if (definitions.has(name)) throw new Error(`duplicate UI module ${name}`)
    definitions.set(name, { deps, factory })
  }, react, react.createElement)
  function need(name) {
    if (!modules.has(name)) {
      const def = definitions.get(name)
      if (!def) throw new Error(`missing UI module ${name}`)
      modules.set(name, def.factory(...def.deps.map(need)))
    }
    return modules.get(name)
  }
  return need('entry')
}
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

function text(node, depth = 0) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map((child) => text(child, depth)).join(' ')
  if (depth > 24) return ''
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

function elements(node, match) {
  if (Array.isArray(node)) return node.flatMap(child => elements(child, match))
  if (!node || typeof node !== 'object') return []
  if (typeof node.type === 'function') return elements(node.type(node.props || {}), match)
  return [...(match(node) ? [node] : []), ...elements(node.children || [], match)]
}

// Inject the loaded snapshot and selected tab without depending on hook order.
let panelSnapshot = snapshot
function renderTradePage(view, navigation = {}) {
  let selectedTab = false
  const hooks = { ...React, useState: (initial) => {
    if (initial && initial.loading === true && initial.data === null) return [{ loading: false, data: panelSnapshot, error: null }, () => {}]
    if (initial === 'home' && !selectedTab) {
      selectedTab = true
      return [view, value => { navigation.view = value }]
    }
    const value = typeof initial === 'function' ? initial() : initial
    if (initial === '' && selectedTab) return [navigation.pipeline || '', next => { navigation.pipeline = next }]
    return [value, () => {}]
  } }
  return loadUi(hooks).__testing.TradePage({ layout: {} })
}

function mountTradePage(data, view) {
  const instances = new Map()
  let active
  function cell(initial) {
    const { cells } = active
    const index = active.cursor++
    if (!Object.hasOwn(cells, index)) cells[index] = typeof initial === 'function' ? initial() : initial
    return [cells, index]
  }
  const { __testing: { TradePage } } = loadUi({ ...React,
    useState(initial) {
      const seeded = active.root && initial?.loading && initial.data === null
        ? { loading: false, data, error: null } : active.root && initial === 'home' ? view : initial
      const [cells, index] = cell(seeded)
      return [cells[index], next => { cells[index] = typeof next === 'function' ? next(cells[index]) : next }]
    },
    useRef(value) {
      const [cells, index] = cell({ current: value })
      return cells[index]
    },
  })
  return () => {
    const visited = new Set()
    function render(node, path) {
      if (Array.isArray(node)) return node.map((child, index) => render(child, `${path}/${index}`))
      if (!node || typeof node !== 'object') return node
      const { type, props, children } = node
      if (typeof type !== 'function') return { ...node, children: render(children, `${path}/children`) }
      const previous = instances.get(path)
      const cells = previous?.type === type && previous.key === props.key ? previous.cells : []
      instances.set(path, { type, key: props.key, cells })
      visited.add(path)
      active = { cells, cursor: 0, root: path === 'root' }
      return render(type(props), `${path}/component`)
    }
    const tree = render(React.createElement(TradePage, { layout: {} }), 'root')
    for (const key of instances.keys()) if (!visited.has(key)) instances.delete(key)
    return tree
  }
}

for (const view of ['trade', 'workspace', 'knowledge', 'pipelines', 'crews', 'settings']) {
  await check(`TradePage renders "${view}" with the live snapshot`, async () => {
    const body = text(renderTradePage(view))
    if (!body.includes('交易')) throw new Error(`empty render for ${view}`)
    if (view === 'settings' && !body.includes('资金池分配')) throw new Error(`settings view did not render the pool card; got: ${body.slice(0, 400)}`)
    if (view === 'pipelines' && !body.includes('管线管理')) throw new Error(`pipelines view did not render; got: ${body.slice(0, 400)}`)
  })
}

await check('paper-only header distinguishes the ledger from locked broker modes', () => {
  try {
    panelSnapshot = { ...snapshot, mode: 'paper', teamPaperOperator: false }
    const tree = renderTradePage('trade')
    const group = elements(tree, node => node.props.className === 'lbt-segmented')[0]
    const modes = elements(group, node => node.type === 'button')
    if (modes.length !== 3 || !modes[0].props['aria-pressed'] || !text(modes[0]).includes('仅本地')) throw new Error('missing local account indicator')
    for (const [index, label] of [[1, '长桥模拟盘'], [2, '实盘']]) {
      const { props } = modes[index]
      if (!props.disabled || props.onClick || props['aria-pressed'] || !text(modes[index].children).includes(label) || !text(modes[index].children).includes('不可用')) throw new Error(`locked mode is not clearly disabled: ${label}`)
    }
    if (!text(tree).includes('无需券商凭证')) throw new Error('missing local paper explanation')
    panelSnapshot = { ...panelSnapshot, modeOptions: [
      { mode: 'paper', allowed: true },
      { mode: 'broker-paper', allowed: true },
      { mode: 'live', allowed: false, code: 'PAPER_TOKEN', reason: '测试：模拟盘凭证不能用于实盘' },
    ] }
    const unlocked = elements(renderTradePage('trade'), node => node.type === 'button' && String(node.props.className).startsWith('lbt-seg'))
    if (unlocked.length !== 3 || unlocked[1].props.disabled || typeof unlocked[1].props.onClick !== 'function' || !unlocked[1].props.title.includes('长桥模拟账户专用')) throw new Error('unlocked broker switch or its explanation regressed')
    if (!unlocked[2].props.disabled || unlocked[2].props.onClick || !unlocked[2].props.title.includes('测试：模拟盘凭证不能用于实盘')) throw new Error('live did not display the backend refusal from its own mode option')
    panelSnapshot = { ...panelSnapshot, mode: 'broker-paper', brokerPaperReadOnly: true,
      modeOptions: [{ mode: 'paper', allowed: true }, { mode: 'broker-paper', allowed: true, readOnly: true }, { mode: 'live', allowed: false, code: 'PAPER_ONLY' }],
      orders: { source: 'broker', rows: [{ id: 'test', symbol: '9988.HK', ours: true, cancelable: true }] } }
    const readOnly = renderTradePage('workspace')
    if (!text(readOnly).includes('当前只读，不能下单或撤单。') || !text(readOnly).includes('不支持下单、撤单或自动交易')) throw new Error('broker paper read-only state is not visible')
    if (elements(readOnly, node => node.type === 'button' && text(node.children).trim() === '撤单').length) throw new Error('read-only workspace rendered a cancel action')
  } finally {
    panelSnapshot = snapshot
  }
})

await check('local paper operator renders only in an active cycle and separates review from execute', () => {
  const pilot = {
    pipeline: 'PL000002', status: 'active', unresolved: 0, digest: 'd'.repeat(64),
    spec: { symbols: ['9988.HK'], minThesisChars: 40, minEvidence: 1, currency: 'HKD', maxOrderNotional: 10_000, runtime: { requireCycle: true } },
    cycle: { state: 'running', fence: 1, leaseUntil: Date.now() + 60_000 },
    operatorTickets: [
      { id: 'T000001', status: 'proposed', side: 'Buy', symbol: '9988.HK', quantity: 100 },
      { id: 'T000002', status: 'approved', side: 'Buy', symbol: '9988.HK', quantity: 100 },
    ],
  }
  try {
    panelSnapshot = { ...snapshot, teamPaperOperator: true, teamPilots: [pilot] }
    const tree = renderTradePage('workspace')
    const body = text(tree)
    for (const label of ['人工票据 · 仅本地模拟盘', '建立本地模拟市价提案', 'T000001', '审核票据', 'T000002', '确认本地模拟执行', '待审核', '待执行', 'HKD 10,000', '仅人工 · 无自动调度']) {
      if (!body.includes(label)) throw new Error(`operator control not rendered: ${label}`)
    }
    const pilotSection = elements(tree, node => node.type === 'section' && node.props.className === 'lbt-pilots')[0]
    const details = elements(pilotSection, node => node.type === 'details')
    if (details.length !== 1 || details[0].props.open || !text(details[0]).includes('学习、实验与账本')) throw new Error('advanced actions must be collapsed by default')
    const fields = elements(pilotSection, node => ['input', 'textarea', 'select'].includes(node.type) && node.props.name)
    if (fields.map(node => node.props.name).join(',') !== 'symbol,side,quantity,confidence,evidence,thesis') throw new Error('unexpected operator fields')
    const tabs = elements(tree, node => node.props.role === 'tab' && node.props['aria-selected'])
    if (tabs.length !== 1 || tabs[0].props.id !== 'lbt-tab-workspace' || text(tabs[0].children).trim() !== '工作区') throw new Error('workspace must be the selected tab')
    const panels = elements(tree, node => node.props.role === 'tabpanel')
    if (panels.length !== 1 || panels[0].props.id !== tabs[0].props['aria-controls'] || panels[0].props['aria-labelledby'] !== tabs[0].props.id) throw new Error('workspace tab and panel are not linked')
    panelSnapshot = { ...panelSnapshot, teamPilots: [{ ...pilot, status: 'paused', deployment: { blockers: ['PILOT_EXPIRED'] } }] }
    const blockedTree = renderTradePage('workspace')
    const activation = elements(blockedTree, node => node.type === 'button' && text(node.children).trim() === '人工激活模拟试点')[0]
    if (!activation?.props.disabled || !text(blockedTree).includes('试点已到期')) throw new Error('a blocked pilot must explain why activation is disabled')
    for (const changes of [{ teamPaperOperator: false }, { teamPilots: [{ ...pilot, status: 'paused' }] },
      { teamPilots: [{ ...pilot, cycle: { ...pilot.cycle, state: 'done' } }] }]) {
      panelSnapshot = { ...snapshot, teamPaperOperator: true, teamPilots: [pilot], ...changes }
      if (text(renderTradePage('workspace')).includes('建立本地模拟市价提案')) throw new Error('operator form escaped its active paper cycle')
    }
  } finally {
    panelSnapshot = snapshot
  }
})

const teamPipeline = 'PL000002'
const existingPilotPipeline = 'PL000003'
const disabledPipeline = 'PL000004'
const missingPipeline = 'PL000005'
const workspaceTeamsFixture = {
  pipelines: [
    { id: teamPipeline, name: '未配置管线', enabled: true },
    { id: existingPilotPipeline, name: '现有试点管线', enabled: true },
    { id: disabledPipeline, name: '停用管线', enabled: false },
  ],
  crews: [
    { id: 'CR000001', name: '未配置团队', enabled: true, pipeline: teamPipeline },
    { id: 'CR000002', name: '现有试点团队', enabled: true, pipeline: existingPilotPipeline },
    { id: 'CR000003', name: '停用管线团队', enabled: true, pipeline: disabledPipeline },
    { id: 'CR000004', name: '缺少管线团队', enabled: true, pipeline: missingPipeline, pipelineMissing: true },
  ],
  teamPilots: [{ pipeline: existingPilotPipeline, status: 'paused' }],
}
const draftDefaults = { pilotUntil: '2027-01-31T16:00:00+08:00', maxOrderNotional: 3000, maxDailyNotional: 9000, maxOrdersPerDay: 3, maxOrdersPerCycle: 1 }
const readyDraft = { pipeline: teamPipeline, status: 'ready', draft: {
  capital: 60_000, currency: 'HKD', pool: 'short', symbols: ['700.HK'], exchangeTimezone: 'Asia/Hong_Kong',
  defaults: draftDefaults, maxima: { maxOrderNotional: 6000, maxDailyNotional: 12000, maxOrdersPerDay: 5 },
} }
const normalizedDraft = {
  pipeline: teamPipeline, capital: 60_000, currency: 'HKD', pool: 'short', symbols: ['700.HK'], timezone: 'Asia/Hong_Kong', everyMinutes: 30,
  ...draftDefaults, pilotUntil: '2027-01-31T08:00:00.000Z', maxMarketDataAgeMs: 60_000, minThesisChars: 40, minEvidence: 1,
  runtime: { requireCycle: true, leaseSeconds: 300 },
}
const draftDigest = 'd'.repeat(64)
const byText = (tree, kind, label) => elements(tree, node => node.type === kind && text(node.children).trim() === label)[0]
const byLabel = (tree, label) => elements(tree, node => node.props['aria-label'] === label)[0]

// Broker-paper has its own summaries and risk policy in the overview; in the
// workspace its broker order rows replace the local resting table.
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
  panelSnapshot = brokerSnapshot
  const navigation = { pipeline: 'PL000002' }
  const overview = renderTradePage('trade', navigation)
  const body = text(overview)
  if (!body.includes('长桥模拟账户')) throw new Error(`broker account card missing; got: ${body.slice(0, 400)}`)
  if (!body.includes('不限额')) throw new Error(`broker quota should say 不限额; got: ${body.slice(0, 400)}`)
  if (body.includes('本地账本，不是真钱')) throw new Error('broker view still uses the local-paper account hint')
  if (body.includes('模拟盘现金')) throw new Error('broker view still uses the local-paper cash label')
  if (!body.includes('lb_orders')) throw new Error('broker resting card should point at lb_orders')
  // The overview links to account activity rather than mounting a second copy.
  if (['券商人工单', '最近票据', '没有未成交的挂单'].some(label => body.includes(label))) throw new Error('overview still renders workspace details')
  const open = elements(overview, node => node.type === 'button' && text(node.children).trim() === '进入工作区')[0]
  if (!open) throw new Error('overview does not offer navigation to account activity')
  open.props.onClick()
  if (navigation.view !== 'workspace' || navigation.pipeline !== '') throw new Error('overview workspace link did not clear the pilot filter')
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

await check('ordinary local limit tickets have a dedicated workspace and are absent from broker and live modes', () => {
  try {
    for (const mode of ['paper','broker-paper','live']) {
      panelSnapshot = { ...snapshot, mode, localPaperOperator:true,
        localPaperOperatorPipelines:[{id:'PL000010',symbols:['700.HK']}],
        localPaperOperatorTickets:[{id:'T000010',pipeline:'PL000010',symbol:'700.HK',side:'Buy',quantity:100,orderType:'LO',price:10,status:'approved'}],
      }
      const workspace = renderTradePage('workspace')
      if (Boolean(byText(workspace,'button','创建本地模拟限价提案')) !== (mode === 'paper') ||
          Boolean(byText(workspace,'button','执行本地模拟票据')) !== (mode === 'paper')) throw new Error(`local limit ticket mode mismatch: ${mode}`)
    }
  } finally { panelSnapshot = snapshot }
})

await check('team workspace links and a shared selector are visible without a spec in all modes', () => {
  try {
    for (const mode of ['paper', 'broker-paper', 'live']) {
      panelSnapshot = { ...(mode === 'paper' ? snapshot : brokerSnapshot), ...workspaceTeamsFixture, mode,
        teamPaperOperator: true, teamPilotDrafts: [readyDraft],
        paperReadonlyProbePipelines: mode === 'live' ? [] : [teamPipeline],
      }
      const navigation = {}
      const teamTree = renderTradePage('crews', navigation)
      const direct = elements(teamTree, node => node.type === 'button' && node.props.role !== 'tab' && text(node.children).trim() === '工作区')
      if (direct.length !== 2 || byText(teamTree, 'button', '进入工作区') || byText(teamTree, 'button', '预览试点配置')) throw new Error(`unexpected team navigation/actions in ${mode}`)
      direct[0].props.onClick()
      if (navigation.view !== 'workspace' || navigation.pipeline !== teamPipeline) throw new Error(`unconfigured team did not open the matching pipeline in ${mode}`)
      const workspace = renderTradePage(navigation.view, navigation)
      if (Boolean(byText(workspace, 'button', '检查长桥模拟账户（只读）')) !== (mode !== 'live')) throw new Error(`wrong read-only probe visibility in ${mode}`)
      const section = byLabel(workspace, '团队工作区')
      const selectors = elements(section, node => node.type === 'select')
      if (!section || selectors.length !== 1 || selectors[0].props.value !== teamPipeline || !text(section).includes('未配置团队')) throw new Error(`team section did not select the unconfigured team in ${mode}`)
      if (elements(workspace, node => node.type === 'select').length !== 1 || elements(selectors, node => node.type === 'option').map(node => node.props.value).join(',') !== `,${teamPipeline},${existingPilotPipeline}`) throw new Error(`duplicate selector or ineligible crew in ${mode}`)
      if (elements(workspace, node => node.type === 'article' && node.props.className === 'lbt-pilot-card').length) throw new Error('selecting the unconfigured team should not show a different pilot')
      if (Boolean(byText(workspace, 'button', '预览试点配置')) !== (mode === 'paper')) throw new Error(`draft preview mode gate is wrong for ${mode}`)
      if (mode !== 'paper' && !text(section).includes('团队在此模式下不交易')) throw new Error(`missing team no-trading copy for ${mode}`)
      selectors[0].props.onChange({ target: { value: existingPilotPipeline } })
      const switched = renderTradePage('workspace', navigation)
      if (byText(switched, 'button', '预览试点配置') || !text(byLabel(switched, '团队工作区')).includes('现有试点团队')) throw new Error(`workspace did not switch to the selected team in ${mode}`)
      if (Boolean(byText(switched, 'button', '人工激活模拟试点')) !== (mode === 'paper')) throw new Error(`existing pilot controls changed in ${mode}`)
    }
    panelSnapshot = { ...snapshot, ...workspaceTeamsFixture, teamPaperOperator: false, teamPilotDrafts: [readyDraft] }
    const unrestricted = renderTradePage('workspace', { pipeline: teamPipeline })
    if (!byLabel(unrestricted, '团队工作区') || byText(unrestricted, 'button', '预览试点配置')) throw new Error('local account without paperOnly should not expose drafts')
    panelSnapshot = { ...panelSnapshot, teamPaperOperator: true, teamPilotDrafts: [{ pipeline: teamPipeline, status: 'blocked', code: 'DRAFT_BLOCKED', message: '试点标的未隔离' }] }
    const blocked = renderTradePage('workspace', { pipeline: teamPipeline })
    if (!text(byLabel(blocked, '团队工作区')).includes('试点标的未隔离') || byText(blocked, 'button', '预览试点配置')) throw new Error('blocked draft should display its reason instead of a form')
  } finally {
    panelSnapshot = snapshot
  }
})

await check('collaboration shows only host-issued identities for the selected team', () => {
  const plan = [{ role: 'lead', task: '交给研究员' }, { role: 'researcher', task: '整理证据' }]
  const at = Date.now()
  try {
    panelSnapshot = { ...brokerSnapshot, ...workspaceTeamsFixture, mode: 'broker-paper', teamCollaboration: {
      [teamPipeline]: { available: false, reason: '需要隔离 Agent 宿主', plan, run: null, reports: [{
        id: 'DEMO-FIXTURE', scope: '公开行情协作演示', observedAt: at, result: '仅允许展示，不放行执行。',
        handoffs: [{ role: 'risk', sessionAgent: 'session-demo-risk', output: '未提供交易所时间戳。' }],
      }] },
      [existingPilotPipeline]: { available: true, plan, run: { id: 'real-run-1', state: 'running', startedAt: at,
        roles: [{ role: 'lead', state: 'done', agentId: 'host-agent-001', startedAt: at, finishedAt: at, output: '仅查看白名单。' }, { role: 'researcher', state: 'queued' }],
        events: [{ role: 'lead', at, label: '摘要已完成交接' }],
      } },
    } }
    const roster = pipeline => byLabel(renderTradePage('workspace', { pipeline }), '只读团队协作')
    const idle = roster(teamPipeline)
    if (!text(idle).includes('需要隔离 Agent 宿主') || !text(idle).includes('计划职责：') || text(idle).includes('host-agent-001') || byText(idle, 'button', '启动只读协作')) throw new Error('unavailable team shows a fictitious agent or can be started')
    const imported = byLabel(idle, '会话演示记录')
    if (!text(imported).includes('会话演示 · 手动导入') || !text(imported).includes('session-demo-risk') ||
      !text(imported).includes('未提供交易所时间戳') || !text(idle).includes('暂无正式协作轮次')) throw new Error('imported demo must be distinct from the formal run')
    const active = roster(existingPilotPipeline)
    if (byLabel(active, '会话演示记录') || text(active).includes('session-demo-risk')) throw new Error('manual report leaked to a different team')
    if (!text(active).includes('host-agent-001') || !text(active).includes('仅查看白名单。') || !text(byLabel(active, '交接记录')).includes('摘要已完成交接') || !byText(active, 'button', '启动只读协作')?.props.disabled) throw new Error('real role identity, handoff or in-flight gate missing')
    if (text(byLabel(active, '研究员')).includes('Agent ID')) throw new Error('queued role should not have a fabricated identity')
  } finally { panelSnapshot = snapshot }
})

await check('research drafts require a scoped manual read and review in either simulator', async () => {
  const savedFetch = globalThis.fetch
  const savedWindow = globalThis.window
  try {
    for (const mode of ['paper', 'broker-paper', 'live']) {
      const render = mountTradePage({ ...(mode === 'paper' ? snapshot : brokerSnapshot), ...workspaceTeamsFixture,
        mode, researchDraftPipelines: [teamPipeline, existingPilotPipeline] }, 'workspace')
      const select = value => elements(byLabel(render(), '团队工作区'), node => node.type === 'select')[0].props.onChange({ target: { value } })
      const read = () => byText(byLabel(render(), '研究草稿'), 'button', '查看草稿与复盘') || byText(byLabel(render(), '研究草稿'), 'button', '重新读取草稿与复盘')
      const row = { runId: 'native:01', symbol: '700.HK', confidence: 0.72, thesis: '<img src=x onerror=alert(1)>' }
      const review = () => byLabel(render(), `标为已阅 ${row.symbol} 研究草稿 ${row.runId}`)
      const calls = []
      const confirms = []
      let accept = false
      let release
      let uncertain = false
      globalThis.window = { ...savedWindow, confirm: message => { confirms.push(message); return accept } }
      globalThis.fetch = async (url, init) => {
        const body = JSON.parse(init.body)
        calls.push({ url, method: init.method, marker: init.headers['x-longbridge-operator'], body })
        if (body.action === 'research-draft-list') {
          if (release === undefined) await new Promise(resolve => { release = resolve })
          return { ok: true, json: async () => ({ ok: true, data: { mode, pipeline: body.pipeline, drafts: [row], more: true } }) }
        }
        if (uncertain) throw new Error('lost response')
        return { ok: true, json: async () => ({ ok: true, data: { runId: row.runId, status: 'acknowledged' } }) }
      }
      if (read()) throw new Error('research mounted before scope selection')
      select(teamPipeline)
      if (mode === 'live') {
        if (read()) throw new Error('research controls visible in live mode')
        continue
      }
      const oldClick = read().props.onClick
      const first = oldClick()
      await oldClick()
      select(existingPilotPipeline)
      if (!read()?.props.disabled || calls.length !== 1) throw new Error('inflight research did not survive pipeline transition')
      release()
      await first
      if (review()) throw new Error('previous pipeline listing leaked into new selection')
      select(teamPipeline)
      await read().props.onClick()
      if (!review() || !text(render()).includes(row.thesis) || elements(render(), node => node.type === 'img' && node.props.src === 'x').length || !text(render()).includes('最多显示 50 条')) throw new Error('bounded research DTO not rendered as plain text')
      await review().props.onClick()
      if (calls.length !== 2 || !confirms[0]?.includes(row.runId)) throw new Error('declined review made a request or did not identify draft')
      accept = true
      await review().props.onClick()
      const expected = { action: 'research-draft-review', mode, pipeline: teamPipeline, runId: row.runId, review: 'acknowledge', confirm: 'REVIEW_RESEARCH_DRAFT' }
      if (JSON.stringify(calls[2]?.body) !== JSON.stringify(expected) || review() || !text(render()).includes('未创建交易提案')) throw new Error('scoped review did not display its non-trading receipt')
      await read().props.onClick()
      uncertain = true
      await review().props.onClick()
      if (review() || !text(render()).includes('请重新读取待审草稿并核对') || calls.length !== 5 ||
        calls.some(c => !c.url.endsWith('/action') || c.method !== 'POST' || c.marker !== '1')) throw new Error('uncertain review retained stale actions or retried')
    }
  } finally { globalThis.fetch = savedFetch; globalThis.window = savedWindow }
})

await check('one-shot diagnostics are scoped manual snapshots; review receipts survive tab navigation', async () => {
  const savedFetch = globalThis.fetch, savedWindow = globalThis.window
  const slotMs = Date.UTC(2026, 11, 12, 3, 30)
  try {
    for (const mode of ['paper', 'broker-paper']) {
      const render = mountTradePage({ ...(mode === 'paper' ? snapshot : brokerSnapshot), ...workspaceTeamsFixture,
        mode, researchDraftPipelines: [teamPipeline, existingPilotPipeline] }, 'workspace')
      const selector = () => elements(byLabel(render(), '团队工作区'), node => node.type === 'select')[0]
      const select = value => selector().props.onChange({ target: { value } })
      const section = () => byLabel(render(), '研究草稿')
      const read = () => (byText(section(), 'button', '查看草稿与复盘') || byText(section(), 'button', '重新读取草稿与复盘')).props.onClick()
      const tab = id => elements(render(), node => node.props.id === `lbt-tab-${id}`)[0].props.onClick()
      const row = { runId: 'native:02', symbol: '700.HK', confidence: 0.72, thesis: 'fixture' }
      let schedule, calls = 0, release, failRead = false
      globalThis.window = { ...savedWindow, confirm: () => true }
      globalThis.fetch = async (_, init) => {
        calls++
        const body = JSON.parse(init.body)
        if (failRead) throw new Error('PRIVATE_ERROR')
        if (body.mode !== mode || body.pipeline !== teamPipeline) throw new Error('wrong scope')
        let data
        if (body.action === 'research-draft-list') data = { mode, pipeline: teamPipeline, drafts: [row], schedule }
        else if (body.action === 'research-draft-review') {
          await new Promise(resolve => { release = resolve })
          data = { runId: row.runId, status: 'dismissed' }
        } else throw new Error('unexpected action')
        return { ok: true, json: async () => ({ ok: true, data }) }
      }
      select(teamPipeline)
      if (!text(section()).includes('不会启动任务') || calls) throw new Error('missing manual read hint')
      for (const [value, expected] of [
        [undefined, '没有可显示的计划'], [{ state: 'armed', slotMs }, '等待定时触发'],
        [{ state: 'dispatching', slotMs }, '正在处理'], [{ state: 'stale', slotMs }, '不会补跑'],
        [{ state: 'denied', code: 'RESEARCH_CREDENTIAL_UNAVAILABLE', slotMs }, '专用密钥'],
        [{ state: 'denied', code: 'PRIVATE_ERROR', slotMs }, '未通过校验'],
        [{ state: 'PRIVATE_ERROR', slotMs }, '结果未确认'], [{ state: 'draft-recorded', slotMs: Number.MAX_SAFE_INTEGER }, '结果未确认'],
        [{ state: 'draft-recorded', slotMs }, '不代表已批准交易'],
      ]) {
        schedule = value
        const before = calls
        await read()
        const body = text(section()), time = elements(section(), node => node.type === 'time')[0]
        if (!body.includes(expected) || body.includes('PRIVATE_ERROR') || calls !== before + 1 ||
            time?.props.dateTime !== (value?.slotMs === slotMs ? new Date(slotMs).toISOString() : undefined)) throw new Error(`wrong schedule projection: ${expected}`)
      }
      failRead = true
      await read()
      if (!text(section()).includes('无法读取') || /PRIVATE_ERROR|草稿已写入/.test(text(section()))) throw new Error('stale or raw diagnostics retained')
      failRead = false
      await read()
      const oldSelect = selector().props.onChange
      const before = calls
      const review = byLabel(section(), `忽略 ${row.symbol} 研究草稿 ${row.runId}`).props.onClick()
      oldSelect({ target: { value: existingPilotPipeline } })
      if (!selector().props.disabled || selector().props.value !== teamPipeline) throw new Error('pipeline switch during review')
      tab('trade'); render()
      release(); await review
      tab('workspace')
      if (!text(section()).includes('已忽略') || selector().props.disabled || calls !== before + 1) throw new Error('lost or replayed review')
      select(existingPilotPipeline)
      if (/已忽略|计划触发时间/.test(text(section()))) throw new Error('out-of-scope receipt')
    }
  } finally { globalThis.fetch = savedFetch; globalThis.window = savedWindow }
})

await check('all three modes share account activity but broker modes never mount local pilot actions', () => {
  try {
    for (const mode of ['paper', 'broker-paper', 'live']) {
      panelSnapshot = { ...(mode === 'paper' ? snapshot : brokerSnapshot), mode,
        teamPaperOperator: true, teamPilots: [{ pipeline: 'PL000002', status: 'active', cycle: { state: 'running' } }],
      }
      const tree = renderTradePage('workspace')
      const body = text(tree)
      const header = elements(tree, node => node.type === 'header' && node.props.className === 'lbt-pilot-head lbt-pilot-hero')[0]
      const label = { paper: '插件模拟盘', 'broker-paper': '长桥模拟盘', live: '实盘' }[mode]
      if (!text(header).includes(label) || !body.includes('持仓') || !body.includes('最近票据') || !body.includes(mode === 'paper' ? '挂单' : '券商委托')) throw new Error(`workspace does not show the ${mode} account`)
      if (mode !== 'paper') {
        if (body.includes('v2 本地模拟盘试点') || body.includes('建立本地模拟市价提案') || body.includes('插件模拟账本')) throw new Error(`local controls or ledger leaked into ${mode}`)
        const cancel = elements(tree, node => node.type === 'button' && text(node.children).trim() === '撤单')
        if (cancel.length !== 1 || !body.includes('券商人工单') || !body.includes('9988.HK')) throw new Error(`broker order eligibility or rows changed in ${mode}`)
        if (Boolean(cancel[0].props.disabled) !== (mode === 'live' && !panelSnapshot.channels.credentials)) throw new Error(`incorrect live credential gate in ${mode}`)
        if (body.includes('平仓')) throw new Error(`local position action leaked into ${mode}`)
      }
    }
  } finally {
    panelSnapshot = snapshot
  }
})

await check('replace only renders for explicitly eligible broker paper orders', () => {
  try {
    for (const [mode, readOnly, replaceable, visible] of [
      ['broker-paper', false, true, true], ['broker-paper', true, true, false],
      ['broker-paper', false, false, false], ['paper', false, true, false], ['live', false, true, false],
    ]) {
      panelSnapshot = { ...brokerSnapshot, mode, brokerPaperOperator: true, brokerPaperReadOnly: readOnly,
        orders: {source:'broker', rows:[{ id:'ORD1', symbol:'700.HK', side:'Buy', price:410, ours:true, replaceable }]},
      }
      if (Boolean(byText(renderTradePage('workspace'), 'button', '改价')) !== visible) throw new Error(`unexpected replace visibility: ${mode}/${readOnly}/${replaceable}`)
    }
  } finally { panelSnapshot = snapshot }
})

await check('broker paper manual tickets render only in the authorized simulation workspace', async () => {
  const view = { ...brokerSnapshot, brokerPaperOperator: true, brokerPaperReadOnly: false,
    brokerPaperPipelines: [{ id: 'PL000042', name: '模拟专线', symbols: ['700.HK'], pool: 'short' }],
    brokerPaperOperatorTickets: [
      { id: 'T000010', pipeline: 'PL000042', symbol: '700.HK', side: 'Buy', quantity: 100, orderType: 'LO', price: 410, status: 'proposed' },
      { id: 'T000011', pipeline: 'PL000042', symbol: '700.HK', side: 'Sell', quantity: 100, orderType: 'LO', price: 420, status: 'approved', preflightAvailable: true },
    ],
  }
  try {
    for (const [mode, readOnly, showsOperator] of [['broker-paper', false, true], ['broker-paper', true, false], ['paper', false, false], ['live', false, false]]) {
      panelSnapshot = { ...view, mode, brokerPaperReadOnly: readOnly }
      const board = byLabel(renderTradePage('workspace'), '长桥模拟盘人工票据')
      if (Boolean(board) !== showsOperator) throw new Error(`incorrect simulated operator control for ${mode}/${readOnly}`)
      if (showsOperator && (!byText(board, 'button', '创建长桥模拟限价提案') || !byLabel(board, '审核模拟票据 T000010') ||
        !byLabel(board, '提交至长桥模拟盘 T000011') || !byLabel(board, '只读预检 T000011') ||
        byLabel(board, '只读预检 T000010') || !text(board).includes('实盘已锁定'))) throw new Error('simulated proposal/review/preflight/submit controls incorrect')
    }
    panelSnapshot = { ...view, brokerPaperPipelines: [], brokerPaperOperatorTickets: [] }
    const blocked = byLabel(renderTradePage('workspace'), '长桥模拟盘人工票据')
    if (!text(blocked).includes('没有合资格的管线') || byText(blocked, 'button', '创建长桥模拟限价提案')) throw new Error('missing eligible pipeline should prevent proposals')
    const render = mountTradePage({ ...view, mode: 'broker-paper' }, 'workspace')
    const requests = []
    const previousFetch = globalThis.fetch
    globalThis.fetch = async (url, init) => {
      requests.push({ url, method: init?.method, body: JSON.parse(init?.body || '{}'), marker: init?.headers?.['x-longbridge-operator'] })
      return { ok: true, json: async () => ({ ok: true, data: { ticketId: 'T000011', readOnly: true,
        checksPassed: true, authorized: false, submitted: false } }) }
    }
    try {
      await byLabel(render(), '只读预检 T000011').props.onClick()
      if (requests.length !== 1 || !requests[0].url.endsWith('/action') || requests[0].method !== 'POST' || requests[0].marker !== '1' ||
        JSON.stringify(requests[0].body) !== JSON.stringify({ action: 'broker-paper-preflight', ticketId: 'T000011', pipeline: 'PL000042', confirm: 'CHECK_BROKER_PAPER' }) ||
        !text(render()).includes('只读预检通过。未授权、未提交')) throw new Error('preflight should only send a read-only check and display the non-execution receipt')
    } finally { globalThis.fetch = previousFetch }
  } finally { panelSnapshot = snapshot }
})

await check('local draft validates expiry, reviews normalized limits, and saves only the matching preview without activating', async () => {
  const local = { ...snapshot, ...workspaceTeamsFixture, teamPaperOperator: true, teamPilotDrafts: [readyDraft] }
  const render = mountTradePage(local, 'workspace')
  const initialSelector = elements(byLabel(render(), '团队工作区'), node => node.type === 'select')[0]
  initialSelector.props.onChange({ target: { value: teamPipeline } })
  const input = (name) => elements(render(), node => node.type === 'input' && node.props.name === name)[0]
  const edit = (name, value) => input(name).props.onChange({ target: { value } })
  const submit = () => elements(render(), node => node.type === 'form' && !!byText(node, 'button', '预览试点配置'))[0].props.onSubmit({ preventDefault() {} })
  const save = () => byText(render(), 'button', '确认保存试点配置')
  const requests = []
  let reads = 0
  let failedSave = false
  const previousFetch = globalThis.fetch
  const reply = data => ({ ok: true, json: async () => ({ ok: true, data }) })
  globalThis.fetch = async (url, init) => {
    if (url.endsWith('/snapshot')) {
      reads++
      return reply({ ...local, teamPilotDrafts: [], teamPilots: [...local.teamPilots, {
        pipeline: teamPipeline, status: 'paused', digest: draftDigest, spec: normalizedDraft,
      }] })
    }
    if (!url.endsWith('/action') || init.method !== 'POST') throw new Error(`Unexpected panel request to ${url}`)
    const request = JSON.parse(init.body)
    requests.push({ request, headers: init.headers })
    if (request.action === 'team-pilot-draft-preview') {
      return reply({ pipeline: teamPipeline, digest: draftDigest, spec: { ...normalizedDraft, maxOrderNotional: request.maxOrderNotional } })
    }
    if (request.action === 'team-pilot-draft-save') {
      if (!failedSave) {
        failedSave = true
        return { ok: false, status: 409, json: async () => ({ ok: false, error: { message: '配置已变化，请重新预览。' } }) }
      }
      return reply({ pipeline: teamPipeline, digest: draftDigest })
    }
    throw new Error(`Unexpected action ${request.action}`)
  }
  try {
    if (save() || input('pilotUntil').props.value !== draftDefaults.pilotUntil || input('maxOrderNotional').props.max !== 6000) throw new Error('initial draft form or default is wrong')
    edit('pilotUntil', '2027-01-31T16:00:00')
    await submit()
    if (requests.length || !text(render()).includes('请填写带时区')) throw new Error('expiry without a timezone was accepted')
    edit('pilotUntil', draftDefaults.pilotUntil)
    await submit()
    const review = text(byLabel(render(), '试点配置预览'))
    for (const part of ['700.HK', 'HKD 60,000', 'HKD 3,000', 'HKD 9,000', '每日笔数上限 3', '每轮笔数上限 1', '2027-01-31T08:00:00.000Z', 'Asia/Hong_Kong', '30 分钟', '300 秒', draftDigest]) {
      if (!review.includes(part)) throw new Error(`preview did not render normalized ${part}`)
    }
    if (!save() || reads) throw new Error('preview should enable save without refreshing the snapshot')
    edit('maxOrderNotional', '2500.75')
    if (save() || byLabel(render(), '试点配置预览')) throw new Error('edited form retained its old preview')
    await submit()
    if (!text(byLabel(render(), '试点配置预览')).includes('HKD 2,500.75')) throw new Error('new preview loses exact decimal amounts')
    await save().props.onClick()
    if (!text(render()).includes('保存试点配置失败：配置已变化，请重新预览。') || save() || reads) throw new Error('save rejection should surface a useful error and clear the stale review')
    await submit()
    await save().props.onClick()
    const actions = requests.map(entry => entry.request.action)
    if (actions.join(',') !== 'team-pilot-draft-preview,team-pilot-draft-preview,team-pilot-draft-save,team-pilot-draft-preview,team-pilot-draft-save') throw new Error(`unexpected actions: ${actions}`)
    const expected = { pipeline: teamPipeline, ...draftDefaults, maxOrderNotional: 2500.75 }
    for (const [index, { request, headers }] of requests.entries()) {
      const { action, ...body } = request
      const fields = index === 0 ? { ...expected, maxOrderNotional: draftDefaults.maxOrderNotional } : expected
      const bound = action.endsWith('-save') ? { ...fields, digest: draftDigest, confirm: 'SAVE_LOCAL_PAPER_PILOT' } : fields
      if (JSON.stringify(body) !== JSON.stringify(bound) || headers?.['x-longbridge-operator'] !== '1') throw new Error(`bad request ${index}: ${JSON.stringify(request)}`)
    }
    const saved = render()
    const activate = byText(saved, 'button', '人工激活模拟试点')
    if (reads !== 1 || !text(saved).includes('已保存配置，未激活') || !activate || activate.props.disabled || save() || byText(saved, 'button', '预览试点配置')) throw new Error('save must reload as a paused pilot and leave activation manual')
  } finally {
    globalThis.fetch = previousFetch
  }
})

const cyclePilot = {
  pipeline: teamPipeline, status: 'active', unresolved: 0, digest: draftDigest, spec: normalizedDraft,
  cycle: { state: 'running', fence: 17, leaseUntil: Date.now() - 1000 },
}
const cycleWindowEnd = Date.now() + 60_000

await check('cycle window controls follow the snapshot without offering starts for consumed or closed slots', () => {
  try {
    const render = (row, teamPaperOperator = true) => {
      panelSnapshot = { ...snapshot, teamPaperOperator, teamPilots: [{ ...cyclePilot, ...row }] }
      return renderTradePage('workspace')
    }
    const buttons = ['开启轮次', '恢复本时隙', '结束轮次', '续租']
    const checkButtons = (tree, expected) => {
      const shown = buttons.filter(label => byText(tree, 'button', label)).join(',')
      if (shown !== expected) throw new Error(`expected ${expected || 'no cycle controls'}, got ${shown}`)
    }
    checkButtons(render({ cycle: null }), '开启轮次') // older response omitted cycleWindow
    checkButtons(render({}), '结束轮次,续租')
    checkButtons(render({ cycle: null, cycleWindow: { state: 'open' } }), '开启轮次')
    checkButtons(render({ cycleWindow: { state: 'running' } }), '结束轮次,续租')
    for (const cycleWindow of [null, { state: 'consumed' }, { state: 'closed' }]) checkButtons(render({ cycleWindow }), '')
    const cycleWindow = { state: 'resumable', endsAt: cycleWindowEnd }
    const active = render({ cycleWindow })
    checkButtons(active, '恢复本时隙')
    if (!text(active).includes('时隙结束') || byLabel(active, '人工票据')) throw new Error('expired lease must show the window end without exposing the old ticket form')
    const paused = render({ cycleWindow, status: 'paused' })
    if (byText(paused, 'button', '恢复本时隙')?.props.disabled !== false || byText(paused, 'button', '人工激活模拟试点')) throw new Error('a paused pilot must be recoverable without a separate activation')
    checkButtons(render({ cycleWindow }, false), '')
    checkButtons(render({ cycleWindow, cycle: null }), '')
  } finally {
    panelSnapshot = snapshot
  }
})

await check('same-slot recovery confirms, sends the operator marker and old fence, and replaces the context', async () => {
  const local = { ...snapshot, teamPaperOperator: true, teamPilots: [{ ...cyclePilot, status: 'paused', cycleWindow: { state: 'resumable', endsAt: cycleWindowEnd } }] }
  const render = mountTradePage(local, 'workspace')
  const context = { pipeline: teamPipeline, fence: 18, mode: 'paper' }
  const requests = []
  const prompts = []
  let reads = 0
  const previousFetch = globalThis.fetch
  const previousConfirm = window.confirm
  window.confirm = message => prompts.push(message) === 2
  const reply = data => ({ ok: true, json: async () => ({ ok: true, data }) })
  globalThis.fetch = async (url, init) => {
    if (url.endsWith('/snapshot')) {
      reads++
      return reply({ ...local, teamPilots: [{ ...cyclePilot, cycle: { state: 'running', fence: context.fence }, cycleWindow: { state: 'running' } }] })
    }
    if (!url.endsWith('/action') || init.method !== 'POST') throw new Error(`Unexpected panel request to ${url}`)
    requests.push({ request: JSON.parse(init.body), operator: init.headers?.['x-longbridge-operator'] })
    return reply({ context })
  }
  try {
    const recover = () => byText(render(), 'button', '恢复本时隙').props.onClick()
    await recover()
    if (requests.length || reads) throw new Error('canceling recovery should not send a request')
    await recover()
    const expected = { action: 'team-cycle-resume', pipeline: teamPipeline, digest: draftDigest, fence: 17, confirm: 'RESUME_EMPTY_PAPER_CYCLE' }
    if (requests.length !== 1 || requests[0].operator !== '1' || JSON.stringify(requests[0].request) !== JSON.stringify(expected)) throw new Error('wrong operator recovery request')
    if (prompts.length !== 2 || prompts.some(message => !message.includes('旧票据将失效') || !message.includes('额度不变'))) throw new Error('recovery confirmation must explain both consequences')
    const updated = render()
    if (reads !== 1 || byText(updated, 'button', '恢复本时隙') || !byText(updated, 'button', '结束轮次') || byLabel(updated, '轮次上下文（无凭证）')?.props.value !== JSON.stringify(context, null, 2)) throw new Error('successful recovery did not refresh and display the new context')
  } finally {
    globalThis.fetch = previousFetch
    window.confirm = previousConfirm
  }
})

await check('mode changes use confirmation, ignore an older snapshot, and hide stale activity if refresh fails', async () => {
  const modeOptions = ['paper', 'broker-paper', 'live'].map(mode => ({ mode, allowed: true }))
  const local = { ...snapshot, modeOptions, channels: { credentials: true } }
  const broker = { ...brokerSnapshot, modeOptions, channels: { credentials: true } }
  const render = mountTradePage(local, 'workspace')
  const button = (tree, test) => elements(tree, node => node.type === 'button' && test(node))[0]
  const mode = (tree, id) => button(tree, node => node.props.key === id && node.props.className.includes('lbt-seg'))
  const refresh = tree => button(tree, node => node.props.className?.includes('lbt-topbar-refresh'))
  const previousFetch = globalThis.fetch
  const reply = data => ({ ok: true, json: async () => ({ ok: true, data }) })
  const writes = []
  let reads = 0
  let resolveOld
  const oldSnapshot = new Promise(resolve => { resolveOld = resolve })
  globalThis.fetch = async (url, init) => {
    if (url.endsWith('/mode')) {
      writes.push(JSON.parse(init.body))
      return reply({})
    }
    if (!url.endsWith('/snapshot')) throw new Error(`Unexpected panel request to ${url}`)
    reads++
    if (reads === 1) return oldSnapshot
    if (reads === 2) return reply(broker)
    return { ok: false, status: 502, json: async () => ({ ok: false, error: { message: '测试：读取账户失败' } }) }
  }
  try {
    mode(render(), 'live').props.onClick()
    const dialog = elements(render(), node => node.props.role === 'dialog')[0]
    const confirm = dialog && button(dialog, node => text(node.children).trim() === '切到实盘')
    if (!dialog || !text(dialog).includes('LIVE') || !confirm?.props.disabled || writes.length) throw new Error('live mode did not require the typed LIVE confirmation before POST')
    button(dialog, node => text(node.children).trim() === '取消').props.onClick()

    const older = refresh(render()).props.onClick()
    await mode(render(), 'broker-paper').props.onClick()
    if (writes[0]?.mode !== 'broker-paper' || !mode(render(), 'broker-paper').props['aria-pressed']) throw new Error('fresh broker mode did not render')
    resolveOld(reply(local))
    await older
    if (!mode(render(), 'broker-paper').props['aria-pressed']) throw new Error('an older snapshot reverted the new mode')

    await mode(render(), 'paper').props.onClick()
    const failed = text(render())
    if (writes[1]?.mode !== 'paper' || !failed.includes('读取账户失败') || failed.includes('9988.HK')) throw new Error('failed mode refresh left stale account activity actionable')
  } finally {
    resolveOld(reply(local))
    globalThis.fetch = previousFetch
  }
})

if (failures) { console.error(`\n${failures} panel check(s) failed`); process.exit(1) }
console.log('\npanel checks passed')
