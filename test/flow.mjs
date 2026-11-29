// End-to-end paper flow: propose → review → execute against a throwaway profile
// dir, so the refactor is exercised through the real tool entry points rather
// than only through the lib modules. Quotes are forced off (no network) — a
// limit order then rests, which is exactly what a closed book should do.
import { mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { createPipeline, defaultPipelines, savePipelines } from '../lib/pipelines.js'

// A unique suffix, not just the pid: Windows reuses pids, and a leftover
// evidence.json from an earlier run made this suite fail with [DUPLICATE].
const root = join(tmpdir(), `lbt-flow-${process.pid}-${Math.random().toString(36).slice(2, 8)}`)
mkdirSync(root, { recursive: true })
process.on('exit', () => {
  try {
    rmSync(root, { recursive: true, force: true })
  } catch {
    // best effort: a stale temp dir must not fail a passing run
  }
})
process.env.USERPROFILE = root
process.env.HOME = root

// Pipelines and pool weights are human-only through the panel now, so the
// end-to-end test seeds the same file the panel would write.
const profileDir = join(root, '.dsh', 'longbridge-trader')
mkdirSync(profileDir, { recursive: true })
const seeded = defaultPipelines()
const seededPipeline = createPipeline(seeded, {
  pool: 'short',
  capital: 300000,
  currency: 'HKD',
  theme: '港股测试',
  symbols: ['700.HK'],
  name: 'flow-test',
})
if (!seededPipeline.ok) throw new Error(`seed pipeline: ${seededPipeline.code}`)
savePipelines(join(profileDir, 'pipelines.json'), seeded)

const stubDir = join(root, 'stub', 'dsh-tools', 'lib')
mkdirSync(stubDir, { recursive: true })
writeFileSync(join(stubDir, 'index.js'), 'export function defineTool(options) { return options }\nexport default { defineTool }\n')
process.env.DSH_INSTALL_DIR = join(root, 'stub', 'install')

const entry = new URL('../index.js', import.meta.url)
const mod = await import(pathToFileURL(entry.pathname.replace(/^\//, '')).href)

const tools = new Map()
const ctx = {
  tools: { register: (definition) => { tools.set(definition.name, definition); return () => {} } },
  effect: (fn) => { const dispose = fn(); return () => (typeof dispose === 'function' ? dispose() : undefined) },
  get: () => null,
  on: () => {},
}

mod.apply(ctx, {
  mode: 'paper',
  allowedMarkets: ['HK'],
  publicQuotes: false,
  useCli: false,
  minConfidence: 0.65,
  maxOrderNotional: 500000,
  maxDailyOrders: 5,
  // No network here: URL verification cannot run, so the test opts out explicitly
  // (the halved score still applies). Production defaults to verification on.
  verifyEvidence: false,
})

const call = async (name, args) => {
  const tool = tools.get(name)
  if (!tool) throw new Error(`missing tool ${name}`)
  const out = await tool.execute(args, { signal: { aborted: false } })
  return typeof out === 'string' ? out : JSON.stringify(out)
}

let checks = 0
const ok = (label, extra = '') => {
  checks += 1
  console.log(`ok   ${label}${extra ? ` — ${extra}` : ''}`)
}
const fail = (label, error) => {
  console.error(`FAIL ${label}: ${error && (error.stack || error.message)}`)
  process.exit(1)
}
const expectThrow = async (label, fn, pattern) => {
  try {
    await fn()
  } catch (error) {
    const message = String(error?.message || error)
    if (pattern && !pattern.test(message)) fail(label, `unexpected message: ${message}`)
    ok(label)
    return
  }
  fail(label, 'expected a refusal, got success')
}

try {
  await call('lb_status', {})
  ok('status renders')

  await expectThrow(
    'creating a pipeline is human-only on the tool path',
    () =>
      call('lb_pipeline', {
        action: 'create',
        pool: 'short',
        capital: 300000,
        currency: 'HKD',
        theme: '港股测试',
        symbols: ['700.HK'],
        name: 'flow-test',
        confirm: 'CAPITAL',
      }),
    /HUMAN_ONLY/,
  )

  const mismatch = createPipeline(defaultPipelines(), {
    pool: 'long',
    capital: 100000,
    currency: 'CNH',
    markets: ['HK'],
    theme: 'A股',
    symbols: ['700.HK'],
  })
  if (mismatch.ok || mismatch.code !== 'CURRENCY_MISMATCH') {
    fail('a CNH pipeline cannot trade HK', JSON.stringify(mismatch))
  }
  ok('a CNH pipeline cannot trade HK', mismatch.code)

  await call('lb_evidence', {
    action: 'add',
    symbol: '700.HK',
    url: 'https://www.hkexnews.hk/listedco/listconews/sehk/2026/1120/2026112000001.pdf',
    title: '公司公告：季度业绩',
    summary: '收入同比增长，毛利率稳定。',
    direction: 'bullish',
    // An undated source is scored as half-fresh, which is deliberate; this fixture
    // is a same-day announcement.
    publishedAt: new Date().toISOString(),
  })

  const pipelines = JSON.parse(readFileSync(join(root, '.dsh', 'longbridge-trader', 'pipelines.json'), 'utf8'))
  const pipelineId = pipelines.items[0].id

  await expectThrow(
    'a made-up evidence id is refused instead of scoring 0.6',
    () => call('lb_propose', {
      role: 'short',
      pipeline: pipelineId,
      symbol: '700.HK',
      side: 'buy',
      quantity: 100,
      orderType: 'LO',
      price: 500,
      thesis: '公告后回调到支撑位。',
      confidence: 0.8,
      evidenceIds: ['E999999'],
    }),
    /EVIDENCE_NOT_FOUND/,
  )

  const proposed = await call('lb_propose', {
    role: 'short',
    pipeline: pipelineId,
    symbol: '700.HK',
    side: 'buy',
    quantity: 100,
    orderType: 'LO',
    price: 500,
    thesis: '公告后回调到支撑位，按计划分批建仓。',
    confidence: 0.8,
    evidenceIds: ['E000001'],
  })
  const ticketId = /提案 (T\d+) 已创建/.exec(proposed)?.[1]
  if (!ticketId) fail('proposal created', proposed)
  ok('proposal created', ticketId)
  if (!/量化交叉验证/.test(proposed) || !/凯利/.test(proposed)) {
    fail('proposal includes Kelly cross-check', proposed)
  }
  ok('proposal includes Kelly cross-check')

  await call('lb_review', { ticketId })
  ok('ticket approved')

  const executed = await call('lb_execute_ticket', { ticketId, remark: 'flow' })
  if (!/模拟/.test(executed) && !/挂单/.test(executed)) fail('execution reported', executed)
  ok('ticket executed into the paper book')

  await expectThrow(
    'the same ticket cannot be executed twice',
    () => call('lb_execute_ticket', { ticketId }),
    /ALREADY_USED|已经执行/,
  )

  const orders = await call('lb_orders', { scope: 'today' })
  if (!/700\.HK/.test(orders)) fail('order appears in the ledger', orders)
  ok('order visible in today orders')

  const positions = await call('lb_positions', {})
  if (!/700\.HK|空仓/.test(positions)) fail('positions render', positions)
  ok('positions render')

  const brief = await call('lb_brief', {})
  if (!/模拟|现金/.test(brief)) fail('brief render', brief)
  ok('brief render')

  for (const [name, args] of [
    ['lb_performance', { days: 30 }],
    ['lb_outlook', { days: 30 }],
    ['lb_guard', { action: 'scan' }],
    ['lb_rebalance', { action: 'plan' }],
    ['lb_pools', {}],
    ['lb_forecast', { action: 'list' }],
    ['lb_learn', { action: 'status' }],
  ]) {
    const text = await call(name, args)
    if (!text || typeof text !== 'string') fail(`${name} renders`, String(text))
    ok(`${name} renders`)
  }

  const split = await call('lb_corporate_action', { action: 'split', symbol: '700.HK', ratio: 2 })
  if (!/拆股|数量/.test(split)) fail('a split rescales the resting order', split)
  ok('a split rescales the resting order')
} catch (error) {
  fail('flow', error)
}

console.log(`${checks} flow checks passed`)
