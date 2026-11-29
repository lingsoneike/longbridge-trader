// Renders panel components with a stub React so a broken tree (missing helper,
// bad prop name, undefined field) fails here instead of in the browser.
// No network, no host, no state files.
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
let spec = null
globalThis.window = {
  __ModuleLoader__: {
    load(input) {
      spec = input
    },
  },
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
const requireStub = (name) => {
  if (name === 'react') return React
  throw new Error(`unexpected require(${name})`)
}

new Function('window', 'require', source)(globalThis.window, requireStub)
if (!spec?.factory) {
  console.error('FAIL  client.js did not call window.__ModuleLoader__.load')
  process.exit(1)
}
const module_ = spec.factory(requireStub)

let failures = 0
function check(label, fn) {
  try {
    fn()
    console.log(`ok   ${label}`)
  } catch (error) {
    failures += 1
    console.error(`FAIL ${label}: ${error.message}`)
  }
}

function text(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(text).join(' ')
  const parts = []
  for (const [key, value] of Object.entries(node.props || {})) {
    if (key === 'children') continue
    if (typeof value === 'string') parts.push(value)
    else if (value && typeof value === 'object') parts.push(text(value))
  }
  return parts.concat(text(node.children || [])).join(' ')
}

const { SettingsPage, Table, money, percent, pnlTone } = module_.__testing

const data = {
  pools: {
    weights: { short: 0.45, long: 0.55 },
    rows: [
      { pool: 'short', currency: 'HKD', budget: 450000, used: 30000, available: 420000, utilization: 0.07 },
      { pool: 'long', currency: 'HKD', budget: 550000, used: 20000, available: 530000, utilization: 0.04 },
    ],
    bounds: { min: 0.05, max: 0.95, step: 0.2, perDay: 1 },
    changesToday: 0,
    directives: {
      short: { note: '只做当日强势股', focus: ['700.HK'], maxNewPositions: 3, at: '2026-11-28T10:00:00.000Z' },
      long: { note: '', focus: [], maxNewPositions: null, at: null },
    },
    decisions: [],
  },
  pipelines: [
    {
      id: 'PL000001',
      name: '港股科技短线',
      pool: 'short',
      poolLabel: '短线池',
      caps: { maxNotional: 60000, maxOrderNotional: 20000, maxDailyOrders: 3, maxDailyNotional: 40000, maxPositions: 5 },
      daily: { count: 2, notional: 12000 },
      symbols: ['700.HK', '9988.HK'],
    },
    { id: 'PL000007', name: '港股银行股', pool: 'long', caps: { maxDailyOrders: 4 }, daily: { count: 0 }, symbols: [] },
  ],
  limits: {
    maxOrderNotional: 30000,
    maxDailyOrders: 10,
    dailyOrders: 4,
    maxDailyNotional: 150000,
    dailyNotional: 61000,
    maxPriceDriftPct: 5,
    minConfidence: 0.6,
    targetConfidence: 0.9,
    stopLossPct: -0.08,
    takeProfitPct: 0.2,
    maxHoldDays: 20,
  },
}

const noop = async () => ({ ok: true, data: { changes: ['权重 45/55 → 50/50'] } })

check('settings page renders with full snapshot', () => {
  const tree = SettingsPage({ data, busy: false, error: null, onAllocate: noop, onGoPipelines: () => {}, onSaveCaps: () => {} })
  const body = text(tree)
  for (const expected of ['资金池分配', '池指令', '账户闸门', '管线上限', 'PL000001', '短线池', '45%']) {
    if (!body.includes(expected)) throw new Error(`missing "${expected}" in ${body.slice(0, 200)}`)
  }
})

check('settings page tolerates an empty pool state', () => {
  const tree = SettingsPage({ data: { ...data, pools: {}, pipelines: [] }, busy: false, error: null, onAllocate: noop, onGoPipelines: () => {}, onSaveCaps: () => {} })
  if (!text(tree).includes('资金池分配')) throw new Error('empty pools broke the page')
})

check('settings page shows the step warning instead of a broken form', () => {
  const tree = SettingsPage({ data, busy: true, error: 'STEP_TOO_LARGE', onAllocate: noop, onGoPipelines: () => {}, onSaveCaps: () => {} })
  if (!text(tree).includes('STEP_TOO_LARGE')) throw new Error('error banner missing')
})

check('formatters stay honest', () => {
  if (percent(0) !== '0.0%') throw new Error(`percent(0) = ${percent(0)}`)
  if (!percent(0.123).startsWith('+')) throw new Error('percent loses the positive sign')
  if (!percent(-0.08).includes('−')) throw new Error('percent loses the negative sign')
  if (money('HKD', 1234) !== 'HKD 1,234') throw new Error(`money() = ${money('HKD', 1234)}`)
  if (pnlTone(5) !== 'lbt-up' || pnlTone(-5) !== 'lbt-down' || pnlTone(0) !== '') throw new Error('pnlTone drifted')
})

check('table headers never hand React a raw cell object', () => {
  // Regression: `head: [{ label: '' }]` used to fall through `cell.label || cell`
  // and render the descriptor object itself, which makes React throw and blanks
  // the whole panel view.
  const tree = Table({
    head: [{ label: '' }, { label: '名称' }, 'plain', { label: '单笔', num: true }],
    rows: [{ type: 'tr', props: { key: 0 }, children: ['x'] }],
  })
  const ths = []
  const walk = (node) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) return node.forEach(walk)
    if (node.type === 'th') ths.push(node)
    walk(node.children || [])
  }
  walk(tree)
  if (ths.length !== 4) throw new Error(`expected 4 header cells, got ${ths.length}`)
  for (const th of ths) {
    for (const child of th.children || []) {
      if (child !== null && typeof child === 'object' && !Array.isArray(child)) {
        throw new Error('a header cell rendered an object — React would throw here')
      }
    }
  }
})

if (failures) {
  console.error(`\n${failures} render check(s) failed`)
  process.exit(1)
}
console.log("\n5 render checks passed")
