// Black-box contract for the 26 tools the plugin registers.
//
// The panel and the model both reach the plugin through this surface, so the
// checks here are about shape and failure behaviour, not internals: every tool
// must either answer with text or refuse with a coded error, and none of them
// may throw a bare exception at the caller (the Host renders that as a crash).
import assert from 'node:assert/strict'
import { suite } from '../unit/_harness.mjs'
import { boot, cleanup } from './_env.mjs'

const s = suite('blackbox-tools')
const app = await boot({ mode: 'paper' })

const NAMES = [
  'lb_status', 'lb_panel_request', 'lb_observe', 'lb_quote', 'lb_positions', 'lb_orders', 'lb_brief', 'lb_propose', 'lb_review',
  'lb_execute_ticket', 'lb_pipeline', 'lb_pools', 'lb_performance', 'lb_allocate', 'lb_crew',
  'lb_evidence', 'lb_forecast', 'lb_outlook', 'lb_learn', 'lb_vault_seal', 'lb_cancel_order',
  'lb_paper_reset', 'lb_corporate_action', 'lb_guard', 'lb_rebalance', 'lb_backtest',
]

// Most refusals start with [CODE]. Human-only operations use the longer
// `HUMAN_ONLY：` form instead, which is an inconsistency (see FIXES.md) — the
// test accepts both so it fails on silent refusals, not on that wording.
const CODE = /^(\[[A-Z][A-Z0-9_]+\]|HUMAN_ONLY：)/

/** Call a tool the way the Host does, but never wait forever. */
async function invoke(name, args = {}) {
  const definition = app.tools.get(name)
  assert.ok(definition, `tool ${name} is missing`)
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`tool ${name} did not settle in 5s`)), 5_000)
  })
  try {
    return await Promise.race([Promise.resolve().then(() => definition.execute(args, {})), timeout])
  } finally {
    clearTimeout(timer)
  }
}

/** Normalise "answered" vs "refused" so a single assertion can cover both. */
async function outcome(name, args) {
  try {
    const value = await invoke(name, args)
    return { kind: 'text', value }
  } catch (error) {
    return { kind: 'error', error }
  }
}

s.test('the tool surface is exactly the documented 26 tools', () => {
  assert.equal(app.tools.size, NAMES.length)
  assert.deepEqual([...app.tools.keys()].sort(), [...NAMES].sort())
  for (const [name, definition] of app.tools) {
    assert.equal(definition.name, name)
    assert.ok(String(definition.description || '').length > 20, `${name} needs a real description`)
    assert.ok(definition.parameters && typeof definition.parameters === 'object', `${name} needs parameters`)
    assert.ok(definition.output, `${name} needs an output schema`)
  }
})

s.test('every tool answers with text or refuses with a coded error — even on empty args', async () => {
  for (const name of NAMES) {
    const result = await outcome(name, {})
    if (result.kind === 'text') {
      assert.equal(typeof result.value, 'string', `${name} must answer with a string`)
      assert.ok(result.value.trim().length > 0, `${name} answered with an empty string`)
      continue
    }
    const message = String(result.error?.message ?? '')
    assert.ok(result.error instanceof Error, `${name} must refuse with an Error`)
    assert.ok(message.trim().length > 0, `${name} refused without a message`)
    assert.ok(!/\[object Object\]|undefined|NaN/.test(message), `${name} leaked a raw value: ${message}`)
  }
})

s.test('a refusal names a code the caller can branch on', async () => {
  const coded = [
    ['lb_execute_ticket', { ticketId: 'T999999' }],
    ['lb_review', { ticketId: 'T999999' }],
    ['lb_crew', { action: 'rotate' }],
    ['lb_pipeline', { action: 'remove', pipeline: 'PL999999' }],
  ]
  for (const [name, args] of coded) {
    const result = await outcome(name, args)
    assert.equal(result.kind, 'error', `${name} should have refused`)
    assert.match(String(result.error.message), CODE, `${name} refused without a [CODE]: ${result.error.message}`)
  }
})

s.test('confirm-word tools name the word they wanted', async () => {
  // These refuse with a plain sentence rather than a [CODE]; the check pins the
  // wording so the message stays actionable even after a refactor.
  const seal = await outcome('lb_vault_seal', { confirm: 'seal' })
  assert.equal(seal.kind, 'error')
  assert.match(seal.error.message, /SEAL/)

  const reset = await outcome('lb_paper_reset', { confirm: 'yes' })
  assert.equal(reset.kind, 'error')
  assert.match(reset.error.message, /RESET/)
})

s.test('lb_status describes mode and limits without trading', async () => {
  const text = await invoke('lb_status')
  assert.match(text, /模式：/)
  assert.match(text, /交易额度：/)
})

s.test('lb_quote refuses an empty symbol list instead of querying the market', async () => {
  const result = await outcome('lb_quote', { symbols: [] })
  assert.equal(result.kind, 'error')
  assert.match(result.error.message, /symbols/)
})

s.test('lb_quote caps a batch at 20 symbols', async () => {
  const many = Array.from({ length: 21 }, (_, i) => `700.HK`.replace('700', String(700 + i)))
  const result = await outcome('lb_quote', { symbols: many })
  assert.equal(result.kind, 'error')
  assert.match(result.error.message, /20/)
})

s.test('lb_propose refuses an unregistered pipeline by code', async () => {
  const result = await outcome('lb_propose', {
    role: 'short',
    symbol: '700.HK',
    side: 'buy',
    quantity: 100,
    thesis: '黑盒契约检查：只验证拒绝路径。',
    confidence: 0.8,
    pipeline: 'PL999999',
  })
  assert.equal(result.kind, 'error')
  assert.match(result.error.message, CODE)
})

s.test('lb_pipeline list answers with text once it has nothing to change', async () => {
  const text = await invoke('lb_pipeline', { action: 'list' })
  assert.match(text, /管线/)
})

s.test('lb_pools and lb_guard answer read-only questions', async () => {
  assert.match(await invoke('lb_pools'), /短线/)
  const guard = await invoke('lb_guard', { action: 'scan' })
  assert.ok(typeof guard === 'string' && guard.length > 0)
})

s.test('a result never contains an unfilled template placeholder', async () => {
  for (const name of ['lb_status', 'lb_pools', 'lb_pipeline', 'lb_learn', 'lb_outlook', 'lb_performance']) {
    const text = await invoke(name, name === 'lb_pipeline' ? { action: 'list' } : {})
    assert.ok(!/\$\{|\{\{|\}\}/.test(text), `${name} leaked a template placeholder`)
  }
})

await s.run()
await app.close()
cleanup()
