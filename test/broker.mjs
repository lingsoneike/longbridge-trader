// Broker-paper mode: no network, no broker submission. It checks the wiring a
// command-line user actually sees: the state machine resolves broker-paper, the
// paper-trading token is accepted, local-ledger tools refuse instead of silently
// operating on paper.json, and live is still a different state.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { createPipeline, defaultPipelines, savePipelines } from '../lib/pipelines.js'

const root = join(tmpdir(), `lbt-broker-${process.pid}`)
mkdirSync(root, { recursive: true })
process.env.USERPROFILE = root
process.env.HOME = root

const profileDir = join(root, '.dsh', 'longbridge-trader')
mkdirSync(profileDir, { recursive: true })
const seeded = defaultPipelines()
const seededPipeline = createPipeline(seeded, {
  pool: 'short',
  capital: 300000,
  currency: 'USD',
  theme: '美股测试',
  symbols: ['NVDA.US'],
  name: 'broker-test',
})
if (!seededPipeline.ok) throw new Error(`seed pipeline: ${seededPipeline.code}`)
savePipelines(join(profileDir, 'pipelines.json'), seeded)

// A decodable paper-trading JWT. The broker is not called in this test.
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
const paperToken = `h.${b64({ ac: 'lb_papertrading', ik: 'lb_papertrading_1' })}.s`
mkdirSync(join(root, '.longbridge'), { recursive: true })
writeFileSync(join(root, '.longbridge', 'openapi.json'), JSON.stringify({
  appKey: 'test-key',
  appSecret: 'test-secret',
  accessToken: paperToken,
}))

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
  mode: 'broker-paper',
  allowedMarkets: ['US'],
  publicQuotes: false,
  useCli: false,
  verifyEvidence: false,
  maxOrderNotional: 500000,
  maxDailyOrders: 5,
})

const call = async (name, args) => {
  const tool = tools.get(name)
  if (!tool) throw new Error(`missing tool ${name}`)
  const out = await tool.execute(args, { signal: { aborted: false } })
  return typeof out === 'string' ? out : JSON.stringify(out)
}

let checks = 0
const ok = (label, extra = '') => { checks += 1; console.log(`ok   ${label}${extra ? ` — ${extra}` : ''}`) }
const fail = (label, error) => { console.error(`FAIL ${label}: ${error?.stack || error?.message || error}`); process.exit(1) }
const expectThrow = async (label, fn, pattern) => {
  try { await fn() } catch (error) {
    const message = String(error?.message || error)
    if (pattern && !pattern.test(message)) fail(label, `unexpected message: ${message}`)
    ok(label)
    return
  }
  fail(label, 'expected a refusal, got success')
}

try {
  const status = await call('lb_status', {})
  if (!status.includes('长桥模拟盘')) fail('status shows broker-paper', status)
  if (!status.includes('凭证类型：模拟盘 token')) fail('status recognises paper token', status)
  if (!status.includes('模拟盘不限额')) fail('status says paper is unlimited', status)
  ok('broker-paper status uses the paper account and is unlimited')

  await expectThrow('performance refuses broker-paper', () => call('lb_performance', {}), /MODE_BROKER_PAPER/)
  await expectThrow('guard refuses broker-paper', () => call('lb_guard', { action: 'scan' }), /MODE_BROKER_PAPER/)
  await expectThrow('rebalance refuses broker-paper', () => call('lb_rebalance', {}), /MODE_BROKER_PAPER/)
  await expectThrow('paper reset refuses broker-paper', () => call('lb_paper_reset', { confirm: 'RESET' }), /MODE_BROKER_PAPER/)
  await expectThrow('corporate action refuses broker-paper', () => call('lb_corporate_action', { action: 'split', symbol: 'NVDA.US', ratio: 2 }), /MODE_LIVE/)

  console.log(`\n${checks} broker-paper checks passed`)
} catch (error) {
  fail('broker-paper flow', error)
}
