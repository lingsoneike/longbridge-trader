// White-box suite for lib/tool-catalog.js — the declared tool surface.
//
// The catalog is the single source for registration, README generation and the
// schema snapshot. These checks pin the invariants that make that safe: one row
// per tool, a known group/risk, mutation flagged honestly, and visibility rules
// that hide exactly the tools the operator asked to hide.
import assert from 'node:assert/strict'
import {
  TOOL_CATALOG,
  TOOL_GROUPS,
  READ_ONLY_TOOLS,
  EXPOSURE_MODES,
  CATALOG_BY_NAME,
  isKnownTool,
  normalizeToolsets,
  resolveToolExposure,
  visibleToolNames,
  paperOnlyRefusal,
} from '../../lib/tool-catalog.js'
import { suite } from './_harness.mjs'

const s = suite('tool-catalog')

s.test('catalog: names are unique and known to the registry', () => {
  const names = TOOL_CATALOG.map((entry) => entry.name)
  assert.equal(new Set(names).size, names.length)
  assert.equal(names.length, 25)
  for (const name of names) assert.ok(name.startsWith('lb_'))
  assert.ok(isKnownTool('lb_status'))
  assert.ok(!isKnownTool('lb_order'))
  assert.equal(CATALOG_BY_NAME.get('lb_execute_ticket').risk, 'orders')
})

s.test('catalog: every row has a known group, risk and matching mutating flag', () => {
  for (const entry of TOOL_CATALOG) {
    assert.ok(TOOL_GROUPS.includes(entry.group), `${entry.name} group`)
    assert.ok(['none', 'local', 'orders'].includes(entry.risk), `${entry.name} risk`)
    assert.equal(entry.mutating, entry.risk !== 'none', `${entry.name} mutating vs risk`)
    assert.ok(entry.summary && entry.summary.length > 5, `${entry.name} summary`)
  }
})

s.test('catalog: the read-only allowlist contains only non-mutating tools', () => {
  assert.deepEqual(
    [...READ_ONLY_TOOLS].sort(),
    ['lb_brief', 'lb_observe', 'lb_orders', 'lb_outlook', 'lb_performance', 'lb_pools', 'lb_positions', 'lb_status'],
  )
  for (const name of READ_ONLY_TOOLS) {
    const entry = CATALOG_BY_NAME.get(name)
    assert.ok(entry, name)
    assert.equal(entry.mutating, false, `${name} must not mutate`)
  }
})

s.test('normalizeToolsets: only an explicit true enables a group', () => {
  assert.deepEqual(normalizeToolsets(undefined), {
    market: false,
    trade: false,
    config: false,
    intel: false,
    admin: false,
  })
  assert.deepEqual(normalizeToolsets({ trade: true, market: 1, admin: 'yes' }), {
    market: false,
    trade: true,
    config: false,
    intel: false,
    admin: false,
  })
})

s.test('resolveToolExposure: absent means full, known values pass through', () => {
  for (const value of [undefined, null, '']) {
    const out = resolveToolExposure(value, undefined)
    assert.equal(out.exposure, 'full')
    assert.equal(out.warning, null)
  }
  for (const mode of EXPOSURE_MODES) {
    const out = resolveToolExposure(mode, mode === 'custom' ? { market: true } : undefined)
    assert.equal(out.exposure, mode)
    if (mode !== 'custom') assert.equal(out.warning, null)
  }
})

s.test('resolveToolExposure: an unknown value falls back to read-only with a warning', () => {
  const out = resolveToolExposure('readonlly', undefined)
  assert.equal(out.exposure, 'read-only')
  assert.match(out.warning, /readonlly/)
  assert.match(out.warning, /read-only/)
})

s.test('resolveToolExposure: custom with no enabled group warns instead of silently hiding all', () => {
  const out = resolveToolExposure('custom', { market: false, trade: false })
  assert.equal(out.exposure, 'custom')
  assert.match(out.warning, /没有启用任何分组/)
})

s.test('visibleToolNames: full, read-only and custom surfaces', () => {
  assert.equal(visibleToolNames('full', undefined).size, 25)
  assert.deepEqual([...visibleToolNames('read-only', undefined)].sort(), [...READ_ONLY_TOOLS].sort())

  const market = visibleToolNames('custom', { market: true })
  assert.ok(market.has('lb_quote'))
  assert.ok(market.has('lb_backtest'))
  assert.ok(!market.has('lb_execute_ticket'))
  assert.ok(!market.has('lb_pools'))

  const trade = visibleToolNames('custom', { trade: true })
  assert.deepEqual([...trade].sort(), [
    'lb_cancel_order',
    'lb_execute_ticket',
    'lb_guard',
    'lb_propose',
    'lb_rebalance',
    'lb_review',
  ])

  assert.equal(visibleToolNames('custom', undefined).size, 0)
})

s.test('paperOnlyRefusal: only blocks outside the local paper ledger', () => {
  assert.equal(paperOnlyRefusal({ paperOnly: true, mode: 'paper' }), null)
  assert.equal(paperOnlyRefusal({ paperOnly: false, mode: 'live' }), null)
  const live = paperOnlyRefusal({ paperOnly: true, mode: 'live' })
  assert.match(live, /^\[PAPER_ONLY\]/)
  assert.match(live, /票据也没有被消耗/)
  const broker = paperOnlyRefusal({ paperOnly: true, mode: 'broker-paper' })
  assert.match(broker, /broker-paper/)
  const cancel = paperOnlyRefusal({ paperOnly: true, mode: 'live', action: 'cancel' })
  assert.match(cancel, /没有向券商发出撤单/)
})

await s.run()
