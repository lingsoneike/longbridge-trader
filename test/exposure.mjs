// Registration-level check for tool exposure and paper-only.
//
// test/unit/tool-catalog.mjs pins the pure policy; this boots the real entry and
// asserts what the host would actually register. It also proves the status text
// says paper-only out loud.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = mkdtempSync(join(tmpdir(), 'lbt-exposure-'))
process.env.HOME = root
process.env.USERPROFILE = root
const stubDir = join(root, 'stub', 'dsh-tools', 'lib')
mkdirSync(stubDir, { recursive: true })
writeFileSync(join(stubDir, 'index.js'), 'export function defineTool(options) { return options }\nexport default { defineTool }\n')
process.env.DSH_INSTALL_DIR = join(root, 'stub', 'install')

const entry = new URL('../index.js', import.meta.url)
const mod = await import(pathToFileURL(entry.pathname.replace(/^\//, '')).href)

let checks = 0
let failures = 0
async function check(label, fn) {
  checks += 1
  try {
    await fn()
    console.log(`ok   ${label}`)
  } catch (error) {
    failures += 1
    console.error(`FAIL ${label}`)
    console.error(String(error?.stack || error).split('\n').slice(0, 6).join('\n'))
  }
}

function boot(config) {
  const registered = []
  const disposers = []
  const ctx = {
    tools: {
      register: (definition) => {
        registered.push(definition)
        return () => {}
      },
    },
    effect: (fn) => {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
      return () => {}
    },
    get: () => null,
    on: () => {},
  }
  mod.apply(ctx, {
    mode: 'paper',
    stateFile: join(root, 'state.json'),
    paperFile: join(root, 'paper.json'),
    poolsFile: join(root, 'pools.json'),
    pipelinesFile: join(root, 'pipelines.json'),
    crewsFile: join(root, 'crews.json'),
    evidenceFile: join(root, 'evidence.json'),
    forecastsFile: join(root, 'forecasts.json'),
    learningFile: join(root, 'learning.json'),
    auditFile: join(root, 'audit.log'),
    backtestFile: join(root, 'backtest.json'),
    ...config,
  })
  const names = registered.map((definition) => definition.name).sort()
  const byName = new Map(registered.map((definition) => [definition.name, definition]))
  const disposeAll = () => {
    for (const dispose of disposers.reverse()) {
      try {
        dispose()
      } catch {
        // ignore
      }
    }
  }
  return { names, byName, disposeAll }
}

const full = boot({})
await check('default exposure registers all 25 tools', () => {
  assert.equal(full.names.length, 25)
  assert.ok(full.names.includes('lb_execute_ticket'))
})
full.disposeAll()

const readOnly = boot({ toolExposure: 'read-only' })
await check('read-only exposure registers exactly the seven read tools', () => {
  assert.deepEqual(readOnly.names, [
    'lb_brief',
    'lb_observe',
    'lb_orders',
    'lb_outlook',
    'lb_performance',
    'lb_pools',
    'lb_positions',
    'lb_status',
  ])
  assert.ok(!readOnly.names.includes('lb_execute_ticket'))
  assert.ok(!readOnly.names.includes('lb_propose'))
})
readOnly.disposeAll()

const market = boot({ toolExposure: 'custom', toolsets: { market: true } })
await check('custom exposure only registers the enabled group', () => {
  assert.deepEqual(market.names, [
    'lb_backtest',
    'lb_brief',
    'lb_observe',
    'lb_orders',
    'lb_performance',
    'lb_positions',
    'lb_quote',
    'lb_status',
  ])
})
market.disposeAll()

const none = boot({ toolExposure: 'custom', toolsets: { market: false, trade: false } })
await check('custom exposure with no group registers nothing', () => {
  assert.equal(none.names.length, 0)
})
none.disposeAll()

const typo = boot({ toolExposure: 'readonly' })
await check('an unknown exposure value is read-only, never full', () => {
  assert.equal(typo.names.length, 8)
  assert.ok(!typo.names.includes('lb_execute_ticket'))
})
typo.disposeAll()

const paperOnly = boot({ paperOnly: true })
await check('paper-only does not change the surface but is visible in lb_status', async () => {
  assert.equal(paperOnly.names.length, 25)
  const status = paperOnly.byName.get('lb_status')
  assert.ok(status, 'lb_status registered')
  const text = await status.execute({}, {})
  assert.match(String(text), /paperOnly 已开启/)
})
paperOnly.disposeAll()

if (failures) {
  console.error(`\n${failures}/${checks} exposure checks failed`)
  process.exit(1)
}
console.log(`\n${checks} exposure checks passed`)
process.exit(0)
