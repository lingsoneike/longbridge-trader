// The generated README tool table must match lib/tool-catalog.js.
//
// `scripts/gen-tool-docs.mjs --check` does the same in CI; running it here means
// a stale table fails the normal unit suite too, not only `npm run check`.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { suite } from './_harness.mjs'
import { renderToolTable, spliceReadme } from '../../scripts/gen-tool-docs.mjs'
import { TOOL_CATALOG } from '../../lib/tool-catalog.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const readmeFile = path.join(here, '..', '..', 'README.md')
const readme = readFileSync(readmeFile, 'utf8')
const s = suite('docs')

s.test('README tool table is up to date', () => {
  assert.equal(
    spliceReadme(readme),
    readme,
    'README 工具表过期：运行 node scripts/gen-tool-docs.mjs',
  )
})

s.test('README lists every catalog tool exactly once', () => {
  const table = renderToolTable()
  for (const entry of TOOL_CATALOG) {
    const hits = table.split(`\`${entry.name}\``).length - 1
    assert.equal(hits, 1, `${entry.name} appears ${hits} times`)
  }
})

s.test('README table has one data row per tool', () => {
  const table = renderToolTable()
  const rows = table.split('\n').slice(2)
  assert.equal(rows.length, TOOL_CATALOG.length)
  for (const row of rows) assert.match(row, /^\| `lb_/)
})

await s.run()
