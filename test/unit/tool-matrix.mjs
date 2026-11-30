// T1.5: the exposure matrix is derived, so a tool that was never classified
// cannot silently become visible. Presets: full, read-only, custom-by-group.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { suite } from './_harness.mjs'
import {
  TOOL_CATALOG,
  TOOL_GROUPS,
  READ_ONLY_TOOLS,
  toolMatrix,
  visibleToolNames,
} from '../../lib/tool-catalog.js'

const s = suite('tool matrix')
const ALL = TOOL_CATALOG.map((tool) => tool.name)
const here = dirname(fileURLToPath(import.meta.url))
const snapshot = JSON.parse(readFileSync(join(here, '..', 'tool-matrix.snapshot.json'), 'utf8'))

s.test('every tool belongs to a known group and a known risk level', () => {
  for (const tool of TOOL_CATALOG) {
    assert.ok(TOOL_GROUPS.includes(tool.group), `${tool.name} has group ${tool.group}`)
    assert.ok(['none', 'local', 'orders'].includes(tool.risk), `${tool.name} has risk ${tool.risk}`)
  }
  assert.equal(TOOL_GROUPS.length, 5)
})

s.test('every group is populated and the full preset covers the catalog', () => {
  for (const group of TOOL_GROUPS) {
    assert.ok(
      TOOL_CATALOG.some((tool) => tool.group === group),
      `group ${group} has no tools`,
    )
  }
  assert.deepEqual([...visibleToolNames('full')].sort(), [...ALL].sort())
})

s.test('read-only hides every mutating tool and keeps eight inspectors', () => {
  const visible = visibleToolNames('read-only')
  assert.equal(visible.size, 8)
  for (const name of visible) {
    const tool = TOOL_CATALOG.find((row) => row.name === name)
    assert.equal(tool.mutating, false, `${name} is mutating but visible read-only`)
    assert.ok(READ_ONLY_TOOLS.includes(name))
  }
  assert.ok(!visible.has('lb_propose'))
  assert.ok(!visible.has('lb_execute_ticket'))
})

s.test('custom exposure is the union of explicitly enabled groups', () => {
  const market = visibleToolNames('custom', { market: true })
  assert.ok(market.size > 0)
  for (const name of market) {
    assert.equal(TOOL_CATALOG.find((row) => row.name === name).group, 'market')
  }
  const trade = visibleToolNames('custom', { trade: true })
  assert.ok(trade.has('lb_propose'))
  assert.ok(trade.has('lb_execute_ticket'))
  const both = visibleToolNames('custom', { market: true, trade: true })
  assert.equal(both.size, market.size + trade.size)
})

s.test('an unknown group never widens exposure', () => {
  const visible = visibleToolNames('custom', { nope: true, market: true })
  assert.equal(visible.size, TOOL_CATALOG.filter((tool) => tool.group === 'market').length)
})

s.test('the frozen matrix matches until dump-matrix.mjs is re-run', () => {
  const current = toolMatrix()
  assert.deepEqual(current, snapshot)
  assert.equal(snapshot.groups.length, 5)
  assert.equal(snapshot.presets.full.trade.length, 6)
  assert.equal(snapshot.presets['read-only'].trade.length, 0)
})

await s.run()
